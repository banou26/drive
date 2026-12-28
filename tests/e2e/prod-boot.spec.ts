// The production build once shipped a chunk that threw as it loaded and reloaded the page without end, while every
// other spec ran the test build and saw nothing. This one boots the real build, with fkn.app answered by an empty page.
import type { Page } from '@playwright/test'

import { readdirSync, readFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

import { PROD_PORT } from '../../playwright.config'

const ORIGIN = `http://127.0.0.1:${PROD_PORT}`
const ASSETS = new URL('../../build/assets/', import.meta.url)

type Seen = { problems: string[], navigations: number }

const open = async (page: Page, path: string): Promise<Seen> => {
  const seen: Seen = { problems: [], navigations: 0 }
  await page.context().route('https://fkn.app/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>broker</title>' }))
  await page.exposeBinding('__violation', (_source, line: string) => void seen.problems.push(`policy: ${line}`))
  await page.addInitScript(() => {
    const report = (window as unknown as { __violation: (line: string) => void }).__violation
    document.addEventListener('securitypolicyviolation', event => report(`${event.violatedDirective} ${event.blockedURI}`))
  })
  page.on('pageerror', error => seen.problems.push(`page: ${error.message}`))
  page.on('console', message => {
    if (message.type() === 'error') seen.problems.push(`console: ${message.text()}`)
  })
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) seen.navigations++
  })
  await page.goto(`${ORIGIN}${path}`, { timeout: 15_000 })
  return seen
}

const settled = async (page: Page) => {
  await page.waitForLoadState('load', { timeout: 15_000 })
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15_000 })
}

test('the website entry FKN loads in an empty page opens the same file on both sites', async ({ page, request }) => {
  const { main } = await (await request.get(`${ORIGIN}/package.json`)).json()
  const entry = new URL(main, ORIGIN)
  expect(entry.origin).toBe(ORIGIN)
  expect((await request.get(entry.href)).headers()['content-type']).toContain('javascript')
  const path = '/files?path=Photos%2F2026&item=11111111-1111-4111-8111-111111111111'
  await page.route(url => url.pathname === '/files', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto(ORIGIN + path)
  await page.addScriptTag({ type: 'module', url: entry.href })
  for (const site of ['Drive', 'Photos']) {
    await expect(page.getByRole('link', { name: `Open ${site}` })).toHaveAttribute('href', `https://${site.toLowerCase()}.fkn.app${path}`)
  }
  expect(page.frames()).toHaveLength(1)
})

test('the app boots from the production build with nothing thrown and no reload', async ({ page }) => {
  const seen = await open(page, '/')
  await expect(page.locator('#drive-root')).toHaveCount(1, { timeout: 15_000 })
  await expect(page.getByText('Loading')).toBeVisible({ timeout: 15_000 })
  await settled(page)
  expect(seen).toEqual({ problems: [], navigations: 1 })
})

test('the privacy page renders from the production build', async ({ page }) => {
  const seen = await open(page, '/privacy')
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible({ timeout: 15_000 })
  await settled(page)
  expect(seen).toEqual({ problems: [], navigations: 1 })
})

test('a share page renders from the production build', async ({ page }) => {
  const seen = await open(page, '/s/invalid-check')
  await expect(page.getByText('This link is not valid.')).toBeVisible({ timeout: 15_000 })
  await settled(page)
  expect(seen).toEqual({ problems: [], navigations: 1 })
})

test('the chunk with the library\'s sockets, loaded only for frames, evaluates in the page', async ({ page }) => {
  const names = readdirSync(ASSETS).filter(name => name.endsWith('.js') && readFileSync(new URL(name, ASSETS), 'utf8').includes('Duplex'))
  expect(names.length).toBeGreaterThan(0)
  const seen = await open(page, '/privacy')
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible({ timeout: 15_000 })
  for (const name of names) {
    const outcome = await page.evaluate(async path => {
      try {
        const module = await import(path) as Record<string, unknown>
        return `loaded ${Object.keys(module).length > 0}`
      } catch (error) {
        return `failed ${String(error)}`
      }
    }, `/assets/${name}`)
    expect(outcome).toBe('loaded true')
  }
  expect(seen.problems).toEqual([])
})

test('booting requests no chunk that holds the library\'s sockets', async ({ page }) => {
  const heavy = readdirSync(ASSETS).filter(name => name.endsWith('.js') && readFileSync(new URL(name, ASSETS), 'utf8').includes('Duplex'))
  const requested: string[] = []
  page.on('request', request => requested.push(new URL(request.url()).pathname))
  await open(page, '/')
  await expect(page.getByText('Loading')).toBeVisible({ timeout: 15_000 })
  await settled(page)
  expect(requested.filter(path => heavy.some(name => path.endsWith(name)))).toEqual([])
  expect(requested.some(path => /\/assets\/fkn-/.test(path))).toBe(true)

  const indexHtml = readFileSync(new URL('../../build/index.html', import.meta.url), 'utf8')
  const preloads = [...indexHtml.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map(match => match[1] ?? '')
  expect(preloads.some(href => /^\/assets\/fkn-/.test(href))).toBe(true)
  expect(preloads.filter(href => heavy.some(name => href.endsWith(name)))).toEqual([])
})
