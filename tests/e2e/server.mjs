import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'

import { createSiteService } from './site-service.ts'

const root = resolve(process.argv[2] ?? 'build-test')
const port = Number(process.argv[3] ?? 4581)

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}

const rules = readFileSync(join(root, '_headers'), 'utf8')
  .split(/\n\s*\n/)
  .map(block => block.split('\n').filter(line => line.trim() !== ''))
  .filter(lines => lines.length > 0)
  .map(([pattern = '', ...lines]) => ({
    match: new RegExp(`^${pattern.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`),
    headers: lines.map(line => {
      if (line.trim().startsWith('! ')) return [line.trim(), '']
      const at = line.indexOf(':')
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()]
    }),
  }))

const fileFor = pathname => {
  const path = normalize(join(root, decodeURIComponent(pathname)))
  if (!path.startsWith(root)) return null
  return existsSync(path) && statSync(path).isFile() ? path : null
}

// One for each browser context, which the fixture names in a cookie, so that journeys can run side by side.
const sites = new Map()
const siteOf = req => {
  const name = /(?:^|;\s*)site=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]
  if (!sites.has(name)) sites.set(name, createSiteService())
  return sites.get(name)
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (await siteOf(req)(req, res, url)) return
  const pathname = url.pathname
  const file = fileFor(pathname) ?? fileFor(`${pathname}.html`) ?? join(root, 'index.html')
  for (const rule of rules) {
    if (!rule.match.test(pathname)) continue
    for (const [name, value] of rule.headers) {
      if (name.startsWith('! ')) res.removeHeader(name.slice(2))
      else res.appendHeader(name, value)
    }
  }
  res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream')
  res.end(readFileSync(file))
}).listen(port, '127.0.0.1')
