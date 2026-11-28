// OneDrive's hosts for the e2e journeys: Playwright routes on the browser context answer every request to them from
// the OneDrive mock, so the browser applies its own CORS, cookies and localStorage. The blank frame presented directly
// inside the app gets the eval channel; a hidden child frame mounted inside that blank frame gets the mock SPA page so
// it repopulates localStorage just as real OneDrive does.
import type { BrowserContext, Request, Route } from '@playwright/test'
import type { OnedriveService } from '../fake/onedrive-service'

import { EVAL_CHANNEL } from '../fake/eval-channel'
import { LOGIN_LIVE, ONEDRIVE_ORIGIN } from '../fake/onedrive-service'

const BLANK = `<!doctype html><html><head><meta charset="utf-8">${EVAL_CHANNEL}</head><body></body></html>`

const cookiesOf = (header = '') =>
  Object.fromEntries(header.split(/;\s*/).filter(Boolean).map(pair => {
    const at = pair.indexOf('=')
    return [pair.slice(0, at), pair.slice(at + 1)]
  }))

const parentUrlOf = (request: Request) => {
  try {
    return request.frame().parentFrame()?.url() ?? ''
  } catch {
    return ''
  }
}

export const routeOnedrive = async (context: BrowserContext, onedrive: OnedriveService) => {
  const answer = async (route: Route) => {
    const request = route.request()
    const url = new URL(request.url())
    const isRootDoc = request.resourceType() === 'document'
      && url.origin === ONEDRIVE_ORIGIN
      && url.pathname === '/'
      && url.search === ''
    const parentUrl = isRootDoc ? parentUrlOf(request) : ''
    const isOuterBlank = isRootDoc && parentUrl !== '' && !parentUrl.startsWith(ONEDRIVE_ORIGIN)
    if (isOuterBlank) {
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body: BLANK })
    }
    const { cookie, ...headers } = await request.allHeaders()
    const body = request.postDataBuffer()
    const response = await onedrive.handle({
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
  for (const origin of [ONEDRIVE_ORIGIN, LOGIN_LIVE]) await context.route(`${origin}/**`, answer)
}
