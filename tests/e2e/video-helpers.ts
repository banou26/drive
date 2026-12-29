import type { Locator, Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { expect, within } from './fixture'

// H.264 in Matroska, 64x64, 2 s at 10 fps with no B-frames, which libav remuxes without a timestamp warning. One line of
// subtitles stands in all of it.
export const CLIP = readFileSync(new URL('./media/clip.mkv', import.meta.url))

/** As `CLIP`, but 3 s long and without subtitles, so a page can tell which of the two plays. */
export const LONGER = readFileSync(new URL('./media/longer.mkv', import.meta.url))

/** The player's chunks, workers, wasm and fonts, and the frame decoder that shares libav with it. */
export const PLAYER = /^\/(assets\/(own-player|video|player-assets|worker|jassub-worker(-modern)?|default|noto-sans-jp)-[\w-]+\.\w+|player\/.*)$/

const LIBAV = '/player/libav-worker.js'

/**
 * Every libav worker the page starts, playback and frame decoding alike, and whether each has ended. The player's own
 * preview generator is one more of them beside the playback one, so a count tells it apart.
 */
export const libavWorkers = (page: Page) => {
  const started: { closed: boolean }[] = []
  page.on('worker', worker => {
    if (!worker.url().endsWith(LIBAV)) return
    const entry = { closed: false }
    started.push(entry)
    worker.on('close', () => {
      entry.closed = true
    })
  })
  return { count: () => started.length, open: () => started.filter(entry => !entry.closed).length }
}

type View = { nodes: Map<string, { name: string, contentId?: string }>, contents: Map<string, { thumbs?: { seek?: { every: number, frames: unknown[] } } }> }
type App = { state: () => { session: { library: { view: () => View, commit: (drafts: unknown[]) => Promise<void> } } | null } }

/** The spacing and count of the seek previews the file named `name` has stored, `null` while it has none. */
export const seekOf = (page: Page, name: string) => within(page.evaluate(wanted => {
  const library = (globalThis as unknown as { __driveApp: App }).__driveApp.state().session?.library
  const node = library && [...library.view().nodes.values()].find(each => each.name === wanted && each.contentId)
  const seek = node?.contentId ? library?.view().contents.get(node.contentId)?.thumbs?.seek : undefined
  return seek ? { every: seek.every, count: seek.frames.length } : null
}, name), 'seek previews')

/** How many seek previews the file named `name` has stored, `null` while it has none. */
export const seekFrames = async (page: Page, name: string) => (await seekOf(page, name))?.count ?? null

/** Clears the pictures of the file named `name`, as for a video stored before it had any. */
export const dropThumbs = (page: Page, name: string) => within(page.evaluate(async wanted => {
  const library = (globalThis as unknown as { __driveApp: App }).__driveApp.state().session?.library
  const node = library && [...library.view().nodes.values()].find(each => each.name === wanted && each.contentId)
  await library?.commit([{ e: 'content', id: node?.contentId, g: 'thumbs', v: null }])
}, name), 'drop thumbs')

/** The source of every image on the page. */
export const imageSources = (page: Page) =>
  within(page.locator('img').evaluateAll(images => images.map(image => image.getAttribute('src') ?? '')), 'image sources')

/** Resolves once `video` plays, which takes a slow machine a while, as the player is fetched first. */
export const playing = (video: Locator) =>
  expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime, null, { timeout: 20_000 }), { timeout: 20_000 }).toBeGreaterThan(0.2)

/** Opens the video tile `tile` and waits until it plays. */
export const play = async (page: Page, tile: Locator, name: string) => {
  await tile.click()
  const player = page.getByRole('dialog', { name }).locator('[data-player]')
  await playing(player.locator('video'))
  return player
}

/** Moves the pointer along the seek bar from left to right, leaving it over the last point. */
export const hoverSeekBar = async (page: Page, player: Locator) => {
  await player.hover({ timeout: 5_000 })
  const box = await player.locator('.progress-bar').boundingBox({ timeout: 5_000 })
  if (!box) throw new Error('the seek bar is not drawn')
  for (const fraction of [0.1, 0.3, 0.5, 0.7]) await page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2, { steps: 3 })
}

/** Whether the seek preview is a canvas with at least one pixel that is not transparent black. */
export const previewPainted = (player: Locator) =>
  player.locator('.progress-bar .thumbnail canvas').evaluate((canvas: HTMLCanvasElement) => {
    if (!canvas.width || !canvas.height) return false
    return canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data.some(value => value !== 0) ?? false
  }, null, { timeout: 2_000 }).catch(() => false)
