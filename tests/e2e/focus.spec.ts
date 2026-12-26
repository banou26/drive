// A dialog and a menu hold focus while open and hand it back to the control that opened them.
import { boot, expect, shell, test } from './fixture'

test('a dialog keeps Tab inside, closes on Escape and returns focus to its opener', async ({ page }) => {
  await shell(page)
  const opener = page.getByRole('button', { name: 'New', exact: true })
  await opener.click()
  await page.getByRole('menuitem', { name: 'New folder' }).click()
  const dialog = page.getByRole('dialog', { name: 'New folder' })
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused()
  for (let press = 0; press < 5; press++) {
    await page.keyboard.press(press % 2 === 0 ? 'Tab' : 'Shift+Tab')
    await page.keyboard.press('Tab')
    expect(await dialog.evaluate(element => element.contains(document.activeElement), undefined, { timeout: 5_000 })).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
})

test('in a low window the focus starts in the first field, not on the part that scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await boot(page, '/storage')
  await page.getByRole('button', { name: 'Add storage' }).click()
  await expect(page.getByRole('dialog', { name: 'Add storage' }).getByRole('combobox', { name: 'Kind' })).toBeFocused()
})

test('a menu moves with the arrows, closes on Escape or a click outside, and returns focus to its opener', async ({ page }) => {
  await shell(page)
  const opener = page.getByRole('button', { name: 'New', exact: true })
  await opener.click()
  const menu = page.getByRole('menu', { name: 'New' })
  for (const name of ['New folder', 'File upload', 'Folder upload', 'Import from Google Photos']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
  }
  await expect(menu.getByRole('menuitem', { name: 'New folder' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(opener).toBeFocused()

  await opener.click()
  await expect(menu).toBeVisible()
  await expect(async () => {
    await page.mouse.click(600, 400)
    await expect(menu).toHaveCount(0, { timeout: 1_000 })
  }).toPass({ timeout: 10_000 })
})

test('Escape goes to the dialog even immediately after a selection in New', async ({ page }) => {
  await shell(page)
  for (let attempt = 0; attempt < 4; attempt++) {
    const trigger = page.getByRole('button', { name: 'New', exact: true })
    await trigger.click()
    await page.getByRole('menuitem', { name: 'New folder' }).click()
    await expect(page.getByRole('textbox', { name: 'Name' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
})
