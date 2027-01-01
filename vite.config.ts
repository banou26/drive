import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { posix, resolve } from 'node:path'

import type { Plugin, Rollup } from 'vite-plus'

import { brokerFrameScript } from '@fkn/lib/broker-frame'
import preact from '@preact/preset-vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { build, defineConfig, lazyPlugins } from 'vite-plus'

import { licensesOf } from './scripts/licenses.mjs'

type Reply = { setHeader: (name: string, value: string) => void, end: (body: string | Buffer) => void }

type Pattern = { group?: string[], regex?: string, message: string }

const restrictedImports = (patterns: Pattern[]): ['error', { patterns: Pattern[] }] => ['error', { patterns }]

const LIB_ONLY_IN_FKN: Pattern = {
  regex: '^(@fkn/lib|@banou/fkn-3p-auth|@banou/social)(/|$)',
  message: 'Only the platform adapters and package entry points import FKN or its integrations.',
}
const NO_TESTS: Pattern = { regex: '(^|/)tests/', message: 'Shipping code does not import from tests/.' }

// A Node builtin nothing supplies is replaced by an empty stub, and what imports it throws once it runs. The stub
// leaves no trace in the built files, so the build fails here instead. The three names @fkn/lib needs never get this
// far: the polyfill plugin's aliases answer them first.
const noStubbedBuiltins = (): Plugin => ({
  name: 'drive-no-stubbed-builtins',
  apply: 'build',
  enforce: 'pre',
  resolveId(id, importer) {
    if (!builtinModules.includes(id.replace(/^node:/, ''))) return
    // The stream shim asks for util only for a debug log it guards, so that one may stay empty.
    if (id === 'util' && importer?.includes('/readable-stream/')) return
    this.error(`The Node builtin "${id}" is imported by ${importer ?? 'the entry'} and nothing supplies it in the browser.`)
  },
})

const brokerFrame = (mock: boolean): Plugin => ({
  name: 'drive-broker-frame',
  transformIndexHtml: () => (mock ? [] : [{ tag: 'script', children: brokerFrameScript, injectTo: 'body-prepend' }]),
})

const buildWorker = async (outDir: string, write: boolean): Promise<string> => {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      write,
      outDir,
      emptyOutDir: false,
      copyPublicDir: false,
      target: 'esnext',
      lib: { entry: resolve('src/sw/sw.ts'), formats: ['iife'], name: 'driveWorker', fileName: () => 'sw.js' },
    },
  })
  const output = (Array.isArray(result) ? result[0] : result) as Rollup.RollupOutput
  return output.output[0].code
}

// The video player compiles libav and jassub wasm (`wasm-unsafe-eval`) and plays through a MediaSource url (`blob:`).
// Storage the person adds is reached from the browser, at any https host or on this machine.
// A site storage's frames are FKN's own pages, and FKN runs the person's player on an origin of its own under sdbx.app.
// Only the test build frames Google's and Microsoft's origins itself, through the e2e routes that stand in for them.
const csp = (scriptHash: string | null, mock: boolean, ancestors = "'none'") =>
  [
    'default-src \'self\'',
    `script-src 'self' 'wasm-unsafe-eval'${scriptHash ? ` 'sha256-${scriptHash}'` : ''}`,
    'style-src \'self\' \'unsafe-inline\'',
    'img-src \'self\' data:',
    'media-src \'self\' blob:',
    'connect-src \'self\' https: http://127.0.0.1:* http://localhost:*',
    `frame-src 'self' https://fkn.app https://*.sdbx.app${mock ? ' https://drive.google.com https://accounts.google.com https://drive.usercontent.google.com https://onedrive.live.com https://login.live.com' : ''}`,
    'worker-src \'self\'',
    'manifest-src \'self\'',
    'object-src \'none\'',
    'base-uri \'none\'',
    'form-action https://fkn.app/attach-window',
    `frame-ancestors ${ancestors}`,
  ].join('; ')

const VIEWERS_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' blob:; font-src 'self' blob: data:; img-src 'self' blob: data:; media-src blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"

const headers = (scriptHash: string | null, mock: boolean) => `/*
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Content-Security-Policy: ${csp(scriptHash, mock)}

/background
  ! X-Frame-Options
  ! Content-Security-Policy
  Content-Security-Policy: ${csp(scriptHash, mock, 'chrome-extension://ffeddppgmgpnjagcklkfefpdnaoefckf')}

/viewers/*
  ! X-Frame-Options
  X-Frame-Options: SAMEORIGIN
  ! Content-Security-Policy
  Content-Security-Policy: ${VIEWERS_CSP}

/sw.js
  Cache-Control: no-store
`

