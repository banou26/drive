// Every journey runs on a fresh context, and fails if any page in it logged an error or broke the built policy.
import type { ConsoleMessage, Page } from '@playwright/test'
import type { SeedPhotos } from '../fake/browser'

import { randomUUID } from 'node:crypto'
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { test as base, expect } from '@playwright/test'

type Options = {
  /** Keeps the platform's file pickers, so the ponyfill hands back real handles instead of opening an input. */
  nativePicker: boolean
}

type Fixtures = { problems: string[] }

// The browser logs every 4xx a fetch receives, and a storage server answers 404 to an existence check and 401 or 403 to
// refused credentials, which the app reads as answers. Only those, and only from a host other than the app's own or from
// the fake service the e2e server keeps under /__site/api/ on it, which answers 409 to a write at the wrong offset.
const storageAnswer = (message: ConsoleMessage) => {
  const at = message.location().url
  const page = message.page()?.url() ?? ''
  return /^Failed to load resource: the server responded with a status of 40[1349] /.test(message.text())
    && URL.canParse(at) && URL.canParse(page)
    && (new URL(at).origin !== new URL(page).origin || new URL(at).pathname.startsWith('/__site/api/'))
}

// A journey that cuts the network has each request to the fake service logged, in words of each browser. Playwright's
// WebKit then cannot read the page's own files either.
const withoutNetwork = (message: ConsoleMessage) => {
  const at = message.location().url
  return /^blob:|\/__site\/api\//.test(at)
    && /^Failed to load resource: (net::ERR_INTERNET_DISCONNECTED|WebKit encountered an internal error|The Internet connection appears to be offline\.)/.test(message.text())
}

// A service's own page in a frame logs what the browser refused it, such as a sign-in redirect that its page cannot
// read and takes for signed out. Only those, and only from a document on one of the routed service hosts.
const SERVICE_HOSTS = ['drive.google.com', 'drive.usercontent.google.com', 'accounts.google.com', 'clients6.google.com', 'onedrive.live.com', 'login.live.com']
const serviceRefusal = (message: ConsoleMessage) => {
  const at = message.location().url
  return URL.canParse(at) && SERVICE_HOSTS.includes(new URL(at).host)
    && /has been blocked by CORS policy|^Failed to load resource: (net::ERR_FAILED|the server responded with a status of (40\d|50\d))/.test(message.text())
}

