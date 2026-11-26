import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const waitReady = async (page: Page) => {
  await page.waitForFunction(() => Boolean((globalThis as { __driveMock?: unknown }).__driveMock))
  await page.evaluate(async () => {
    const mocks = (globalThis as unknown as { __driveMock: { reset: () => Promise<void> } }).__driveMock
    await mocks.reset()
  })
  await page.waitForFunction(async () => {
    if (!('serviceWorker' in navigator)) return false
    const reg = await navigator.serviceWorker.ready
    return Boolean(reg.active)
  })
  const hasController = await page.evaluate(() => Boolean(navigator.serviceWorker.controller))
  if (!hasController) {
    await page.reload()
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  }
}

const parseStoredZip = (zip: Uint8Array): Map<string, Uint8Array> => {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  let eocd = -1
  for (let i = zip.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054B50) {
      eocd = i
      break
    }
  }
  expect(eocd).toBeGreaterThan(-1)
  const count = view.getUint16(eocd + 10, true)
  let cdOffset = view.getUint32(eocd + 16, true)
  const files = new Map<string, Uint8Array>()

  for (let i = 0; i < count; i++) {
    expect(view.getUint32(cdOffset, true)).toBe(0x02014B50)
    const compSize = view.getUint32(cdOffset + 20, true)
    const nameLen = view.getUint16(cdOffset + 28, true)
    const extraLen = view.getUint16(cdOffset + 30, true)
    const commentLen = view.getUint16(cdOffset + 32, true)
    const localOff = view.getUint32(cdOffset + 42, true)
    const name = new TextDecoder().decode(zip.subarray(cdOffset + 46, cdOffset + 46 + nameLen))

    expect(view.getUint32(localOff, true)).toBe(0x04034B50)
    const lhNameLen = view.getUint16(localOff + 26, true)
    const lhExtraLen = view.getUint16(localOff + 28, true)
    const dataStart = localOff + 30 + lhNameLen + lhExtraLen
    files.set(name, zip.subarray(dataStart, dataStart + compSize))
    cdOffset += 46 + nameLen + extraLen + commentLen
  }
  return files
}

