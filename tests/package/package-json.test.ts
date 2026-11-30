// fkn.app lists every npm package with the keyword fkn-type:app, runs its `main`, and draws its card and page from `fkn`.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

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
  expect(pkg.scripts.prepack).toBe('npm run build:package')
  expect(pkg.files).toEqual([
    'dist/index.js',
    'fkn.json',
    'public/drive.webmanifest',
    'public/drive.svg',
    'public/icons/drive-192.png',
    'public/icons/drive-512.png',
    'store',
  ])
})

test('the store listing', () => {
  expect(pkg.fkn).toEqual({
    app: 'fkn:app:1rf2zo5zdc2lxnsepun2ybzgyuq4v3va2pyzaaak4eykpjgq4hluq',
    signed: true,
    url: 'https://drive.fkn.app/',
    background: 'store/background.webp',
    cover: 'store/cover.webp',
    screenshots: ['store/files.webp', 'store/photos.webp', 'store/viewer.webp', 'store/sharing.webp', 'store/phone.webp'],
  })
})

test('the published package depends on nothing', () => {
  expect(pkg).not.toHaveProperty('dependencies')
})
