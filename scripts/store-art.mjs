#!/usr/bin/env node
/**
 * Rebuilds Drive's PNG app icons (public/icons/) and its fkn.app store art (store/): the background and the cover from
 * scripts/store-art/art.html, and five screenshots of the real app on the test build from tests/e2e/store-shots.spec.ts.
 *
 *   npm run store-art
 *   npm run store-art -- --only icons
 *   npm run store-art -- --only art
 *   npm run store-art -- --only shots
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { chromium } from 'playwright'

import { paintPhoto } from '../tests/e2e/paint-photo.ts'

const ROOT = resolve(import.meta.dirname, '..')
const STORE = join(ROOT, 'store')
const ICONS = join(ROOT, 'public/icons')
const MAX_BYTES = 1_048_576
const SHOTS = ['files', 'photos', 'viewer', 'sharing', 'phone']
const PARTS = ['icons', 'art', 'shots']

const at = process.argv.indexOf('--only')
const only = at === -1 ? undefined : process.argv[at + 1]
if (only !== undefined && !PARTS.includes(only)) throw new Error(`--only takes one of ${PARTS.join(', ')}`)
const wants = part => only === undefined || only === part

const run = (command, args, env = {}) => {
  const { status } = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } })
  if (status !== 0) throw new Error(`${command} ${args.join(' ')} failed`)
}

const SCENES = ['alpine', 'lake', 'meadow', 'coast', 'forest', 'pier', 'snow', 'flower', 'city', 'autumn', 'night']
const SIZES = [[800, 600], [600, 800], [800, 450], [700, 700], [800, 533]]

/** The photos the art lays out, as `paintPhoto` arguments: each scene once per round, the rounds shuffled alike every run. */
const artPhotos = count => {
  let state = 7
  const random = () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647
  const photos = []
  while (photos.length < count) {
    const round = [...SCENES]
    for (let index = round.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1))
      ;[round[index], round[other]] = [round[other], round[index]]
    }
    for (const scene of round) photos.push([scene, ...SIZES[Math.floor(random() * SIZES.length)], photos.length + 11])
  }
  return photos.slice(0, count)
}

/**
 * The WebP in its simple form, RIFF, WEBP and the one 'VP8 ' chunk. Chromium wraps its frame in a VP8X header with the
 * canvas's sRGB ICC profile; the store wants the plain form, and sRGB is what a WebP without a profile means anyway.
 */
const simpleWebp = bytes => {
  const chunks = new Map()
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(at + 4)
    chunks.set(bytes.toString('latin1', at, at + 4), bytes.subarray(at, at + 8 + size + (size % 2)))
    at += 8 + size + (size % 2)
  }
  const frame = chunks.get('VP8 ')
  if (!frame || chunks.has('ALPH') || chunks.has('ANIM')) throw new Error(`not a still lossy opaque WebP: ${[...chunks.keys()].join(', ')}`)
  const head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1')
  head.writeUInt32LE(4 + frame.length, 4)
  return Buffer.concat([head, frame])
}

/**
 * Encodes a PNG as the store wants it: a still, lossy WebP with a plain 'VP8 ' chunk, at most 1 MiB. Chromium encodes
 * it, so no WebP encoder needs installing; the canvas is opaque, so no alpha chunk is written.
 */
const toWebp = async (page, png, path) => {
  for (const quality of [0.86, 0.78, 0.7, 0.6]) {
    const bytes = simpleWebp(Buffer.from(await page.evaluate(async ([base64, quality]) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob())
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext('2d', { alpha: false })
      context.fillStyle = '#0f0f0f'
      context.fillRect(0, 0, bitmap.width, bitmap.height)
      context.drawImage(bitmap, 0, 0)
      const webp = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality })).arrayBuffer())
      let text = ''
      for (let at = 0; at < webp.length; at += 0x8000) text += String.fromCharCode(...webp.subarray(at, at + 0x8000))
      return btoa(text)
    }, [png.toString('base64'), quality]), 'base64'))
    if (bytes.length <= MAX_BYTES) {
      writeFileSync(path, bytes)
      console.log(`${path.slice(ROOT.length + 1)}: ${bytes.length} bytes at quality ${quality}`)
      return
    }
  }
  throw new Error(`${path} is over ${MAX_BYTES} bytes even at quality 0.6`)
}

const icons = async browser => {
  mkdirSync(ICONS, { recursive: true })
  for (const name of ['drive', 'photos']) {
    const svg = readFileSync(join(ROOT, `public/${name}.svg`)).toString('base64')
    for (const size of [192, 512]) {
      const page = await browser.newPage({ viewport: { width: size, height: size } })
      await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="data:image/svg+xml;base64,${svg}">`)
      await page.locator('img').evaluate(image => image.decode())
      await page.screenshot({ path: join(ICONS, `${name}-${size}.png`), omitBackground: true })
      await page.close()
      console.log(`public/icons/${name}-${size}.png`)
    }
  }
}

const art = async (browser, encoder) => {
  const url = pathToFileURL(join(ROOT, 'scripts/store-art/art.html'))
  for (const [format, width, height] of [['background', 3840, 1240], ['cover', 600, 900]]) {
    const page = await browser.newPage({ viewport: { width, height } })
    await page.goto(`${url.href}?format=${format}`)
    const photos = []
    for (const [scene, w, h, seed] of artPhotos(48)) photos.push({ src: `data:image/jpeg;base64,${await page.evaluate(paintPhoto, [scene, w, h, seed])}`, aspect: w / h })
    await page.evaluate(list => window.compose(list), photos)
    await toWebp(encoder, await page.screenshot(), join(STORE, `${format}.webp`))
    await page.close()
  }
}

const shots = async encoder => {
  run('npm', ['run', 'build'])
  run('npm', ['run', 'build:test'])
  const dir = mkdtempSync(join(tmpdir(), 'drive-store-shots-'))
  try {
    run('npx', ['playwright', 'test', 'tests/e2e/store-shots.spec.ts'], { DRIVE_STORE_SHOTS: dir })
    for (const name of SHOTS) await toWebp(encoder, readFileSync(join(dir, `${name}.png`)), join(STORE, `${name}.webp`))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'], executablePath: process.env.DRIVE_CHROME || undefined })
try {
  mkdirSync(STORE, { recursive: true })
  const encoder = await browser.newPage()
  if (wants('icons')) await icons(browser)
  if (wants('art')) await art(browser, encoder)
  if (wants('shots')) await shots(encoder)
} finally {
  await browser.close()
}
