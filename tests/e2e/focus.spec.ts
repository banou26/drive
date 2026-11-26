// A dialog and a menu hold focus while open and hand it back to the control that opened them.
import { expect, shell, test } from './fixture'

test('a dialog keeps Tab inside, closes on Escape and returns focus to its opener', async ({ page }) => {
  await shell(page)
  const opener = page.getByRole('button', { name: 'New folder' })
  await opener.click()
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

test('a menu moves with the arrows, closes on Escape or a click outside, and returns focus to its opener', async ({ page }) => {
  await shell(page)
  const opener = page.getByRole('button', { name: 'Upload', exact: true })
  await opener.click()
  const menu = page.getByRole('menu', { name: 'Upload' })
  await expect(menu.getByRole('menuitem', { name: 'Files' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Folder' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Files' })).toBeFocused()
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
