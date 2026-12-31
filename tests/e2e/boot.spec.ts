// The test build boots on the fake under the built Content Security Policy, with the service worker in control.
import { boot, expect, fake, shell, test, within } from './fixture'

test('boots signed in on the fake with no policy violation and no console error', async ({ page }) => {
  await shell(page)
  await page.getByRole('button', { name: 'tester' }).click()
  await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
})

test('an injected inline script does not run and the fixture sees the violation', async ({ page, problems }) => {
  await boot(page)
  await within(page.evaluate(() => {
    const script = document.createElement('script')
    script.textContent = 'window.__inlineRan = true'
    document.body.appendChild(script)
  }), 'inject script')
  await expect.poll(() => problems.join('\n'), { timeout: 10_000 }).toContain('policy: script-src-elem')
  expect(await within(page.evaluate(() => '__inlineRan' in window), 'read flag')).toBe(false)
  problems.length = 0
})

test('an image from another origin raises a violation the fixture sees', async ({ page, problems }) => {
  await shell(page)
  await within(page.evaluate(() => {
    const image = document.createElement('img')
    image.src = 'https://example.com/pixel.png'
    document.body.appendChild(image)
  }), 'inject image')
  await expect.poll(() => problems.join('\n'), { timeout: 10_000 }).toContain('policy: img-src https://example.com/pixel.png')
  problems.length = 0
})

test('the service worker controls the page and /sw.js is never cached', async ({ page }) => {
  await boot(page)
  expect(await within(page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), 'read controller'))
    .toMatch(/\/sw\.js$/)
  const response = await page.request.get('/sw.js', { timeout: 10_000 })
  expect(response.headers()['cache-control']).toBe('no-store')
})

test('the worker answers 404 under /__media/ and /__dl/', async ({ browserName, page, problems }) => {
  await boot(page)
  const status = (path: string) => within(page.evaluate(async url => (await fetch(url)).status, path), `fetch ${path}`)
  expect(await status('/__media/x')).toBe(404)
  expect(await status('/__dl/x')).toBe(404)
  expect((await page.request.get('/__media/x', { timeout: 10_000 })).status()).toBe(200)
  // Firefox logs none.
  expect(problems).toEqual(Array(browserName === 'firefox' ? 0 : 2).fill('console: Failed to load resource: the server responded with a status of 404 ()'))
  problems.length = 0
})

test('signing out on the fake shows Sign in', async ({ page }) => {
  await shell(page)
  await fake(page, 'signOut')
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'tester' })).toBeHidden()
})

test('a form from a blank popup may submit to fkn.app/attach-window and not to other paths', async ({ context, page, problems }) => {
  await context.route('https://fkn.app/attach-window**', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>attach-window</title><p>ok</p>' }))
  await context.route('https://fkn.app/other**', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p>unexpected</p>' }))
  await boot(page)

  const submit = async (label: string, action: string, hidden: [string, string][]) => {
    await within(page.evaluate(({ text, url, fields }) => {
      const button = document.createElement('button')
      button.textContent = text
      button.addEventListener('click', () => {
        const opened = window.open('', '_blank', 'popup,width=400,height=400')
        if (!opened) throw new Error('popup was blocked')
        const report = (window as unknown as { __reportViolation: (line: string) => void }).__reportViolation
        opened.document.addEventListener('securitypolicyviolation', event => report(`${event.violatedDirective} ${event.blockedURI}`))
        const form = opened.document.createElement('form')
        form.action = url
        for (const [name, value] of fields) {
          form.append(Object.assign(opened.document.createElement('input'), { type: 'hidden', name, value }))
        }
        opened.document.documentElement.append(form)
        HTMLFormElement.prototype.requestSubmit.call(form)
      })
      document.body.append(button)
    }, { text: label, url: action, fields: hidden }), `add ${label}`)
    const popupPromise = context.waitForEvent('page', { timeout: 10_000 })
    await page.getByRole('button', { name: label, exact: true }).click()
    return popupPromise
  }

  const allowed = await submit('open-allowed', 'https://fkn.app/attach-window?attach=1&domains=drive.google.com', [['attach', '1'], ['domains', 'drive.google.com']])
  await expect(allowed.getByText('ok')).toBeVisible({ timeout: 10_000 })
  expect(allowed.url()).toMatch(/^https:\/\/fkn\.app\/attach-window\?attach=1&domains=drive\.google\.com$/)
  await allowed.close()
  expect(problems).toEqual([])

  const blocked = await submit('open-blocked', 'https://fkn.app/other', [])
  await expect.poll(() => problems.join('\n'), { timeout: 10_000 }).toContain('policy: form-action')
  await blocked.close()
  problems.length = 0
})
