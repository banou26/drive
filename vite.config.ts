import { copyFileSync, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { brokerFrameScript } from '@fkn/lib/broker-frame'
import preact from '@preact/preset-vite'
import type { Plugin } from 'vite-plus'
import { defineConfig, lazyPlugins } from 'vite-plus'

type SwResponse = { setHeader: (name: string, value: string) => void, end: (body: string) => void }

const brokerFrame = (mock: boolean): Plugin => ({
  name: 'drive-broker-frame',
  transformIndexHtml: () => {
    if (mock) return []
    return [{ tag: 'script', children: brokerFrameScript, injectTo: 'body-prepend' }]
  },
})

// /sw.js is copied and stamped after build, so dev needs to serve the raw worker directly from src/
const serveSwInDev = (): Plugin => ({
  name: 'drive-serve-sw-in-dev',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if ((req.url ?? '').split('?')[0] !== '/sw.js') return next()
      readFile(new URL('./src/sw.js', import.meta.url), 'utf8')
        .then((body) => {
          const reply = res as unknown as SwResponse
          reply.setHeader('content-type', 'text/javascript')
          reply.setHeader('cache-control', 'no-store')
          reply.end(body)
        })
        .catch(() => next())
    })
  },
})

const copyHeaders = (): Plugin => {
  let outDir = 'build'
  return {
    name: 'drive-copy-headers',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    writeBundle() {
      const target = resolve(outDir)
      mkdirSync(target, { recursive: true })
      copyFileSync(resolve('src/_headers'), resolve(target, '_headers'))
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
          files: ['tests/**', '**/*.spec.ts', '**/*.test.ts', 'scripts/**'],
          rules: {
            'no-floating-promises': 'off',
            'no-unused-vars': 'off',
            'no-unused-expressions': 'off',
            'typescript/no-non-null-assertion': 'off',
            'typescript/no-explicit-any': 'off',
          } as const,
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
      ],
    },
    optimizeDeps: {
      exclude: ['@fkn/lib'],
      include: [
        '@fkn/lib > ip-address',
        'react',
        'react-dom',
        'lucide-react',
      ],
    },
    build: {
      target: 'esnext',
      outDir: 'build',
      rollupOptions: {
        input: { main: resolve(__dirname, 'index.html') },
      },
    },
    plugins: lazyPlugins(() => [
      brokerFrame(mock),
      serveSwInDev(),
      copyHeaders(),
      preact({ jsxImportSource: '@emotion/react' }),
    ]),
    test: {
      projects: [
        {
          extends: true,
          test: {
            name: 'unit',
            environment: 'node',
            include: ['tests/**/*.test.ts'],
          },
        },
      ],
    },
  }
})
