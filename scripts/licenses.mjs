// One text with the licences of everything that a build takes from packages.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const PACKAGE = /^\0?(.*node_modules\/(?:@[^/]+\/)?[^/?]+)/
const LINE = `\n\n${'-'.repeat(80)}\n\n`

/** What others made of a package, which its own licence does not tell. */
const HOLDS = {
  '@banou/media-player': 'Its font noto-sans-jp.otf is Noto Sans JP, OFL-1.1.',
  jassub: 'Its font default.woff2 is Liberation Sans, © 2010 Google Corporation, © 2012 Red Hat, Inc., OFL-1.1.',
  'libav-wasm': 'It is built from FFmpeg, https://ffmpeg.org, LGPL-2.1-or-later.',
}

/** A licence that lies deeper in its package. */
const DEEPER = {
  '@banou/hitch': ['app/viewers/LICENSES.txt'],
  '@banou/media-player': ['src/lib/assets/noto-sans-jp.LICENSE.txt'],
}

const textIn = (...path) => readFileSync(join(...path), 'utf8').trim()

const entryOf = root => {
  const { name, version, license, repository } = JSON.parse(textIn(root, 'package.json'))
  const url = (repository?.url ?? repository)?.replace(/^git\+|\.git$/g, '')
  const files = [...readdirSync(root).filter(file => /^(?:licen[cs]e|copying)\b/i.test(file)), ...DEEPER[name] ?? []]
  const head = [`${name} ${version}${license ? `, ${license}` : ''}`, url, HOLDS[name]].filter(Boolean).join('\n')
  return [head, ...files.map(file => textIn(root, file))].join('\n\n')
}

/** From the paths of what was bundled or copied. After the packages come the licences that some of them only name. */
export const licensesOf = paths => {
  const roots = new Set(paths.flatMap(path => PACKAGE.exec(path)?.[1] ?? []))
  const named = join(import.meta.dirname, 'licenses')
  const texts = readdirSync(named).sort().map(file => textIn(named, file))
  return `${[...new Set([...roots].map(entryOf))].sort().concat(texts).join(LINE)}\n`
}
