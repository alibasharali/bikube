import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backToBoard, cardView, expectCardOpen, openTerminal } from './card-view'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// The session switcher (Option+Tab on macOS, Ctrl+Tab elsewhere), and a closed terminal giving
// way to the one shown before it.

const darwin = process.platform === 'darwin'
const HOLD = darwin ? 'Alt' : 'Control'

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let folder: string

test.beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'bikube-switcher-'))
  dataDir = newDataDir()
  ;({ app, page } = await launchApp({ dataDir }))
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  removeDataDirs()
  rmSync(folder, { recursive: true, force: true })
})

async function createWorkspace(name: string): Promise<void> {
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(folder)
  await page.getByTestId('workspace-name').fill(name)
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
}

const switcher = (): Locator => page.getByTestId('session-switcher')
const rows = (): Locator => switcher().getByTestId('switcher-row')
const picked = (): Locator => switcher().locator('[data-testid=switcher-row][aria-selected=true]')

/** A quick press of the switcher's shortcut. */
async function tap(): Promise<void> {
  await page.keyboard.press(`${HOLD}+Tab`)
}

/** Holds the modifier, presses Tab once and waits for the switcher to show. */
async function holdOpen(): Promise<void> {
  await page.keyboard.down(HOLD)
  await page.keyboard.press('Tab')
  await expect(switcher()).toBeVisible()
}

