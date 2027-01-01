// fkn.app lists every npm package with the keyword fkn-type:app, runs its `main`, and draws its card and page from `fkn`.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

import { APPS } from '../../src/domain/apps'

const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8'))

test('the package is public, MIT, and names its repository and site', () => {
  expect(pkg).not.toHaveProperty('private')
  expect(pkg.name).toBe('@banou/drive')
  expect(pkg.license).toBe('MIT')
  expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/banou26/drive.git' })
  expect(pkg.homepage).toBe('https://drive.fkn.app')
  expect(pkg.publishConfig).toEqual({ access: 'public' })
})

test('fkn.app lists it as an app and runs the launcher a hand publish builds', () => {
  expect(pkg.keywords).toEqual(expect.arrayContaining(['fkn', 'fkn-type:app']))
  expect(pkg.main).toBe('dist/index.js')
  expect(pkg.scripts.prepack).toBe('npm run build:package && node scripts/check-package.mjs')
})

test('releases are signed for the Drive app, which opens at drive.fkn.app', () => {
  expect(pkg.fkn).toMatchObject({
    app: 'fkn:app:1rf2zo5zdc2lxnsepun2ybzgyuq4v3va2pyzaaak4eykpjgq4hluq',
    signed: true,
    url: 'https://drive.fkn.app/',
  })
})

test('only Ripple may add it, under each address it runs at', () => {
  expect(pkg.fkn.embed).toEqual([`fkn:app:${[...APPS.keys()][0]}`, 'npm:@banou/ripple', 'https://torrent.fkn.app'])
})

// Any app may open the picker, since a widget's declaration admits its own module whatever `embed` says.
test('Social finds the picker by its keyword and declaration, whose module a hand publish builds', () => {
  expect(pkg.keywords).toContain('fkn-extra:social-attach@1')
  expect(pkg.fkn.widgets).toEqual([{ id: 'attach', title: 'Drive', entry: 'dist/attach.js', protocol: 'social-attach@1' }])
  expect(pkg.scripts['build:package']).toBe('vp build -c vite.package.config.ts && vp build -c vite.package.config.ts --mode attach')
})

test('the published package depends on nothing', () => {
  expect(pkg).not.toHaveProperty('dependencies')
})

test('declares microphone and speaker-selection so Media Player keeps Sound output inside fkn.app', () => {
  expect(pkg.fkn.allow).toEqual(['microphone', 'speaker-selection'])
})
