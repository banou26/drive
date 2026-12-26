// A page to try a real service in an attached frame by hand. It logs only facts that are safe to paste
// back: outcomes, host names, statuses, sizes and speeds. It never logs a cookie value, a token or a query string.
import type { AttachedPage, FrameJar } from '../../src/platform/port'

import { createFknPlatform } from '../../src/platform/fkn'

const { frames } = createFknPlatform()
const field = (id: string) => document.getElementById(id) as HTMLInputElement
const output = document.getElementById('log') as HTMLPreElement
const holder = document.getElementById('frames') as HTMLDivElement
const started = performance.now()
let page: AttachedPage | null = null
let port: MessagePort | null = null

const log = (line: string) => {
  output.textContent += `[${((performance.now() - started) / 1000).toFixed(1)}s] ${line}\n`
}

const told = (error: unknown) => {
  const { name, message, code } = error as { name?: string, message?: string, code?: string }
  return `${name ?? 'Error'}${code ? ` (${code})` : ''}: ${message ?? String(error)}`
}

const step = (id: string, label: string, run: () => Promise<string>) => {
  document.getElementById(id)?.addEventListener('click', () => {
    const at = performance.now()
    run().then(
      answer => log(`${label}: ${answer} (${Math.round(performance.now() - at)} ms)`),
      (error: unknown) => log(`${label}: FAILED ${told(error)} (${Math.round(performance.now() - at)} ms)`),
    )
  })
}

const jar = () => field('jar').value as FrameJar
const domains = () => field('domains').value.split(',').map(each => each.trim()).filter(Boolean)
const held = () => {
  if (!page) throw new Error('Attach first (step 2).')
  return page
}

const ECHO = `(() => {
  addEventListener('message', event => {
    if (event.data?.type !== 'spike-hello' || !event.ports[0]) return
    const port = event.ports[0]
    port.onmessage = message => {
      const data = message.data
      if (data.type === 'echo') port.postMessage({ type: 'echo', bytes: data.bytes.byteLength, visibility: document.visibilityState })
      if (data.type === 'send') {
        const chunk = new Uint8Array(data.size)
        port.postMessage({ type: 'chunk', bytes: chunk }, [chunk.buffer])
      }
    }
    port.postMessage({ type: 'ready' })
  })
  return 'installed'
})()`

