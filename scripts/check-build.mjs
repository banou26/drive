import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { brokerFrameScript } from '@fkn/lib/broker-frame'

const dir = process.argv[2] ?? 'build'
const fake = process.argv.includes('--fake')
const failures = []
const check = (ok, line) => {
  if (!ok) failures.push(`${dir}: ${line}`)
}

const files = existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()) : []
const text = files
  .filter(entry => /\.(?:js|html)$/.test(entry.name))
  .map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
  .join('\n')
const read = name => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '')
const html = read('index.html')
const background = read('background.html')
const headers = read('_headers')
const worker = read('sw.js')
const policy = /Content-Security-Policy: (.*)/.exec(headers)?.[1] ?? ''
const directives = policy.split(';').map(directive => directive.trim())
const hash = `'sha256-${createHash('sha256').update(brokerFrameScript).digest('base64')}'`

check(html !== '', 'index.html is missing')
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const manifest = JSON.parse(read('package.json') || '{}')
check(manifest.name === pkg.name && manifest.version === pkg.version && manifest.main === pkg.main
  && manifest.keywords?.includes('fkn-type:app') && manifest.fkn?.backgroundRun?.page === '/background'
  && manifest.fkn.backgroundRun.everyHours === undefined, 'the site does not declare a continuous background run')
check(JSON.stringify(manifest.fkn?.allow) === JSON.stringify(pkg.fkn?.allow), 'the site manifest does not mirror fkn.allow')
const launcher = read(pkg.main)
check(launcher.includes('https://drive.fkn.app/') && launcher.includes('https://photos.fkn.app/'), 'the site manifest does not lead to the launcher')
check(!launcher.includes('drive-files@1'), 'the website launcher includes the npm file service')
check(/<script type="module"[^>]*src="\/assets\/background-[\w-]+\.js"/.test(background), 'the background page is missing its script')
check(directives.includes("frame-ancestors 'none'") && headers.startsWith('/*\n  X-Frame-Options: DENY\n'), 'the app can be framed')
const hiddenPolicy = policy.replace("frame-ancestors 'none'", 'frame-ancestors chrome-extension://ffeddppgmgpnjagcklkfefpdnaoefckf')
check(headers.includes(`\n/background\n  ! X-Frame-Options\n  ! Content-Security-Policy\n  Content-Security-Policy: ${hiddenPolicy}\n`),
  'only the FKN extension should be able to frame the background page')
const VIEWERS_POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' blob:; font-src 'self' blob: data:; img-src 'self' blob: data:; media-src blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
check(headers.includes(`\n/viewers/*\n  ! X-Frame-Options\n  X-Frame-Options: SAMEORIGIN\n  ! Content-Security-Policy\n  Content-Security-Policy: ${VIEWERS_POLICY}\n`),
  'only this origin should be able to frame /viewers/* under the viewer policy')
