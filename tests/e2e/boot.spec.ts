// The test build boots on the fake under the built Content Security Policy, with the service worker in control.
import type { Page } from '@playwright/test'

import { expect, test } from '@playwright/test'

const within = <T>(promise: Promise<T>, label: string, ms = 10_000): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} took over ${ms} ms`)), ms)),
  ])

const watch = async (page: Page) => {
  const consoleErrors: string[] = []
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', error => consoleErrors.push(error.message))
  await page.addInitScript(() => {
    const seen: string[] = []
    Object.assign(window, { __violations: seen })
    document.addEventListener('securitypolicyviolation', event => seen.push(event.violatedDirective))
  })
  return consoleErrors
}

const violations = (page: Page) =>
  within(page.evaluate(() => (window as unknown as { __violations: string[] }).__violations), 'read violations')

const boot = async (page: Page) => {
  await page.goto('/', { timeout: 15_000 })
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15_000 })
}

test('boots signed in on the fake with no policy violation and no console error', async ({ page }) => {
  const consoleErrors = await watch(page)
  await boot(page)
  await expect(page.getByText('tester')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({ timeout: 10_000 })
  expect(await violations(page)).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('an injected inline script does not run and raises a policy violation', async ({ page }) => {
  await watch(page)
  await boot(page)
  await within(page.evaluate(() => {
    const script = document.createElement('script')
    script.textContent = 'window.__inlineRan = true'
    document.body.appendChild(script)
  }), 'inject script')
  await expect.poll(() => violations(page), { timeout: 10_000 }).toContain('script-src-elem')
  expect(await within(page.evaluate(() => '__inlineRan' in window), 'read flag')).toBe(false)
})

test('the service worker controls the page and /sw.js is never cached', async ({ page }) => {
  await boot(page)
  expect(await within(page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), 'read controller'))
    .toMatch(/\/sw\.js$/)
  const response = await page.request.get('/sw.js', { timeout: 10_000 })
  expect(response.headers()['cache-control']).toBe('no-store')
})

test('the worker answers 404 under /__media/ and /__dl/', async ({ page }) => {
  await boot(page)
  const status = (path: string) => within(page.evaluate(async url => (await fetch(url)).status, path), `fetch ${path}`)
  expect(await status('/__media/x')).toBe(404)
  expect(await status('/__dl/x')).toBe(404)
  expect((await page.request.get('/__media/x', { timeout: 10_000 })).status()).toBe(200)
})

test('signing out on the fake shows Sign in', async ({ page }) => {
  await boot(page)
  await expect(page.getByText('tester')).toBeVisible({ timeout: 10_000 })
  await within(page.evaluate(() =>
    (globalThis as unknown as { __driveFake: { signOut: () => Promise<void> } }).__driveFake.signOut()), 'sign out')
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByText('tester')).toBeHidden({ timeout: 10_000 })
})
