import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EVENT_FIRST_PROMPT } from '../src/core/events'
import { backToBoard, expectCardOpen, openTerminal, splitRight } from './card-view'
import { fakeAgentsHome, type FakeAgentsHome } from './fake-agents'
import { claudeLogLines } from './fake-claude'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// Scheduled events and the app's notifications: the side panel's Events tab (the dialog and its
// refusals, Run now starting the fake `claude` in a background terminal with the event's first
// prompt and guide, its result, Stop, the switch, delete), an event starting by itself when its
// schedule comes due (the page's clock moved on), and `board notify` under the sidebar's bell
// (the badge, the list, a button's command run in a new background terminal, dismissing, kept
// across a restart). The fake `claude` runs on the login PATH of a fake home.

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let root: string
let repo: string
let fake: FakeAgentsHome

test.beforeEach(() => {
  dataDir = newDataDir()
  root = mkdtempSync(join(tmpdir(), 'bikube-events-'))
  repo = join(root, 'proj')
  mkdirSync(repo)
  fake = fakeAgentsHome(root)
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
  rmSync(root, { recursive: true, force: true })
})

async function launch(extra: Record<string, string> = {}): Promise<void> {
  ;({ app, page } = await launchApp({
    dataDir,
    env: { ...fake.env, BIKUBE_HOME_DIR: fake.home, ...extra }
  }))
}

async function createWorkspace(name = 'Proj'): Promise<void> {
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(repo)
  await page.getByTestId('workspace-name').fill(name)
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
}

type Json = Record<string, unknown>

const readJson = (file: string): Json | null =>
  existsSync(join(dataDir, file))
    ? (JSON.parse(readFileSync(join(dataDir, file), 'utf8')) as Json)
    : null

interface SavedEvent {
  name: string
  enabled: boolean
  catchUp?: boolean
  runs: { outcome: string }[]
}

const savedEvents = (): SavedEvent[] =>
  Object.values((readJson('bikube-events.json')?.workspaces ?? {}) as Json).flat() as SavedEvent[]
const savedNotifications = (): { read: boolean }[] =>
  (readJson('bikube-notifications.json')?.notifications ?? []) as { read: boolean }[]

const eventRow = (name: string): Locator =>
  page.locator(`[data-testid=event][data-event-name="${name}"]`)

/** Adds an event from the Events tab's dialog, on the schedule the dialog opens with. */
async function addEvent(name: string, prompt: string): Promise<void> {
  await page.getByTestId('side-panel-tab-events').click()
  await page.getByTestId('event-add').click()
  await page.getByTestId('event-name').fill(name)
  await page.getByTestId('event-prompt').fill(prompt)
  await page.getByTestId('event-submit').click()
  await expect(page.getByTestId('event-dialog')).toHaveCount(0)
}

const terminalFocused = (): Promise<boolean> =>
  page.evaluate(
    () => document.activeElement?.closest('[data-testid=card-view] [data-testid=terminal]') != null
  )

