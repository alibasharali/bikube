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
  NEW_SHELL,
  SHORTCUTS,
  splitDown,
  splitRight,
  zoomPane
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

// S2, S6: what was running is listed again at launch, each terminal starting when it is first
// shown; only the active workspace's open terminal starts at once (#84 D1–D4, D9).

/** Writes the settings file with Reopen at launch on (and its offer answered). */
function reopenOn(extra: Record<string, unknown> = {}): void {
  writeFileSync(
    settingsPath(),
    JSON.stringify({ version: 1, settings: { reopenAtLaunch: true, reopenAsked: true, ...extra } })
  )
}

/** The sidebar tree's running terminals, by title. */
const treeTitles = (): Locator => page.getByTestId('workspace-terminal-title')

/** Terminal `title`'s row in the sidebar tree. */
const treeRow = (title: string): Locator =>
  page
    .getByTestId('workspace-terminal')
    .filter({ has: page.getByTestId('workspace-terminal-title').getByText(title, { exact: true }) })

/** Row `title` is listed `Not started` (#84 D3). */
async function expectNotStarted(title: string): Promise<void> {
  await expect(treeRow(title)).toHaveAttribute('data-pending', 'true')
  await expect(treeRow(title).getByTestId('workspace-terminal-activity')).toHaveAttribute(
    'aria-label',
    'Not started'
  )
}

/** Row `title` is listed running, its pending mark gone. */
async function expectStarted(title: string): Promise<void> {
  await expect(treeRow(title)).not.toHaveAttribute('data-pending', 'true')
  await expect(treeRow(title).getByTestId('workspace-terminal-activity')).toHaveAttribute(
    'aria-label',
    'Running'
  )
}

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

test('#84 AC1: a running card is listed Not started at launch and starts when clicked', async () => {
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
  await expect(treeTitles()).toHaveText(['A'])
  await expectNotStarted('A')
  // Nothing spawned for it.
  await page.waitForTimeout(1500)
  await expect(status('A')).toHaveText('Stopped')
  await expect(status('B')).toHaveText('Stopped')
  await expect(cardView(page)).toHaveCount(0)
  await treeRow('A').click()
  await expectCardOpen(page, 'A')
  await expectStarted('A')
  await backToBoard(page)
  await expect(status('A')).toHaveText('Running')
})

test('#84 AC2: a Claude Code card resumes its conversation once its row is clicked', async () => {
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
  await expectNotStarted('Agent')
  await page.waitForTimeout(1500)
  expect(claudeLogLines(fake.log)).toHaveLength(1)
  await expect(cardView(page)).toHaveCount(0)
  await expect(status('Agent')).toHaveText('Stopped')
  await treeRow('Agent').click()
  await expectCardOpen(page, 'Agent')
  await expect.poll(() => claudeLogLines(fake.log)).toHaveLength(2)
  expect(claudeLogLines(fake.log)[1]).toContain(`--resume ${id}`)
})

test('#84 AC3: a Custom card runs its command again after its kept output', async () => {
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await runningCard('Job', 'echo reopened-ok; exec sleep 100')
  await quitAndLaunch(1)
  await expectNotStarted('Job')
  await card('Job').getByTestId('card-open').click()
  await expectCardOpen(page, 'Job')
  await expect
    .poll(async () => belowSeparator(await bufferLines()).join(' '))
    .toContain('reopened-ok')
  expect((await bufferLines()).some((l) => l.startsWith('── Previous output ·'))).toBe(true)
})

