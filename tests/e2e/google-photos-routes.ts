// Google Photos' hosts for the e2e journeys, answered from its fake service by Playwright routes on the browser context,
// so the agent and the reader run in real cross-origin iframes. The two empty pages FKN would present are answered here.
// The sign-in host and the cookies are those of `google-routes.ts`.
import type { BrowserContext, Request, Route } from '@playwright/test'
import type { GooglePhotosService } from '../fake/google-photos-service'
import type { GoogleService } from '../fake/google-service'

import { EVAL_CHANNEL } from '../fake/eval-channel'
import { DOWNLOADS, PHOTOS, PICTURES } from '../fake/google-photos-service'
import { routeGoogle } from './google-routes'

const HTML = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
const BLANK = `<!doctype html><html><head><meta charset="utf-8">${EVAL_CHANNEL}</head><body></body></html>`

const cookiesOf = (header = '') =>
  Object.fromEntries(header.split(/;\s*/).filter(Boolean).map(pair => {
    const at = pair.indexOf('=')
    return [pair.slice(0, at), pair.slice(at + 1)]
  }))

/** Whether a page is loaded in an iframe. A window has no frame yet when it asks for its first page. */
const isFramed = (request: Request) => {
  if (request.resourceType() !== 'document') return false
  try {
    return request.frame().parentFrame() !== null
  } catch {
    return false
  }
}

/** `pictureOf` gives the small picture of the photo of a name, which the fake service only describes. */
export const routeGooglePhotos = async (context: BrowserContext, google: GoogleService, photos: GooglePhotosService, pictureOf: (name: string) => Buffer | undefined) => {
  await routeGoogle(context, google)
  const answer = async (route: Route) => {
    const request = route.request()
    if (isFramed(request)) return route.fulfill({ status: 200, headers: HTML, body: BLANK })
    const { cookie, ...headers } = await request.allHeaders()
    const body = request.postDataBuffer()
    const response = await photos.handle({
      method: request.method(),
      url: request.url(),
      headers,
      body: body ? new Uint8Array(body) : null,
      origin: headers.origin ?? null,
      cookies: cookiesOf(cookie),
    })
    const picture = request.url().startsWith(PICTURES) && response.status === 200
      ? pictureOf(new TextDecoder().decode(response.body as Uint8Array).replace(/ at \d+x\d+$/, ''))
      : undefined
    const html = typeof response.body === 'string' ? response.body.replace('<html>', `<html>${EVAL_CHANNEL}`) : null
    await route.fulfill({
      status: response.status,
      headers: response.headers,
      body: picture ?? html ?? (response.body === null ? '' : Buffer.from(response.body)),
    })
  }
  for (const origin of [PHOTOS, PICTURES, DOWNLOADS, 'https://www.google.com']) await context.route(`${origin}/**`, answer)
}