// libheif-js stays a separate file loaded at run time, its licence beside it, as LGPL-3.0 asks.
const VENDOR_ASSETS: Record<string, string> = {
  'player/libav-worker.js': 'libav-wasm/build/worker.js',
  'player/libav.wasm': 'libav-wasm/build/libav.wasm',
  'player/libav-jspi.wasm': 'libav-wasm/build/libav-jspi.wasm',
  'heif/libheif.js': 'libheif-js/libheif-wasm/libheif-bundle.mjs',
  'licenses/libheif.txt': 'libheif-js/libheif-wasm/LICENSE',
}

const VIEWERS_ROOT = resolve('node_modules/@banou/hitch/app/viewers')

const viewerAssets = (): Record<string, string> => {
  const mapped: Record<string, string> = {}
  for (const entry of readdirSync(VIEWERS_ROOT, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const rel = posix.join(entry.parentPath.slice(VIEWERS_ROOT.length).replace(/\\/g, '/').replace(/^\//, ''), entry.name)
    mapped[`viewers/${rel}`] = `@banou/hitch/app/viewers/${rel}`
  }
  return mapped
}

const TYPES: Record<string, string> = {
  wasm: 'application/wasm',
  js: 'text/javascript',
  txt: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  svg: 'image/svg+xml',
}

const vendorFile = (assets: Record<string, string>, name: string) => readFile(resolve('node_modules', assets[name] ?? ''))

/** The paths of all that the app and its workers are bundled from. A worker's bundle is made before the app's. */
const bundled = new Set<string>()

const bundledFrom = (): Plugin => ({
  name: 'drive-bundled-from',
  apply: 'build',
  generateBundle: (_, bundle) => {
    for (const output of Object.values(bundle)) {
      for (const path of output.type === 'chunk' ? output.moduleIds : output.originalFileNames) bundled.add(path)
    }
  },
})

/** Files copied as they are from packages: libav's worker and wasm under `/player/`, libheif under `/heif/`, Hitch viewers under `/viewers/`, and their licences. */
const vendorAssets = (): Plugin => ({
  name: 'drive-vendor-assets',
  configureServer: server => {
    server.middlewares.use((req, res, next) => {
      const assets = { ...VENDOR_ASSETS, ...viewerAssets() }
      const name = (req.url ?? '').split('?')[0]?.slice(1) ?? ''
      if (!Object.hasOwn(assets, name)) return next()
      vendorFile(assets, name).then(body => {
        const reply = res as unknown as Reply
        if (name.startsWith('viewers/')) {
          reply.setHeader('x-frame-options', 'SAMEORIGIN')
          reply.setHeader('content-security-policy', VIEWERS_CSP)
        }
        reply.setHeader('content-type', TYPES[name.split('.').pop() ?? ''] ?? 'application/octet-stream')
        reply.end(body)
      }, next)
    })
  },
  generateBundle: async function () {
    const assets = { ...VENDOR_ASSETS, ...viewerAssets() }
    for (const name of Object.keys(assets)) this.emitFile({ type: 'asset', fileName: name, source: await vendorFile(assets, name) })
    const copied = [
      ...Object.values(VENDOR_ASSETS).map(path => `node_modules/${path}`),
      'node_modules/@banou/hitch/app/viewers/frame.html',
    ]
    this.emitFile({ type: 'asset', fileName: 'licenses/all.txt', source: licensesOf([...bundled, ...copied]) })
  },
})

// The extension reads backgroundRun from this manifest. FKN also loads its main when someone opens the
// website as a package. Only the signed npm entry answers other apps' file requests.
const sitePackage = (): Plugin => ({
  name: 'drive-site-package',
  apply: 'build',
  async buildStart() {
    const { name, version, main, keywords, fkn } = JSON.parse(await readFile(resolve('package.json'), 'utf8'))
    const manifest = { name, version, main, keywords, fkn: { backgroundRun: fkn.backgroundRun } }
    this.emitFile({ type: 'asset', fileName: 'package.json', source: JSON.stringify(manifest) })
    this.emitFile({ type: 'chunk', fileName: main, id: resolve('src/package/launcher.ts') })
  },
})

const serviceWorker = (mock: boolean): Plugin => {
  let outDir = 'build'
  const preloadAssets = (html: string, bundle: Rollup.OutputBundle): string => {
    const platform = resolve('src/platform/fkn.ts')
    const entry = Object.values(bundle).find(chunk => chunk.type === 'chunk' && chunk.moduleIds.includes(platform))
    if (!entry) return html
    const queue = new Set([entry.fileName])
    const links: string[] = []
    for (const name of queue) {
      const chunk = bundle[name]
      if (chunk?.type !== 'chunk' || chunk.code.includes('Duplex')) continue
      if (!html.includes(`/${name}`)) links.push(name)
      for (const dependency of chunk.imports) queue.add(dependency)
    }
    if (links.length === 0) return html
    const tags = links.map(name => `    <link rel="modulepreload" crossorigin href="/${name}">`).join('\n')
    return html.replace('  </head>', `${tags}\n  </head>`)
  }
  return {
    name: 'drive-service-worker',
    configResolved: config => {
      outDir = resolve(config.root, config.build.outDir)
    },
    configureServer: server => {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] !== '/sw.js') return next()
        buildWorker(outDir, false).then(code => {
          const reply = res as unknown as Reply
          reply.setHeader('content-type', 'text/javascript')
          reply.setHeader('cache-control', 'no-store')
          reply.end(code)
        }, next)
      })
    },
    writeBundle: async (_, bundle) => {
      await buildWorker(outDir, true)
      let html = await readFile(resolve(outDir, 'index.html'), 'utf8')
      if (!mock) {
        const nextHtml = preloadAssets(html, bundle)
        if (nextHtml !== html) {
          html = nextHtml
          await writeFile(resolve(outDir, 'index.html'), html)
        }
      }
      const inline = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1]
      const scriptHash = inline === undefined ? null : createHash('sha256').update(inline).digest('base64')
      await writeFile(resolve(outDir, '_headers'), headers(scriptHash, mock))
    },
  }
}

