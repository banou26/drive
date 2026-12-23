// Uploads survive a reload through the journal, with a file handle where the platform gives one, and pause on a full
// account. The panel ends or retries them all at once, and comes back by itself when they wait for the person.
import type { Locator, Page } from '@playwright/test'
import type { App } from '../../src/app/app'
import type { Session } from '../../src/app/session'

import { diskFile, expect, fake, row, shell, test, upload, uploadRow, within } from './fixture'

type Realm = { __driveApp: App, __refuse: () => void, __accept: () => void, __report: (loaded: number) => void, __reads: number }

const panel = (page: Page) => page.getByRole('region', { name: 'Uploads' })

/** The button of the top bar that shows and hides the panel. */
const toggle = (page: Page) => page.getByRole('button', { name: /^Uploads/ })

/** Resolves once the app has drawn what just happened, and what it does after drawing. */
const drawn = (page: Page) => within(page.evaluate(async () => {
  for (let frame = 0; frame < 3; frame++) await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
}), 'three frames')

test('after a reload an upload needs its file, and only the same file completes it', async ({ page }) => {
  await shell(page)
  await fake(page, 'hold', 'objects.put')
  const original = diskFile('big.txt', 'x'.repeat(5_000))
  await upload(page, [original])
  await expect(uploadRow(page, 'big.txt')).toContainText('0%')

  await page.reload()
  await expect(uploadRow(page, 'big.txt')).toContainText('Needs file')
  await expect(panel(page).getByRole('button', { name: 'Cancel all' })).toBeVisible()

  const choose = async (path: string) => {
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 })
    await uploadRow(page, 'big.txt').getByRole('button', { name: 'Choose file' }).click()
    await (await chooser).setFiles(path, { timeout: 10_000 })
  }
  await choose(diskFile('big.txt', 'y'.repeat(4_000)))
  await expect(uploadRow(page, 'big.txt')).toContainText('Needs file')
  await expect(row(page, 'big.txt')).toHaveCount(0)

  await choose(original)
  await expect(uploadRow(page, 'big.txt')).toContainText('Done')
  await expect(row(page, 'big.txt')).toBeVisible()
})

test.describe('with the platform picker', () => {
  test.use({ nativePicker: true })
  test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium hands a page a file it can open again')

  test('an upload with a stored handle resumes after a reload with no picker', async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window, {
        showOpenFilePicker: async () => [await (await navigator.storage.getDirectory()).getFileHandle('handle.txt')],
      })
    })
    await shell(page)
    await page.evaluate(async () => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('handle.txt', { create: true })
      const writable = await handle.createWritable()
      await writable.write('from a handle')
      await writable.close()
    }, undefined)
    let chooser = false
    page.on('filechooser', () => {
      chooser = true
    })
    await fake(page, 'hold', 'objects.put')
    await page.getByRole('button', { name: 'New', exact: true }).click()
    await page.getByRole('menuitem', { name: 'File upload' }).click()
    await expect(uploadRow(page, 'handle.txt')).toContainText('0%')

    await page.reload()
    await expect(uploadRow(page, 'handle.txt')).toContainText('Done')
    await expect(row(page, 'handle.txt')).toBeVisible()
    expect(chooser).toBe(false)
  })
})

test('a full account pauses uploads, and Resume finishes them once there is room', async ({ page }) => {
  await shell(page)
  await fake(page, 'setQuotaLimit', 2_000)
  await upload(page, [diskFile('large.txt', 'z'.repeat(10_000))])
  await expect(panel(page).getByText('Storage is full.')).toBeVisible()
  await expect(uploadRow(page, 'large.txt')).toContainText('Waiting')

  await fake(page, 'setQuotaLimit', 1_000_000_000)
  await panel(page).getByRole('button', { name: 'Resume' }).click()
  await expect(uploadRow(page, 'large.txt')).toContainText('Done')
  await expect(panel(page).getByText('Storage is full.')).toHaveCount(0)
  await expect(row(page, 'large.txt')).toBeVisible()
})

test('Cancel all ends every upload', async ({ page }) => {
  await shell(page)
  await fake(page, 'hold', 'objects.put')
  const names = ['a.txt', 'b.txt', 'c.txt', 'd.txt']
  await upload(page, names.map(name => diskFile(name, name)))
  await expect(uploadRow(page, 'a.txt')).toContainText('0%')
  await panel(page).getByRole('button', { name: 'Cancel all' }).click()
  for (const name of names) await expect(uploadRow(page, name)).toContainText('Cancelled')
  await expect(panel(page).getByRole('button', { name: 'Cancel all' })).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: 'Close' })).toBeVisible()
})

