import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

import { defineConfig, devices } from '@playwright/test'

const PORT = process.env.DRIVE_TEST_PORT || '4581'
export const PROD_PORT = process.env.DRIVE_PROD_PORT || '4583'

export const testServer = {
  command: `node tests/e2e/server.mjs build-test ${PORT}`,
  url: `http://127.0.0.1:${PORT}`,
  reuseExistingServer: false,
  timeout: 30_000,
}

/** The production build as it is deployed, for the one spec that boots it. `npm run build` makes it. */
const prodServer = {
  command: `node tests/e2e/server.mjs build ${PROD_PORT}`,
  url: `http://127.0.0.1:${PROD_PORT}`,
  reuseExistingServer: false,
  timeout: 30_000,
}

/** The Chrome to drive: DRIVE_CHROME, then CHROME_PATH, then on NixOS the one on PATH; otherwise Playwright's own. */
export const detectChromePath = (): string | undefined => {
  if (process.env.DRIVE_CHROME) return process.env.DRIVE_CHROME
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (!existsSync('/etc/NIXOS')) return undefined
  for (const bin of ['google-chrome-stable', 'chromium']) {
    try {
      return execFileSync('which', [bin], { encoding: 'utf8' }).trim()
    } catch {}
  }
  return undefined
}

// Chromium 159's headless shell refuses clipboard writes even on a click. The full browser also supports folder picks.
const executablePath = detectChromePath()
export const chromiumLaunch = {
  ...(executablePath ? { executablePath } : { channel: 'chromium' }),
  args: ['--mute-audio'],
}

const BROWSERS = {
  chromium: { ...devices['Desktop Chrome'], launchOptions: chromiumLaunch },
  firefox: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: { 'media.volume_scale': '0.0', 'dom.events.testing.asyncClipboard': true } } },
  webkit: devices['Desktop Safari'],
}
const BROWSER = (process.env.DRIVE_BROWSER || 'chromium') as keyof typeof BROWSERS

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  workers: process.env.CI ? 4 : 2,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // With the time each took.
  reporter: process.env.CI ? 'list' : 'line',
  outputDir: 'test-results',
  preserveOutput: 'failures-only',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'en-US',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
  webServer: [testServer, prodServer],
  projects: [{ name: BROWSER, use: BROWSERS[BROWSER] }],
})