check(background.includes(brokerFrameScript) === !fake, 'the background page has the wrong broker')
// Strings only the site mocks and the e2e routes' eval channel carry; neither belongs in a build.
for (const marker of ['rootFolder0', 'perm-0123', 'can\'t scan this file', 'od-drive-0123', 'odtok-']) check(!text.includes(marker), `the site mock (${marker}) is in the build`)
check(text.includes('drive.usercontent.google.com'), 'the Google Drive provider is missing')
check(text.includes('onedrive.live.com'), 'the OneDrive provider is missing')
if (fake) {
  check(text.includes('__driveFake'), 'the fake marker __driveFake is missing')
  check(text.includes('__driveApp'), 'the test hook __driveApp is missing')
  check(!html.includes(brokerFrameScript), 'the broker frame script is inlined')
  check(!headers.includes('sha256-'), 'the policy allows an inline script hash')
  check(text.includes('Memory Files'), 'the memory provider is missing')
  check(text.includes('/__site/'), 'the fake service path /__site/ is missing')
  check(text.includes('drive-fake-eval'), 'the eval channel of the routed Google frames is missing')
} else {
  check(!text.includes('__driveFake'), 'the fake marker __driveFake is present')
  check(!text.includes('__driveApp'), 'the test hook __driveApp is present')
  check(!text.includes('Memory Files'), 'the memory provider is present')
  check(!text.includes('/__site/'), 'the fake service path /__site/ is present')
  check(!text.includes('drive-fake-eval'), 'the eval channel of the routed Google frames is present')
  check(!text.includes('The message cannot take these'), 'the picker of the package is present')
  check(html.includes(brokerFrameScript), 'the broker frame script is not inlined')
  check(/<link rel="modulepreload"[^>]+href="\/assets\/fkn-/.test(html), 'the FKN platform is not preloaded')
  check(headers.includes(hash), 'the policy does not allow the broker frame script hash')
}
check(headers.includes('Content-Security-Policy: default-src \'self\''), '_headers has no policy')
// Pages answers a missing /assets/ file with the HTML fallback under the same rule, and the edge keeps it.
check(!/max-age=[1-9]|immutable/.test(headers), '_headers caches something for longer than Pages does')
const CONNECT = 'connect-src \'self\' https: http://127.0.0.1:* http://localhost:*'
check(directives.includes(CONNECT), `the policy does not have ${CONNECT}`)
check(!directives.some(directive => directive !== CONNECT && directive.includes(' http:')), 'the policy allows an http: source elsewhere')
const FRAMES = fake
  ? 'frame-src \'self\' https://fkn.app https://*.sdbx.app https://drive.google.com https://accounts.google.com https://drive.usercontent.google.com https://onedrive.live.com https://login.live.com'
  : 'frame-src \'self\' https://fkn.app https://*.sdbx.app'
check(directives.filter(directive => directive.startsWith('frame-src ')).join() === FRAMES, `the policy does not have exactly ${FRAMES}`)
const FORM_ACTION = 'form-action https://fkn.app/attach-window'
check(directives.filter(directive => directive.startsWith('form-action ')).join() === FORM_ACTION, `the policy does not have exactly ${FORM_ACTION}`)
check(worker.includes('/__dl/') && worker.includes('/__media/'), 'sw.js does not carry the worker protocol')
check(!/\bimport\s*[\s("'{*]|\bimportScripts\b/.test(worker), 'sw.js imports another file')
for (const name of ['drive.webmanifest', 'photos.webmanifest', 'drive.svg', 'photos.svg', 'icons/drive-192.png', 'icons/drive-512.png', 'icons/photos-192.png', 'icons/photos-512.png']) check(existsSync(join(dir, name)), `${name} is missing`)
check(!/rel="(?:manifest|icon)"/.test(html), 'index.html names a manifest or an icon, which follow the site')
for (const name of ['libav-worker.js', 'libav.wasm', 'libav-jspi.wasm']) check(existsSync(join(dir, 'player', name)), `player/${name} is missing`)
for (const name of ['frame.html', 'index.js', 'pdf.js', 'office.js', 'sheets.js']) check(existsSync(join(dir, 'viewers', name)), `viewers/${name} is missing`)
const entry = /<script type="module"[^>]*src="\/(assets\/index-[\w-]+\.js)"/.exec(html)?.[1]
check(entry !== undefined && !read(entry).includes('makeRemuxer'), 'the entry chunk carries the video thumbnailer')
check(!text.includes('onAmbientModeChange'), 'the build carries the bundled MediaPlayer component')
const bundledPlayerAssets = files.filter(entry => /jassub|noto-sans-jp/i.test(entry.name)).map(entry => entry.name)
check(bundledPlayerAssets.length === 0, `the build carries removed player assets: ${bundledPlayerAssets.join(', ')}`)
check(!/jassub|noto-sans-jp/i.test(text), 'the build references jassub or noto-sans-jp')
check(entry !== undefined && !read(entry).includes('The viewer must be served by this app.'), 'the entry chunk carries the document viewer')
check(entry !== undefined && !read(entry).includes('hitch-text'), 'the entry chunk carries the markdown viewer')

// A string of libheif-js's own glue, kept by any bundling of it.
const HEIF = 'Could not create HEIF context'
const mediaWorker = files.find(file => /^media-worker-[\w-]+\.js$/.test(file.name))
const carriers = files
  .filter(file => /\.(?:js|html)$/.test(file.name) && readFileSync(join(file.parentPath, file.name), 'utf8').includes(HEIF))
  .map(file => join(file.parentPath, file.name).slice(dir.length + 1))
check(read('heif/libheif.js').includes(HEIF), 'heif/libheif.js is missing')
check(entry !== undefined && !read(entry).includes(HEIF), 'the entry chunk carries the HEIF decoder')
check(mediaWorker !== undefined && !read(join('assets', mediaWorker.name)).includes(HEIF), 'the media worker chunk carries the HEIF decoder')
check(carriers.join() === 'heif/libheif.js', `the HEIF decoder is in ${carriers.join(', ')}`)
check(!/\bhttps?:\/\/[^\s'"`)]*heif/i.test(text), 'a built file loads the HEIF decoder from another host')
check(read('licenses/libheif.txt').includes('GNU LESSER GENERAL PUBLIC LICENSE'), 'licenses/libheif.txt is missing')

// One package from the app, one from a worker and one that is copied, then the fonts, whose names end in a hash.
const licenses = read('licenses/all.txt')
for (const name of ['preact', 'libav-wasm', 'libheif-js', '@banou/hitch']) check((`\n${licenses}`).includes(`\n${name} `), `licenses/all.txt does not name ${name}`)
if (!fake) check((`\n${licenses}`).includes('\n@fkn/lib '), 'licenses/all.txt does not name @fkn/lib')
check(licenses.includes('@embedpdf/viewer'), 'licenses/all.txt does not include viewers/LICENSES.txt')
for (const { name } of files) {
  const font = /^(.+)-[\w-]{8}(\.(?:woff2?|otf|ttf))$/.exec(name)
  if (font) check(licenses.includes(`${font[1]}${font[2]}`), `licenses/all.txt does not name the font ${name}`)
}
check(!/^\S+ \d\S*, A?GPL/m.test(licenses), 'a package under the GPL is shipped')

// A Node builtin the bundler could not supply is replaced by an empty stub, and what imports it breaks when it runs.
for (const entry of files.filter(each => each.name.endsWith('.js'))) {
  const path = join(entry.parentPath, entry.name)
  const code = readFileSync(path, 'utf8')
  check(
    !code.includes('__vite-browser-external') && !code.includes('has been externalized for browser compatibility'),
    `${path} holds a stub in place of a Node builtin`,
  )
}

for (const failure of failures) console.error(failure)
process.exit(failures.length > 0 ? 1 : 0)