async function typeLine(text: string): Promise<void> {
  await cardView(page).locator('.xterm-helper-textarea').first().focus()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

test('a tap goes back and forth; held, Tab and Shift+Tab move through the grouped list and release opens', async () => {
  await createWorkspace('Alpha')
  await openTerminal(page, 'Terminal 1')
  await openTerminal(page, 'Terminal 2')
  await createWorkspace('Beta')
  await openTerminal(page, 'Terminal 1')

  // A tap: the one shown before, in its workspace; again: back.
  await tap()
  await expectCardOpen(page, 'Terminal 2')
  await expect(
    page.getByTestId('workspace-terminal').filter({ hasText: 'Terminal 2' })
  ).toHaveAttribute('aria-current', 'true')
  await tap()
  await expectCardOpen(page, 'Terminal 1')
  await expect(switcher()).toHaveCount(0)

  // Held: grouped by workspace in sidebar order, the previous one picked, the current marked.
  await holdOpen()
  await expect(switcher().getByTestId('switcher-group-name')).toHaveText(['Alpha', 'Beta'])
  await expect(rows().getByTestId('switcher-row-title')).toHaveText([
    'Terminal 1',
    'Terminal 2',
    'Terminal 1Current'
  ])
  await expect(picked()).toContainText('Terminal 2')
  await page.keyboard.press('Tab')
  await expect(picked()).toContainText('Current')
  await page.keyboard.press('Tab')
  await expect(picked().getByTestId('switcher-row-title')).toHaveText('Terminal 1')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(picked()).toContainText('Terminal 2')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.up(HOLD)
  await expect(switcher()).toHaveCount(0)
  // Alpha's Terminal 1, its workspace made active.
  await expectCardOpen(page, 'Terminal 1')
  await expect(page.getByTestId('workspace-item').filter({ hasText: 'Alpha' })).toHaveAttribute(
    'aria-current',
    'true'
  )

  // Esc cancels, nothing changes.
  await holdOpen()
  await page.keyboard.press('Escape')
  await page.keyboard.up(HOLD)
  await expect(switcher()).toHaveCount(0)
  await expectCardOpen(page, 'Terminal 1')
})

test('Recent order lists the most recently shown first, saved as switcherOrder', async () => {
  await createWorkspace('Alpha')
  await openTerminal(page, 'Terminal 1')
  await openTerminal(page, 'Terminal 2')
  await openTerminal(page, 'Terminal 3')
  await tap()
  await expectCardOpen(page, 'Terminal 2')

  await holdOpen()
  await switcher().getByTestId('switcher-order-recent').click()
  await expect(switcher().getByTestId('switcher-group-name')).toHaveCount(0)
  await expect(rows().getByTestId('switcher-row-title')).toHaveText([
    'Terminal 2Current',
    'Terminal 3',
    'Terminal 1'
  ])
  await expect(rows().first().getByTestId('switcher-row-workspace')).toHaveText('Alpha')
  await expect(picked()).toContainText('Terminal 3')
  await page.keyboard.up(HOLD)
  await expectCardOpen(page, 'Terminal 3')
  const settings = join(dataDir, 'bikube-settings.json')
  await expect
    .poll(() => (existsSync(settings) ? readFileSync(settings, 'utf8') : ''))
    .toContain('"switcherOrder":"recent"')
})

test('a closed terminal gives way to the one shown before it in its workspace; Back still shows the board', async () => {
  await createWorkspace('Alpha')
  await openTerminal(page, 'Terminal 1')
  await openTerminal(page, 'Terminal 2')
  await openTerminal(page, 'Terminal 3')
  await page.getByTestId('workspace-terminal').filter({ hasText: 'Terminal 1' }).click()
  await expectCardOpen(page, 'Terminal 1')

  // Terminal 1 exits: Terminal 3, shown just before it.
  await typeLine('exit')
  await expectCardOpen(page, 'Terminal 3')
  await expect(page.getByTestId('workspace-terminal')).toHaveCount(2)
  await typeLine('exit')
  await expectCardOpen(page, 'Terminal 2')

  // Back: the board, as ever.
  await backToBoard(page)
  await page.getByTestId('workspace-terminal').filter({ hasText: 'Terminal 2' }).click()
  await expectCardOpen(page, 'Terminal 2')
  // The last one exits: the board.
  await typeLine('exit')
  await expect(cardView(page)).toHaveCount(0)
  await expect(page.getByTestId('board')).toBeVisible()
})

test('a rebound shortcut opens the switcher and its own key steps through it, Shift back', async () => {
  // Switch session at Alt+J (Ctrl+J off macOS), set in the settings file.
  await app?.close()
  writeFileSync(
    join(dataDir, 'bikube-settings.json'),
    JSON.stringify({
      version: 1,
      settings: { shortcuts: { switcher: `${HOLD === 'Alt' ? 'Alt' : 'Ctrl'}+J` } }
    })
  )
  ;({ app, page } = await launchApp({ dataDir }))
  await createWorkspace('Alpha')
  await openTerminal(page, 'Terminal 1')
  await openTerminal(page, 'Terminal 2')
  await openTerminal(page, 'Terminal 3')

  await page.keyboard.down(HOLD)
  await page.keyboard.press('j')
  await expect(switcher()).toBeVisible()
  await expect(picked()).toContainText('Terminal 2')
  await page.keyboard.press('j')
  await expect(picked()).toContainText('Terminal 3')
  await page.keyboard.press('Shift+J')
  await page.keyboard.press('Shift+J')
  await expect(picked().getByTestId('switcher-row-title')).toHaveText('Terminal 1')
  await page.keyboard.up(HOLD)
  await expectCardOpen(page, 'Terminal 1')
  // No J reached a shell.
  for (const title of ['Terminal 1', 'Terminal 2', 'Terminal 3']) {
    await page.getByTestId('workspace-terminal').filter({ hasText: title }).click()
    await expectCardOpen(page, title)
    const text = await cardView(page).evaluate((el) => {
      const host = el.querySelector('[data-testid=terminal]') as
        | (HTMLElement & {
            __xterm?: {
              buffer: {
                active: {
                  getLine(y: number): { translateToString(t: boolean): string } | undefined
                  length: number
                }
              }
            }
          })
        | null
      const buffer = host?.__xterm?.buffer.active
      if (!buffer) return ''
      const rows: string[] = []
      for (let y = 0; y < buffer.length; y++)
        rows.push(buffer.getLine(y)?.translateToString(true) ?? '')
      return rows.join('\n')
    })
    expect(text).not.toMatch(/[jJ]\s*$/m)
  }
})
