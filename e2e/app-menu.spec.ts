import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// macOS's application menu: Bikube's own items in File, Edit, View, Workspace and Terminal, each
// run in the main window as its shortcut or palette row does. Items are clicked through main's
// `Menu.getApplicationMenu()`, since the system menu bar is outside the page.

test.skip(process.platform !== 'darwin', 'the application menu is macOS only')

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let root: string

test.beforeEach(() => {
  dataDir = newDataDir()
  root = mkdtempSync(join(tmpdir(), 'bikube-app-menu-'))
  mkdirSync(join(root, 'proj'))
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
  rmSync(root, { recursive: true, force: true })
})

/** The labels of the menu titled `menu`, submenus as `Parent > Child`, separators left out. */
const labels = (menu: string): Promise<string[]> =>
  app!.evaluate(({ Menu }, title) => {
    const top = Menu.getApplicationMenu()!.items.find((i) => i.label === title)
    const walk = (items: Electron.MenuItem[], prefix: string): string[] =>
      items.flatMap((i) =>
        i.type === 'separator'
          ? []
          : i.submenu
            ? walk(i.submenu.items, `${prefix}${i.label} > `)
            : [`${prefix}${i.label}`]
      )
    return top?.submenu ? walk(top.submenu.items, '') : []
  }, menu)

/** Clicks the item at `path` (`View`, `Theme`, `Dark`). */
const pick = (...path: string[]): Promise<void> =>
  app!.evaluate(({ Menu }, names) => {
    let items = Menu.getApplicationMenu()!.items
    for (const name of names.slice(0, -1))
      items = items.find((i) => i.label === name)!.submenu!.items
    items.find((i) => i.label === names[names.length - 1])!.click()
  }, path)

test('the application menu holds Bikube’s actions and each runs in the main window', async () => {
  ;({ app, page } = await launchApp({ dataDir }))
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(join(root, 'proj'))
  await page.getByTestId('workspace-name').fill('Proj')
  await page.getByTestId('workspace-submit').click()

  expect(
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => i.label))
  ).toEqual(
    ['Bikube', 'File', 'Edit', 'View', 'Workspace', 'Terminal', 'Window', 'Help'].map(
      (label, index) => (index === 0 ? expect.any(String) : label)
    )
  )
  expect(await labels('File')).toEqual([
    'New Terminal',
    'New Card…',
    'New Workspace…',
    'Open Orchestrator',
    'Save File',
    'Close Pane or Tab',
    'Close Card',
    'Close Window'
  ])
  expect((await labels('View')).slice(0, 9)).toEqual([
    'Command Palette…',
    'Toggle Side Panel',
    'Board > Kanban',
    'Board > Grid',
    'Sidebar > Nested',
    'Sidebar > Split',
    'Theme > System',
    'Theme > Light',
    'Theme > Dark'
  ])
  expect(await labels('Workspace')).toContain('Git')
  expect(await labels('Terminal')).toContain('Split Right')

  // Workspace > Git opens the Git view; Workspace > Back to Board leaves it.
  await pick('Workspace', 'Git')
  await expect(page.getByTestId('git-view')).toBeVisible()
  await pick('Workspace', 'Back to Board')
  await expect(page.getByTestId('git-view')).toBeHidden()

  // View > Command Palette… opens and closes it; nothing else runs behind a dialog.
  await pick('View', 'Command Palette…')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible()
  await pick('Workspace', 'Git')
  await expect(page.getByTestId('git-view')).toBeHidden()
  await pick('View', 'Command Palette…')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden()

  // View > Theme > Dark saves the theme; the app menu's Settings… opens Settings.
  await pick('View', 'Theme', 'Dark')
  await expect.poll(() => app!.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
  const appMenu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0]!.label)
  await pick(appMenu, 'Settings…')
  await expect(page.getByTestId('settings-dialog')).toBeVisible()
  await page.keyboard.press('Escape')

  // File > New Terminal opens a temporary terminal, and Terminal > Split Right splits it.
  await pick('File', 'New Terminal')
  await expect(page.getByTestId('workspace-terminal').first()).toContainText('Terminal 1')
  await pick('Terminal', 'Split Right')
  await expect(page.locator('[data-testid=card-view] [data-testid=pane]')).toHaveCount(2)
})
