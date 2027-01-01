// `packages` in the test build: what FKN does to prepare and start a hosted widget. A journey says where the widget's
// page is, in `__driveWidget`. Without one every widget is refused, and Drive falls back to native video playback.
import type { Platform, PlatformErrorCode } from '../../src/platform/port'

import { expose } from 'osra'

import { platformError } from '../../src/platform/port'

type WidgetGlobals = {
  __driveWidget?: string
  __drivePreparedWidgets?: Array<{ uri: string, widget: string, protocol: string }>
  __drivePrepareWidgetError?: PlatformErrorCode
}

export const prepareWidget: Platform['packages']['prepareWidget'] = async (uri, { widget, protocol }) => {
  const globals = globalThis as WidgetGlobals
  globals.__drivePreparedWidgets ??= []
  globals.__drivePreparedWidgets.push({ uri, widget, protocol })
  if (globals.__drivePrepareWidgetError) {
    throw platformError(globals.__drivePrepareWidgetError, `packages.prepareWidget: ${globals.__drivePrepareWidgetError}`)
  }
  if (!globals.__driveWidget) throw platformError('denied', `packages.prepareWidget: ${uri} was refused`)
  return { version: '0.10.86' }
}

export const mountWidget: Platform['packages']['mount'] = async (uri, { iframe, protocol, payload, signal }) => {
  const page = (globalThis as WidgetGlobals).__driveWidget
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
