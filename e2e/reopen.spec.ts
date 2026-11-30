import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  backToBoard,
  belowSeparator,
  cardView,
  closeCard,
  expectCardOpen,
  expectStatusOnBoard,
  NEW_SHELL
} from './card-view'
import { claudeLogLines, fakeClaudeHome } from './fake-claude'
import { showShells } from './shells-tab'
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
  env = undefined
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
})

let env: Record<string, string> | undefined

async function launch(): Promise<void> {
  ;({ app, page } = await launchApp({ dataDir, ...(env && { env }) }))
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

/**
 * Creates card `title` in the first column (it opens running), then goes back to the board; a
 * Custom card typing `command` when given.
 */
async function runningCard(title: string, command?: string): Promise<void> {
  await page.getByTestId('column').first().getByTestId('new-card').click()
  await page.getByTestId('new-card-input').fill(title)
  if (command === undefined) {
    await page.getByTestId('new-card-input').press('Enter')
  } else {
    await page.getByTestId('new-card-startup').selectOption({ label: 'Custom…' })
    await page.getByTestId('new-card-command').fill(command)
    await page.getByTestId('new-card-command').press('Enter')
  }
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

// S2: what was running starts again at launch, one terminal at a time (#84 D1–D4, D9).

/** Writes the settings file with Reopen at launch on (and its offer answered). */
function reopenOn(extra: Record<string, unknown> = {}): void {
  writeFileSync(
    settingsPath(),
    JSON.stringify({ version: 1, settings: { reopenAtLaunch: true, reopenAsked: true, ...extra } })
  )
}

/** The sidebar tree's running terminals, by title. */
const treeTitles = (): Locator => page.getByTestId('workspace-terminal-title')

/** Named shell `name`'s row in the Shells tab. */
const shellRow = (name: string): Locator =>
  page.locator(`[data-testid="shell"][data-shell-name="${name}"]`)

const status = (title: string): Locator => card(title).getByTestId('card-status-label')

/** The open view's terminal buffer, one trimmed string per line, wrapped rows joined. */
function bufferLines(): Promise<string[]> {
  return page.evaluate(() => {
    type Line = { isWrapped: boolean; translateToString(trim: boolean): string }
    const host = document.querySelector('[data-testid=card-view] [data-testid=terminal]') as
      | (HTMLElement & {
          __xterm?: { buffer: { active: { length: number; getLine(i: number): Line | undefined } } }
        })
      | null
    const buffer = host?.__xterm?.buffer.active
    if (!buffer) return []
    const rows: string[] = []
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i)
      const next = buffer.getLine(i + 1)
      const text = line?.translateToString(!next?.isWrapped) ?? ''
      if (line?.isWrapped && rows.length > 0) rows[rows.length - 1] += text
      else rows.push(text)
    }
    return rows.map((r) => r.trim())
  })
}

/** Types a line into the open view's focused terminal and presses Enter. */
async function run(line: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.activeElement?.closest('[data-testid=card-view] [data-testid=terminal]') != null
      )
    )
    .toBe(true)
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

/** Quits once the record names `count` running terminals, then launches again. */
async function quitAndLaunch(count: number): Promise<void> {
  await expect.poll(() => recordedRunning()?.length ?? 0).toBe(count)
  await restart()
}

test('#84 AC1: a running card starts again at launch, a Stopped one stays Stopped', async () => {
  reopenOn({ confirmClose: false })
  await launch()
  await createWorkspace('Proj')
  await runningCard('A')
  await runningCard('B')
  await card('B').getByTestId('card-open').click()
  await expectCardOpen(page, 'B')
  await closeCard(page)
  await backToBoard(page)
  await expect(status('B')).toHaveText('Stopped')
  await expect(status('A')).toHaveText('Running')

  await quitAndLaunch(1)
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(status('A')).toHaveText('Running')
  await expect(treeTitles()).toHaveText(['A'])
  await expect(status('B')).toHaveText('Stopped')
  await expect(cardView(page)).toHaveCount(0)
})

test('#84 AC2: a Claude Code card resumes its conversation without being opened', async () => {
  const fake = fakeClaudeHome(root)
  env = { ...fake.env, BIKUBE_HOME_DIR: fake.home }
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await page.getByTestId('column').first().getByTestId('new-card').click()
  await page.getByTestId('new-card-input').fill('Agent')
  await page.getByTestId('new-card-startup').selectOption({ label: 'Claude Code' })
  await page.getByTestId('new-card-input').press('Enter')
  await expectCardOpen(page, 'Agent')
  await expect.poll(() => claudeLogLines(fake.log)).toHaveLength(1)
  const id = /--session-id (\S+)/.exec(claudeLogLines(fake.log)[0]!)?.[1]
  expect(id).toBeTruthy()
  // A line sent: the fake claude reports its session, so the card resumes it from now on.
  await run('hello')
  await expect
    .poll(() => readFileSync(join(dataDir, 'bikube-state.json'), 'utf8'))
    .toContain('"claudeStarted":true')
  await backToBoard(page)

  await quitAndLaunch(1)
  await expect.poll(() => claudeLogLines(fake.log)).toHaveLength(2)
  expect(claudeLogLines(fake.log)[1]).toContain(`--resume ${id}`)
  await expect(cardView(page)).toHaveCount(0)
  await expect(status('Agent')).toHaveText('Running')
})