export default defineConfig(() => {
  const mock = process.env.VITE_DRIVE_MOCK === '1'
  return {
    fmt: { semi: false, singleQuote: true },
    lint: {
      jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
      plugins: ['react', 'typescript', 'oxc'],
      rules: {
        'vite-plus/prefer-vite-plus-imports': 'error',
        'no-var': 'error',
        'prefer-const': 'error',
        'typescript/no-non-null-assertion': 'error',
        'typescript/no-explicit-any': 'error',
      } as const,
      options: { typeAware: true, typeCheck: true },
      overrides: [
        {
          files: ['src/**'],
          rules: { 'no-restricted-imports': restrictedImports([LIB_ONLY_IN_FKN, NO_TESTS]) },
        },
        {
          files: ['src/platform/fkn.ts', 'src/platform/fkn-files.ts', 'src/package/index.ts', 'src/package/attach.ts'],
          rules: { 'no-restricted-imports': restrictedImports([NO_TESTS]) },
        },
        {
          files: ['src/platform/index.ts'],
          rules: { 'no-restricted-imports': restrictedImports([LIB_ONLY_IN_FKN]) },
        },
        {
          files: ['src/domain/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              { group: ['*', '!./**'], message: 'src/domain imports only src/domain.' },
            ]),
          },
        },
        {
          files: ['src/library/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              {
                group: ['*', '!./**', '!../domain/**', '!../platform/port'],
                message: 'src/library imports only src/library, src/domain and src/platform/port.',
              },
            ]),
          },
        },
        {
          files: ['src/site.ts'],
          rules: { 'no-restricted-imports': restrictedImports([{ group: ['*'], message: 'src/site.ts imports nothing.' }]) },
        },
        {
          files: ['src/backends/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              {
                group: ['*', '!./**', '!../domain/**', '!../crypto/**', '!../platform/port'],
                message: 'src/backends imports only src/backends, src/domain, src/crypto and src/platform/port.',
              },
            ]),
          },
        },
        {
          files: ['src/backends/raw/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              {
                group: ['*', '!./**', '!../*', '!../../domain/**', '!../../crypto/**', '!../../platform/port', '!@banou/ponyfill/fetch'],
                message: 'src/backends/raw imports only src/backends, src/domain, src/crypto, src/platform/port and the fetch ponyfill.',
              },
            ]),
          },
        },
        {
          files: ['src/backends/site/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              {
                group: ['*', '!./**', '!../*', '!../raw/*', '!../../domain/**', '!../../crypto/**', '!../../platform/port'],
                message: 'src/backends/site imports only src/backends, src/domain, src/crypto and src/platform/port.',
              },
            ]),
          },
        },
        {
          files: ['src/transfer/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              {
                group: ['*', '!./**', '!../backends/**', '!../library/**', '!../domain/**', '!../crypto/**', '!../media/**', '!../platform/port', '!../sw/protocol'],
                message: 'src/transfer imports only src/transfer, src/backends, src/library, src/domain, src/crypto, src/media, src/platform/port and src/sw/protocol.',
              },
            ]),
          },
        },
        {
          files: ['src/app/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              {
                group: ['*', '!./**', '!../transfer/**', '!../backends/**', '!../library/**', '!../domain/**', '!../media/**', '!../platform/port', '!../site'],
                message: 'src/app imports only src/app, src/transfer, src/backends, src/library, src/domain, src/media, src/platform/port and src/site.',
              },
            ]),
          },
        },
        {
          files: ['src/crypto/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              { group: ['*', '!./**'], message: 'src/crypto imports only src/crypto.' },
            ]),
          },
        },
        {
          files: ['src/media/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              {
                group: ['*', '!./**', '!../domain/**', '!../crypto/**', '!@banou/ponyfill/**'],
                message: 'src/media imports only src/media, src/domain, src/crypto and @banou/ponyfill.',
              },
            ]),
          },
        },
        {
          files: ['src/sw/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              { group: ['*', '!./**', '!../domain/**'], message: 'src/sw imports only src/sw and src/domain.' },
            ]),
          },
        },
        {
          files: ['src/ui/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              LIB_ONLY_IN_FKN,
              NO_TESTS,
              {
                regex: '(^|/)(sw|crypto)/|(^|/)backends/(fkn|open|external|registry|relay-read|place|device-db|local-handles|raw)(/|$)|(^|/)platform(/(fkn|errors|index))?$',
                message: 'src/ui imports only src/ui, src/app, src/transfer, src/backends/port, src/library, src/domain, src/site, src/platform/port and packages.',
              },
            ]),
          },
        },
        {
          files: ['tests/**', '**/*.spec.ts', '**/*.test.ts', 'scripts/**'],
          rules: {
            'no-floating-promises': 'off',
            'no-unused-vars': 'off',
            'no-unused-expressions': 'off',
            'typescript/no-non-null-assertion': 'off',
            'typescript/no-explicit-any': 'off',
          } as const,
        },
        {
          files: ['tests/e2e/**', 'tests/e2e-storage/**'],
          rules: {
            'no-restricted-imports': restrictedImports([
              { group: ['node:os'], message: 'A journey writes its files to test.info().outputPath(), which Playwright empties.' },
            ]),
          },
        },
      ],
    },
    resolve: {
      dedupe: ['preact', 'preact/hooks', 'preact/compat', 'preact/jsx-runtime', 'react', 'react-dom', '@emotion/react'],
      alias: [
        { find: /^react\/jsx-runtime$/, replacement: 'preact/compat/jsx-runtime' },
        { find: /^react\/jsx-dev-runtime$/, replacement: 'preact/compat/jsx-runtime' },
        { find: /^react-dom\/client$/, replacement: 'preact/compat/client' },
        { find: /^react-dom$/, replacement: 'preact/compat' },
        { find: /^react$/, replacement: 'preact/compat' },
        // Under the GPL, and every browser has by now what jassub takes it for.
        { find: /^rvfc-polyfill$/, replacement: resolve('scripts/nothing.mjs') },
      ],
    },
    optimizeDeps: {
      exclude: ['@fkn/lib'],
      include: ['@fkn/lib > ip-address', 'react', 'react-dom'],
    },
    build: {
      target: 'esnext',
      outDir: 'build',
      rolldownOptions: { input: { index: resolve('index.html'), background: resolve('background.html') } },
    },
    worker: { plugins: () => [bundledFrom()] },
    plugins: lazyPlugins(() => [
      // These shims are for the browser. In the test runner they would stand in for Node's own process and hide its env.
      ...(process.env.VITEST ? [] : [
        // the shim's dual exports map bundles buffer twice unless pinned to one build, and rolldown does not re-alias
        {
          name: 'drive-resolve-buffer-shim',
          enforce: 'pre' as const,
          resolveId: (id: string) =>
            (id === 'vite-plugin-node-polyfills/shims/buffer'
              ? resolve(import.meta.dirname, 'node_modules/vite-plugin-node-polyfills/shims/buffer/dist/index.js')
              : undefined),
        },
        // @fkn/lib imports buffer, events and stream as bare names; without these three the build stubs them out.
        nodePolyfills({ include: ['buffer', 'events', 'stream'], protocolImports: false }),
      ]),
      noStubbedBuiltins(),
      brokerFrame(mock),
      sitePackage(),
      serviceWorker(mock),
      bundledFrom(),
      vendorAssets(),
      preact({ jsxImportSource: '@emotion/react' }),
    ]),
    test: {
      pool: 'threads',
      testTimeout: 60_000,
      projects: [
        {
          extends: true,
          test: {
            name: 'unit',
            environment: 'node',
            include: ['tests/**/*.test.ts'],
            exclude: ['tests/**/*.integration.test.ts'],
          },
        },
        {
          extends: true,
          test: {
            name: 'integration',
            environment: 'node',
            include: ['tests/**/*.integration.test.ts'],
          },
        },
      ],
    },
  }
})
