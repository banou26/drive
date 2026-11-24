import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const BUILD_DIR = process.env.DRIVE_BUILD_DIR || 'build'
const SOURCE = 'src/sw.js'
const OUT = join(BUILD_DIR, 'sw.js')
const MODE_FILE = 'src/sw.mode'

export const HASHED = /^\/assets\/[A-Za-z0-9_.$-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/

const walk = (dir) => {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex')

export const stamp = (source, { mode, build, manifest }) => {
  const marks = [
    [/^const MODE = .*\/\/ @stamp:mode$/m, `const MODE = ${JSON.stringify(mode)}    // @stamp:mode`],
    [/^const BUILD = .*\/\/ @stamp:build$/m, `const BUILD = ${JSON.stringify(build)}   // @stamp:build`],
    [/^const MANIFEST = .*\/\/ @stamp:manifest$/m, `const MANIFEST = ${JSON.stringify(manifest)} // @stamp:manifest`],
  ]
  let out = source
  for (const [re, replacement] of marks) {
    const before = out
    out = out.replace(re, replacement)
    if (out === before) throw new Error(`marker not found: ${re}`)
  }
  return out
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('build-sw.mjs')

if (isMain) {
  const mode = readFileSync(MODE_FILE, 'utf8').trim()
  if (mode !== 'cache' && mode !== 'purge') {
    console.error(`[build-sw] src/sw.mode must be "cache" or "purge", found ${JSON.stringify(mode)}`)
    process.exit(1)
  }

  const files = walk(BUILD_DIR)
    .map((f) => relative(BUILD_DIR, f).split('\\').join('/'))
    .filter((f) => f !== 'sw.js' && f !== '_headers')
    .sort()

  const hashes = new Map(files.map((f) => [f, sha(readFileSync(join(BUILD_DIR, f)))]))
  const build = sha(files.map((f) => `${f}:${hashes.get(f)}`).join('\n')).slice(0, 16)
  const manifest = files
    .filter((f) => HASHED.test('/' + f))
    .map((f) => ['/' + f, hashes.get(f).slice(0, 16)])

  if (manifest.length < 1) {
    console.error('[build-sw] expected at least 1 hashed asset in manifest')
    process.exit(1)
  }

  const indexHtml = readFileSync(join(BUILD_DIR, 'index.html'), 'utf8')
  const entry = indexHtml.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
  if (!entry || !manifest.some(([path]) => path === entry)) {
    console.error(`[build-sw] entry ${entry ?? 'missing'} not in manifest`)
    process.exit(1)
  }

  const source = readFileSync(SOURCE, 'utf8')
  const stamped = stamp(source, { mode, build, manifest })
  writeFileSync(OUT, stamped)
  console.log(`[build-sw] build=${build} mode=${mode} manifest=${manifest.length}`)
}
