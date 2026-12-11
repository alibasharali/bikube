import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WORKFLOW_FIRST_PROMPT } from '../src/core/workflows'
import { backToBoard, expectCardOpen, openTerminal, splitRight } from './card-view'
import { fakeAgentsHome, type FakeAgentsHome } from './fake-agents'
import { claudeLogLines } from './fake-claude'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// Scheduled workflows and the app's notifications: the side panel's Workflows tab (the dialog and its
// refusals, Run now starting the fake `claude` in a background terminal with the workflow's first
// prompt and guide, its result, Stop, the switch, delete), a workflow starting by itself when its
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
  root = mkdtempSync(join(tmpdir(), 'bikube-workflows-'))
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

interface SavedWorkflow {
  name: string
  enabled: boolean
  schedule: string
  prompt: string
  catchUp?: boolean
  runs: { outcome: string }[]
}

const savedWorkflows = (): SavedWorkflow[] =>
  Object.values(
    (readJson('bikube-workflows.json')?.workspaces ?? {}) as Json
  ).flat() as SavedWorkflow[]
const savedNotifications = (): { read: boolean }[] =>
  (readJson('bikube-notifications.json')?.notifications ?? []) as { read: boolean }[]

const workflowRow = (name: string): Locator =>
  page.locator(`[data-testid=workflow][data-workflow-name="${name}"]`)