test('#84 AC4: named shells, the Orchestrator and a temporary terminal in its folder; no trigger', async () => {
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
  // A trigger running at quit is never reopened (D1.2).
  await page.getByTestId('shell-add').click()
  await page.getByTestId('shell-type-trigger').check()
  await page.getByTestId('shell-name').fill('Build')
  await page.getByTestId('shell-command').fill('sleep 100')
  await page.getByTestId('shell-submit').click()
  await expect(page.getByTestId('shell-dialog')).toHaveCount(0)
  await shellRow('Build').getByTestId('shell-open').click()
  await expect(shellRow('Build')).toHaveAttribute('data-running', 'true')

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
  // Terminal 2, shown before it, takes its place.
  await expectCardOpen(page, 'Terminal 2')
  // The board in view at quit, so nothing starts at launch.
  await backToBoard(page)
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

  await quitAndLaunch(4)
  await expect(treeTitles()).toHaveText(['Orchestrator', 'Dev', 'Terminal 2'])
  for (const title of ['Orchestrator', 'Dev', 'Terminal 2']) await expectNotStarted(title)
  await showShells(page)
  await page.waitForTimeout(1500)
  expect(claudeLogLines(fake.log)).toHaveLength(1)
  await expect(shellRow('Dev')).toHaveAttribute('data-running', 'false')
  await expect(shellRow('Idle')).toHaveAttribute('data-running', 'false')
  await expect(shellRow('Build')).toHaveAttribute('data-running', 'false')
  await treeRow('Orchestrator').click()
  await expectCardOpen(page, 'Orchestrator')
  await expect.poll(() => claudeLogLines(fake.log)).toHaveLength(2)
  expect(claudeLogLines(fake.log)[1]).toContain(`--resume ${id}`)
  await treeRow('Dev').click()
  await expectCardOpen(page, 'Dev')
  await expect(shellRow('Dev')).toHaveAttribute('data-running', 'true')
  await treeRow('Terminal 2').click()
  await expectCardOpen(page, 'Terminal 2')
  await run('pwd')
  await expect.poll(bufferLines).toContain('/tmp')
})

test('#84 AC9: after main is killed, the running card is listed again and runs once clicked', async () => {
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
  await expectNotStarted('A')
  await treeRow('A').click()
  await expectCardOpen(page, 'A')
  await expectStarted('A')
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
  await expect(treeTitles()).toHaveText(['A'])
  await expectNotStarted('A')
  await expect(card('A').getByTestId('card-in-window')).toHaveCount(0)
  await expect(card('B')).toHaveCount(0)
  await treeRow('A').click()
  await expectCardOpen(page, 'A')
  await expect(card('A')).toHaveCount(0)
  expect(app!.windows()).toHaveLength(1)
  await backToBoard(page)
  await expect(status('A')).toHaveText('Running')
  await expect(card('A').getByTestId('card-in-window')).toHaveCount(0)
  expect(errors).toEqual([])
})

// S3: each workspace's view, split panes and editor tabs come back too (#84 D1.4, D1.5, D9).

const FIRST_WORKSPACE = process.platform === 'darwin' ? 'Meta+1' : 'Control+1'

/** The `Agent setup` row in the sidebar tree, under workspace `name`. */
const setupRow = (name: string): Locator =>
  page
    .locator('[data-workspace-id]')
    .filter({ has: page.getByTestId('workspace-item').getByText(name, { exact: true }) })
    .getByTestId('workspace-agent-setup')

test('#84 AC5: each workspace comes back to its view, the active one to Agent setup', async () => {
  reopenOn()
  await launch()
  await createWorkspace('P')
  await runningCard('A')
  await card('A').getByTestId('card-open').click()
  await expectCardOpen(page, 'A')
  await createWorkspace('Q')
  await page.getByTestId('toolbar-agent-setup').click()
  await expect(page.getByTestId('agent-setup')).toBeVisible()
  await expect
    .poll(() => (existsSync(sessionPath()) ? readFileSync(sessionPath(), 'utf8') : ''))
    .toContain('"agentSetupOpen":true')

  await quitAndLaunch(1)
  await expect(page.getByTestId('agent-setup')).toBeVisible()
  await expect(setupRow('Q')).toHaveCount(1)
  // Nothing started: A waits under P until P is selected.
  await expectNotStarted('A')
  await page.keyboard.press(FIRST_WORKSPACE)
  await expectCardOpen(page, 'A')
  await expectStarted('A')
  await expect(setupRow('Q')).toHaveCount(1)
  await expect(setupRow('P')).toHaveCount(0)
})

/** The `Message board` row in the sidebar tree, under workspace `name` (#85 D17). */
const messagesRow = (name: string): Locator =>
  page
    .locator('[data-workspace-id]')
    .filter({ has: page.getByTestId('workspace-item').getByText(name, { exact: true }) })
    .getByTestId('workspace-message-board')

