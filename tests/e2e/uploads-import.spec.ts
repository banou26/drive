// An import waits for a sign-in in the uploads panel, through real cross-origin frames: Playwright routes answer Google's
// hosts from the Google Photos mock, so the browser applies its own policy, CORS and cookies.
import type { App } from '../../src/app/app'

import { expect, fake, shell, uploadRow, within } from './fixture'
import { library, test } from './google-photos-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium gives a frame the cookies of its service, as FKN does')

test('an import waiting for a sign-in says why the window did not open, and goes on by itself after one that did', async ({ context, page }) => {
  const { photos } = await library(context)
  const bytes = new TextEncoder().encode('a day at the beach')
  const key = photos.add({ name: 'beach.jpg', bytes, takenAt: Date.UTC(2025, 5, 2, 12) })
  await shell(page)
  await within(page.evaluate(([key, size]) => {
    const { uploads } = (globalThis as unknown as { __driveApp: App }).__driveApp.state().session!
    return uploads.add([{ origin: { source: 'google-photos', key }, name: 'beach.jpg', size, modifiedAt: 0, path: ['Photos'] }], null)
  }, [key, bytes.length] as const), 'the import')

  const panel = page.getByRole('region', { name: 'Uploads' })
  const button = panel.getByRole('button', { name: 'Sign in' })
  await expect(panel.getByText('Signed out of Google Photos.')).toBeVisible()
  await expect(uploadRow(page, 'beach.jpg')).toContainText('Waiting')
  await panel.getByRole('button', { name: 'Collapse' }).click()
  await fake(page, 'nextSignIn', 'blocked')
  await button.click()
  const outcome = panel.getByText('The sign-in window was blocked. Allow pop-ups and try again.')
  await expect(outcome).toBeVisible()
  const [said, pressed] = [await outcome.boundingBox(), await button.boundingBox()]
  expect(said?.y, 'the outcome is under the button').toBeGreaterThanOrEqual((pressed?.y ?? 0) + (pressed?.height ?? 0))

  const opening = page.waitForEvent('popup', { timeout: 10_000 })
  await button.click()
  const popup = await opening
  const closed = popup.waitForEvent('close', { timeout: 15_000 })
  await popup.getByRole('button', { name: 'Sign in' }).click()
  await closed
  await expect(panel.getByText('Signed out of Google Photos.')).toHaveCount(0)
  await expect(button).toHaveCount(0)
  await panel.getByRole('button', { name: 'Expand' }).click()
  await expect(uploadRow(page, 'beach.jpg')).toContainText('Done', { timeout: 30_000 })
  expect(photos.state.calls).toEqual(['pLFTfd'])
})