const startMockStorageServer = async () => {
  const s3Objects = new Map<string, Buffer>()
  const davObjects = new Map<string, Buffer>()
  const davDirs = new Set<string>([''])
  let s3FailGets = false

  const readReqBody = async (req: IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
    return Buffer.concat(chunks)
  }

  const sendCors = (res: ServerResponse) => {
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-methods', 'GET, PUT, POST, DELETE, HEAD, MKCOL, COPY, MOVE, PROPFIND, OPTIONS')
    res.setHeader('access-control-allow-headers', '*')
    res.setHeader('access-control-expose-headers', 'ETag, Content-Range, Content-Length')
  }

  const handleRangeGet = (req: IncomingMessage, res: ServerResponse, buf: Buffer) => {
    const range = req.headers.range
    if (range) {
      if (buf.length === 0) {
        res.writeHead(416, { 'content-range': 'bytes */0' })
        res.end()
        return
      }
      const m = /^bytes=(\d+)-(\d+)$/.exec(range)
      if (m) {
        const s = Number(m[1])
        const e = Math.min(buf.length - 1, Number(m[2]))
        const slice = buf.subarray(s, e + 1)
        res.writeHead(206, {
          'content-range': `bytes ${s}-${e}/${buf.length}`,
          'content-length': String(slice.length),
        })
        res.end(slice)
        return
      }
    }
    res.writeHead(200, { 'content-length': String(buf.length) })
    res.end(buf)
  }

  const server = createServer((req, res) => {
    void (async () => {
      sendCors(res)
      if (req.method === 'OPTIONS') {
        res.writeHead(204)
        res.end()
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const method = (req.method ?? 'GET').toUpperCase()

      if (url.pathname.startsWith('/s3')) {
        const key = decodeURIComponent(url.pathname.replace(/^\/s3\/[^/]+\/?/, ''))
        if (method === 'GET' && url.searchParams.get('list-type') === '2') {
          res.writeHead(200, { 'content-type': 'application/xml' })
          res.end('<ListBucketResult></ListBucketResult>')
          return
        }
          if (method === 'PUT') {
          const copySrc = req.headers['x-amz-copy-source']
          if (typeof copySrc === 'string') {
            if (req.headers['if-none-match'] === '*' && s3Objects.has(key)) {
              res.writeHead(412)
              res.end()
              return
            }
            const srcKey = decodeURIComponent(copySrc.replace(/^\/[^/]+\//, ''))
            const existing = s3Objects.get(srcKey)
            if (!existing) {
              res.writeHead(404)
              res.end()
              return
            }
            s3Objects.set(key, Buffer.from(existing))
            res.writeHead(200)
            res.end('<CopyObjectResult/>')
            return
          }
          if (req.headers['if-none-match'] === '*' && s3Objects.has(key)) {
            res.writeHead(412)
            res.end()
            return
          }
          const body = await readReqBody(req)
          s3Objects.set(key, body)
          res.writeHead(200, { etag: '"ok"' })
          res.end()
          return
        }
        if (method === 'GET') {
          if (s3FailGets) {
            res.writeHead(500)
            res.end('Simulated S3 failure')
            return
          }
          const buf = s3Objects.get(key)
          if (!buf) {
            res.writeHead(404)
            res.end()
            return
          }
          handleRangeGet(req, res, buf)
          return
        }
        if (method === 'DELETE') {
          s3Objects.delete(key)
          res.writeHead(204)
          res.end()
          return
        }
      }

      if (url.pathname.startsWith('/dav')) {
        const rel = decodeURIComponent(url.pathname.replace(/^\/dav\/?/, '').replace(/\/+$/, ''))
        if (method === 'PROPFIND') {
          res.writeHead(207, { 'content-type': 'application/xml' })
          res.end('<multistatus/>')
          return
        }
        if (method === 'MKCOL') {
          davDirs.add(rel)
          res.writeHead(201)
          res.end()
          return
        }
        if (method === 'PUT') {
          if (req.headers['if-none-match'] === '*' && davObjects.has(rel)) {
            res.writeHead(412)
            res.end()
            return
          }
          const parent = rel.split('/').slice(0, -1).join('/')
          if (parent && !davDirs.has(parent)) {
            res.writeHead(409)
            res.end()
            return
          }
          const body = await readReqBody(req)
          davObjects.set(rel, body)
          res.writeHead(201)
          res.end()
          return
        }
        if (method === 'GET') {
          const buf = davObjects.get(rel)
          if (!buf) {
            res.writeHead(404)
            res.end()
            return
          }
          handleRangeGet(req, res, buf)
          return
        }
        if (method === 'COPY' || method === 'MOVE') {
          const destHeader = req.headers.destination
          if (typeof destHeader !== 'string') {
            res.writeHead(400)
            res.end()
            return
          }
          const destPath = decodeURIComponent(new URL(destHeader).pathname.replace(/^\/dav\/?/, '').replace(/\/+$/, ''))
          const existing = davObjects.get(rel)
          if (!existing) {
            res.writeHead(404)
            res.end()
            return
          }
          if (req.headers.overwrite === 'F' && davObjects.has(destPath)) {
            res.writeHead(412)
            res.end()
            return
          }
          davObjects.set(destPath, Buffer.from(existing))
          if (method === 'MOVE') davObjects.delete(rel)
          res.writeHead(204)
          res.end()
          return
        }
        if (method === 'DELETE') {
          davObjects.delete(rel)
          res.writeHead(204)
          res.end()
          return
        }
      }

      res.writeHead(404)
      res.end()
    })()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    s3Objects,
    davObjects,
    setS3FailGets: (v: boolean) => { s3FailGets = v },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

test.describe('FKN Drive', () => {
  test('full Drive lifecycle: folders, upload, search, views, move, trash, restore, and permanent delete', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto('/')
    await waitReady(page)

    // Create a folder via + New menu
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.getByRole('menuitem', { name: 'New folder' }).click()
    const folderInput = page.getByRole('dialog').locator('input[type="text"]')
    await folderInput.fill('Projects')
    await page.getByRole('button', { name: 'Create' }).click()
    await expect(page.getByRole('option', { name: /Projects/ })).toBeVisible()

    // Upload a file into My Drive root
    await page.getByTestId('upload-files-input').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('project overview text'),
    })
    await expect(page.getByRole('option', { name: /notes\.txt/ })).toBeVisible()

    // Rename file via action menu
    await page.getByRole('button', { name: 'Actions for notes.txt' }).click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    await page.getByRole('dialog').locator('input[type="text"]').fill('plan.txt')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toBeVisible()

    // Star the file and verify Starred view
    await page.getByRole('button', { name: 'Actions for plan.txt' }).click()
    await page.getByRole('menuitem', { name: 'Add star' }).click()
    await page.getByRole('link', { name: 'Starred' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toBeVisible()

    // Verify Recent view and Grid/List + Theme toggles
    await page.getByRole('link', { name: 'Recent' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toBeVisible()
    await page.getByRole('button', { name: 'Grid view' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toBeVisible()
    await page.getByRole('button', { name: 'List view' }).click()

    await page.getByRole('button', { name: /Theme:/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    // Move plan.txt into Projects
    await page.getByRole('link', { name: 'My Drive' }).first().click()
    await page.getByRole('button', { name: 'Actions for plan.txt' }).click()
    await page.getByRole('menuitem', { name: 'Move to', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Projects' }).click()
    await page.getByRole('button', { name: 'Move here' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toHaveCount(0)

    // Global search finds moved file with folder path
    const search = page.getByRole('searchbox', { name: 'Search in Drive' })
    await search.fill('plan')
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toBeVisible()
    await expect(page.getByText('My Drive / Projects')).toBeVisible()
    await page.getByRole('button', { name: 'Clear search' }).click()

    // Navigate into Projects via double-click and inspect breadcrumbs
    await page.getByRole('option', { name: /Projects/ }).dblclick()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toBeVisible()

    // Move to Trash -> Restore -> Trash -> Delete forever
    await page.getByRole('button', { name: 'Actions for plan.txt' }).click()
    await page.getByRole('menuitem', { name: 'Move to trash' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toHaveCount(0)

    await page.getByRole('link', { name: 'Trash' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toBeVisible()
    await page.getByRole('button', { name: 'Actions for plan.txt' }).click()
    await page.getByRole('menuitem', { name: 'Restore' }).click()
    await expect(page.getByRole('option', { name: /plan\.txt/ })).toHaveCount(0)

    await page.getByRole('link', { name: 'My Drive' }).first().click()
    await page.getByRole('option', { name: /Projects/ }).dblclick()
    await page.getByRole('button', { name: 'Actions for plan.txt' }).click()
    await page.getByRole('menuitem', { name: 'Move to trash' }).click()

    await page.getByRole('link', { name: 'Trash' }).click()
    await page.getByRole('button', { name: 'Actions for plan.txt' }).click()
    await page.getByRole('menuitem', { name: 'Delete forever' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete forever' }).click()
    await expect(page.getByText('Trash is empty')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('never executes HTML/SVG on preview, renders raster PNG, and streams safe headers via SW', async ({ page }) => {
    await page.goto('/')
    await waitReady(page)

    const htmlPayload = '<!doctype html><script>window.__ran = true</script><p>hi</p>'
    const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__ran=true"></svg>'

    await page.getByTestId('upload-files-input').setInputFiles([
      { name: 'evil.html', mimeType: 'text/html', buffer: Buffer.from(htmlPayload) },
      { name: 'icon.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svgPayload) },
      { name: 'pixel.png', mimeType: 'image/png', buffer: PNG_1X1 },
    ])

    // Preview HTML as plain text, never executed
    await page.getByRole('option', { name: /evil\.html/ }).dblclick()
    await expect(page.getByRole('dialog').locator('pre')).toContainText('<script>window.__ran = true</script>')
    expect(await page.evaluate(() => (window as { __ran?: unknown }).__ran)).toBeUndefined()

    // Download evil.html through the active Service Worker
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('dialog').getByRole('button', { name: 'Download' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('evil.html')
    const dlPath = await download.path()
    expect(dlPath).not.toBeNull()
    const downloadedBytes = await readFile(dlPath!)
    expect(downloadedBytes.toString('utf8')).toBe(htmlPayload)

    // Verify SW headers directly on /__drive-stream/
    const swHeaders = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready
      const worker = reg.active!
      const id = crypto.randomUUID()
      const channel = new MessageChannel()
      await new Promise<void>((resolve) => {
        channel.port1.onmessage = (e) => {
          if (e.data?.type === 'stream-ready') resolve()
          if (e.data?.type === 'pull') {
            channel.port1.postMessage({ type: 'chunk', data: new Uint8Array([65, 66]) })
            channel.port1.postMessage({ type: 'end' })
          }
        }
        worker.postMessage({ type: 'stream-open', id, name: 'evil.html', size: 2 }, [channel.port2])
      })
      const res = await fetch(`/__drive-stream/${id}/evil.html`)
      await res.arrayBuffer()
      return {
        contentType: res.headers.get('content-type'),
        disposition: res.headers.get('content-disposition'),
        nosniff: res.headers.get('x-content-type-options'),
        csp: res.headers.get('content-security-policy'),
        cache: res.headers.get('cache-control'),
      }
    })
    expect(swHeaders.contentType).toBe('application/octet-stream')
    expect(swHeaders.disposition).toContain('attachment;')
    expect(swHeaders.nosniff).toBe('nosniff')
    expect(swHeaders.csp).toBe("default-src 'none'; sandbox")
    expect(swHeaders.cache).toBe('no-store')

    // Preview SVG as plain text, never active SVG
    await page.getByRole('button', { name: 'Close preview' }).click()
    await page.getByRole('option', { name: /icon\.svg/ }).dblclick()
    await expect(page.getByRole('dialog').locator('pre')).toContainText('onload="window.__ran=true"')
    expect(await page.evaluate(() => (window as { __ran?: unknown }).__ran)).toBeUndefined()

    // Preview raster PNG inside <img>
    await page.getByRole('button', { name: 'Close preview' }).click()
    await page.getByRole('option', { name: /pixel\.png/ }).dblclick()
    const img = page.getByRole('dialog').locator('img')
    await expect(img).toBeVisible()
    await expect.poll(async () => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1)
  })

  test('streams multi-file and folder selection as valid ZIP with deduplicated names', async ({ page }) => {
    await page.goto('/')
    await waitReady(page)

    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.getByRole('menuitem', { name: 'New folder' }).click()
    await page.getByRole('dialog').locator('input[type="text"]').fill('Pack')
    await page.getByRole('button', { name: 'Create' }).click()
    await page.getByRole('option', { name: /Pack/ }).dblclick()

    await page.getByTestId('upload-files-input').setInputFiles({
      name: 'inside.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('folder child payload'),
    })
    await expect(page.getByRole('option', { name: /inside\.txt/ })).toBeVisible()

    await page.getByRole('link', { name: 'My Drive' }).first().click()
    await expect(page.locator('input[aria-label="Select Pack"]')).not.toBeChecked()
    await page.getByTestId('upload-files-input').setInputFiles([
      { name: 'dup.txt', mimeType: 'text/plain', buffer: Buffer.from('first dup') },
      { name: 'dup.txt', mimeType: 'text/plain', buffer: Buffer.from('second dup') },
    ])
    await expect(page.getByRole('option', { name: /dup\.txt/ })).toHaveCount(2)

    // Select all visible items (folder + 2 duplicate-named files)
    await page.locator('input[aria-label="Select Pack"]').click()
    const dupChecks = page.locator('input[aria-label="Select dup.txt"]')
    await dupChecks.nth(0).click()
    await dupChecks.nth(1).click()

    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download ZIP' }).click(),
    ])
    const zipBytes = await readFile((await zipDownload.path())!)
    const archive = parseStoredZip(new Uint8Array(zipBytes))

    expect(Array.from(archive.keys()).sort()).toEqual([
      'Pack/inside.txt',
      'dup (1).txt',
      'dup.txt',
    ])
    expect(new TextDecoder().decode(archive.get('Pack/inside.txt'))).toBe('folder child payload')
    const dupContents = [
      new TextDecoder().decode(archive.get('dup.txt')),
      new TextDecoder().decode(archive.get('dup (1).txt')),
    ].sort()
    expect(dupContents).toEqual(['first dup', 'second dup'])
  })

  test('share links open signed-out, report omits key, and stop sharing rotates key', async ({ page }) => {
    await page.goto('/')
    await waitReady(page)

    const secretText = 'confidential drive payload'
    await page.getByTestId('upload-files-input').setInputFiles({
      name: 'shared-doc.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(secretText),
    })
    await expect(page.getByRole('option', { name: /shared-doc\.txt/ })).toBeVisible()

    await page.getByRole('button', { name: 'Actions for shared-doc.txt' }).click()
    await page.getByRole('menuitem', { name: 'Share' }).click()
    const shareLink = await page.getByRole('textbox', { name: 'Share link' }).inputValue()
    expect(shareLink).toContain('/s/')
    expect(shareLink).toContain('#')
    const fragmentKey = shareLink.split('#')[1]!.split('.')[0]!
    await page.getByRole('button', { name: 'Done' }).click()

    // Sign out and open share link
    await page.getByRole('button', { name: /FKN account:/ }).click()
    await page.getByRole('menuitem', { name: 'Disconnect' }).click()
    await expect(page.getByRole('heading', { name: 'Sign in to open Drive' })).toBeVisible()

    await page.goto(shareLink)
    await expect(page.getByRole('heading', { name: 'shared-doc.txt' })).toBeVisible()
    await expect(page.locator('pre')).toContainText(secretText)

    const reportHref = await page.getByRole('link', { name: 'Report file' }).getAttribute('href')
    expect(reportHref).toContain('mailto:admin@fkn.app')
    expect(reportHref).toContain('cdn.fkn.app')
    expect(reportHref).not.toContain(fragmentKey)

    const [shareDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download' }).click(),
    ])
    expect((await readFile((await shareDownload.path())!)).toString('utf8')).toBe(secretText)

    // Sign back in and Stop sharing
    await page.getByRole('link', { name: 'Open Drive' }).click()
    await page.getByRole('button', { name: 'Connect FKN' }).first().click()
    await expect(page.getByRole('option', { name: /shared-doc\.txt/ })).toBeVisible()

    await page.getByRole('button', { name: 'Actions for shared-doc.txt' }).click()
    await page.getByRole('menuitem', { name: 'Share' }).click()
    await page.getByRole('button', { name: 'Stop sharing' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // Old share link no longer works
    await page.goto(shareLink)
    await expect(page.getByText('This file is no longer available.')).toBeVisible()

    // File inside Drive still downloads intact under its rotated key
    await page.getByRole('link', { name: 'Open Drive' }).click()
    await expect(page.getByRole('option', { name: /shared-doc\.txt/ })).toBeVisible()
    await page.getByRole('option', { name: /shared-doc\.txt/ }).dblclick()
    await expect(page.getByRole('dialog').locator('pre')).toContainText(secretText)
  })

  test('retired-key recovery offers backup link and wipes unreadable files on confirm', async ({ page }) => {
    await page.goto('/')
    await waitReady(page)

    await page.getByTestId('upload-files-input').setInputFiles({
      name: 'locked.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('before reset'),
    })
    await expect(page.getByRole('option', { name: /locked\.txt/ })).toBeVisible()

    await page.evaluate(() => {
      ;(globalThis as unknown as { __driveMock: { setRetired: (v: boolean) => void } }).__driveMock.setRetired(true)
    })
    await page.reload()

    await expect(page.getByRole('heading', { name: 'Files need a previous key' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Restore backup on fkn.app' })).toHaveAttribute(
      'href',
      'https://fkn.app/account/usage',
    )

    await page.getByRole('button', { name: 'Delete unreadable files' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete all' }).click()
    await expect(page.getByRole('heading', { name: 'Nothing here yet' })).toBeVisible()
  })

  test('opens Share dialog above Preview on top z-index, layers Escape, and surfaces locked action errors', async ({ page }) => {
    await page.goto('/')
    await waitReady(page)

    await page.getByTestId('upload-files-input').setInputFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: PNG_1X1,
    })
    await expect(page.getByRole('option', { name: /photo\.png/ })).toBeVisible()

    // Open Preview, click Share -> Share dialog sits above Preview (not behind z-index 90)
    await page.getByRole('option', { name: /photo\.png/ }).dblclick()
    const previewDialog = page.getByRole('dialog', { name: 'Preview photo.png' })
    await expect(previewDialog).toBeVisible()
    await previewDialog.getByRole('button', { name: 'Share' }).click()

    const shareDialog = page.getByRole('dialog', { name: 'Share "photo.png"' })
    await expect(shareDialog).toBeVisible()
    const topElementIsShare = await shareDialog.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return hit !== null && el.contains(hit)
    })
    expect(topElementIsShare).toBe(true)

    // First Escape closes only Share dialog; second Escape closes Preview
    await page.keyboard.press('Escape')
    await expect(shareDialog).toHaveCount(0)
    await expect(previewDialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(previewDialog).toHaveCount(0)

    // Locked storage error during toolbar/menu mutation surfaces in role="alert" banner
    await page.evaluate(() => {
      ;(globalThis as unknown as { __driveMock: { setLocked: (v: boolean) => void } }).__driveMock.setLocked(true)
    })
    await page.getByRole('option', { name: /photo\.png/ }).click()
    await page.getByRole('button', { name: 'Star', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Unlock your encrypted FKN storage')
  })

  test('multi-backend storage: S3 encrypted primary, WebDAV unencrypted mirror, failover, rename sync, delete, and /privacy', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    const srv = await startMockStorageServer()

    try {
      await page.goto('/')
      await waitReady(page)

      // Open Storage view and add encrypted S3 primary backend
      await page.getByRole('link', { name: 'Storage', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Storage backends' })).toBeVisible()

      await page.getByRole('button', { name: 'Add backend' }).click()
      const s3Dialog = page.getByRole('dialog', { name: 'Add storage backend' })
      await s3Dialog.getByLabel('Display name').fill('Test S3')
      await s3Dialog.getByLabel('Endpoint URL').fill(`${srv.baseUrl}/s3`)
      await s3Dialog.getByLabel('Bucket').fill('drive-test')
      await s3Dialog.getByLabel('Region').fill('auto')
      await s3Dialog.getByLabel('Access key ID').fill('AKIA_E2E')
      await s3Dialog.getByLabel('Secret access key').fill('SECRET_E2E')
      await s3Dialog.getByLabel('Set as default upload destination').check()

      await s3Dialog.getByRole('button', { name: 'Test connection' }).click()
      await expect(s3Dialog.getByText('Connected (read & write verified)')).toBeVisible()
      await s3Dialog.getByRole('button', { name: 'Save' }).click()
      await expect(page.locator('.card', { hasText: 'Test S3' })).toBeVisible()

      // Add unencrypted WebDAV mirror backend
      await page.getByRole('button', { name: 'Add backend' }).click()
      const davDialog = page.getByRole('dialog', { name: 'Add storage backend' })
      await davDialog.getByRole('button', { name: 'WebDAV' }).click()
      await davDialog.getByLabel('Display name').fill('Home WebDAV')
      await davDialog.getByLabel('WebDAV URL').fill(`${srv.baseUrl}/dav`)
      await davDialog.getByLabel('Authentication').selectOption('basic')
      await davDialog.getByLabel('Username').fill('banou')
      await davDialog.getByLabel('Password', { exact: true }).fill('secret-pw')
      await davDialog.getByLabel('Encrypt files client-side (default)').uncheck()
      await expect(davDialog.getByRole('note')).toContainText('Unencrypted mode')
      await davDialog.getByLabel('Mirror uploads from other backends here').check()

      await davDialog.getByRole('button', { name: 'Test connection' }).click()
      await expect(davDialog.getByText('Connected (read & write verified)')).toBeVisible()
      await davDialog.getByRole('button', { name: 'Save' }).click()
      await expect(page.locator('.card', { hasText: 'Home WebDAV' })).toBeVisible()

      // Reload page to prove sealed backend configs persist
      await page.reload()
      await expect(page.locator('.card', { hasText: 'Test S3' })).toBeVisible()
      await expect(page.locator('.card', { hasText: 'Home WebDAV' })).toBeVisible()

      // Create Trips folder and upload file with S3 primary (encrypted) + WebDAV mirror (plaintext)
      await page.getByRole('link', { name: 'My Drive' }).first().click()
      await page.getByRole('button', { name: 'New', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New folder' }).click()
      await page.getByRole('dialog').locator('input[type="text"]').fill('Trips')
      await page.getByRole('button', { name: 'Create' }).click()
      await page.getByRole('option', { name: /Trips/ }).dblclick()

      const secretText = 'private multi-backend payload 2026'
      await page.getByTestId('upload-files-input').setInputFiles({
        name: 'secret.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(secretText),
      })

      await expect(page.getByRole('option', { name: /secret\.txt/ })).toBeVisible()
      await expect(page.getByRole('option', { name: /secret\.txt/ }).getByText('Test S3')).toBeVisible()
      // Wait for mirror copy to complete (+1 badge)
      await expect(page.getByRole('option', { name: /secret\.txt/ }).getByText('+1')).toBeVisible()

      // S3 has opaque encrypted .fkn-drive/blobs/*.enc bytes without plaintext; WebDAV mirror has plaintext Trips/secret.txt
      const s3Keys = Array.from(srv.s3Objects.keys())
      expect(s3Keys).toHaveLength(1)
      expect(s3Keys[0]).toMatch(/^\.fkn-drive\/blobs\/.+\.enc$/)
      expect(srv.s3Objects.get(s3Keys[0]!)!.toString('utf8')).not.toContain(secretText)
      expect(srv.davObjects.get('Trips/secret.txt')?.toString('utf8')).toBe(secretText)

      // Simulate S3 outage -> Preview transparently falls back to WebDAV mirror replica
      srv.setS3FailGets(true)
      await page.getByRole('option', { name: /secret\.txt/ }).dblclick()
      await expect(page.getByRole('dialog').locator('pre')).toContainText(secretText)
      await page.getByRole('button', { name: 'Close preview' }).click()
      srv.setS3FailGets(false)

      // Copy external-only file to FKN Storage when sharing
      await page.getByRole('button', { name: 'Actions for secret.txt' }).click()
      await page.getByRole('menuitem', { name: 'Share' }).click()
      await page.getByRole('button', { name: 'Copy to FKN & create link' }).click()
      await expect(page.getByRole('textbox', { name: 'Share link' })).toHaveValue(/\/s\//)
      await page.getByRole('button', { name: 'Done' }).click()

      // Switch primary backend to WebDAV (Unencrypted), upload root file, verify Unencrypted badge & rename sync
      await page.getByRole('link', { name: 'Storage', exact: true }).click()
      const davCard = page.locator('.card', { hasText: 'Home WebDAV' })
      await davCard.getByRole('button', { name: 'Set as primary' }).click()

      await page.getByRole('link', { name: 'My Drive' }).first().click()
      await page.getByTestId('upload-files-input').setInputFiles({
        name: 'gallery.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('plain browser photo list'),
      })
      const galleryRow = page.getByRole('option', { name: /gallery\.txt/ })
      await expect(galleryRow).toBeVisible()
      await expect(galleryRow.getByLabel('Unencrypted')).toBeVisible()
      expect(srv.davObjects.get('gallery.txt')?.toString('utf8')).toBe('plain browser photo list')

      // Rename gallery.txt -> album.txt syncs WebDAV plaintext path
      await page.getByRole('button', { name: 'Actions for gallery.txt' }).click()
      await page.getByRole('menuitem', { name: 'Rename' }).click()
      await page.getByRole('dialog').locator('input[type="text"]').fill('album.txt')
      await page.getByRole('button', { name: 'Save' }).click()
      await expect(page.getByRole('option', { name: /album\.txt/ })).toBeVisible()
      expect(srv.davObjects.has('gallery.txt')).toBe(false)
      expect(srv.davObjects.get('album.txt')?.toString('utf8')).toBe('plain browser photo list')

      // Delete both entries permanently -> clears both S3 and WebDAV remote objects
      await page.getByRole('button', { name: 'Actions for album.txt' }).click()
      await page.getByRole('menuitem', { name: 'Move to trash' }).click()
      await page.getByRole('button', { name: 'Actions for Trips' }).click()
      await page.getByRole('menuitem', { name: 'Move to trash' }).click()

      await page.getByRole('link', { name: 'Trash' }).click()
      await page.getByRole('button', { name: 'Empty trash' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Empty trash' }).click()
      await expect(page.getByText('Trash is empty')).toBeVisible()
      await expect.poll(() => srv.s3Objects.size).toBe(0)
      await expect.poll(() => srv.davObjects.size).toBe(0)

      // Privacy disclosure route
      await page.getByRole('link', { name: 'Privacy & storage' }).click()
      await expect(page.getByRole('heading', { name: 'Drive Privacy & Storage' })).toBeVisible()
      expect(errors).toEqual([])
    } finally {
      await srv.close()
    }
  })
})