test('#84 AC3: a Custom card runs its command again after its kept output', async () => {
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await runningCard('Job', 'echo reopened-ok; exec sleep 100')
  await quitAndLaunch(1)
  await expect(status('Job')).toHaveText('Running')
  await card('Job').getByTestId('card-open').click()
  await expectCardOpen(page, 'Job')
  await expect
    .poll(async () => belowSeparator(await bufferLines()).join(' '))
    .toContain('reopened-ok')
  expect((await bufferLines()).some((l) => l.startsWith('── Previous output ·'))).toBe(true)
})

test('#84 AC4: named shells, the Orchestrator and a temporary terminal in its folder', async () => {
  const fake = fakeClaudeHome(root)
  env = { ...fake.env, BIKUBE_HOME_DIR: fake.home }
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await showShells(page)
  for (const name of ['Dev', 'Idle']) {
    await page.getByTestId('shell-add').click()
    await page.getByTestId('shell-name').fill(name)
    await page.getByTestId('shell-submit').click()
    await expect(page.getByTestId('shell-dialog')).toHaveCount(0)
  }
  await shellRow('Dev').getByTestId('shell-open').click()
  await expectCardOpen(page, 'Dev')
  await backToBoard(page)

  // The Orchestrator, with its conversation reported.
  await page.getByTestId('toolbar-orchestrator').click()
  await expectCardOpen(page, 'Orchestrator')
  await expect.poll(() => claudeLogLines(fake.log)).toHaveLength(1)
  const id = /--session-id (\S+)/.exec(claudeLogLines(fake.log)[0]!)?.[1]
  await run('hello')
  await expect
    .poll(() => readFileSync(join(dataDir, 'bikube-state.json'), 'utf8'))
    .toContain('"claudeStarted":true')

  // Terminal 2 in /tmp; Terminal 1 gone, so the name is kept, not renumbered.
  await page.keyboard.press(NEW_SHELL)
  await expectCardOpen(page, 'Terminal 1')
  await page.keyboard.press(NEW_SHELL)
  await expectCardOpen(page, 'Terminal 2')
  await run('cd /tmp')
  await page
    .getByTestId('workspace-terminal')
    .filter({ has: page.getByTestId('workspace-terminal-title').getByText('Terminal 1') })
    .click()
  await expectCardOpen(page, 'Terminal 1')
  await run('exit')
  await expect(cardView(page)).toHaveCount(0)
  await expect
    .poll(() => {
      if (!existsSync(sessionPath())) return undefined
      const record = JSON.parse(readFileSync(sessionPath(), 'utf8')) as {
        workspaces: Record<string, { running: { name?: string; directory?: string }[] }>
      }
      return Object.values(record.workspaces)
        .flatMap((w) => w.running)
        .find((r) => r.name === 'Terminal 2')?.directory
    })
    .toBe('/tmp')

  await quitAndLaunch(3)
  await expect(treeTitles()).toHaveText(['Orchestrator', 'Dev', 'Terminal 2'])
  await expect.poll(() => claudeLogLines(fake.log)).toHaveLength(2)
  expect(claudeLogLines(fake.log)[1]).toContain(`--resume ${id}`)
  await showShells(page)
  await expect(shellRow('Dev')).toHaveAttribute('data-running', 'true')
  await expect(shellRow('Idle')).toHaveAttribute('data-running', 'false')
  await page
    .getByTestId('workspace-terminal')
    .filter({ has: page.getByTestId('workspace-terminal-title').getByText('Terminal 2') })
    .click()
  await expectCardOpen(page, 'Terminal 2')
  await run('pwd')
  await expect.poll(bufferLines).toContain('/tmp')
})

test('#84 AC9: after main is killed, the running card starts again', async () => {
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await runningCard('A')
  await expect.poll(() => recordedRunning()?.length ?? 0).toBe(1)
  await page.waitForTimeout(2000)
  app!.process().kill('SIGKILL')
  await expect.poll(() => app!.process().exitCode !== null || app!.process().killed).toBe(true)
  app = undefined

  await launch()
  await expect(status('A')).toHaveText('Running')
})

test("#84 AC11: a card window's card comes back on the board; a deleted card is skipped", async () => {
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await runningCard('A')
  await runningCard('B')
  const opened = app!.waitForEvent('window')
  await card('A').getByTestId('card-menu').click()
  await page.getByTestId('card-menu-open-window').click()
  const window = await opened
  await expect(window.getByTestId('card-view')).toHaveAttribute('aria-label', 'A')
  await expect.poll(() => recordedRunning()?.length ?? 0).toBe(2)
  await app!.close()
  app = undefined

  // B is deleted meanwhile (as sync or another run would).
  const statePath = join(dataDir, 'bikube-state.json')
  const saved = JSON.parse(readFileSync(statePath, 'utf8')) as {
    state: { workspaces: { cards: { title: string }[] }[] }
  }
  saved.state.workspaces[0]!.cards = saved.state.workspaces[0]!.cards.filter((c) => c.title !== 'B')
  writeFileSync(statePath, JSON.stringify(saved))
  const errors: string[] = []

  await launch()
  page.on('pageerror', (e) => errors.push(e.message))
  await expect(status('A')).toHaveText('Running')
  await expect(card('A').getByTestId('card-in-window')).toHaveCount(0)
  await expect(card('B')).toHaveCount(0)
  expect(app!.windows()).toHaveLength(1)
  await expect(treeTitles()).toHaveText(['A'])
  expect(errors).toEqual([])
})
