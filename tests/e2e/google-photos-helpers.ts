// What the Google Photos journeys share: a library with real pictures behind its fake service, the import page, and the
// sign-in through the window its button opens.
import type { BrowserContext, Page } from '@playwright/test'
import type { GooglePhotosOptions, SeedPhoto } from '../fake/google-photos-service'

import { createGooglePhotos, PHOTOS } from '../fake/google-photos-service'
import { createGoogleService } from '../fake/google-service'
import { test as base, expect, within } from './fixture'
import { routeGooglePhotos } from './google-photos-routes'
import { png } from './make-media'

// Signed out, the agent's request is redirected to a page it may not read, and its calls are refused: it reads both as
// answers, and the browser logs them.
const ANSWERED = [/from origin 'https:\/\/photos\.google\.com' has been blocked by CORS policy/, /^console: Failed to load resource: (net::ERR_FAILED|the server responded with a status of (302|400|503))/]

export const test = base.extend({
  problems: async ({ problems }, use) => {
    await use(problems)
    problems.splice(0, problems.length, ...problems.filter(line => !ANSWERED.some(each => each.test(line))))
  },
})

/** `YYYY-MM-DDTHH:MM` where the photo was taken, `zone` minutes east of UTC. */
export type Shot = Partial<Omit<SeedPhoto, 'takenAt'>> & { name: string, taken: string, zone?: number }

/** A person's Google Photos on the routes of `context`. Each photo is a real picture of a colour and size of its own. */
export const library = async (context: BrowserContext, options: GooglePhotosOptions = {}) => {
  const google = createGoogleService()
  const photos = createGooglePhotos(google, options)
  const pictures = new Map<string, Buffer>()
  await routeGooglePhotos(context, google, photos, name => pictures.get(name))
  const add = ({ taken, zone = 0, width = 400, height = 300, ...shot }: Shot) => {
    const index = pictures.size
    const bytes = png(width / 10, height / 10, [(index * 97 + 60) % 256, (index * 53 + 120) % 256, (index * 31 + 180) % 256])
    pictures.set(shot.name, bytes)
    return photos.add({ bytes, takenAt: Date.parse(`${taken}:00Z`) - zone * 60_000, zone, width, height, ...shot })
  }
  return { google, photos, add }
}

export type Library = Awaited<ReturnType<typeof library>>

export const importGrid = (page: Page, name = 'Google Photos') => page.getByRole('grid', { name })

export const importBar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })

/** Presses a sign-in button and, in the window it opens, the sign-in page's own when it shows one. */
export const signInTo = async (page: Page, label = 'Sign in') => {
  const popup = page.waitForEvent('popup', { timeout: 10_000 })
  await page.getByRole('main').getByRole('button', { name: label, exact: true }).click()
  const opened = await popup
  const closed = opened.waitForEvent('close', { timeout: 15_000 })
  await opened.waitForURL(/^https:/, { waitUntil: 'domcontentloaded' })
  const button = opened.getByRole('button', { name: 'Sign in' })
  if (new URL(opened.url()).host === 'accounts.google.com' && await button.isVisible().catch(() => false)) await button.click()
  await closed
}

/** Opens the import page and signs in there. */
export const openLibrary = async (page: Page, path = '/photos/import') => {
  await page.goto(path, { timeout: 15_000 })
  await signInTo(page)
  await expect(page.getByRole('main').getByRole('button', { name: /^Sign/ })).toHaveCount(0, { timeout: 15_000 })
}

export const framesAt = (page: Page, origin = PHOTOS) => page.frames().filter(frame => frame.url().startsWith(`${origin}/`))

/** The label of every tile drawn, with its mark. */
export const labels = (page: Page) =>
  within(page.getByRole('gridcell').evaluateAll(cells => cells.map(cell => cell.getAttribute('aria-label') ?? '')), 'tile labels')
