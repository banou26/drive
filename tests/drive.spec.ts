import { readFile } from 'node:fs/promises'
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
})