test('a panel hidden after Cancel all comes back with the next upload', async ({ page }) => {
  await shell(page)
  await fake(page, 'hold', 'objects.put')
  await upload(page, [diskFile('a.txt', 'a'), diskFile('b.txt', 'b')])
  await panel(page).getByRole('button', { name: 'Cancel all' }).click()
  await toggle(page).click()
  await expect(panel(page)).toHaveCount(0)
  await upload(page, [diskFile('c.txt', 'c')])
  await expect(uploadRow(page, 'c.txt')).toBeVisible()
  await expect(uploadRow(page, 'a.txt')).toHaveCount(0)
})

test('a reload right after Cancel all brings none of a large import back', async ({ page }) => {
  await shell(page)
  await within(page.evaluate(async () => {
    const { googlePhotos, uploads } = (globalThis as unknown as Realm).__driveApp.state().session as Session
    googlePhotos()!.file = () => new Promise(() => {})
    await uploads.add(Array.from({ length: 5_000 }, (_, index) => (
      { origin: { source: 'google-photos' as const, key: String(index) }, name: `${index}.jpg`, size: 1, modifiedAt: 0, path: [] }
    )), null)
  }), 'the import')
  await panel(page).getByRole('button', { name: 'Cancel all' }).click()
  // No person reloads sooner. When the page goes away within milliseconds, the browser drops what it was still writing.
  await page.waitForTimeout(1_000)
  await shell(page)
  // Asks the journal, since the panel shows what is left in it only some time after the reload.
  const left = await within(page.evaluate(async () => {
    const { library } = (globalThis as unknown as Realm).__driveApp.state().session as Session
    const opening = indexedDB.open(`drive:${library.libraryId()}`)
    await new Promise(resolve => {
      opening.onsuccess = resolve
    })
    const counting = opening.result.transaction('jobs').objectStore('jobs').count()
    await new Promise(resolve => {
      counting.onsuccess = resolve
    })
    return counting.result
  }), 'the journal')
  expect(left).toBe(0)
})

test('Cancel all is not offered while all that is left is being saved', async ({ page }) => {
  await shell(page)
  await fake(page, 'hold', 'files.write')
  await upload(page, [diskFile('a.txt', 'a')])
  await expect(uploadRow(page, 'a.txt')).toContainText('Saving')
  await expect(panel(page).getByRole('button', { name: 'Cancel all' })).toHaveCount(0)
})

test('failed uploads are counted in a line that stays while the list is collapsed, and Retry all uploads them', async ({ page }) => {
  await shell(page)
  await within(page.evaluate(() => {
    const realm = globalThis as unknown as Realm
    const backend = (realm.__driveApp.state().session as Session).backends().get('fkn')!
    const { put } = backend
    backend.put = () => Promise.reject(Object.assign(new Error('Refused.'), { code: 'invalid' }))
    realm.__accept = () => {
      backend.put = put
    }
  }), 'refusing uploads')
  await upload(page, [diskFile('a.txt', 'a'), diskFile('b.txt', 'b')])
  const line = panel(page).getByText('2 failed', { exact: true })
  await expect(line).toBeVisible()
  await expect(panel(page).getByRole('button', { name: 'Cancel all' })).toBeVisible()
  await panel(page).getByRole('button', { name: 'Collapse' }).click()
  await expect(panel(page).getByRole('listitem')).toHaveCount(0)
  await expect(line).toBeVisible()

  await page.evaluate(() => (globalThis as unknown as Realm).__accept())
  await panel(page).getByRole('button', { name: 'Retry all' }).click()
  await expect(row(page, 'a.txt')).toBeVisible()
  await expect(row(page, 'b.txt')).toBeVisible()
  await expect(panel(page).getByText(/ failed$/)).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: 'Retry all' })).toHaveCount(0)
})

/**
 * Starts an upload, or an import for the pauses only an import has, that waits for an answer. What it returns answers
 * `code`, once, and resolves when the app has drawn the pause that follows.
 */