test('#85 D17: a workspace comes back to its Message board, its sidebar row too', async () => {
  reopenOn()
  await launch()
  await createWorkspace('M')
  await page.getByTestId('toolbar-message-board').click()
  await expect(page.getByTestId('message-board')).toBeVisible()
  await expect(messagesRow('M')).toHaveCount(1)
  await createWorkspace('N')
  await expect(page.getByTestId('message-board')).toHaveCount(0)
  await page.keyboard.press(FIRST_WORKSPACE)
  await expect(page.getByTestId('message-board')).toBeVisible()
  await expect
    .poll(() => (existsSync(sessionPath()) ? readFileSync(sessionPath(), 'utf8') : ''))
    .toContain('"messagesOpen":true')
  expect(readFileSync(sessionPath(), 'utf8')).toContain('"view":{"kind":"messages"}')

  await restart()
  await expect(page.getByTestId('message-board')).toBeVisible()
  await expect(messagesRow('M')).toHaveCount(1)
  await expect(messagesRow('N')).toHaveCount(0)
})

const panes = (): Locator => cardView(page).getByTestId('pane')

/** Which pane (index in tree order) holds keyboard focus; -1 when none. */
const focusedPaneIndex = (): Promise<number> =>
  page.evaluate(() => {
    const pane = document.activeElement?.closest('[data-testid=card-view] [data-testid=pane]')
    return pane
      ? [...document.querySelectorAll('[data-testid=card-view] [data-testid=pane]')].indexOf(pane)
      : -1
  })

/** Pane `index`'s buffer, one trimmed string per line, wrapped rows joined. */
function paneLines(index: number): Promise<string[]> {
  return page.evaluate((index) => {
    type Line = { isWrapped: boolean; translateToString(trim: boolean): string }
    const host = document
      .querySelectorAll('[data-testid=card-view] [data-testid=pane]')
      [index]?.querySelector('[data-testid=terminal]') as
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
  }, index)
}

/** Each pane's box relative to the card view's, rounded. */
async function paneBoxes(): Promise<number[][]> {
  const view = (await cardView(page).boundingBox())!
  const boxes: number[][] = []
  for (const pane of await panes().all()) {
    const b = (await pane.boundingBox())!
    boxes.push([b.x - view.x, b.y - view.y, b.width, b.height].map(Math.round))
  }
  return boxes
}

test('#84 AC6: split panes come back zoomed, with their ratios and folders', async () => {
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await runningCard('A')
  await card('A').getByTestId('card-open').click()
  await expectCardOpen(page, 'A')
  await splitRight(page)
  await expect(panes()).toHaveCount(2)
  await splitDown(page)
  await expect(panes()).toHaveCount(3)
  await expect.poll(focusedPaneIndex).toBe(2)
  await page.keyboard.type('cd /tmp')
  await page.keyboard.press('Enter')
  // The middle pane focused, its divider moved, then zoomed.
  await panes().nth(1).click()
  await expect.poll(focusedPaneIndex).toBe(1)
  await page.keyboard.press(SHORTCUTS.resizePaneRight)
  await page.keyboard.press(SHORTCUTS.resizePaneRight)
  const before = await paneBoxes()
  await zoomPane(page)
  await expect(cardView(page).getByTestId('pane-zoom')).toHaveText('Zoomed · 3 panes')
  await expect
    .poll(() => {
      if (!existsSync(sessionPath())) return undefined
      const text = readFileSync(sessionPath(), 'utf8')
      return text.includes('"zoomed":true') && text.includes('"directory":"/tmp"')
    })
    .toBe(true)

  await quitAndLaunch(1)
  // The active workspace's open card is the terminal in focus: it starts at launch (D3).
  await expectCardOpen(page, 'A')
  await expectStarted('A')
  await expect(cardView(page).getByTestId('pane-zoom')).toHaveText('Zoomed · 3 panes')
  await zoomPane(page)
  await expect(panes()).toHaveCount(3)
  await expect(cardView(page).getByTestId('pane-zoom')).toHaveCount(0)
  await expect.poll(paneBoxes).toEqual(before)
  await expect.poll(focusedPaneIndex).toBe(1)
  await panes().nth(2).click()
  await expect.poll(focusedPaneIndex).toBe(2)
  await page.keyboard.type('pwd')
  await page.keyboard.press('Enter')
  await expect.poll(() => paneLines(2)).toContain('/tmp')
})