const once = (target: MessagePort, type: string, ms = 20_000) =>
  new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No "${type}" answer on the port within ${ms} ms.`)), ms)
    const hear = (event: MessageEvent) => {
      if (event.data?.type !== type) return
      clearTimeout(timer)
      target.removeEventListener('message', hear)
      resolve(event.data as Record<string, unknown>)
    }
    target.addEventListener('message', hear)
  })

const REASON = 'Try storing Drive files in this service'

step('extension', '0 extension on this page', async () => String(frames.extension()))

document.getElementById('window')?.addEventListener('click', () => {
  const at = performance.now()
  const url = field('signin').value
  const google = URL.canParse(url) && new URL(url).host === 'accounts.google.com'
  log(`1 sign-in window: opening on jar ${jar()}${google ? ' through the Google adapter' : ''}. Sign in there.`)
  void frames.signIn({ id: 'spike', url, domains: domains(), jar: jar(), signedIn: field('signedin').value, reason: REASON, ...(google ? { with: 'google' as const } : {}) })
    .then(outcome => log(`1 sign-in window: ${outcome} (${Math.round(performance.now() - at)} ms)`))
})

step('attach', '2 attach', async () => {
  page?.close()
  port = null
  holder.className = field('size').value === 'small' ? 'small' : ''
  const iframe = document.createElement('iframe')
  holder.replaceChildren(iframe)
  page = await frames.attach({ iframe, domains: domains(), jar: jar() })
  page.onDocument(() => {
    port = null
    log('   a new document arrived in the frame')
  })
  const allowed = await page.allow(REASON)
  return `backend ${page.backend}, jar ${jar()}, frame ${field('size').value}, allowed ${allowed}`
})

step('goto', '3 goto', async () => {
  await held().goto(field('app').value, 60_000)
  return 'loaded'
})

step('where', '4 where', async () => {
  const facts = await held().evaluate<{ origin: string, path: string, title: string, visibility: string, cookieNames: string[], readyState: string }>(`(() => ({
    origin: location.origin,
    path: location.pathname,
    title: document.title.slice(0, 60),
    visibility: document.visibilityState,
    readyState: document.readyState,
    cookieNames: document.cookie.split(';').map(each => each.split('=')[0].trim()).filter(Boolean).sort(),
  }))()`)
  return JSON.stringify(facts)
})

step('port', '5 port', async () => {
  const origin = new URL(field('app').value).origin
  const installed = await held().evaluate<string>(ECHO)
  const channel = new MessageChannel()
  channel.port1.start()
  const ready = once(channel.port1, 'ready')
  await held().post({ type: 'spike-hello' }, origin, [channel.port2])
  await ready
  port = channel.port1
  const answer = once(port, 'echo')
  const bytes = new Uint8Array(1_048_576)
  port.postMessage({ type: 'echo', bytes }, [bytes.buffer])
  return `agent ${installed}, port ready, 1 MiB echoed: ${JSON.stringify(await answer)}`
})

step('speed', '6 speed', async () => {
  if (!port) throw new Error('Run step 5 first.')
  const rounds = 8
  const size = 8 * 1_048_576
  let at = performance.now()
  for (let round = 0; round < rounds; round++) {
    const answer = once(port, 'echo', 120_000)
    const bytes = new Uint8Array(size)
    port.postMessage({ type: 'echo', bytes }, [bytes.buffer])
    await answer
  }
  const up = rounds * 8 / ((performance.now() - at) / 1000)
  at = performance.now()
  for (let round = 0; round < rounds; round++) {
    const answer = once(port, 'chunk', 120_000)
    port.postMessage({ type: 'send', size })
    await answer
  }
  const down = rounds * 8 / ((performance.now() - at) / 1000)
  return `to the page ${up.toFixed(1)} MiB/s, from the page ${down.toFixed(1)} MiB/s`
})

const WATCH = `new Promise(resolve => {
  const counts = new Map()
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (entry.initiatorType !== 'fetch' && entry.initiatorType !== 'xmlhttprequest') continue
      const url = new URL(entry.name)
      const key = url.host + '/' + url.pathname.split('/').slice(1, 4).join('/')
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  })
  observer.observe({ type: 'resource', buffered: false })
  setTimeout(() => {
    observer.disconnect()
    resolve([...counts])
  }, 25000)
})`

// One evaluate has 30 s to settle, so the watch is two of 25 s.
step('watch', '7 requests the page made in 50 s (count, host, path start)', async () => {
  log('   watching for 50 s: upload a file and download one in the frame now')
  const counts = new Map<string, number>()
  for (let round = 0; round < 2; round++) {
    for (const [key, count] of await held().evaluate<[string, number][]>(WATCH)) counts.set(key, (counts.get(key) ?? 0) + count)
  }
  const lines = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 40)
  return `\n${lines.map(([key, count]) => `   ${count} x ${key}`).join('\n')}`
})

step('read', '8 ranged read from inside the page', async () => {
  const url = field('range').value.trim()
  if (!url) throw new Error('Paste an address first.')
  const facts = await held().evaluate<Record<string, unknown>>(`(async address => {
    const started = performance.now()
    try {
      const response = await fetch(address, { headers: { range: 'bytes=1048576-2097151' }, credentials: 'include' })
      const body = await response.arrayBuffer()
      return {
        status: response.status,
        type: response.type,
        redirected: response.redirected,
        host: new URL(response.url).host,
        contentRange: response.headers.get('content-range'),
        acceptRanges: response.headers.get('accept-ranges'),
        bytes: body.byteLength,
        ms: Math.round(performance.now() - started),
      }
    } catch (error) {
      return { failed: String(error), ms: Math.round(performance.now() - started) }
    }
  })(${JSON.stringify(url)})`)
  return JSON.stringify(facts)
})

step('close', 'close', async () => {
  page?.close()
  page = null
  port = null
  return 'closed'
})

document.getElementById('copy')?.addEventListener('click', () => {
  void navigator.clipboard.writeText(output.textContent ?? '')
})

log(`page ${location.origin}, extension ${frames.extension()}`)