const waiting = async (page: Page, code: string) => {
  await within(page.evaluate(async code => {
    const realm = globalThis as unknown as Realm
    const { backends, googlePhotos, uploads } = realm.__driveApp.state().session as Session
    const refused = new Promise<never>((_, reject) => {
      realm.__refuse = () => reject(Object.assign(new Error('Refused.'), { code }))
    })
    // An import takes a while to ask for its file, and may be refused before it does.
    refused.catch(() => {})
    if (code === 'busy' || code === 'signed-out') {
      const photos = googlePhotos()!
      photos.file = () => {
        photos.file = async () => new Blob(['a'])
        return refused
      }
      await uploads.add([{ origin: { source: 'google-photos', key: 'a' }, name: 'a.txt', size: 1, modifiedAt: 0, path: [] }], null)
    } else {
      const backend = backends().get('fkn')!
      const { put } = backend
      backend.put = () => {
        backend.put = put
        return refused
      }
      await uploads.add([{ file: new File(['a'], 'a.txt'), path: [] }], null)
    }
  }, code), 'an upload')
  return async () => {
    await within(page.evaluate(async code => {
      const realm = globalThis as unknown as Realm
      const { uploads } = realm.__driveApp.state().session as Session
      realm.__refuse()
      while (uploads.view().pause !== code) await new Promise(resolve => setTimeout(resolve, 10))
    }, code), `the ${code} pause`)
    await drawn(page)
  }
}

for (const [code, comesBack, line, action] of [
  ['quota', true, 'Storage is full.', 'Resume'],
  ['object-cap', true, 'This account holds the maximum number of files.', 'Resume'],
  ['signed-out', true, 'Signed out of Google Photos.', 'Sign in'],
  ['rate', false, 'Upload limit reached for this hour. Uploads resume on their own.', 'Resume'],
  ['busy', false, 'Import paused for a few minutes.', 'Resume'],
] as const) {
  test(`a pause (${code}) ${comesBack ? 'brings the hidden panel back' : 'leaves the panel hidden'}, and says so while the list is collapsed`, async ({ page }) => {
    await shell(page)
    const refuse = await waiting(page, code)
    const cancelAll = panel(page).getByRole('button', { name: 'Cancel all' })
    await expect(cancelAll, 'while it uploads').toBeVisible()
    await toggle(page).click()
    await expect(panel(page)).toHaveCount(0)
    await refuse()
    expect(await panel(page).count()).toBe(comesBack ? 1 : 0)

    if (!comesBack) await toggle(page).click()
    await panel(page).getByRole('button', { name: 'Collapse' }).click()
    await expect(panel(page).getByRole('listitem')).toHaveCount(0)
    await expect(panel(page).getByText(line, { exact: true })).toBeVisible()
    const button = panel(page).getByRole('button', { name: /^(Resume|Sign in)$/ })
    await expect(button).toHaveText(action)
    await expect(cancelAll, 'while it waits').toBeVisible()
    if (action !== 'Resume') return
    await button.click()
    await expect(row(page, 'a.txt')).toBeVisible()
    await expect(panel(page).getByText(line, { exact: true })).toHaveCount(0)
  })
}

test('a pause is shown only while an upload waits for it, and files from this device never wait for a sign-in', async ({ page }) => {
  await shell(page)
  const refuse = await waiting(page, 'signed-out')
  await refuse()
  const line = panel(page).getByText('Signed out of Google Photos.')
  await expect(line).toBeVisible()
  await panel(page).getByRole('button', { name: 'Cancel a.txt' }).click()
  await expect(line).toHaveCount(0)

  // Three are uploaded at a time, so the last one waits as well, but only for its turn.
  await fake(page, 'hold', 'objects.put')
  await upload(page, ['b.txt', 'c.txt', 'd.txt', 'e.txt'].map(name => diskFile(name, name)))
  await expect(uploadRow(page, 'e.txt')).toContainText('Waiting')
  await expect(line).toHaveCount(0)
})

test('the panel can be closed while a pause goes on that nothing waits for any more', async ({ page }) => {
  await shell(page)
  await within(page.evaluate(async () => {
    const { backends, uploads } = (globalThis as unknown as Realm).__driveApp.state().session as Session
    // An upload fails for good on its third try.
    const answers = ['invalid', 'invalid', 'invalid', 'quota']
    backends().get('fkn')!.put = () => Promise.reject(Object.assign(new Error('Refused.'), { code: answers.shift() }))
    for (const name of ['bad.txt', 'late.txt']) {
      await uploads.add([{ file: new File(['a'], name), path: [] }], null)
      while (answers.length > (name === 'bad.txt' ? 1 : 0)) await new Promise(resolve => setTimeout(resolve, 10))
    }
  }), 'a failure and a pause')
  await expect(panel(page).getByText('Storage is full.')).toBeVisible()
  await panel(page).getByRole('button', { name: 'Cancel late.txt' }).click()
  await expect(uploadRow(page, 'late.txt')).toContainText('Cancelled')
  await expect(panel(page).getByText('Storage is full.')).toHaveCount(0)
  await panel(page).getByRole('button', { name: 'Close' }).click()
  await drawn(page)
  await expect(panel(page)).toHaveCount(0)
  await expect(toggle(page)).toHaveText('1')
})

