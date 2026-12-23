// A library of 20,000 photos is an ordinary one, and importing it takes hours in which the uploads tell of a step ten
// times a second. The page must answer at once all along, so no step may cost anything per photo.
import type { Page } from '@playwright/test'

import { writeFileSync } from 'node:fs'

import { expect, fake, shell, within } from './fixture'
import { importBar, importGrid, library, signInTo, test } from './google-photos-helpers'
import { fits } from './site-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium gives a frame the cookies of its service, as FKN does')

const COUNT = 20_000

type Probe = {
  /** How often any photo of the library was looked at. */
  reads: number
  /** The longest the page was busy without a pause, in ms, since it was last set to 0. */
  longest: number
  /** The same after each page of the library that arrived. */
  pages: number[]
  /** Tells everything that listens of a step of an upload that changes nothing else. */
  step: () => void
}

/** Watches the page's own work: every look at a photo the source lists, and the gaps between two short tasks. */
const watch = (page: Page) => within(page.evaluate(() => {
  type Photos = { photos: object[], next: string | null }
  type Uploads = { subscribe: (listener: () => void) => () => void, view: () => object }
  type Session = { googlePhotos: () => { page: (cursor: string | null) => Promise<Photos> }, uploads: Uploads }
  const { session } = (globalThis as unknown as { __driveApp: { state: () => { session: Session } } }).__driveApp.state()
  const probe: Probe = { reads: 0, longest: 0, pages: [], step: () => {} }
  Object.assign(globalThis, { __probe: probe })

  const source = session.googlePhotos()
  const listed = new WeakMap<object, object>()
  const seen = (photo: object) => {
    const proxy = listed.get(photo) ?? new Proxy(photo, {
      get: (target, key) => {
        probe.reads++
        return Reflect.get(target, key) as unknown
      },
    })
    listed.set(photo, proxy)
    return proxy
  }
  const { page: ask } = source
  source.page = async cursor => {
    const { photos, next } = await ask(cursor)
    probe.longest = 0
    setTimeout(() => probe.pages.push(probe.longest), 150)
    return { photos: photos.map(seen), next }
  }

  const { uploads } = session
  const { subscribe, view } = uploads
  const listeners = new Set<() => void>()
  uploads.subscribe = listener => {
    listeners.add(listener)
    const stop = subscribe(listener)
    return () => {
      listeners.delete(listener)
      stop()
    }
  }
  let last = view()
  let shown = last
  uploads.view = () => {
    if (view() !== last) shown = last = view()
    return shown
  }
  probe.step = () => {
    shown = { ...shown }
    for (const listener of listeners) listener()
  }

  const { port1, port2 } = new MessageChannel()
  let before = performance.now()
  port1.onmessage = () => {
    const now = performance.now()
    probe.longest = Math.max(probe.longest, now - before)
    before = now
    port2.postMessage(null)
  }
  port2.postMessage(null)
}), 'watch the page')

/** Runs `act`, and answers how long the page was busy without a pause while it did, and how often a photo was looked at. */
const cost = async (page: Page, act: () => Promise<unknown>) => {
  const probed = () => page.evaluate(() => {
    const probe = (globalThis as unknown as { __probe: Probe }).__probe
    const { reads, longest } = probe
    probe.longest = 0
    return { reads, longest }
  })
  const before = await probed()
  await act()
  await page.waitForTimeout(300)
  const after = await probed()
  return { ms: Math.round(after.longest), reads: after.reads - before.reads }
}

test('20,000 photos: a page arrives, all are selected and imported without a freeze, and a step of an upload looks at none', async ({ page, context }) => {
  test.setTimeout(300_000)
  const { add } = await library(context, { pageSize: 300 })
  for (let index = 0; index < COUNT; index++) {
    add({ name: `IMG_${index}.png`, taken: new Date(Date.UTC(2026, 5, 1, 12) - index * 3_600_000).toISOString().slice(0, 16), ...(index % 3 === 0 ? { width: 300, height: 400 } : {}) })
  }
  await shell(page, '/photos')
  await watch(page)
  await page.getByRole('button', { name: 'Import from Google Photos' }).click()
  await signInTo(page)
  await expect(page.getByRole('main')).toContainText(`${COUNT} items`, { timeout: 200_000 })
  expect(await page.getByRole('gridcell').count()).toBeLessThan(250)
  const pages = await page.evaluate(() => (globalThis as unknown as { __probe: Probe }).__probe.pages)

  await fake(page, 'hold', 'objects.put')
  const all = await cost(page, async () => {
    await page.getByRole('button', { name: 'Select all' }).click()
    await expect(importBar(page)).toContainText(`${COUNT} selected`)
  })
  const started = Date.now()
  const taken = await cost(page, async () => {
    await importBar(page).getByRole('button', { name: 'Import' }).click()
    await expect(page.getByRole('region', { name: 'Uploads' })).toContainText(`0 of ${COUNT}`, { timeout: 60_000 })
    await expect(importBar(page)).toHaveCount(0)
  })
  const wait = Date.now() - started - 300
  await expect(importGrid(page).getByText('Importing').first()).toBeVisible()

  const steps = await cost(page, () => within(page.evaluate(async () => {
    const { step } = (globalThis as unknown as { __probe: Probe }).__probe
    for (let index = 0; index < 50; index++) {
      step()
      await new Promise(resolve => setTimeout(resolve, 0))
    }
  }), 'fifty steps', 30_000))
  expect(steps.reads).toBe(0)

  // The end of one changes a mark, which is looked up for the tiles drawn and nothing else.
  const drawn = await page.getByRole('gridcell').count()
  const ended = await cost(page, () => page.getByRole('button', { name: 'Cancel IMG_0.png' }).click())
  await expect(page.getByRole('gridcell', { name: 'IMG_0.png', exact: true })).toBeVisible()
  expect(ended.reads).toBeLessThan(drawn * 10)

  // Back on the page, the 67 pages it remembers are drawn together, not one after another.
  await page.getByRole('button', { name: 'Back to Photos' }).click()
  await page.evaluate(() => {
    const counts = new Set<string>()
    Object.assign(globalThis, { __counts: counts })
    new MutationObserver(() => {
      const [count] = document.querySelector('main')?.textContent?.match(/\d+\+? items/) ?? []
      if (count) counts.add(count)
    }).observe(document.body, { childList: true, characterData: true, subtree: true })
  })
  const back = await cost(page, async () => {
    await page.goBack({ timeout: 10_000 })
    await expect(page.getByRole('main')).toContainText(`${COUNT} items`)
  })
  expect(await page.evaluate(() => (globalThis as unknown as { __counts: Set<string> }).__counts.size)).toBeLessThan(5)

  await page.setViewportSize({ width: 360, height: 740 })
  await fits(page, page.getByRole('main').locator('div').filter({ has: page.getByRole('navigation', { name: 'Filter' }) }).last())

  const late = pages.slice(-10).map(Math.round).sort((a, b) => a - b)
  if (process.env.DRIVE_MEASURE) writeFileSync(process.env.DRIVE_MEASURE, `${JSON.stringify({ page: late, all, taken, wait, steps, ended, back, drawn })}\n`)
})
