// @vitest-environment happy-dom
// fkn.app/app/npm:@banou/drive runs the launcher in an empty sandbox page, where the app itself would see none of its data.
import { beforeAll, expect, test } from 'vite-plus/test'

beforeAll(async () => {
  await import('../../src/package/index')
})

test('it titles the page and shows the icon and the name', () => {
  expect(document.title).toBe('Drive')
  expect(document.querySelector('main svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(document.querySelector('h1')?.textContent).toBe('Drive')
  expect(document.querySelector('main')?.textContent?.trim()).toBe('DriveOpen DriveOpen Photos')
})

test('it links to Drive and Photos in a new tab, and nothing else', () => {
  const links = [...document.querySelectorAll('a')].map(link => ({
    text: link.textContent,
    href: link.getAttribute('href'),
    target: link.getAttribute('target'),
    rel: link.getAttribute('rel'),
  }))
  expect(links).toEqual([
    { text: 'Open Drive', href: 'https://drive.fkn.app/', target: '_blank', rel: 'noopener noreferrer' },
    { text: 'Open Photos', href: 'https://photos.fkn.app/', target: '_blank', rel: 'noopener noreferrer' },
  ])
})