test('the progress of an upload draws the panel again and not the page behind it', async ({ page }) => {
  await shell(page)
  await within(page.evaluate(async () => {
    const realm = globalThis as unknown as Realm
    const { backends, uploads } = realm.__driveApp.state().session as Session
    const started = new Promise<void>(resolve => {
      backends().get('fkn')!.put = (_data, options) => {
        realm.__report = loaded => options?.onProgress?.(loaded)
        resolve()
        return new Promise(() => {})
      }
    })
    await uploads.add([{ file: new File(['x'.repeat(100)], 'a.txt'), path: [] }], null)
    await started
  }), 'an upload')
  await expect(uploadRow(page, 'a.txt')).toContainText('0%')
  await drawn(page)
  await page.evaluate(() => {
    const realm = globalThis as unknown as Realm
    // Every page reads the library as it draws.
    const { library } = realm.__driveApp.state().session as Session
    const { view } = library
    realm.__reads = 0
    library.view = () => {
      realm.__reads++
      return view()
    }
    realm.__report(50)
  })
  await expect(uploadRow(page, 'a.txt')).toContainText('50%')
  await drawn(page)
  expect(await page.evaluate(() => (globalThis as unknown as Realm).__reads)).toBe(0)
})

test('a tab in the background looks for what other devices stored only while it uploads', async ({ page }) => {
  await page.clock.install()
  await shell(page)
  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }))
  await fake(page, 'seedSynthetic', 'later.bin', 10, '00')
  await page.clock.fastForward(31_000)
  await drawn(page)
  await expect(row(page, 'later.bin')).toHaveCount(0)

  await fake(page, 'hold', 'objects.put')
  await upload(page, [diskFile('big.txt', 'x'.repeat(5_000))])
  await expect(uploadRow(page, 'big.txt')).toContainText('0%')
  await expect(row(page, 'later.bin')).toHaveCount(0)
  await page.clock.fastForward(31_000)
  await expect(row(page, 'later.bin')).toBeVisible()
})

test('on a phone the head of the panel keeps five-digit counts whole beside its buttons, and its title where both fit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await shell(page)
  await fake(page, 'hold', 'objects.put')
  await upload(page, [diskFile('a.txt', 'a')])
  await expect(uploadRow(page, 'a.txt')).toContainText('0%')
  const title = panel(page).getByRole('heading', { name: 'Uploads' })
  /** Whether an element is in the one line its parent shows, and whole. */
  const whole = (element: Locator) => element.evaluate(each => {
    const { top, bottom } = each.getBoundingClientRect()
    const line = each.parentElement!.getBoundingClientRect()
    return top >= line.top - 1 && bottom <= line.bottom + 1 && each.scrollWidth <= each.clientWidth
  })
  await page.setViewportSize({ width: 360, height: 800 })
  expect([await whole(title), await whole(panel(page).getByText('0 of 1', { exact: true }))]).toEqual([true, true])
  await page.evaluate(() => {
    const { uploads } = (globalThis as unknown as Realm).__driveApp.state().session as Session
    const { jobs: [job] } = uploads.view()
    const jobs = Array.from({ length: 20_000 }, (_, index) => ({ ...job!, id: String(index), phase: index < 19_988 ? 'done' as const : 'failed' as const }))
    const view = { jobs, pause: null }
    uploads.view = () => view
    // Makes the app read the view again.
    uploads.cancelAll()
  })
  await expect(panel(page).getByText('12 failed', { exact: true })).toBeVisible()
  for (const name of ['Cancel all', 'Collapse', 'Close']) await expect(panel(page).getByRole('button', { name })).toBeVisible()
  const count = panel(page).getByText('19988 of 20000', { exact: true })
  // How wide a text is depends on the fonts of the device.
  for (const spacing of ['0', '0.6px']) {
    await panel(page).evaluate((element, value) => {
      element.style.letterSpacing = value
    }, spacing)
    for (const width of [390, 375, 360]) {
      await page.setViewportSize({ width, height: 800 })
      expect(await whole(count), `${width} px, letters ${spacing} apart`).toBe(true)
    }
  }
})
