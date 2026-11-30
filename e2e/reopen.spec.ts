import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backToBoard, expectCardOpen, expectStatusOnBoard } from './card-view'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// Reopen at launch (#84): the setting, and the record in `<userData>/bikube-session.json` (S1).
// Each test restarts by closing the app and launching again on the same data directory.

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let root: string

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bikube-reopen-'))
  dataDir = newDataDir()
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
})

async function launch(): Promise<void> {
  ;({ app, page } = await launchApp({ dataDir }))
}

async function restart(): Promise<void> {
  await app?.close()
  await launch()
}

const settingsPath = (): string => join(dataDir, 'bikube-settings.json')
const sessionPath = (): string => join(dataDir, 'bikube-session.json')

/** The settings file's `settings` object, `{}` with no file. */
const savedSettings = (): Record<string, unknown> =>
  existsSync(settingsPath())
    ? (JSON.parse(readFileSync(settingsPath(), 'utf8')) as { settings: Record<string, unknown> })
        .settings
    : {}

/** The record's running ids across workspaces, null with no file. */
function recordedRunning(): string[] | null {
  if (!existsSync(sessionPath())) return null
  const record = JSON.parse(readFileSync(sessionPath(), 'utf8')) as {
    workspaces: Record<string, { running: { id: string }[] }>
  }
  return Object.values(record.workspaces).flatMap((w) => w.running.map((r) => r.id))
}

const dialog = (): Locator => page.getByTestId('settings-dialog')
const reopenSwitch = (): Locator => dialog().getByTestId('settings-reopen-at-launch')

async function openGeneral(): Promise<void> {
  await page.getByTestId('settings-open').click()
  await dialog().getByTestId('settings-section-general').click()
}

async function closeSettings(): Promise<void> {
  await dialog().getByTestId('settings-done').click()
  await expect(dialog()).toHaveCount(0)
}

async function createWorkspace(name: string): Promise<void> {
  const dir = join(root, name)
  mkdirSync(dir)
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(dir)
  await page.getByTestId('workspace-name').fill(name)
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
}

/** Creates card `title` in the first column (it opens running), then goes back to the board. */
async function runningCard(title: string): Promise<void> {
  await page.getByTestId('column').first().getByTestId('new-card').click()
  await page.getByTestId('new-card-input').fill(title)
  await page.getByTestId('new-card-input').press('Enter')
  await expectCardOpen(page, title)
  await backToBoard(page)
  await expect(page.getByTestId('board')).toBeVisible()
}

/** Card `title` on the board. */
const card = (title: string): Locator =>
  page
    .getByTestId('card')
    .filter({ has: page.getByTestId('card-title').getByText(title, { exact: true }) })

test('#84 AC8: off by default; turning it off deletes the record and nothing reopens', async () => {
  await launch()
  await openGeneral()
  await expect(dialog().getByText('Reopen terminals and tabs at launch')).toBeVisible()
  await expect(
    dialog().getByText(
      'Cards, shells and terminals that were running start again, with their panes, views and editor tabs.'
    )
  ).toBeVisible()
  await expect(reopenSwitch()).not.toBeChecked()
  expect(savedSettings()).not.toHaveProperty('reopenAtLaunch')

  // On, with a running card: the record names it.
  await reopenSwitch().check()
  await expect.poll(() => savedSettings()['reopenAtLaunch']).toBe(true)
  expect(savedSettings()['reopenAsked']).toBe(true)
  await closeSettings()
  await createWorkspace('Proj')
  await runningCard('A')
  await expect.poll(() => recordedRunning()?.length ?? 0).toBe(1)

  // Off: the record is gone, and stays gone through a quit.
  await openGeneral()
  await reopenSwitch().uncheck()
  await expect.poll(() => existsSync(sessionPath())).toBe(false)
  await expect.poll(() => savedSettings()).not.toHaveProperty('reopenAtLaunch')
  expect(savedSettings()['reopenAsked']).toBe(true)
  await closeSettings()
  await restart()
  expect(existsSync(sessionPath())).toBe(false)
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(page.getByTestId('card-view')).toHaveCount(0)
  await expectStatusOnBoard(page, 'A', 'Stopped')
  await page.waitForTimeout(1500)
  expect(existsSync(sessionPath())).toBe(false)
})

test('#84 AC12: the record is never synced, and its file is 0600', async () => {
  const syncFolder = join(root, 'sync')
  mkdirSync(syncFolder)
  writeFileSync(
    settingsPath(),
    JSON.stringify({
      version: 1,
      settings: { reopenAtLaunch: true, reopenAsked: true, syncFolder }
    })
  )
  await launch()
  await createWorkspace('Proj')
  await runningCard('A')
  await expect.poll(() => recordedRunning()?.length ?? 0).toBe(1)
  await expect(card('A')).toHaveCount(1)
  await app?.close()
  app = undefined

  expect(statSync(sessionPath()).mode & 0o777).toBe(0o600)
  const record = JSON.parse(readFileSync(sessionPath(), 'utf8')) as Record<string, unknown>
  expect(record).toMatchObject({ version: 1 })
  expect(recordedRunning()).toHaveLength(1)
  const files = [join(dataDir, 'bikube-state.json'), join(syncFolder, 'bikube-board.json')]
  for (const file of files) {
    expect(existsSync(file), file).toBe(true)
    const text = readFileSync(file, 'utf8')
    for (const key of ['"running"', '"kind":"card"', '"agentSetupOpen"', '"layout"'])
      expect(text, `${file} ${key}`).not.toContain(key)
  }
})