/** Types a line into the focused terminal and presses Enter. */
async function run(line: string): Promise<void> {
  await expect.poll(terminalFocused).toBe(true)
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

const sidebarTitles = (): Locator => page.getByTestId('workspace-terminal-title')

test('an event is set up in the Events tab, runs in the background and shows its result', async () => {
  const hookLog = join(root, 'hook.txt')
  await launch({ FAKE_CLAUDE_HOOK_LOG: hookLog })
  await createWorkspace()
  await page.getByTestId('side-panel-tab-events').click()
  await expect(page.getByTestId('events-empty')).toContainText('No events yet.')

  // The dialog refuses a missing name, a bad cron expression and a missing prompt.
  await page.getByTestId('event-add').click()
  await page.getByTestId('event-submit').click()
  await expect(page.getByTestId('event-error-name')).toHaveText('Name is required')
  await page.getByTestId('event-name').fill('Nightly')
  await page.getByTestId('event-schedule-kind').selectOption('cron')
  await page.getByTestId('event-schedule-cron').fill('61 * * * *')
  await expect(page.getByTestId('event-error-schedule')).toHaveText('"61" is not a valid minute')
  await page.getByTestId('event-schedule-kind').selectOption('daily')
  await expect(page.getByTestId('event-next')).toContainText('Next:')
  await page.getByTestId('event-submit').click()
  await expect(page.getByTestId('event-error-prompt')).toHaveText('A prompt is required')
  await page.getByTestId('event-prompt').fill('Say hello to the reviewer.')
  await page.getByTestId('event-submit').click()
  await expect(page.getByTestId('event-dialog')).toHaveCount(0)

  const row = eventRow('Nightly')
  await expect(row).toHaveAttribute('data-state', 'on')
  await expect(row.getByTestId('event-schedule')).toContainText('Every day at 09:00')
  await expect(row.getByTestId('event-next-run')).toContainText('next in')
  await expect(row.getByTestId('event-result')).toHaveText('Never ran')
  expect(savedEvents()).toMatchObject([
    { name: 'Nightly', schedule: '0 9 * * *', agent: 'claude', enabled: true, runs: [] }
  ])

  // Run now: the fake claude starts in the background with the event's first prompt, and its
  // SessionStart hook prints the event's guide with the prompt.
  await row.getByTestId('event-run').click()
  await expect(row).toHaveAttribute('data-state', 'running')
  await expect(page.getByTestId('events-running')).toHaveText('1')
  await expect
    .poll(() => claudeLogLines(fake.log).at(-1) ?? '')
    .toMatch(
      new RegExp(
        `--session-id [0-9a-f-]{36} ${EVENT_FIRST_PROMPT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
      )
    )
  await expect
    .poll(() => (existsSync(hookLog) ? readFileSync(hookLog, 'utf8') : ''))
    .toContain('## This run\n\nSay hello to the reviewer.\n')
  expect(readFileSync(hookLog, 'utf8')).toContain('the scheduled event "Nightly"')
  // In the background: no row in the sidebar tree until it is opened.
  await expect(sidebarTitles()).toHaveCount(0)

  // Its name opens its terminal while it runs; the agent ending reports the run done.
  await row.getByTestId('event-open').click()
  await expectCardOpen(page, 'Event: Nightly')
  await expect(sidebarTitles()).toHaveText(['Event: Nightly'])
  await run('go on')
  await expect(row.getByTestId('event-result')).toHaveAttribute('data-outcome', 'done')
  await expect(row.getByTestId('event-result')).toContainText('Done')
  await expect(page.getByTestId('events-running')).toHaveCount(0)
  await expect.poll(() => savedEvents()[0]?.runs?.[0]?.outcome).toBe('done')
  await backToBoard(page)

  // The switch turns its schedule off; Run now still runs it, and Stop ends that run.
  await row.getByTestId('event-enabled').uncheck({ force: true })
  await expect(row.getByTestId('event-next-run')).toHaveText('Off')
  await expect.poll(() => savedEvents()[0]?.enabled).toBe(false)
  await row.getByTestId('event-run').click()
  await expect(row).toHaveAttribute('data-state', 'running')
  await row.getByTestId('event-stop').click()
  await expect(row.getByTestId('event-result')).toHaveAttribute('data-outcome', 'stopped')
  await expect(row.getByTestId('event-history').locator('.event-history-dot')).toHaveCount(2)
  // A stopped run that failed nothing sends no notification.
  await expect(page.getByTestId('notification-badge')).toHaveCount(0)

  // Edit keeps its runs; Delete removes it.
  await row.getByTestId('event-menu').click()
  await page.getByTestId('event-menu-edit').click()
  await expect(page.getByTestId('event-prompt')).toHaveValue('Say hello to the reviewer.')
  await page.getByTestId('event-name').fill('Morning check')
  await page.getByTestId('event-submit').click()
  const renamed = eventRow('Morning check')
  await expect(renamed.getByTestId('event-result')).toHaveAttribute('data-outcome', 'stopped')
  await renamed.getByTestId('event-menu').click()
  await page.getByTestId('event-menu-delete').click()
  await page.getByTestId('confirm-delete').click()
  await expect(page.getByTestId('events-empty')).toBeVisible()
  await expect.poll(savedEvents).toEqual([])
})

test('a run that fails or asks tells the user under the bell; a turn that ends is done', async () => {
  await launch()
  await createWorkspace()
  await addEvent('Sweep', 'Review the pull requests.')
  const row = eventRow('Sweep')

  // From an extra pane of the run's terminal, as the agent's own `board` calls would come.
  await row.getByTestId('event-run').click()
  await row.getByTestId('event-open').click()
  await expectCardOpen(page, 'Event: Sweep')
  await splitRight(page)
  await expect(page.getByTestId('pane')).toHaveCount(2)
  await run(`board status . 'Checking 3 pull requests'`)
  await expect(row.getByTestId('event-summary')).toHaveText('Checking 3 pull requests')
  await run(`board event failed 'gh is not logged in'`)
  await expect(row.getByTestId('event-result')).toHaveAttribute('data-outcome', 'failed')
  await expect(row.getByTestId('event-summary')).toHaveText('gh is not logged in')
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  // Reporting again is refused: the run is over.
  await run('board event done again 2>/dev/null; echo "code $?"')
  await page.getByTestId('notification-bell').click()
  const failed = page.getByTestId('notification').first()
  await expect(failed).toHaveAttribute('data-tone', 'error')
  await expect(failed.getByTestId('notification-title')).toHaveText('Event failed: Sweep')
  await expect(failed.getByTestId('notification-body')).toHaveText('gh is not logged in')
  await page.getByTestId('notification-clear').click()
  await page.keyboard.press('Escape')
  await backToBoard(page)

  // The next run asks something: one notification, with the terminal a click away.
  await row.getByTestId('event-run').click()
  await expect(row).toHaveAttribute('data-state', 'running')
  await row.getByTestId('event-open').click()
  await expect(page.getByTestId('pane')).toHaveCount(1)
  await splitRight(page)
  await expect(page.getByTestId('pane')).toHaveCount(2)
  await run('board activity . question')
  await expect(row.getByTestId('event-result')).toHaveAttribute('data-outcome', 'question')
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  await run('board activity . working; board activity . question')
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  await backToBoard(page)
  await page.getByTestId('notification-bell').click()
  const asks = page.getByTestId('notification').first()
  await expect(asks.getByTestId('notification-title')).toHaveText('Event needs your answer: Sweep')
  await asks.getByTestId('notification-open-terminal').click()
  await expect(page.getByTestId('notification-panel')).toHaveCount(0)
  await expect(page.getByTestId('pane')).toHaveCount(2)

  // Its turn ending (Claude Code's Stop hook sets waiting) ends the run, its status the result.
  await run(`board status . 'All 3 reviewed'; board activity . waiting`)
  await expect(row.getByTestId('event-result')).toHaveAttribute('data-outcome', 'done')
  await expect(row.getByTestId('event-summary')).toHaveText('All 3 reviewed')
  await expect.poll(() => savedEvents()[0]?.runs.map((r) => r.outcome)).toEqual(['done', 'failed'])
})

test('a button runs in the background, in a shown terminal, or as a Bikube action', async () => {
  await launch()
  await createWorkspace()
  await openTerminal(page)
  const marker = join(root, 'shown.txt')
  await run(
    `board notify --button 'Fails' 'echo oops; exit 3' --button-show 'Watch' 'echo shown > ${marker}' ` +
      `--button-board 'Make card' "create --description 'Add a test.' Backlog 'From a button'" ` +
      `--button-board 'No card' 'open nope' 'Pick one'`
  )
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  // A background command that can't end with `; exit`, and an action board doesn't run, are refused.
  await run(`board notify --button 'Bad' 'sleep 1 &' 'Refused'`)
  await run(`board notify --button-board 'Bad' 'list' 'Refused'`)
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  await backToBoard(page)

  await page.getByTestId('notification-bell').click()
  const item = page.getByTestId('notification').first()
  const button = (label: string): Locator =>
    item.getByTestId('notification-button').filter({ hasText: label })
  await expect(item.getByTestId('notification-button')).toHaveText([
    'Fails',
    'Watch',
    'Make card',
    'No card'
  ])

  // A failing background command: its exit code and last line under the buttons, no spinner left.
  await button('Fails').click()
  await expect(button('Fails')).toHaveAttribute('data-result', 'failed')
  await expect(button('Fails')).toHaveAttribute('data-running', 'false')
  await expect(item.getByTestId('notification-result')).toHaveText('Fails: Failed (exit 3): oops')

  // A Bikube action runs in the app: the card is on the board, with its description.
  await button('Make card').click()
  await expect(button('Make card')).toHaveAttribute('data-result', 'done')
  await expect(page.getByTestId('card').filter({ hasText: 'From a button' })).toHaveCount(1)
  await button('No card').click()
  await expect(button('No card')).toHaveAttribute('data-result', 'failed')
  await expect(item.getByTestId('notification-result').last()).toContainText('no card "nope"')

  // A shown button opens its terminal in front, and it stays.
  await button('Watch').click()
  await expect(page.getByTestId('notification-panel')).toHaveCount(0)
  await expectCardOpen(page, 'Terminal 2')
  await expect.poll(() => existsSync(marker)).toBe(true)
  await expect(sidebarTitles()).toHaveText(['Terminal 1', 'Terminal 2'])
})

test('an event starts by itself when its schedule comes due, and comes back after a restart', async () => {
  await launch()
  await page.clock.install()
  await createWorkspace()
  await addEvent('Every hour', 'Check the build.')
  const row = eventRow('Every hour')
  await page.getByTestId('event-menu').click()
  await page.getByTestId('event-menu-edit').click()
  await page.getByTestId('event-schedule-kind').selectOption('minutes')
  await page.getByTestId('event-schedule-minutes').selectOption('1')
  await page.getByTestId('event-submit').click()
  await expect(row.getByTestId('event-schedule')).toContainText('Every minute')
  await expect(row).toHaveAttribute('data-state', 'on')
  expect(claudeLogLines(fake.log)).toEqual([])

  // Over a minute later, the schedule's next look (every 10 s) starts it.
  await page.clock.fastForward('01:05')
  await expect(row).toHaveAttribute('data-state', 'running', { timeout: 25_000 })
  await expect.poll(() => claudeLogLines(fake.log).length).toBe(1)
  // Still running a minute later: no second run beside it.
  await page.clock.fastForward('01:05')
  await page.waitForTimeout(11_000)
  expect(claudeLogLines(fake.log)).toHaveLength(1)

  await app?.close()
  await launch()
  await page.getByTestId('side-panel-tab-events').click()
  await expect(eventRow('Every hour').getByTestId('event-schedule')).toContainText('Every minute')
  // The run the quit ended starts no terminal again by itself.
  await expect(eventRow('Every hour')).toHaveAttribute('data-state', 'on')
})

test('an event set to catch up runs once at launch when its time passed while Bikube was closed', async () => {
  await launch()
  await createWorkspace()
  // Every hour, at the minute five minutes ago: missed by a ten-minute gap, then an hour away.
  const hourly = `${new Date(Date.now() - 300_000).getMinutes()} * * * *`
  await addEvent('Catch up', 'Check the build.')
  await addEvent('No catch up', 'Check the build.')
  for (const name of ['Catch up', 'No catch up']) {
    await eventRow(name).getByTestId('event-menu').click()
    await page.getByTestId('event-menu-edit').click()
    await page.getByTestId('event-schedule-kind').selectOption('cron')
    await page.getByTestId('event-schedule-cron').fill(hourly)
    if (name === 'Catch up') await page.getByTestId('event-catch-up').check()
    await page.getByTestId('event-submit').click()
    await expect(page.getByTestId('event-dialog')).toHaveCount(0)
  }
  expect(savedEvents().map((e) => e.catchUp)).toEqual([true, undefined])
  await app?.close()
  expect(claudeLogLines(fake.log)).toEqual([])

  // As if Bikube had been closed for ten minutes: only the event set to catch up runs, once.
  const path = join(dataDir, 'bikube-events.json')
  const file = JSON.parse(readFileSync(path, 'utf8')) as { lastSeen: number }
  expect(file.lastSeen).toBeGreaterThan(Date.now() - 60_000)
  writeFileSync(path, JSON.stringify({ ...file, lastSeen: Date.now() - 600_000 }))
  await launch()
  await page.getByTestId('side-panel-tab-events').click()
  await expect(eventRow('Catch up')).toHaveAttribute('data-state', 'running')
  await expect.poll(() => claudeLogLines(fake.log).length).toBe(1)
  await expect(eventRow('No catch up')).toHaveAttribute('data-state', 'on')
  await eventRow('Catch up').getByTestId('event-stop').click()
  await app?.close()

  // Opened again right away: nothing was missed.
  await launch()
  await page.getByTestId('side-panel-tab-events').click()
  await page.waitForTimeout(3500)
  await expect(eventRow('Catch up')).toHaveAttribute('data-state', 'on')
  expect(claudeLogLines(fake.log)).toHaveLength(1)
})

test('board notify lists a notification under the bell, and its button runs in a new terminal', async () => {
  await launch()
  await createWorkspace()
  await expect(page.getByTestId('notification-badge')).toHaveCount(0)
  await page.getByTestId('notification-bell').click()
  await expect(page.getByTestId('notification-empty')).toContainText('No notifications')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('notification-panel')).toHaveCount(0)

  const marker = join(root, 'clicked.txt')
  await openTerminal(page)
  await run(
    `board notify --tone success --button 'Run it' 'echo from-button > ${marker}' 'Build ready' 'Start the server and try it.'`
  )
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  // A bad one is refused by the CLI and adds nothing.
  await run(`board notify --button 'Run it' '' 'No command'`)
  await run(`board notify 'Second'`)
  await expect(page.getByTestId('notification-badge')).toHaveText('2')
  expect(savedNotifications()).toMatchObject([
    {
      title: 'Second',
      body: '',
      workspace: 'Proj',
      source: 'Terminal 1',
      read: false,
      buttons: []
    },
    {
      title: 'Build ready',
      body: 'Start the server and try it.',
      tone: 'success',
      buttons: [{ label: 'Run it', command: `echo from-button > ${marker}` }]
    }
  ])

  await page.getByTestId('notification-bell').click()
  const items = page.getByTestId('notification')
  await expect(items.getByTestId('notification-title')).toHaveText(['Second', 'Build ready'])
  const ready = items.nth(1)
  await expect(ready).toHaveAttribute('data-unread', 'true')
  await expect(ready.getByTestId('notification-workspace')).toHaveText('Proj')
  await expect(ready.getByTestId('notification-body')).toHaveText('Start the server and try it.')

  // The button runs its command in the background: a hidden terminal that ends with it, the
  // button then showing it done. No new row in the sidebar.
  expect(existsSync(marker)).toBe(false)
  await ready.getByTestId('notification-button').click()
  await expect
    .poll(() => (existsSync(marker) ? readFileSync(marker, 'utf8') : ''))
    .toBe('from-button\n')
  await expect(ready.getByTestId('notification-button')).toHaveAttribute('data-result', 'done')
  await expect(ready.getByTestId('notification-button')).toHaveAttribute('data-running', 'false')
  await expect(sidebarTitles()).toHaveText(['Terminal 1'])
  await page.keyboard.press('Escape')

  // Closing the list read them all; dismissing one removes it, here and after a restart.
  await expect(page.getByTestId('notification-badge')).toHaveCount(0)
  await expect.poll(() => savedNotifications().map((n) => n.read)).toEqual([true, true])
  await page.getByTestId('notification-bell').click()
  await items.first().hover()
  await items.first().getByTestId('notification-dismiss').click()
  await expect(items.getByTestId('notification-title')).toHaveText(['Build ready'])
  await page.keyboard.press('Escape')

  await app?.close()
  await launch()
  await expect(page.getByTestId('notification-badge')).toHaveCount(0)
  await page.getByTestId('notification-bell').click()
  await expect(page.getByTestId('notification').getByTestId('notification-title')).toHaveText([
    'Build ready'
  ])
  await page.getByTestId('notification-clear').click()
  await expect(page.getByTestId('notification-empty')).toBeVisible()
  await expect.poll(savedNotifications).toEqual([])
})
