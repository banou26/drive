// `packages.mount` in the test build: what FKN does once it lets a widget start. A journey says where the widget's page
// is, in `__driveWidget`. Without one every widget is refused, and Drive plays its videos itself.
import type { Platform } from '../../src/platform/port'

import { expose } from 'osra'

import { platformError } from '../../src/platform/port'

export const mountWidget: Platform['packages']['mount'] = async (uri, { iframe, protocol, payload, signal }) => {
  const page = (globalThis as { __driveWidget?: string }).__driveWidget
  if (!page) throw platformError('denied', `packages.mount: ${uri} was refused`)
  const lifetime = new AbortController()
  const { promise: closed, resolve: end } = Promise.withResolvers<void>()
  signal.addEventListener('abort', () => {
    lifetime.abort()
    end()
  }, { once: true })
  await new Promise<void>((resolve, reject) => {
    window.addEventListener('message', ({ source, data }: MessageEvent<{ type?: string } | null>) => {
      if (source === iframe.contentWindow && data?.type === 'fkn-packages-ready') resolve()
    }, { signal: lifetime.signal })
    lifetime.signal.addEventListener('abort', () => reject(platformError('unavailable', 'packages.mount: aborted')), { once: true })
    iframe.src = page
  })
  const { port1: port, port2 } = new MessageChannel()
  const message = { type: 'fkn-packages-port', from: location.origin, protocol, uri, name: uri.replace(/^npm:/, ''), version: '' }
  iframe.contentWindow?.postMessage(message, new URL(page).origin, [port2])
  const remote: unknown = await expose(payload as never, { transport: port, key: 'fkn-packages-connection', unregisterSignal: lifetime.signal })
  return { remote, port, closed }
}
