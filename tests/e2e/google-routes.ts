// Google's hosts for the e2e journeys: Playwright routes on the browser context answer every request to them from the
// Google mock, so the app's frames are real cross-origin iframes with the browser's own CORS and cookies. The two blank
// pages FKN would present are answered here, as FKN answers them, without asking the service. Every document carries
// the eval channel the browser fake drives those frames and windows through.
import type { BrowserContext, Route } from '@playwright/test'
import type { GoogleService } from '../fake/google-service'

import { EVAL_CHANNEL } from '../fake/eval-channel'
import { ACCOUNTS, CLIENTS6, DRIVE, FILES, USERCONTENT } from '../fake/google-service'

const BLANK = `<!doctype html><html><head><meta charset="utf-8">${EVAL_CHANNEL}</head><body></body></html>`

const cookiesOf = (header = '') =>
  Object.fromEntries(header.split(/;\s*/).filter(Boolean).map(pair => {
    const at = pair.indexOf('=')
    return [pair.slice(0, at), pair.slice(at + 1)]
  }))

export const routeGoogle = async (context: BrowserContext, google: GoogleService) => {
  const answer = async (route: Route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.resourceType() === 'document' && url.pathname === '/' && url.search === '?drive-blank' && (url.origin === DRIVE || url.origin === USERCONTENT)) {
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body: BLANK })
    }
    const { cookie, ...headers } = await request.allHeaders()
    const body = request.postDataBuffer()
    const response = await google.handle({
      method: request.method(),
      url: url.href,
      headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])),
      body: body ? new Uint8Array(body) : null,
      origin: headers.origin ?? null,
      cookies: cookiesOf(cookie),
    })
    // Playwright loses a window whose first navigation it answers with a redirect, so a page moves on by itself instead.
    if (request.isNavigationRequest() && response.status >= 300 && response.status < 400 && response.headers.location) {
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(response.cookies.length > 0 ? { 'set-cookie': response.cookies.join('\n') } : {}) },
        body: `<!doctype html><script>location.replace(${JSON.stringify(response.headers.location)})</script>`,
      })
    }
    const html = (response.headers['content-type'] ?? '').startsWith('text/html') && typeof response.body === 'string'
    const content = html ? (response.body as string).replace('<head>', `<head>${EVAL_CHANNEL}`) : response.body
    await route.fulfill({
      status: response.status,
      headers: { ...response.headers, ...(response.cookies.length > 0 ? { 'set-cookie': response.cookies.join('\n') } : {}) },
      body: content === null ? '' : typeof content === 'string' ? content : Buffer.from(content),
    })
  }
  for (const origin of [DRIVE, CLIENTS6, USERCONTENT, ACCOUNTS, FILES]) await context.route(`${origin}/**`, answer)
}
