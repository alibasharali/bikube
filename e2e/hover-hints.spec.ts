import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, newDataDir, removeDataDirs } from './launch'

// Bikube's own hover hints: with them on (`BIKUBE_E2E_HOVER_HINTS=1`; every other test keeps the
// native titles it reads), a `title` shows in the app's look when its element is pointed at (after
// a moment's rest, or at once where marked `data-hint-now`) or focused with the keyboard, the element holds no `title` meanwhile (so no native tooltip
// comes) and has it back once the pointer leaves.

let app: ElectronApplication | undefined
let page: Page

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
})

test('a title shows as Bikube’s hint, after a rest or at once where marked, and is put back', async () => {
  ;({ app, page } = await launchApp({
    dataDir: newDataDir(),
    env: { ...(process.env as Record<string, string>), BIKUBE_E2E_HOVER_HINTS: '1' }
  }))
  await page.getByTestId('agents-button').click()
  const refresh = page.getByTestId('agents-refresh')
  await expect(refresh).toBeEnabled()
  await expect(refresh).toHaveAttribute('title', 'Refresh')
  const hint = page.locator('.hover-hint')
  await expect(hint).toBeHidden()

  // Pointed at: its title is taken at once (no native tooltip comes), the hint shown once the
  // pointer has rested, as a tooltip is.
  await refresh.hover()
  await expect(refresh).not.toHaveAttribute('title')
  await expect(hint).toBeHidden()
  await expect(hint).toBeVisible()
  await expect(hint).toHaveText('Refresh')
  await expect(hint).toHaveAttribute('role', 'tooltip')
  await expect(refresh).toHaveAttribute('data-hint', 'Refresh')
  // In the app's look, inside the window, below its button.
  const look = await hint.evaluate((el) => {
    const style = getComputedStyle(el)
    const probe = document.createElement('span')
    probe.style.color = 'var(--surface-raised)'
    document.body.append(probe)
    const raised = getComputedStyle(probe).color
    probe.remove()
    const rect = el.getBoundingClientRect()
    return { themed: style.backgroundColor === raised, top: rect.top, right: rect.right }
  })
  expect(look.themed).toBe(true)
  expect(look.top).toBeGreaterThan((await refresh.boundingBox())!.y)
  expect(look.right).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth))

  // Gone with the pointer, the title back as it was written.
  await page.mouse.move(600, 500)
  await expect(hint).toBeHidden()
  await expect(refresh).toHaveAttribute('title', 'Refresh')
  await expect(refresh).not.toHaveAttribute('data-hint')

  // Where an element is marked `data-hint-now` (the architecture diagram is), it shows at once.
  await page.getByTestId('agents-panel').evaluate((el) => el.setAttribute('data-hint-now', ''))
  await refresh.hover()
  await expect(hint).toBeVisible({ timeout: 200 })
  await page.mouse.move(600, 500)
  await expect(hint).toBeHidden()

  // Keyboard focus shows it too, and Escape hides it.
  await page.getByTestId('agents-tab').first().focus()
  await page.keyboard.press('Shift+Tab')
  await expect(refresh).toBeFocused()
  await expect(hint).toHaveText('Refresh')
  await page.keyboard.press('Escape')
  await expect(hint).toBeHidden()
})
