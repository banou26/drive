import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const signed = process.argv.includes('--signed')
const failures = []
const check = (ok, line) => {
  if (!ok) failures.push(line)
}
const read = path => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '')
const size = path => (existsSync(join(root, path)) ? statSync(join(root, path)).size : 0)

const pkg = JSON.parse(read('package.json'))
check(typeof pkg.fkn?.background === 'string' && typeof pkg.fkn?.cover === 'string', 'package.json fkn has no background or cover')
const art = [pkg.fkn?.background, pkg.fkn?.cover, ...(pkg.fkn?.screenshots ?? [])].filter(path => typeof path === 'string')
const EXPECTED = [
  'LICENSE',
  'README.md',
  'dist/attach.js',
  'dist/index.d.ts',
  'dist/index.js',
  ...(signed ? ['fkn.json'] : []),
  'package.json',
  'public/drive.svg',
  'public/drive.webmanifest',
  'public/icons/drive-192.png',
  'public/icons/drive-512.png',
  ...art,
]
check(!('private' in pkg), 'package.json is private')
check(pkg.name === '@banou/drive', `package.json name is ${pkg.name}`)
check(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[\w.-]+)?$/.test(pkg.version ?? ''), `package.json version ${pkg.version} is not an exact semver`)
check(pkg.main === 'dist/index.js', `package.json main is ${pkg.main}`)

// The publish job has no dependencies installed, and there the files are the ones checked here before.
const parse = signed ? null : (await import('vite-plus')).parseSync
for (const path of [pkg.main, ...(pkg.fkn?.widgets ?? []).map(widget => widget.entry)]) {
  const code = read(path)
  check(code.trim() !== '', `${path} is missing or empty: run npm run build:package`)
  check(!code.includes('process.env'), `${path} reads process.env, which no page has`)
  if (!parse) continue
  const { staticImports, dynamicImports, staticExports, importMetas } = parse(path, code).module
  check(staticImports.length === 0, `${path} contains a static import`)
  check(dynamicImports.length === 0, `${path} contains a dynamic import()`)
  check(staticExports.length === 0, `${path} contains an export`)
  check(importMetas.length === 0, `${path} contains import.meta`)
}

const report = (json => (Array.isArray(json) ? json[0] : Object.values(json ?? {})[0]))(
  JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: root, encoding: 'utf8' })),
)
if (!Array.isArray(report?.files)) throw new Error('npm pack --dry-run --json gave no file list')
const packed = report.files.map(file => file.path).sort()
for (const path of EXPECTED) check(packed.includes(path), `npm pack leaves out ${path}`)
for (const path of packed) check(EXPECTED.includes(path), `npm pack also publishes ${path}`)
check(packed.length <= 100, `npm pack publishes ${packed.length} files, more than 100`)

const depth = path => path.split('/').length
const manifestPath = packed
  .filter(path => /(^|\/)manifest\.json$|\.webmanifest$/.test(path))
  .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))[0]
check(manifestPath === 'public/drive.webmanifest', `the shallowest packed manifest is ${manifestPath}, not public/drive.webmanifest`)
check(size('public/drive.webmanifest') <= 64 * 1024, 'public/drive.webmanifest is over 64 KiB')
const icons = JSON.parse(read('public/drive.webmanifest') || '{}').icons ?? []
check(icons.some(icon => icon.type === 'image/png'), 'public/drive.webmanifest has no PNG icon')
for (const icon of icons) {
  const path = posix.join('public', icon.src ?? '')
  check(!/^(\/|[a-z][\w+.-]*:)/i.test(icon.src ?? '') && packed.includes(path), `public/drive.webmanifest icon ${icon.src} is not a packed file`)
  check(size(path) <= 256 * 1024, `${path} is over 256 KiB`)
}

for (const path of art) {
  check(packed.includes(path), `fkn store image ${path} is not packed`)
  check(size(path) <= 1024 * 1024, `fkn store image ${path} is over 1 MiB`)
}

const repository = (pkg.repository?.url ?? pkg.repository ?? '').replace(/^git\+/, '').replace(/\.git$/, '')
check(repository === 'https://github.com/banou26/drive', `package.json repository is ${repository || 'unset'}`)
const specifiers = Object.entries({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })
for (const [name, range] of specifiers) check(!/^(file|link|portal):/.test(range), `dependency ${name}@${range} is local`)
for (const path of ['README.md', 'package.json', 'public/drive.webmanifest']) check(!/[\u2013\u2014]/.test(read(path)), `${path} contains an em or en dash`)

if (failures.length) {
  for (const line of failures) console.error(line)
  process.exit(1)
}
console.log(`${pkg.name}@${pkg.version}: ${packed.length} files ok`)