// The person's player asks the page around it whether that is fkn.app, which Firefox and WebKit log where it is not.
const playerAsksFkn = (message: ConsoleMessage) =>
  /^(\[JavaScript Error: "Failed to execute ‘postMessage’ on ‘DOMWindow’: The target origin provided \(‘https:\/\/fkn\.app’\)|Unable to post message to https:\/\/fkn\.app\. )/.test(message.text())

// Firefox and WebKit log each picture that left the page before the service worker answered, and WebKit each read of a
// file and each request to the fake service that ended with its page, once in full and once without its first letters.
const NO_LONGER_NEEDED = [
  /The download stopped\.$/, /^page: Cannot load \.$/, /Failed to load ‘’\. A ServiceWorker intercepted the request/,
  /^console: Cannot load blob:\S+ due to access control checks\.$/, /^page: ttp:\S+ due to access control checks\.$/,
  /^(console: Fetch API cannot load http:\/|page: )\/[\w.:]+\/__site\/api\/\S+ due to access control checks\.$/,
]

export const test = base.extend<Options & Fixtures>({
  nativePicker: [false, { option: true }],
  problems: [async ({ baseURL, browserName, context, nativePicker }, use) => {
    const problems: string[] = []
    // The fake service under /__site/ that the e2e server keeps for this context alone.
    await context.addCookies([{ name: 'site', value: randomUUID(), url: `${baseURL}/__site/` }])
    await context.exposeBinding('__reportViolation', (_source, line: string) => {
      problems.push(`policy: ${line}`)
    })
    await context.addInitScript(() => {
      const report = (window as unknown as { __reportViolation: (line: string) => void }).__reportViolation
      document.addEventListener('securitypolicyviolation', event => report(`${event.violatedDirective} ${event.blockedURI}`))
    })
    if (!nativePicker) {
      await context.addInitScript(() => {
        for (const name of ['showOpenFilePicker', 'showDirectoryPicker']) {
          delete (window as unknown as Record<string, unknown>)[name]
          delete (Window.prototype as unknown as Record<string, unknown>)[name]
        }
      })
    }
    // Playwright's Firefox answers a file dialog it holds back with a cancel, and sets the files only after it.
    if (browserName === 'firefox') {
      await context.addInitScript(() => window.addEventListener('cancel', event => {
        if (event.target instanceof HTMLInputElement) event.stopImmediatePropagation()
      }, true))
    }
    context.on('console', message => {
      if (message.type() === 'error' && ![storageAnswer, withoutNetwork, serviceRefusal, playerAsksFkn].some(isKnown => isKnown(message))) problems.push(`console: ${message.text()}`)
    })
    context.on('weberror', error => problems.push(`page: ${error.error().message}`))
    context.on('page', page => {
      page.on('dialog', dialog => void (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()))
    })
    await use(problems)
    expect(problems.filter(line => !NO_LONGER_NEEDED.some(harmless => harmless.test(line)))).toEqual([])
  }, { auto: true }],
})

export { expect }

export const within = <T>(promise: Promise<T>, label: string, ms = 15_000): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} took over ${ms} ms`)), ms)),
  ])

type Fake = {
  signOut: () => Promise<void>
  switchAccount: (name: string) => Promise<void>
  setLocked: (locked: boolean) => Promise<void>
  setRetired: (path: string) => Promise<void>
  setQuotaLimit: (bytes: number) => Promise<void>
  setObjectCap: (count: number) => Promise<void>
  hold: (member: string) => unknown
  failNext: (member: string, code: string) => void
  objectUrls: () => string[]
  dropObject: (url: string) => Promise<void>
  filePaths: () => string[]
  seed: (count: number) => Promise<void>
  seedFolders: (parents: number, children: number) => Promise<void>
  seedSynthetic: (name: string, size: number, headHex: string, counted?: boolean) => Promise<void>
  openMedia: (name: string) => Promise<string>
  seedPhotos: (count: number, options: SeedPhotos) => Promise<void>
  reloadSiteFrame: (origin?: string) => void
  declineFrames: (on: boolean) => void
  setExtension: (on: boolean) => void
  nextSignIn: (outcome: 'closed' | 'blocked' | 'unsupported' | 'not-ready' | 'failed' | 'reject') => void
}

/** Calls one of the fake's controls in the page. A control that answers a function answers `null` here. */
export const fake = <K extends keyof Fake>(page: Page, name: K, ...args: Parameters<Fake[K]>) =>
  within(page.evaluate(async ([member, values]) => {
    const driveFake = (globalThis as unknown as { __driveFake: Record<string, (...a: unknown[]) => unknown> }).__driveFake
    const answer = await driveFake[member]?.(...values)
    return typeof answer === 'function' ? null : answer
  }, [name, args] as const), `__driveFake.${name}`) as Promise<Awaited<ReturnType<Fake[K]>>>

/** FKN does not say who is signed in on a page that is opened after this, until the function it answers is called. */
export const cutFkn = async (page: Page) => {
  await page.addInitScript(() => {
    let given: { failNext: (member: string, code: string) => void }
    Object.defineProperty(globalThis, '__driveFake', {
      get: () => given,
      set: (value: typeof given) => {
        given = value
        const fail = () => value.failNext('account.info', 'unavailable')
        fail()
        Object.assign(globalThis, { __cut: setInterval(fail, 20) })
      },
    })
  })
  return () => within(page.evaluate(async () => {
    clearInterval((globalThis as unknown as { __cut: number }).__cut)
    // The first of two questions still meets the last failure.
    for (let time = 0; time < 2; time++) {
      window.dispatchEvent(new Event('online'))
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }), 'FKN coming back')
}

/** Opens `path` once the service worker controls the page and the shell or a status screen has drawn. */
export const boot = async (page: Page, path = '/') => {
  await page.goto(path, { timeout: 15_000 })
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15_000 })
}

export const shell = async (page: Page, path = '/') => {
  await boot(page, path)
  await expect(page.getByRole('grid')).toBeVisible({ timeout: 15_000 })
}

/** A file on disk, so a picker reports the same modification time each time it is chosen. */
export const diskFile = (name: string, content: string | Buffer, mtime = new Date('2026-01-02T03:04:05Z')) => {
  const path = join(mkdtempSync(test.info().outputPath('file-')), name)
  writeFileSync(path, content)
  utimesSync(path, mtime, mtime)
  return path
}

export const upload = async (page: Page, paths: string[]) => {
  const chooser = page.waitForEvent('filechooser', { timeout: 10_000 })
  await page.getByRole('button', { name: /^(New|Upload)$/ }).click()
  await page.getByRole('menuitem', { name: 'File upload' }).click()
  await (await chooser).setFiles(paths, { timeout: 10_000 })
}

export const grid = (page: Page) => page.getByRole('grid')

export const row = (page: Page, name: string) =>
  grid(page).getByRole('row').filter({ has: page.getByRole('gridcell').getByText(name, { exact: true }) })

export const uploadRow = (page: Page, name: string) => page.getByRole('region', { name: 'Uploads' }).getByRole('listitem', { name })

export const newFolder = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('menuitem', { name: 'New folder' }).click()
  const dialog = page.getByRole('dialog', { name: 'New folder' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(page, name)).toBeVisible()
}

/** Runs a selection action from the bar, or from its "Actions" menu where the bar is narrow. */
export const barAction = async (page: Page, label: string) => {
  const bar = page.getByRole('toolbar', { name: 'Selection' })
  const more = bar.getByRole('button', { name: 'Actions' })
  if (!await more.isVisible()) return bar.getByRole('button', { name: label, exact: true }).click()
  await more.click()
  await page.getByRole('menu', { name: 'Actions' }).getByRole('menuitem', { name: label, exact: true }).click()
}

export const rowMenu = async (page: Page, name: string, item: string) => {
  await row(page, name).click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: item, exact: true }).click()
}

/** Gives the row `from` the name `to`. Answers the dialog, which stays open for a name that is refused. */
export const rename = async (page: Page, from: string, to: string) => {
  await rowMenu(page, from, 'Rename')
  const dialog = page.getByRole('dialog', { name: 'Rename' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill(to)
  await dialog.getByRole('button', { name: 'Rename' }).click()
  return dialog
}

/** The names inside a zip, from its central directory. */
export const zipNames = (bytes: Buffer): string[] => {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4B, 0x05, 0x06]))
  const count = bytes.readUInt16LE(end + 10)
  let at = bytes.readUInt32LE(end + 16)
  const names: string[] = []
  for (let index = 0; index < count; index++) {
    expect(bytes.readUInt32LE(at)).toBe(0x02014B50)
    const length = bytes.readUInt16LE(at + 28)
    const extra = bytes.readUInt16LE(at + 30)
    const comment = bytes.readUInt16LE(at + 32)
    names.push(bytes.subarray(at + 46, at + 46 + length).toString('utf8'))
    at += 46 + length + extra + comment
  }
  return names
}