test('#84 AC7: editor tabs come back in order, the active one in Preview, a dirty one from its draft', async () => {
  reopenOn()
  await launch()
  const folder = join(root, 'Proj')
  await createWorkspace('Proj')
  writeFileSync(join(folder, 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(folder, 'README.md'), '# Read me\n')
  writeFileSync(join(folder, 'b.ts'), 'export const b = 2\n')
  // Functions: the page is a new one after the restart.
  const editor = (): Locator => page.getByTestId('file-editor')
  const tabs = (): Locator => editor().getByTestId('file-editor-tab')
  const filesRow = (path: string): Locator =>
    page
      .getByTestId('side-panel')
      .getByTestId('files-tab')
      .locator(`[data-testid=files-row][data-path="${path}"]`)
  for (const path of ['a.ts', 'README.md', 'b.ts']) {
    await page.getByTestId('side-panel').getByTestId('files-refresh').click()
    await filesRow(path).dblclick()
    await expect(tabs().filter({ hasText: path })).toHaveCount(1)
  }
  await editor().locator('.cm-content .cm-line').first().click()
  await page.keyboard.type('unsaved ')
  await expect(tabs().nth(2).getByTestId('file-editor-tab-dirty')).toBeVisible()
  await tabs().nth(1).click()
  await expect(editor().getByTestId('file-editor-preview')).toBeVisible()
  await expect
    .poll(() => (existsSync(sessionPath()) ? readFileSync(sessionPath(), 'utf8') : ''))
    .toContain('"markdown":"preview"')

  await quitAndLaunch(0)
  await expect(editor()).toBeVisible()
  await expect(tabs()).toHaveCount(3)
  await expect(tabs().nth(0)).toContainText('a.ts')
  await expect(tabs().nth(1)).toContainText('README.md')
  await expect(tabs().nth(2)).toContainText('b.ts')
  await expect(tabs().nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(editor().getByTestId('file-editor-preview').locator('h1')).toHaveText('Read me')
  await expect(tabs().nth(2).getByTestId('file-editor-tab-dirty')).toBeVisible()
  await expect(tabs().nth(0).getByTestId('file-editor-tab-dirty')).toHaveCount(0)
  await tabs().nth(2).click()
  await expect(editor().locator('.cm-content')).toContainText('unsaved')
  expect(readFileSync(join(folder, 'b.ts'), 'utf8')).toBe('export const b = 2\n')
})

// S4: the one-time prompt at the launch after a quit with the setting off and never asked (#84 D8).

test('#84 AC10: the one-time prompt, its three answers, and autostart held until answered', async () => {
  test.setTimeout(180_000)
  env = { ...(process.env as Record<string, string>), BIKUBE_E2E_REOPEN_PROMPT: '1' }
  const prompt = (): Locator => page.getByTestId('reopen-prompt')
  const autoRunning = (): Promise<string | null> =>
    shellRow('Auto').getByTestId('shell-open').getAttribute('data-running')
  const tabs = (): Locator => page.getByTestId('file-editor').getByTestId('file-editor-tab')
  /** The settings file with the prompt's keys removed, as if never asked. */
  const neverAsked = (): void => {
    const settings = savedSettings()
    delete settings['reopenAtLaunch']
    delete settings['reopenAsked']
    writeFileSync(settingsPath(), JSON.stringify({ version: 1, settings }))
  }
  /** Behind the open prompt: A Stopped and the autostart shell not started. */
  const heldBehind = async (): Promise<void> => {
    await expect(prompt()).toBeVisible()
    await page.waitForTimeout(1500)
    await expect(status('A')).toHaveText('Stopped')
    expect(await autoRunning()).not.toBe('true')
  }

  await launch()
  await createWorkspace('Proj')
  const folder = join(root, 'Proj')
  writeFileSync(join(folder, 'a.ts'), 'export const a = 1\n')
  await showShells(page)
  await page.getByTestId('shell-add').click()
  await page.getByTestId('shell-name').fill('Auto')
  await page.getByTestId('shell-command').fill('exec sleep 100')
  await page.getByTestId('shell-autostart').check()
  await page.getByTestId('shell-submit').click()
  await expect(page.getByTestId('shell-dialog')).toHaveCount(0)
  expect(await autoRunning()).not.toBe('true')
  await runningCard('A')
  await page.getByTestId('side-panel-tab-files').click()
  await page.getByTestId('side-panel').getByTestId('files-refresh').click()
  await page
    .getByTestId('side-panel')
    .locator('[data-testid=files-row][data-path="a.ts"]')
    .dblclick()
  await expect(tabs()).toHaveCount(1)
  await showShells(page)
  await expect
    .poll(() => (existsSync(sessionPath()) ? readFileSync(sessionPath(), 'utf8') : ''))
    .toContain('a.ts')

  // Run 1: Reopen (Enter) lists A Not started, opens the tab and turns the setting on.
  await quitAndLaunch(1)
  await expect(prompt().getByText('Reopen what was open when Bikube quit?')).toBeVisible()
  await expect(prompt().getByText('1 terminal and 1 file', { exact: true })).toBeVisible()
  await heldBehind()
  await page.keyboard.press('Enter')
  await expect(prompt()).toHaveCount(0)
  await expect(tabs()).toHaveCount(1)
  await expect(tabs().first()).toContainText('a.ts')
  // The editor view is back in front; A is listed, not started (its sidebar tree row).
  await expectNotStarted('A')
  await expect.poll(autoRunning).toBe('true')
  await expect.poll(savedSettings).toMatchObject({ reopenAtLaunch: true, reopenAsked: true })

  // Run 2: Not now (Esc) leaves A Stopped, starts the autostart shell and asks again next time.
  await expect.poll(() => recordedRunning()?.length ?? 0).toBe(2)
  await app?.close()
  neverAsked()
  await launch()
  await expect(prompt().getByText('2 terminals and 1 file', { exact: true })).toBeVisible()
  await heldBehind()
  await page.keyboard.press('Escape')
  await expect(prompt()).toHaveCount(0)
  await expect.poll(autoRunning).toBe('true')
  await page.waitForTimeout(1500)
  await expect(status('A')).toHaveText('Stopped')
  expect(savedSettings()).not.toHaveProperty('reopenAsked')
  expect(savedSettings()).not.toHaveProperty('reopenAtLaunch')
  await quitAndLaunch(1)
  await expect(prompt().getByText('1 terminal', { exact: true })).toBeVisible()

  // A quit with the prompt still open keeps the record: it asks again.
  await heldBehind()
  await restart()
  await expect(prompt().getByText('1 terminal', { exact: true })).toBeVisible()

  // Run 3: Don't ask again leaves A Stopped, deletes the record and never asks again.
  await heldBehind()
  await prompt().getByTestId('reopen-prompt-never').click()
  await expect(prompt()).toHaveCount(0)
  await expect.poll(() => existsSync(sessionPath())).toBe(false)
  await expect.poll(() => savedSettings()['reopenAsked']).toBe(true)
  expect(savedSettings()).not.toHaveProperty('reopenAtLaunch')
  await expect.poll(autoRunning).toBe('true')
  await expect(status('A')).toHaveText('Stopped')
  await restart()
  await expect(page.getByTestId('board')).toBeVisible()
  await page.waitForTimeout(1500)
  await expect(prompt()).toHaveCount(0)
  expect(existsSync(sessionPath())).toBe(false)
})

test('#84 AC15: a pending terminal survives another quit; closed from its row, it is gone', async () => {
  reopenOn()
  await launch()
  await createWorkspace('Proj')
  await runningCard('A')
  await page.keyboard.press(NEW_SHELL)
  await expectCardOpen(page, 'Terminal 1')
  await backToBoard(page)
  await quitAndLaunch(2)
  await expectNotStarted('A')
  await expectNotStarted('Terminal 1')

  // Quit again without opening either: both are listed again.
  await restart()
  await expectNotStarted('A')
  await expectNotStarted('Terminal 1')
  await page.waitForTimeout(1500)
  await expect(status('A')).toHaveText('Stopped')

  // Closed from their rows: forgotten without starting, the temporary shell removed.
  for (const title of ['A', 'Terminal 1']) {
    await treeRow(title).hover()
    await page
      .getByTestId('workspace-terminals')
      .locator('li')
      .filter({ has: treeRow(title) })
      .getByTestId('workspace-terminal-close')
      .click()
    await expect(treeRow(title)).toHaveCount(0)
  }
  await expect(status('A')).toHaveText('Stopped')
  await expect.poll(() => recordedRunning()?.length ?? 0).toBe(0)
  await restart()
  await expect(page.getByTestId('board')).toBeVisible()
  await page.waitForTimeout(1500)
  await expect(treeTitles()).toHaveCount(0)
  await expect(status('A')).toHaveText('Stopped')
})
