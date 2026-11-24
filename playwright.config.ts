import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

const PORT = process.env.DRIVE_TEST_PORT || '4581'
const BASE_URL = process.env.DRIVE_TEST_BASE_URL

const detectChromePath = (): string | undefined => {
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

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: 'line',
  outputDir: 'test-results',
  use: {
    baseURL: BASE_URL ?? `http://127.0.0.1:${PORT}`,
    locale: 'en-US',
  },
  webServer: BASE_URL
    ? undefined
    : {
        command: `./node_modules/.bin/serve -s -C -p ${PORT} build-test`,
        env: { NO_UPDATE_CHECK: '1' },
        url: `http://127.0.0.1:${PORT}`,
        reuseExistingServer: false,
        timeout: 30_000,
      },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        headless: true,
        launchOptions: {
          executablePath: detectChromePath(),
          args: ['--mute-audio'],
        },
      },
    },
  ],
})