/** Adds a workflow from the Workflows tab's dialog, on the schedule the dialog opens with. */
async function addWorkflow(name: string, prompt: string): Promise<void> {
  await page.getByTestId('side-panel-tab-workflows').click()
  await page.getByTestId('workflow-add').click()
  await page.getByTestId('workflow-name').fill(name)
  await page.getByTestId('workflow-prompt').fill(prompt)
  await page.getByTestId('workflow-submit').click()
  await expect(page.getByTestId('workflow-dialog')).toHaveCount(0)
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

test('a workflow is set up in the Workflows tab, runs in the background and shows its result', async () => {
  const hookLog = join(root, 'hook.txt')
  await launch({ FAKE_CLAUDE_HOOK_LOG: hookLog })
  await createWorkspace()
  await page.getByTestId('side-panel-tab-workflows').click()
  await expect(page.getByTestId('workflows-empty')).toContainText('No workflows yet.')

  // The dialog refuses a missing name, a bad cron expression and a missing prompt.
  await page.getByTestId('workflow-add').click()
  await page.getByTestId('workflow-submit').click()
  await expect(page.getByTestId('workflow-error-name')).toHaveText('Name is required')
  await page.getByTestId('workflow-name').fill('Nightly')
  await page.getByTestId('workflow-schedule-kind').selectOption('cron')
  await page.getByTestId('workflow-schedule-cron').fill('61 * * * *')
  await expect(page.getByTestId('workflow-error-schedule')).toHaveText('"61" is not a valid minute')
  await page.getByTestId('workflow-schedule-kind').selectOption('daily')
  await expect(page.getByTestId('workflow-next')).toContainText('Next:')
  await page.getByTestId('workflow-submit').click()
  await expect(page.getByTestId('workflow-error-prompt')).toHaveText('A prompt is required')
  await page.getByTestId('workflow-prompt').fill('Say hello to the reviewer.')
  await page.getByTestId('workflow-submit').click()
  await expect(page.getByTestId('workflow-dialog')).toHaveCount(0)

  const row = workflowRow('Nightly')
  await expect(row).toHaveAttribute('data-state', 'on')
  await expect(row.getByTestId('workflow-schedule')).toContainText('Every day at 09:00')
  await expect(row.getByTestId('workflow-next-run')).toContainText('next in')
  await expect(row.getByTestId('workflow-result')).toHaveText('Never ran')
  expect(savedWorkflows()).toMatchObject([
    { name: 'Nightly', schedule: '0 9 * * *', agent: 'claude', enabled: true, runs: [] }
  ])

  // Run now: the fake claude starts in the background with the workflow's first prompt, and its
  // SessionStart hook prints the workflow's guide with the prompt.
  await row.getByTestId('workflow-run').click()
  await expect(row).toHaveAttribute('data-state', 'running')
  await expect(page.getByTestId('workflows-running')).toHaveText('1')
  await expect
    .poll(() => claudeLogLines(fake.log).at(-1) ?? '')
    .toMatch(
      new RegExp(
        `--session-id [0-9a-f-]{36} ${WORKFLOW_FIRST_PROMPT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
      )
    )
  await expect
    .poll(() => (existsSync(hookLog) ? readFileSync(hookLog, 'utf8') : ''))
    .toContain('## This run\n\nSay hello to the reviewer.\n')
  expect(readFileSync(hookLog, 'utf8')).toContain('the workflow "Nightly"')
  // In the background: no row in the sidebar tree until it is opened.
  await expect(sidebarTitles()).toHaveCount(0)

  // Its name opens its terminal while it runs; the agent ending reports the run done.
  await row.getByTestId('workflow-open').click()
  await expectCardOpen(page, 'Workflow: Nightly')
  await expect(sidebarTitles()).toHaveText(['Workflow: Nightly'])
  await run('go on')
  await expect(row.getByTestId('workflow-result')).toHaveAttribute('data-outcome', 'done')
  await expect(row.getByTestId('workflow-result')).toContainText('Done')
  await expect(page.getByTestId('workflows-running')).toHaveCount(0)
  await expect.poll(() => savedWorkflows()[0]?.runs?.[0]?.outcome).toBe('done')
  await backToBoard(page)

  // The switch turns its schedule off; Run now still runs it, and Stop ends that run.
  await row.getByTestId('workflow-enabled').uncheck({ force: true })
  await expect(row.getByTestId('workflow-next-run')).toHaveText('Off')
  await expect.poll(() => savedWorkflows()[0]?.enabled).toBe(false)
  await row.getByTestId('workflow-run').click()
  await expect(row).toHaveAttribute('data-state', 'running')
  await row.getByTestId('workflow-stop').click()
  await expect(row.getByTestId('workflow-result')).toHaveAttribute('data-outcome', 'stopped')
  await expect(row.getByTestId('workflow-history').locator('.workflow-history-dot')).toHaveCount(2)
  // A stopped run that failed nothing sends no notification.
  await expect(page.getByTestId('notification-badge')).toHaveCount(0)

  // Edit keeps its runs; Delete removes it.
  await row.getByTestId('workflow-menu').click()
  await page.getByTestId('workflow-menu-edit').click()
  await expect(page.getByTestId('workflow-prompt')).toHaveValue('Say hello to the reviewer.')
  await page.getByTestId('workflow-name').fill('Morning check')
  await page.getByTestId('workflow-submit').click()
  const renamed = workflowRow('Morning check')
  await expect(renamed.getByTestId('workflow-result')).toHaveAttribute('data-outcome', 'stopped')
  await renamed.getByTestId('workflow-menu').click()
  await page.getByTestId('workflow-menu-delete').click()
  await page.getByTestId('confirm-delete').click()
  await expect(page.getByTestId('workflows-empty')).toBeVisible()
  await expect.poll(savedWorkflows).toEqual([])
})

test('a run that fails or asks tells the user under the bell; a turn that ends is done', async () => {
  await launch()
  await createWorkspace()
  await addWorkflow('Sweep', 'Review the pull requests.')
  const row = workflowRow('Sweep')

  // From an extra pane of the run's terminal, as the agent's own `board` calls would come.
  await row.getByTestId('workflow-run').click()
  await row.getByTestId('workflow-open').click()
  await expectCardOpen(page, 'Workflow: Sweep')
  await splitRight(page)
  await expect(page.getByTestId('pane')).toHaveCount(2)
  await run(`board status . 'Checking 3 pull requests'`)
  await expect(row.getByTestId('workflow-summary')).toHaveText('Checking 3 pull requests')
  await run(`board workflow failed 'gh is not logged in'`)
  await expect(row.getByTestId('workflow-result')).toHaveAttribute('data-outcome', 'failed')
  await expect(row.getByTestId('workflow-summary')).toHaveText('gh is not logged in')
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  // Reporting again is refused: the run is over.
  await run('board workflow done again 2>/dev/null; echo "code $?"')
  await page.getByTestId('notification-bell').click()
  const failed = page.getByTestId('notification').first()
  await expect(failed).toHaveAttribute('data-tone', 'error')
  await expect(failed.getByTestId('notification-title')).toHaveText('Workflow failed: Sweep')
  await expect(failed.getByTestId('notification-body')).toHaveText('gh is not logged in')
  await page.getByTestId('notification-clear').click()
  await page.keyboard.press('Escape')
  await backToBoard(page)

  // The next run asks something: one notification, with the terminal a click away.
  await row.getByTestId('workflow-run').click()
  await expect(row).toHaveAttribute('data-state', 'running')
  await row.getByTestId('workflow-open').click()
  await expect(page.getByTestId('pane')).toHaveCount(1)
  await splitRight(page)
  await expect(page.getByTestId('pane')).toHaveCount(2)
  await run('board activity . question')
  await expect(row.getByTestId('workflow-result')).toHaveAttribute('data-outcome', 'question')
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  await run('board activity . working; board activity . question')
  await expect(page.getByTestId('notification-badge')).toHaveText('1')
  await backToBoard(page)
  await page.getByTestId('notification-bell').click()
  const asks = page.getByTestId('notification').first()
  await expect(asks.getByTestId('notification-title')).toHaveText(
    'Workflow needs your answer: Sweep'
  )
  await asks.getByTestId('notification-open-terminal').click()
  await expect(page.getByTestId('notification-panel')).toHaveCount(0)
  await expect(page.getByTestId('pane')).toHaveCount(2)

  // Its turn ending (Claude Code's Stop hook sets waiting) ends the run, its status the result.
  await run(`board status . 'All 3 reviewed'; board activity . waiting`)
  await expect(row.getByTestId('workflow-result')).toHaveAttribute('data-outcome', 'done')
  await expect(row.getByTestId('workflow-summary')).toHaveText('All 3 reviewed')
  await expect
    .poll(() => savedWorkflows()[0]?.runs.map((r) => r.outcome))
    .toEqual(['done', 'failed'])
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
  // Created by the user's click, not the Orchestrator: its first start asks before working.
  await expect
    .poll(() => readFileSync(join(dataDir, 'bikube-state.json'), 'utf8'))
    .toContain('From a button')
  expect(readFileSync(join(dataDir, 'bikube-state.json'), 'utf8')).not.toContain('orchestrated')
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

test('bikube workflow creates, lists and runs a workflow with a payload from any terminal', async () => {
  const hookLog = join(root, 'hook.txt')
  await launch({ FAKE_CLAUDE_HOOK_LOG: hookLog })
  await createWorkspace()
  await page.getByTestId('side-panel-tab-workflows').click()
  await openTerminal(page)
  const out = join(root, 'out.txt')
  await run(
    `bikube workflow create --schedule '0 9 * * 1-5' --catch-up 'PR sweep' 'Check the pull requests.' > ${out}`
  )
  await run(
    `printf 'Review the branch in the payload.' | bikube workflow create 'Review a branch' - >> ${out}`
  )
  // A bad schedule and a taken name are refused with the reason.
  await run(`bikube workflow create --schedule '61 * * * *' 'Bad' 'x' 2>> ${out}`)
  await run(`board workflow create 'pr SWEEP' 'x' 2>> ${out}`)
  // An agent can't switch off its own permission prompts: the option is the tab's only.
  await run(`bikube workflow create --skip-permissions 'Unsafe' 'x' 2>/dev/null`)
  await expect
    .poll(() => (existsSync(out) ? readFileSync(out, 'utf8') : ''))
    .toMatch(
      /^[0-9a-f-]{36} PR sweep\n[0-9a-f-]{36} Review a branch\nboard: "61" is not a valid minute\nboard: A workflow with this name already exists\n$/
    )
  expect(savedWorkflows()).toMatchObject([
    { name: 'PR sweep', schedule: '0 9 * * 1-5', catchUp: true, enabled: true },
    { name: 'Review a branch', schedule: '', prompt: 'Review the branch in the payload.' }
  ])
  // Both show in the Workflows tab; the one without a schedule has no switch.
  await expect(workflowRow('PR sweep').getByTestId('workflow-schedule')).toContainText(
    'Weekdays at 09:00'
  )
  const review = workflowRow('Review a branch')
  await expect(review.getByTestId('workflow-schedule')).toContainText('On demand')
  await expect(review.getByTestId('workflow-enabled')).toHaveCount(0)

  // Run with a payload: the run's guide hands it to the agent with the prompt.
  await run(`bikube workflow 'review a branch' run 'fix-login' > ${out}`)
  await expect(review).toHaveAttribute('data-state', 'running')
  await expect
    .poll(() => (existsSync(hookLog) ? readFileSync(hookLog, 'utf8') : ''))
    .toContain('## This run\n\nReview the branch in the payload.\n')
  const guide = readFileSync(hookLog, 'utf8')
  expect(guide).toContain('## Payload\n\nWhoever started this run')
  expect(guide).toContain('\n\nfix-login\n')
  expect(guide).toContain('It has no schedule')
  expect(readFileSync(out, 'utf8')).toBe('Review a branch started\n')
  // One run at a time; list and show print it; disable and delete change it.
  await run(`bikube workflow run 'Review a branch' 2> ${out}; bikube workflow list >> ${out}`)
  await expect
    .poll(() => readFileSync(out, 'utf8'))
    .toMatch(
      /^board: "Review a branch" is already running\n\S+ {2}PR sweep {2}\[0 9 \* \* 1-5\] {2}on {2}never ran\n\S+ {2}Review a branch {2}\[no schedule\] {2}running {2}never ran\n$/
    )
  await review.getByTestId('workflow-stop').click()
  // The click took the keyboard out of the terminal.
  await page.getByTestId('card-view').getByTestId('terminal').first().click()
  await run(`bikube workflow disable 'PR sweep'; bikube workflow delete 'Review a branch'`)
  await expect(workflowRow('PR sweep')).toHaveAttribute('data-state', 'off')
  await expect(review).toHaveCount(0)
  await run(`bikube workflow show 'PR sweep' > ${out}`)
  await expect
    .poll(() => readFileSync(out, 'utf8'))
    .toContain('enabled: false\nskip permissions: false\ncatch up at launch: true\n')

  // From the tab: Run with payload… hands the typed text to the run.
  await backToBoard(page)
  await workflowRow('PR sweep').getByTestId('workflow-menu').click()
  await page.getByTestId('workflow-menu-run-with').click()
  await page.getByTestId('workflow-run-payload').fill('Only PR 412')
  await page.getByTestId('workflow-run-submit').click()
  await expect(workflowRow('PR sweep')).toHaveAttribute('data-state', 'running')
  await expect.poll(() => readFileSync(hookLog, 'utf8')).toContain('\n\nOnly PR 412\n')
})

test('a workflow starts by itself when its schedule comes due, and comes back after a restart', async () => {
  await launch()
  await page.clock.install()
  await createWorkspace()
  await addWorkflow('Every hour', 'Check the build.')
  const row = workflowRow('Every hour')
  await page.getByTestId('workflow-menu').click()
  await page.getByTestId('workflow-menu-edit').click()
  await page.getByTestId('workflow-schedule-kind').selectOption('minutes')
  await page.getByTestId('workflow-schedule-minutes').selectOption('1')
  await page.getByTestId('workflow-submit').click()
  await expect(row.getByTestId('workflow-schedule')).toContainText('Every minute')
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
  await page.getByTestId('side-panel-tab-workflows').click()
  await expect(workflowRow('Every hour').getByTestId('workflow-schedule')).toContainText(
    'Every minute'
  )
  // The run the quit ended starts no terminal again by itself.
  await expect(workflowRow('Every hour')).toHaveAttribute('data-state', 'on')
})

test('a workflow set to catch up runs once at launch when its time passed while Bikube was closed', async () => {
  await launch()
  await createWorkspace()
  // Every hour, at the minute five minutes ago: missed by a ten-minute gap, then an hour away.
  const hourly = `${new Date(Date.now() - 300_000).getMinutes()} * * * *`
  await addWorkflow('Catch up', 'Check the build.')
  await addWorkflow('No catch up', 'Check the build.')
  for (const name of ['Catch up', 'No catch up']) {
    await workflowRow(name).getByTestId('workflow-menu').click()
    await page.getByTestId('workflow-menu-edit').click()
    await page.getByTestId('workflow-schedule-kind').selectOption('cron')
    await page.getByTestId('workflow-schedule-cron').fill(hourly)
    if (name === 'Catch up') await page.getByTestId('workflow-catch-up').check()
    await page.getByTestId('workflow-submit').click()
    await expect(page.getByTestId('workflow-dialog')).toHaveCount(0)
  }
  expect(savedWorkflows().map((e) => e.catchUp)).toEqual([true, undefined])
  await app?.close()
  expect(claudeLogLines(fake.log)).toEqual([])

  // As if Bikube had been closed for ten minutes: only the workflow set to catch up runs, once.
  const path = join(dataDir, 'bikube-workflows.json')
  const file = JSON.parse(readFileSync(path, 'utf8')) as { lastSeen: number }
  expect(file.lastSeen).toBeGreaterThan(Date.now() - 60_000)
  writeFileSync(path, JSON.stringify({ ...file, lastSeen: Date.now() - 600_000 }))
  await launch()
  await page.getByTestId('side-panel-tab-workflows').click()
  await expect(workflowRow('Catch up')).toHaveAttribute('data-state', 'running')
  await expect.poll(() => claudeLogLines(fake.log).length).toBe(1)
  await expect(workflowRow('No catch up')).toHaveAttribute('data-state', 'on')
  await workflowRow('Catch up').getByTestId('workflow-stop').click()
  await app?.close()

  // Opened again right away: nothing was missed.
  await launch()
  await page.getByTestId('side-panel-tab-workflows').click()
  await page.waitForTimeout(3500)
  await expect(workflowRow('Catch up')).toHaveAttribute('data-state', 'on')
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
