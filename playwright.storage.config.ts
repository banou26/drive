import { defineConfig } from '@playwright/test'

import base from './playwright.config'

/** The storage journeys against real servers, which `npm run test:e2e:storage` starts. Not part of the plain run. */
export default defineConfig({ ...base, testDir: './tests/e2e-storage' })
