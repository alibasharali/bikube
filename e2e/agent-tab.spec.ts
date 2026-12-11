import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeProjectFolder } from '../src/core/claude-stats'
import { pickAppTheme } from './app-theme'
import {
  backToBoard,
  closedToBoard,
  boardCard,
  cardView,
  closeCard,
  expectCardOpen
} from './card-view'
import { clipboardWrites, recordClipboardWrites } from './clipboard-writes'
import { openedPaths, recordOpenPath } from './editors'
import { claudeLogLines } from './fake-claude'
import { fakeSshHome, removeRemoteForwards, type FakeSshHome } from './fake-ssh'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// The side panel's Agent tab (#75): the third tab, saved like the others; its messages for the
// board, a card that isn't Claude Code, a workspace shell, an SSH card and a Claude Code card with
// no transcript; its collapsible groups once the card's transcript exists; and (S2) the header and
// the Commands group read live from fixture transcripts the tests write and append to. The fake
// home (`fakeSshHome`: a fake `claude` and `ssh` on the login PATH) is also BIKUBE_HOME_DIR, so
// main looks for transcripts under its `.claude/projects`.

const REMOTE_DIR = '/tmp/bikube-remote'

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let root: string
let repo: string
let fake: FakeSshHome
/** #79's fake homes outside the temp folders, removed after each test. */
const outsideRoots: string[] = []

test.beforeEach(() => {
  dataDir = newDataDir()
  root = mkdtempSync(join(tmpdir(), 'bikube-agent-tab-'))
  repo = join(root, 'repo')
  mkdirSync(repo)
  mkdirSync(REMOTE_DIR, { recursive: true })
  fake = fakeSshHome(root)
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
  removeRemoteForwards(fake.sshLog)
  rmSync(root, { recursive: true, force: true })
  for (const dir of outsideRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function launch(): Promise<void> {
  ;({ app, page } = await launchApp({
    dataDir,
    env: { ...fake.env, BIKUBE_HOME_DIR: fake.home }
  }))
}

async function restart(): Promise<void> {
  await app?.close()
  await launch()
}

async function createWorkspace(directory: string, name: string, host?: string): Promise<void> {
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  if (host) {
    await page.getByTestId('workspace-location-ssh').check()
    await page.getByTestId('workspace-host').fill(host)
  }
  await page.getByTestId('workspace-directory').fill(directory)
  await page.getByTestId('workspace-name').fill(name)
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
}

/** Creates card `title` in Backlog, Claude Code or the workspace's plain default; its view opens. */
async function newCard(title: string, claude = false): Promise<void> {
  await page
    .getByTestId('column')
    .filter({ has: page.getByRole('heading', { name: 'Backlog', exact: true }) })
    .getByTestId('new-card')
    .click()
  await page.getByTestId('new-card-input').fill(title)
  if (claude) {
    await page.getByTestId('new-card-startup').selectOption({ label: 'Claude Code' })
  }
  await page.getByTestId('new-card-input').press('Enter')
  await expectCardOpen(page, title)
}

const panel = (): Locator => page.getByTestId('side-panel')
const agentTab = (): Locator => page.getByTestId('side-panel-tab-agent')
const message = (): Locator => panel().getByTestId('agent-tab-message')
const group = (name: string): Locator =>
  panel().getByTestId('agent-tab-group').filter({ hasText: name })
const groupToggle = (name: string): Locator => group(name).getByTestId('agent-tab-group-toggle')

/** The saved `agentSessionId` of the first workspace's card `title`, once the state file has it. */
async function sessionIdOf(title: string): Promise<string> {
  let id = ''
  await expect
    .poll(() => {
      try {
        const saved = JSON.parse(readFileSync(join(dataDir, 'bikube-state.json'), 'utf8'))
        const cards: { title: string; agentSessionId: string }[] = saved.state.workspaces[0].cards
        id = cards.find((c) => c.title === title)?.agentSessionId ?? ''
      } catch {
        id = ''
      }
      return id
    })
    .not.toBe('')
  return id
}

test('#75 AC1: the Agent tab is the third, shows the board message and stays selected', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  const tabs = page.getByTestId('titlebar-panel-side').getByRole('tab')
  await expect(tabs).toHaveText(['Files', 'Shells', 'Agent', 'Workflows'])
  await agentTab().click()
  await expect(agentTab()).toHaveAttribute('aria-selected', 'true')
  await expect(panel().getByRole('tabpanel')).toHaveAttribute(
    'aria-labelledby',
    'side-panel-tab-agent'
  )
  await expect(message()).toHaveText('Open a Claude Code card to see its agent.')

  await restart()
  await expect(agentTab()).toHaveAttribute('aria-selected', 'true')
  await expect(message()).toHaveText('Open a Claude Code card to see its agent.')
})

test('#75 AC2, AC3: a plain card, a terminal and a Claude Code card with no transcript', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()

  await newCard('plain')
  await expect(message()).toHaveText('The Agent tab follows Claude Code cards.')
  await backToBoard(page)

  await page.getByTestId('toolbar-new-shell').click()
  await expect(cardView(page)).toBeVisible()
  await expect(message()).toHaveText('Run claude in this shell to see its agent here.')
  await backToBoard(page)
  await expect(message()).toHaveText('Open a Claude Code card to see its agent.')

  await newCard('agent', true)
  await expect.poll(() => claudeLogLines(fake.log)).toHaveLength(1)
  await expect(message()).toHaveText('No conversation yet.')
  await expect(panel().getByTestId('agent-tab-group')).toHaveCount(0)

  // In a card window (#53) the panel's own header shows the tab, selected, with the same body.
  await backToBoard(page)
  const opened = app!.waitForEvent('window')
  await boardCard(page, 'agent').getByTestId('card-menu').click()
  await page.getByTestId('card-menu-open-window').click()
  const window = await opened
  await expect(window.getByTestId('card-view')).toHaveAttribute('aria-label', 'agent')
  const windowPanel = window.getByTestId('side-panel')
  // Files, Shells and Agent.
  await expect(windowPanel.getByRole('tab')).toHaveText(['Files', /^Shells/, 'Agent', 'Workflows'])
  await expect(windowPanel.getByTestId('side-panel-tab-agent')).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect(windowPanel.getByTestId('agent-tab-message')).toHaveText('No conversation yet.')
})

test("#75 D6, #79 D3: a Claude Code card's transcript shows the four groups, collapsed for the run", async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  await newCard('agent', true)
  await expect(message()).toHaveText('No conversation yet.')
  await backToBoard(page)

  const id = await sessionIdOf('agent')
  const dir = join(fake.home, '.claude', 'projects', encodeProjectFolder(repo))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.jsonl`), '{}\n')

  await boardCard(page, 'agent').getByTestId('card-open').click()
  await expectCardOpen(page, 'agent')
  await expect(message()).toHaveCount(0)
  await expect(panel().getByTestId('agent-tab-group-name')).toHaveText([
    'Agents',
    'What changed',
    'Files and artifacts',
    'Commands'
  ])
  for (const name of ['Agents', 'What changed', 'Files and artifacts', 'Commands']) {
    await expect(groupToggle(name)).toHaveAttribute('aria-expanded', 'true')
  }
  await groupToggle('Commands').click()
  await expect(groupToggle('Commands')).toHaveAttribute('aria-expanded', 'false')
  await backToBoard(page)
  await boardCard(page, 'agent').getByTestId('card-open').click()
  await expect(groupToggle('Commands')).toHaveAttribute('aria-expanded', 'false')
  await expect(groupToggle('Agents')).toHaveAttribute('aria-expanded', 'true')

  await restart()
  await boardCard(page, 'agent').getByTestId('card-open').click()
  await expect(groupToggle('Commands')).toHaveAttribute('aria-expanded', 'true')
})

test("#75 AC2: an SSH workspace's Claude Code card reads that the tab isn't available", async () => {
  await launch()
  await createWorkspace(REMOTE_DIR, 'remote', 'devbox')
  await agentTab().click()
  await newCard('agent', true)
  await expect(message()).toHaveText("The Agent tab isn't available over SSH.")
})

// S2's fixtures: transcript lines in Claude Code's shapes.

const T0 = Date.parse('2026-10-29T14:32:00.000Z')
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString()

const line = (entry: object): string => `${JSON.stringify(entry)}\n`

const assistant = (content: object[], seconds: number, usage?: object): string =>
  line({
    type: 'assistant',
    timestamp: at(seconds),
    isSidechain: false,
    uuid: randomUUID(),
    message: { model: 'claude-opus-4-8', role: 'assistant', content, ...(usage && { usage }) }
  })

const bashUse = (id: string, command: string, description: string, seconds: number): string =>
  assistant([{ type: 'tool_use', id, name: 'Bash', input: { command, description } }], seconds)

const bashResult = (
  id: string,
  content: string,
  seconds: number,
  isError = false,
  toolUseResult: unknown = { stdout: content, stderr: '', interrupted: false }
): string =>
  line({
    type: 'user',
    timestamp: at(seconds),
    isSidechain: false,
    uuid: randomUUID(),
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }]
    },
    toolUseResult
  })

/** AC4's header: a TodoWrite, then the last main-agent entry on claude-opus-4-8 at 42% context. */
const HEADER_FIXTURE = [
  assistant(
    [
      {
        type: 'tool_use',
        id: 'todo1',
        name: 'TodoWrite',
        input: {
          todos: [
            { content: 'Write the parser', status: 'completed', activeForm: 'Writing the parser' },
            { content: 'Run tests', status: 'in_progress', activeForm: 'Running tests' },
            { content: 'Ship it', status: 'pending', activeForm: 'Shipping it' }
          ]
        }
      }
    ],
    0
  ),
  assistant([{ type: 'text', text: 'Working on it.' }], 1, {
    input_tokens: 20_000,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 400_000,
    output_tokens: 100
  })
]

const DENIAL =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

/** AC6's three commands: ok, failed with exit code 1, denied. */
const COMMANDS_FIXTURE = [
  bashUse('t1', 'git status', 'Show status', 0),
  bashResult('t1', 'On branch main', 1),
  bashUse('t2', 'cd /repo && npm test | tail -5', 'Run tests', 10),
  bashResult(
    't2',
    'Exit code 1\nFAIL src/a.test.ts\nTests: 1 failed',
    72,
    true,
    'Error: Exit code 1'
  ),
  bashUse('t3', 'rm -rf build', 'Remove build', 80),
  bashResult('t3', DENIAL, 81, true, 'User rejected tool use')
]

const transcriptOf = (id: string): string =>
  join(fake.home, '.claude', 'projects', encodeProjectFolder(repo), `${id}.jsonl`)

function writeTranscript(id: string, lines: string[]): string {
  const path = transcriptOf(id)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, lines.join(''))
  return path
}

const commandRows = (): Locator => group('Commands').getByTestId('agent-command')
const commandTitles = (): Locator => commandRows().getByTestId('agent-command-title')

/** Focuses the open card's terminal and types `text` with Enter. */
async function typeInCard(text: string): Promise<void> {
  await cardView(page).getByTestId('terminal').first().click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/**
 * Creates Claude Code card `title` with the Agent tab selected and writes its transcript; the card
 * stays open. Returns its session id.
 */
async function claudeCard(title: string, lines: string[]): Promise<string> {
  await newCard(title, true)
  await expect.poll(() => claudeLogLines(fake.log).length).toBeGreaterThan(0)
  const id = await sessionIdOf(title)
  writeTranscript(id, lines)
  return id
}

/**
 * Ends the fake `claude` (a message sent), leaving the card's shell at its prompt to run what is
 * typed next.
 */
async function endFakeClaude(): Promise<void> {
  await typeInCard('')
  await page.waitForTimeout(500)
}

const requestCount = (sessionId: string): Promise<number> =>
  app!.evaluate(
    (_, id) =>
      (globalThis as unknown as { __bikubeAgentTabRequests?: Record<string, number> })
        .__bikubeAgentTabRequests?.[id] ?? 0,
    sessionId
  )

test("#75 AC4: the header shows the model, the board card's context bar and the todos", async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const id = await claudeCard('agent', HEADER_FIXTURE)
  await endFakeClaude()
  await typeInCard(`board usage . ${transcriptOf(id)}`)
  await backToBoard(page)
  const boardUsage = boardCard(page, 'agent').getByTestId('card-usage')
  await expect(boardUsage).toContainText('42% context')
  const tooltip = await boardUsage.getAttribute('title')
  expect(tooltip).toContain('Context 420,000')

  await boardCard(page, 'agent').getByTestId('card-open').click()
  await expectCardOpen(page, 'agent')
  const header = panel().getByTestId('agent-tab-header')
  await expect(header.getByTestId('agent-tab-model')).toHaveText('claude-opus-4-8')
  const bar = header.getByTestId('card-usage')
  await expect(bar.getByTestId('card-context-text')).toHaveText('42% context')
  await expect(bar).toHaveAttribute('title', tooltip!)
  await expect(header.getByTestId('agent-todos-count')).toHaveText('1/3')
  const todos = header.getByTestId('agent-todo')
  await expect(todos).toHaveText(['Write the parser', 'Running tests', 'Ship it'])
  await expect(todos.nth(0)).toHaveCSS('text-decoration-line', 'line-through')
  const accent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  )
  const accentRgb = await page.evaluate((color) => {
    const probe = document.createElement('span')
    probe.style.color = color
    document.body.append(probe)
    const rgb = getComputedStyle(probe).color
    probe.remove()
    return rgb
  }, accent)
  await expect(todos.nth(1)).toHaveCSS('color', accentRgb)
  await expect(todos.nth(2)).not.toHaveCSS('text-decoration-line', 'line-through')
})

test('#75 AC5, AC14: a command appended shows within 3 s; hidden, the tab asks main nothing', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const id = await claudeCard('agent', HEADER_FIXTURE)
  await expect(panel().getByTestId('agent-tab-model')).toHaveText('claude-opus-4-8')
  await expect(group('Commands').getByTestId('agent-commands-empty')).toHaveText('No commands yet.')

  appendFileSync(transcriptOf(id), bashUse('u1', 'npm run test:unit', 'Run unit tests', 5))
  await expect(commandTitles().first()).toHaveText('Run unit tests', { timeout: 3000 })
  await expect(commandRows().first().getByTestId('agent-command-status')).toHaveText('Running')
  appendFileSync(transcriptOf(id), bashResult('u1', '12 passed', 9))
  await expect(commandRows().first().getByTestId('agent-command-status')).toHaveText('OK', {
    timeout: 3000
  })
  await expect(commandRows().first().getByTestId('agent-command-duration')).toHaveText('4s')

  // AC14: on the Files tab main gets no request for it, until the Agent tab shows again.
  await expect.poll(() => requestCount(id)).toBeGreaterThan(2)
  await page.getByTestId('side-panel-tab-files').click()
  await expect(panel().getByTestId('agent-tab')).toHaveCount(0)
  const stopped = await requestCount(id)
  await page.waitForTimeout(3000)
  expect(await requestCount(id)).toBe(stopped)
  await agentTab().click()
  await expect.poll(() => requestCount(id)).toBeGreaterThan(stopped)
})

test('#75 AC6, AC7, AC13: Commands rows, an expanded command, Copy and a collapsed group', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await recordClipboardWrites(app!)
  await agentTab().click()
  await claudeCard('agent', COMMANDS_FIXTURE)

  await expect(commandTitles()).toHaveText(['Remove build', 'Run tests', 'Show status'])
  await expect(commandRows().getByTestId('agent-command-status')).toHaveText([
    'Denied',
    'Failed · exit 1',
    'OK'
  ])
  await expect(commandRows().getByTestId('agent-command-line')).toHaveText([
    'rm -rf build',
    'cd /repo && npm test | tail -5',
    'git status'
  ])
  await expect(commandRows().first().getByTestId('agent-command-line')).toHaveCSS(
    'font-family',
    /Menlo|Consolas|monospace/
  )
  await expect(group('Commands').getByTestId('agent-tab-group-count')).toHaveText('3')

  // AC7: the Run tests row expanded.
  const tests = commandRows().nth(1)
  await tests.getByTestId('agent-command-toggle').click()
  await expect(tests.getByTestId('agent-command-toggle')).toHaveAttribute('aria-expanded', 'true')
  const steps = tests.getByTestId('agent-command-step')
  await expect(steps).toHaveText(['cd /repo', '&& npm test', '| tail -5'])
  await expect(steps.nth(0)).toHaveAttribute('data-dim', 'true')
  await expect(steps.nth(1)).toHaveAttribute('data-dim', 'false')
  await expect(tests.getByTestId('agent-command-output')).toContainText('Tests: 1 failed')
  await tests.getByTestId('agent-command-copy').click()
  await expect.poll(() => clipboardWrites(app!)).toEqual(['cd /repo && npm test | tail -5'])

  // AC13: collapsed, it stays so for another Claude Code card, and not after a restart.
  await groupToggle('Commands').click()
  await expect(groupToggle('Commands')).toHaveAttribute('aria-expanded', 'false')
  await expect(commandRows().first()).toBeHidden()
  await backToBoard(page)
  await claudeCard('second', COMMANDS_FIXTURE)
  await expect(panel().getByTestId('agent-tab-model')).toHaveText('claude-opus-4-8')
  await expect(groupToggle('Commands')).toHaveAttribute('aria-expanded', 'false')
  await expect(commandRows().first()).toBeHidden()

  await restart()
  await boardCard(page, 'agent').getByTestId('card-open').click()
  await expectCardOpen(page, 'agent')
  await expect(groupToggle('Commands')).toHaveAttribute('aria-expanded', 'true')
  await expect(commandTitles()).toHaveText(['Remove build', 'Run tests', 'Show status'])
})

test("#75 AC15: `board session` in the card switches the tab to the new session's commands", async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  await claudeCard('agent', COMMANDS_FIXTURE)
  await expect(commandTitles()).toHaveCount(3)

  const other = randomUUID()
  writeTranscript(other, [bashUse('b1', 'echo B', 'Echo B', 0), bashResult('b1', 'B', 1)])
  await endFakeClaude()
  await typeInCard(`board session . ${other}`)
  await expect(commandTitles()).toHaveText(['Echo B'], { timeout: 3000 })
})

// S2a (#75 D3a): Claude Code in a workspace shell. Its hooks' `board session .` and `board usage .`
// are kept for the running shell, runtime only; the transcript is found by the session id alone
// in any one folder under `.claude/projects`.

/** Session C's transcript in another project folder: one command, and a 42%-context reply. */
function writeShellTranscript(id: string): string {
  const path = join(fake.home, '.claude', 'projects', '-some-other-folder', `${id}.jsonl`)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(
    path,
    [bashUse('c1', 'echo C', 'Echo C', 0), bashResult('c1', 'C', 1), HEADER_FIXTURE[1]].join('')
  )
  return path
}

const mainAgent = (): Locator =>
  group('Agents').getByTestId('agent-row').filter({ hasText: 'Main agent' })

test('#75 AC15a: Claude Code in two temporary shells, runtime only', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const session = randomUUID()
  const transcript = writeShellTranscript(session)

  await page.getByTestId('toolbar-new-shell').click()
  await expectCardOpen(page, 'Terminal 1')
  await expect(message()).toHaveText('Run claude in this shell to see its agent here.')
  await typeInCard(`board session . ${session}`)
  await expect(commandTitles()).toHaveText(['Echo C'], { timeout: 3000 })
  await expect(mainAgent().getByTestId('agent-row-status')).toHaveText('Idle')
  await typeInCard('board activity . working')
  await expect(mainAgent().getByTestId('agent-row-status')).toHaveText('Running')
  // D7: the context bar from the shell's own usage.
  await typeInCard(`board usage . ${transcript}`)
  await expect(panel().getByTestId('agent-tab-header').getByTestId('card-context-text')).toHaveText(
    '42% context'
  )

  // Another temporary shell follows its own report.
  await backToBoard(page)
  await page.getByTestId('toolbar-new-shell').click()
  await expectCardOpen(page, 'Terminal 2')
  await expect(message()).toHaveText('Run claude in this shell to see its agent here.')
  await typeInCard(`board session . ${session}`)
  await expect(commandTitles()).toHaveText(['Echo C'], { timeout: 3000 })
  await typeInCard('board activity . working')
  await expect(mainAgent().getByTestId('agent-row-status')).toHaveText('Running')

  // Closed, it is gone; the next Terminal 1 has no session.
  await page.getByTestId('workspace-terminal').filter({ hasText: 'Terminal 1' }).click()
  await expectCardOpen(page, 'Terminal 1')
  await expect(commandTitles()).toHaveText(['Echo C'])
  await closeCard(page)
  await page.getByTestId('confirm-close').click()
  await closedToBoard(page, 'Terminal 1')
  await page.getByTestId('toolbar-new-shell').click()
  await expectCardOpen(page, 'Terminal 1')
  await expect(message()).toHaveText('Run claude in this shell to see its agent here.')

  // Never saved.
  await page.waitForTimeout(1000)
  expect(readFileSync(join(dataDir, 'bikube-state.json'), 'utf8')).not.toContain(session)
})

test('a working shell whose transcript ends in an interrupt (no Stop hook) goes idle', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const session = randomUUID()
  const path = writeShellTranscript(session)
  writeFileSync(
    path,
    readFileSync(path, 'utf8') +
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'text', text: '[Request interrupted by user]' }]
        }
      }) +
      '\n'
  )
  await page.getByTestId('toolbar-new-shell').click()
  await expectCardOpen(page, 'Terminal 1')
  await typeInCard(`board session . ${session}`)
  await expect(commandTitles()).toHaveText(['Echo C'], { timeout: 3000 })
  await typeInCard('board activity . working')
  const mark = page
    .getByTestId('sidebar')
    .getByTestId('workspace-terminal')
    .filter({ hasText: 'Terminal 1' })
    .getByTestId('workspace-terminal-activity')
  await expect(mark).toHaveAttribute('data-activity', 'working')
  await expect(mainAgent().getByTestId('agent-row-status')).toHaveText('Running')
  // Checked once it has been working 10 s, every 5 s.
  await expect(mark).toHaveAttribute('data-activity', 'running', { timeout: 20_000 })
  await expect(mainAgent().getByTestId('agent-row-status')).toHaveText('Idle')
})

// S3 (#75 D8): subagents, read from `<session>/subagents/agent-<id>.jsonl` beside the transcript
// and matched to their Task by prompt, and background commands.

const agentRow = (name: string): Locator =>
  group('Agents')
    .getByTestId('agent-row')
    .filter({ has: page.getByTestId('agent-row-name').getByText(name, { exact: true }) })

const EXPLORE_PROMPT = 'Find where the side panel is drawn.'

const taskUse = (seconds: number): string =>
  assistant(
    [
      {
        type: 'tool_use',
        id: 'task1',
        name: 'Task',
        input: {
          subagent_type: 'Explore',
          description: 'Find the panel code',
          prompt: EXPLORE_PROMPT
        }
      }
    ],
    seconds
  )

/** The Explore subagent's own transcript: its prompt, then `ls src`. */
const SUBAGENT_FIXTURE = [
  line({
    type: 'user',
    timestamp: at(2),
    isSidechain: true,
    agentId: 'a1b2c3',
    uuid: randomUUID(),
    message: { role: 'user', content: EXPLORE_PROMPT }
  }),
  line({
    type: 'assistant',
    timestamp: at(3),
    isSidechain: true,
    agentId: 'a1b2c3',
    uuid: randomUUID(),
    message: {
      model: 'claude-haiku-4-5',
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 's1',
          name: 'Bash',
          input: { command: 'ls src', description: 'List src' }
        }
      ]
    }
  })
]

test('#75 AC8: a running subagent, its command tagged, Done with a duration on its result', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  await newCard('agent', true)
  await expect.poll(() => claudeLogLines(fake.log).length).toBeGreaterThan(0)
  const id = await sessionIdOf('agent')
  const subagents = join(transcriptOf(id).replace(/\.jsonl$/, ''), 'subagents')
  mkdirSync(subagents, { recursive: true })
  writeFileSync(join(subagents, 'agent-a1b2c3.jsonl'), SUBAGENT_FIXTURE.join(''))
  writeTranscript(id, [taskUse(1)])

  await expect(group('Agents').getByTestId('agent-row-name')).toHaveText(['Main agent', 'Explore'])
  const explore = agentRow('Explore')
  await expect(explore.getByTestId('agent-row-description')).toHaveText('Find the panel code')
  await expect(explore.getByTestId('agent-row-status')).toHaveText('Running')
  await expect(explore.getByTestId('agent-row-tools')).toHaveText('1 tool use')
  await expect(commandTitles()).toHaveText(['List src'])
  await expect(commandRows().first().getByTestId('agent-command-agent')).toHaveText('Explore')

  appendFileSync(
    transcriptOf(id),
    bashResult('task1', 'The panel is in SidePanel.tsx.', 42, false, {
      status: 'completed',
      totalToolUseCount: 4
    })
  )
  await expect(explore.getByTestId('agent-row-status')).toHaveText('Done', { timeout: 3000 })
  await expect(explore.getByTestId('agent-row-duration')).toHaveText('41s')
  await expect(explore.getByTestId('agent-row-tools')).toHaveText('4 tool uses')
})

test('#75 AC9: a background command runs in Agents and reads Background in Commands', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  // Started 5 s ago, so its duration counts live from there.
  const started = new Date(Date.now() - 5000).toISOString()
  await claudeCard('agent', [
    line({
      type: 'assistant',
      timestamp: started,
      isSidechain: false,
      uuid: randomUUID(),
      message: {
        model: 'claude-opus-4-8',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'bg1',
            name: 'Bash',
            input: {
              command: 'npm run dev',
              description: 'Start dev server',
              run_in_background: true
            }
          }
        ]
      }
    }),
    line({
      type: 'user',
      timestamp: started,
      isSidechain: false,
      uuid: randomUUID(),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'bg1',
            content: 'Command running in background with ID: bash_1',
            is_error: false
          }
        ]
      },
      toolUseResult: { backgroundTaskId: 'bash_1' }
    })
  ])

  const dev = agentRow('Start dev server')
  await expect(dev).toHaveAttribute('data-kind', 'background')
  await expect(dev.getByTestId('agent-row-status')).toHaveText('Running')
  const duration = dev.getByTestId('agent-row-duration')
  await expect(duration).toHaveText(/^\d+s$/)
  const first = await duration.textContent()
  await expect(duration).not.toHaveText(first!, { timeout: 3000 })
  await expect(commandTitles()).toHaveText(['Start dev server'])
  await expect(commandRows().first().getByTestId('agent-command-status')).toHaveText('Background')
})

// #76: a long Agent tab scrolls only in the panel. Each command's status word is visually hidden
// (absolute at its place in the list), so the panel must keep them, or they make the page taller.
test('#76: a long Commands list never makes the window itself scroll', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const lines: string[] = []
  for (let i = 0; i < 120; i++) {
    lines.push(
      bashUse(`c${i}`, `echo ${i}`, `Echo ${i}`, 2 * i),
      bashResult(`c${i}`, `${i}`, 2 * i + 1)
    )
  }
  await claudeCard('agent', lines)
  await group('Commands').getByTestId('agent-commands-show-all').click()
  await expect(commandRows()).toHaveCount(120)

  const pageScroll = (): Promise<{ height: number; client: number; top: number }> =>
    page.evaluate(() => {
      const root = document.scrollingElement!
      return { height: root.scrollHeight, client: root.clientHeight, top: root.scrollTop }
    })
  const before = await pageScroll()
  expect(before.height).toBe(before.client)

  // The wheel over the sidebar, which doesn't scroll, reaches nothing below it.
  await page.getByTestId('sidebar').hover()
  await page.mouse.wheel(0, 2000)
  await page.waitForTimeout(300)
  expect((await pageScroll()).top).toBe(0)
})

// S4 (#75 D9): What changed, from the prompts and the edit tools and simple commands in them.

const userPrompt = (text: string, seconds: number): string =>
  line({
    type: 'user',
    timestamp: at(seconds),
    isSidechain: false,
    uuid: randomUUID(),
    cwd: repo,
    message: { role: 'user', content: text }
  })

const toolUse = (id: string, name: string, input: object, seconds: number): string =>
  line({
    type: 'assistant',
    timestamp: at(seconds),
    isSidechain: false,
    uuid: randomUUID(),
    cwd: repo,
    message: {
      model: 'claude-opus-4-8',
      role: 'assistant',
      content: [{ type: 'tool_use', id, name, input }]
    }
  })

/**
 * AC10's session: prompt 1 writes `src/a.ts` (10 lines) and edits `src/b.ts` (+2 −1, from its
 * structured patch); prompt 2 runs `git mv src/b.ts src/c.ts`, edits `docs/x.md` (+1 −0, counted
 * from its strings) and replies `Renamed b to c.`
 */
const changesFixture = (): string[] => [
  userPrompt('Add the panel', 100),
  toolUse('w1', 'Write', { file_path: join(repo, 'src/a.ts'), content: 'a\n'.repeat(10) }, 101),
  bashResult('w1', 'File created successfully', 102, false, {
    type: 'create',
    filePath: join(repo, 'src/a.ts')
  }),
  toolUse(
    'e1',
    'Edit',
    { file_path: join(repo, 'src/b.ts'), old_string: 'x', new_string: 'y\nz' },
    103
  ),
  bashResult('e1', 'The file has been updated.', 104, false, {
    filePath: join(repo, 'src/b.ts'),
    structuredPatch: [{ oldStart: 1, lines: [' keep', '-x', '+y', '+z'] }]
  }),
  assistant([{ type: 'text', text: 'Added the panel.' }], 105),
  userPrompt('Rename b', 200),
  toolUse('m1', 'Bash', { command: 'git mv src/b.ts src/c.ts', description: 'Rename b' }, 201),
  bashResult('m1', '', 202),
  toolUse(
    'e2',
    'Edit',
    { file_path: join(repo, 'docs/x.md'), old_string: 'one', new_string: 'one\ntwo' },
    203
  ),
  bashResult('e2', 'The file has been updated.', 204),
  assistant([{ type: 'text', text: 'Renamed b to c.' }], 205)
]

const changes = (): Locator => group('What changed')
const changeRows = (): Locator => changes().getByTestId('agent-change')

/** Each shown file as `<folder> <name> <badge> <size>`, the size empty when it shows none. */
const shownChanges = (): Promise<string[]> =>
  changes()
    .getByTestId('agent-changes-folder')
    .evaluateAll((folders) =>
      folders.flatMap((folder) =>
        [...folder.querySelectorAll('[data-testid=agent-change]')].map((row) =>
          [
            folder.querySelector('[data-testid=agent-changes-folder-name]')?.textContent,
            row.querySelector('[data-testid=agent-change-name]')?.textContent,
            row.querySelector('[data-testid=agent-change-badge]')?.textContent,
            row.querySelector('[data-testid=agent-change-size]')?.textContent ?? ''
          ].join(' ')
        )
      )
    )

test('#75 AC10, AC11: What changed for the last prompt, the whole session and an earlier prompt', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  await claudeCard('agent', changesFixture())

  const select = changes().getByTestId('agent-changes-view')
  await expect(select).toHaveValue('last')
  await expect(select.locator('option:checked')).toHaveText('Last prompt')
  await expect(select.locator('option')).toHaveText([
    'Last prompt',
    'Whole session',
    '#1 Add the panel'
  ])
  await expect(changes().getByTestId('agent-changes-heading')).toHaveText('2 files · +1 −0')
  await expect.poll(shownChanges).toEqual(['docs x.md Edited +1 −0', 'src b.ts → c.ts Renamed '])
  await expect(group('What changed').getByTestId('agent-tab-group-count')).toHaveText('2')

  // AC11: the whole session, then prompt 1.
  await select.selectOption({ label: 'Whole session' })
  await expect
    .poll(shownChanges)
    .toEqual(['docs x.md Edited +1 −0', 'src a.ts New +10 −0', 'src b.ts → c.ts Renamed '])
  await select.selectOption({ label: '#1 Add the panel' })
  await expect.poll(shownChanges).toEqual(['src a.ts New +10 −0', 'src b.ts Edited +2 −1'])

  // Another card starts at Last prompt again, with its empty line.
  await backToBoard(page)
  await claudeCard('second', [userPrompt('Nothing yet', 1)])
  await expect(changes().getByTestId('agent-changes-view')).toHaveValue('last')
  await expect(changes().getByTestId('agent-changes-empty')).toHaveText(
    'No file changes in this prompt.'
  )
})

/** A fake `code` on the fake login PATH logging each run; returns what it logged so far. */
function fakeCode(): () => string[] {
  const log = join(root, 'editor.log')
  const code = join(fake.home, 'bin', 'code')
  writeFileSync(code, `#!/bin/sh\n{ echo "run code"; printf '%s\\n' "$@"; } >> '${log}'\n`)
  chmodSync(code, 0o755)
  return () => (existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [])
}

const editorView = (): Locator => page.getByTestId('file-editor')

test('#83 AC10: a changed file inside the folder opens in the editor, no external editor', async () => {
  // Outside the temp folders, whose files Files and artifacts leaves out (#79 D7).
  outsideHome()
  repo = join(fake.home, '..', 'repo')
  mkdirSync(repo)
  const runs = fakeCode()
  mkdirSync(join(repo, 'src'), { recursive: true })
  writeFileSync(join(repo, 'src', 'x.ts'), 'export const x = 1\n')
  writeFileSync(join(repo, 'report.html'), '<p>report</p>\n')
  await launch()
  await createWorkspace(repo, 'repo')
  await recordOpenPath(app!)
  await agentTab().click()
  await claudeCard('agent', [
    userPrompt('Add x', 100),
    toolUse(
      'x1',
      'Edit',
      { file_path: join(repo, 'src/x.ts'), old_string: '1', new_string: '2' },
      101
    ),
    bashResult('x1', 'The file has been updated.', 102),
    ...writeFile('w1', join(repo, 'report.html'), 103)
  ])
  await expect.poll(shownChanges).toEqual(['./ report.html New +1 −0', 'src x.ts Edited +1 −1'])

  // A Files and artifacts row inside the folder opens in the editor, not with the default app.
  await outputRows().filter({ hasText: 'report.html' }).getByTestId('agent-output-open').click()
  await expect(editorView()).toBeVisible()
  await expect(editorView().getByTestId('file-editor-tab')).toHaveText(['report.html'])
  await expect(editorView().locator('.cm-content')).toHaveText('<p>report</p>')

  // The card again, then its What changed row.
  await backToBoard(page)
  await boardCard(page, 'agent').getByTestId('card-open').click()
  await expectCardOpen(page, 'agent')
  await changeRows().getByRole('button', { name: 'x.ts' }).click()
  await expect(editorView()).toBeVisible()
  await expect(editorView().getByTestId('file-editor-tab')).toHaveText(['report.html', 'x.ts'])
  await expect(editorView().getByTestId('file-editor-path')).toHaveText('src/x.ts')
  await expect(editorView().locator('.cm-content')).toHaveText('export const x = 1')
  await expect(
    page.getByTestId('sidebar').getByTestId('workspace-file').getByTestId('workspace-file-count')
  ).toHaveText('2')
  await page.waitForTimeout(500)
  expect(runs()).toEqual([])
  expect(await openedPaths(app!)).toEqual([])
})

test("#75 AC12: in a card window a changed file opens with the folder, as that window's Files tab does", async () => {
  const runs = fakeCode()
  mkdirSync(join(repo, 'docs'), { recursive: true })
  mkdirSync(join(repo, 'src'), { recursive: true })
  writeFileSync(join(repo, 'docs', 'x.md'), 'one\ntwo\n')
  writeFileSync(join(repo, 'src', 'c.ts'), 'c\n')

  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const id = await claudeCard('agent', [...changesFixture(), userPrompt('Delete it', 300)])
  // Deleted and outside files aren't buttons.
  appendFileSync(
    transcriptOf(id),
    [
      toolUse('d1', 'Bash', { command: 'rm src/c.ts', description: 'Remove c' }, 301),
      bashResult('d1', '', 302),
      toolUse(
        'o1',
        'Edit',
        { file_path: '/tmp/elsewhere.txt', old_string: 'a', new_string: 'b' },
        303
      ),
      bashResult('o1', 'ok', 304)
    ].join('')
  )
  await expect.poll(shownChanges).toEqual(['src c.ts Deleted ', '/tmp elsewhere.txt Edited +1 −1'])
  await expect(changeRows().getByRole('button')).toHaveCount(0)

  // A card window has no editor view (#83 D2): there the row runs Settings > Editor.
  const opened = app!.waitForEvent('window')
  await page.getByTestId('titlebar-open-in-window').click()
  const window = await opened
  await expect(window.getByTestId('card-view')).toHaveAttribute('aria-label', 'agent')
  const windowChanges = window
    .getByTestId('side-panel')
    .getByTestId('agent-tab-group')
    .filter({ hasText: 'What changed' })
  await windowChanges.getByTestId('agent-changes-view').selectOption({ label: '#2 Rename b' })
  await windowChanges
    .getByTestId('agent-change')
    .filter({ hasText: 'x.md' })
    .getByRole('button', { name: 'x.md' })
    .click()
  await expect.poll(runs).toEqual(['run code', repo, join(repo, 'docs', 'x.md')])
  await expect(windowChanges.getByTestId('agent-changes-open-error')).toHaveCount(0)
  await expect(page.getByTestId('file-editor')).toHaveCount(0)
})

// #77: What changed and Commands show their first 10 rows, the rest behind Show all.
test('#77: What changed and Commands cut at 10 rows with Show all and Show fewer', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const lines = [userPrompt('Write twelve', 100)]
  for (let i = 0; i < 12; i++) {
    const name = `f${String(i).padStart(2, '0')}.ts`
    lines.push(
      toolUse(
        `w${i}`,
        'Write',
        { file_path: join(repo, 'src', name), content: 'a\n' },
        101 + 2 * i
      ),
      bashResult(`w${i}`, 'File created successfully', 102 + 2 * i, false, {
        type: 'create',
        filePath: join(repo, 'src', name)
      })
    )
  }
  for (let i = 0; i < 12; i++) {
    lines.push(
      bashUse(`c${i}`, `echo ${i}`, `Echo ${i}`, 200 + 2 * i),
      bashResult(`c${i}`, `${i}`, 201 + 2 * i)
    )
  }
  const id = await claudeCard('agent', lines)

  // AC1: 10 of the 12 files, the heading still all of them.
  const changesAll = changes().getByTestId('agent-changes-show-all')
  await expect(changeRows()).toHaveCount(10)
  await expect(changes().getByTestId('agent-changes-heading')).toHaveText('12 files · +12 −0')
  await expect(group('What changed').getByTestId('agent-tab-group-count')).toHaveText('10')
  await expect(changesAll).toHaveText('Show all (2 more)')
  await changesAll.click()
  await expect(changeRows()).toHaveCount(12)
  await expect(group('What changed').getByTestId('agent-tab-group-count')).toHaveText('12')
  await expect(changesAll).toHaveText('Show fewer')
  await changesAll.click()
  await expect(changeRows()).toHaveCount(10)

  // AC4: another view after Show all starts cut again.
  await changesAll.click()
  await changes().getByTestId('agent-changes-view').selectOption({ label: 'Whole session' })
  await expect(changeRows()).toHaveCount(10)
  await expect(changesAll).toHaveText('Show all (2 more)')

  // AC2: the newest 10 commands.
  const commandsAll = group('Commands').getByTestId('agent-commands-show-all')
  await expect(commandRows()).toHaveCount(10)
  await expect(commandTitles().first()).toHaveText('Echo 11')
  await expect(commandsAll).toHaveText('Show all (2 more)')
  await commandsAll.click()
  await expect(commandRows()).toHaveCount(12)
  await expect(commandsAll).toHaveText('Show fewer')
  await commandsAll.click()
  await expect(commandRows()).toHaveCount(10)

  // AC4: Show all at Last prompt, then a new prompt with 12 more files starts cut again.
  await changes().getByTestId('agent-changes-view').selectOption({ label: 'Last prompt' })
  await changesAll.click()
  await expect(changeRows()).toHaveCount(12)
  const more = [userPrompt('Write twelve more', 300)]
  for (let i = 0; i < 12; i++) {
    const name = `g${String(i).padStart(2, '0')}.ts`
    more.push(
      toolUse(
        `x${i}`,
        'Write',
        { file_path: join(repo, 'src', name), content: 'a\n' },
        301 + 2 * i
      ),
      bashResult(`x${i}`, 'File created successfully', 302 + 2 * i, false, {
        type: 'create',
        filePath: join(repo, 'src', name)
      })
    )
  }
  appendFileSync(transcriptOf(id), more.join(''))
  await expect(changes().getByTestId('agent-changes-heading')).toHaveText('12 files · +12 −0')
  await expect(changeRows()).toHaveCount(10)
  await expect(changesAll).toHaveText('Show all (2 more)')
})

// #77 AC3: lists within the limit show no button.
test('#77 AC3: 10 or fewer rows show no Show all', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  await claudeCard('agent', changesFixture())
  await expect(changeRows()).toHaveCount(2)
  await expect(commandRows()).toHaveCount(1)
  await expect(changes().getByTestId('agent-changes-show-all')).toHaveCount(0)
  await expect(group('Commands').getByTestId('agent-commands-show-all')).toHaveCount(0)
})

test('#75 AC17: at 200 px the tab has no sideways scroll, and its colours are the theme’s', async () => {
  writeFileSync(
    join(dataDir, 'bikube-settings.json'),
    '{"version":1,"settings":{"theme":"dark","fontSize":13,"fontFamily":"Menlo, Consolas, monospace","shell":"","terminalThemeDark":"Bikube Dark","terminalThemeLight":"Bikube Light","useGhosttyConfig":false,"sidePanelWidth":200,"sidePanelTab":"agent"}}'
  )
  await launch()
  await page.emulateMedia({ colorScheme: null })
  await createWorkspace(repo, 'repo')
  await claudeCard('agent', [
    ...COMMANDS_FIXTURE,
    ...changesFixture(),
    toolUse(
      'long',
      'Edit',
      {
        file_path: join(
          repo,
          'a-very-long-folder-name-that-goes-on/and-on/file-with-a-long-name.ts'
        ),
        old_string: 'a',
        new_string: 'b'
      },
      206
    ),
    bashResult('long', 'ok', 207)
  ])
  await expect(changes().getByTestId('agent-changes-heading')).toHaveText('3 files · +2 −1')
  await expect(panel()).toHaveCSS('width', '200px')
  await commandRows().nth(1).getByTestId('agent-command-toggle').click()
  await expect(commandRows().nth(1).getByTestId('agent-command-detail')).toBeVisible()

  const body = panel().getByTestId('agent-tab')
  const noSideways = (): Promise<boolean> =>
    panel()
      .locator('.side-panel-body')
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          (el.querySelector('[data-testid=agent-tab]') as HTMLElement).scrollWidth <=
            (el.querySelector('[data-testid=agent-tab]') as HTMLElement).clientWidth
      )

  /** The tab's colours, each with the token it should come from resolved in the page. */
  const colours = (): Promise<Record<string, [string, string]>> =>
    body.evaluate((tab) => {
      const resolve = (token: string): string => {
        const probe = document.createElement('span')
        probe.style.color = `var(${token})`
        document.body.append(probe)
        const colour = getComputedStyle(probe).color
        probe.remove()
        return colour
      }
      const color = (selector: string): string => {
        const el = tab.querySelector(selector)
        return el ? getComputedStyle(el).color : 'missing'
      }
      return {
        name: [color('[data-testid=agent-change-name]'), resolve('--text')],
        edited: [
          color('[data-testid=agent-change-badge][data-badge=Edited]'),
          resolve('--pill-question-text')
        ],
        renamed: [
          color('[data-testid=agent-change-badge][data-badge=Renamed]'),
          resolve('--pill-working-text')
        ],
        added: [color('.agent-change-added'), resolve('--pill-waiting-text')],
        removed: [color('.agent-change-removed'), resolve('--danger')],
        heading: [color('[data-testid=agent-changes-heading]'), resolve('--text-muted')],
        command: [color('[data-testid=agent-command-title]'), resolve('--text')]
      }
    })
  const expectThemed = async (): Promise<void> => {
    await expect.poll(noSideways).toBe(true)
    for (const [what, [shown, token]] of Object.entries(await colours())) {
      expect(shown, what).toBe(token)
    }
  }

  await expect(changeRows().first()).toBeVisible()
  await expectThemed()
  const darkText = (await colours()).name[1]

  const settings = page.getByTestId('settings-dialog')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
  await settings.getByRole('radio', { name: 'Light' }).check()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await expect.poll(async () => (await colours()).name[1]).not.toBe(darkText)
  await expectThemed()
  const lightText = (await colours()).name[1]

  await pickAppTheme(page, 'Nord')
  await expect.poll(async () => (await colours()).name[1]).not.toBe(lightText)
  await expectThemed()
})

// #79: Files and artifacts, the documents and claude.ai links the main agent made, newest first.

// Under test-results since D7 drops /tmp and /var/folders; a checkout under a hidden folder would drop it too.
function outsideHome(): string {
  const base = join(process.cwd(), 'test-results')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'agent-outputs-'))
  outsideRoots.push(dir)
  fake = fakeSshHome(dir)
  const downloads = join(fake.home, 'Downloads')
  mkdirSync(downloads)
  return downloads
}

/** A `Write` of `path` and its result. */
const writeFile = (id: string, path: string, seconds: number): string[] => [
  toolUse(id, 'Write', { file_path: path, content: 'x' }, seconds),
  bashResult(id, 'File created successfully', seconds + 1, false, {
    type: 'create',
    filePath: path
  })
]

const reply = (text: string, seconds: number): string =>
  assistant([{ type: 'text', text }], seconds)

const outputs = (): Locator => group('Files and artifacts')
const outputRows = (): Locator => outputs().getByTestId('agent-output')
const outputNames = (): Locator => outputRows().getByTestId('agent-output-name')
const outputsEmpty = (): Locator => outputs().getByTestId('agent-outputs-empty')

/** Each row as `<name> <muted line> <badge>`, the badge empty when it shows none. */
const shownOutputs = (): Promise<string[]> =>
  outputRows().evaluateAll((rows) =>
    rows.map((row) =>
      [
        row.querySelector('[data-testid=agent-output-name]')?.textContent,
        row.querySelector('[data-testid=agent-output-detail]')?.textContent,
        row.querySelector('[data-testid=agent-output-badge]')?.textContent ?? ''
      ].join(' ')
    )
  )

test('#79 AC1: a Write of a document in Downloads shows it under ~/Downloads, code shows nothing', async () => {
  const downloads = outsideHome()
  writeFileSync(join(downloads, 'a.pdf'), 'pdf')
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'src', 'x.ts'), 'x')
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  const id = await claudeCard('agent', HEADER_FIXTURE)
  await expect(panel().getByTestId('agent-tab-model')).toHaveText('claude-opus-4-8')
  await expect(outputsEmpty()).toHaveText('No files or artifacts yet.')
  await expect(outputs().getByTestId('agent-tab-group-count')).toHaveText('0')

  appendFileSync(
    transcriptOf(id),
    [
      ...writeFile('w1', join(repo, 'src', 'x.ts'), 10),
      ...writeFile('w2', join(downloads, 'a.pdf'), 12)
    ].join('')
  )
  await expect.poll(shownOutputs, { timeout: 3000 }).toEqual(['a.pdf ~/Downloads '])
  await expect(outputs().getByTestId('agent-tab-group-count')).toHaveText('1')
  await expect(outputsEmpty()).toHaveCount(0)
  await expect(outputRows().getByTestId('files-icon')).toHaveAttribute('data-icon', /pdf/)
})

test('#79 AC2: a Bash command saving to $HOME/Downloads shows its file once it exists', async () => {
  const downloads = outsideHome()
  writeFileSync(join(downloads, 'denied.pdf'), 'pdf')
  writeFileSync(join(downloads, 'failed.pdf'), 'pdf')
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  await claudeCard('agent', [
    ...HEADER_FIXTURE,
    bashUse(
      'b1',
      'OUT="$HOME/Downloads/Cost report - v2.pdf"; python3 make.py "$OUT"',
      'Make the report',
      10
    ),
    bashResult('b1', '', 11),
    bashUse('b2', 'cp a.pdf "$HOME/Downloads/denied.pdf"', 'Copy denied', 12),
    bashResult('b2', DENIAL, 13, true, 'User rejected tool use'),
    bashUse('b3', 'cp a.pdf "$HOME/Downloads/failed.pdf"', 'Copy failed', 14),
    bashResult('b3', 'Exit code 1', 15, true, 'Error: Exit code 1')
  ])
  await expect(commandRows()).toHaveCount(3)
  await expect(outputsEmpty()).toHaveText('No files or artifacts yet.')
  await page.waitForTimeout(1500)
  await expect(outputRows()).toHaveCount(0)

  writeFileSync(join(downloads, 'Cost report - v2.pdf'), 'pdf')
  await expect.poll(shownOutputs, { timeout: 3000 }).toEqual(['Cost report - v2.pdf ~/Downloads '])
})

test('#79 AC3: a document named in the reply shows; scratch and Claude state files never', async () => {
  const downloads = outsideHome()
  writeFileSync(join(downloads, 'b.xlsx'), 'xlsx')
  mkdirSync(join(fake.home, '.claude'), { recursive: true })
  writeFileSync(join(fake.home, '.claude', 'd.png'), 'png')
  const scratch = `/tmp/bikube-79-${randomUUID()}.png`
  writeFileSync(scratch, 'png')
  try {
    await launch()
    await createWorkspace(repo, 'repo')
    await agentTab().click()
    await claudeCard('agent', [
      ...HEADER_FIXTURE,
      reply(`I've saved it to ${join(downloads, 'b.xlsx')}.`, 10),
      reply(`The chart is at ${scratch} and a copy at ~/.claude/d.png.`, 11)
    ])
    await expect.poll(shownOutputs).toEqual(['b.xlsx ~/Downloads '])
  } finally {
    rmSync(scratch, { force: true })
  }
})

test('#79 AC4: a file opens with the default app and reveals; unlisted and deleted files open nothing', async () => {
  const downloads = outsideHome()
  const pdf = join(downloads, 'a.pdf')
  writeFileSync(pdf, 'pdf')
  writeFileSync(join(downloads, 'other.pdf'), 'pdf')
  await launch()
  await createWorkspace(repo, 'repo')
  await recordOpenPath(app!)
  await app!.evaluate(({ shell }) => {
    const revealed: string[] = []
    ;(globalThis as { revealedPaths?: string[] }).revealedPaths = revealed
    shell.showItemInFolder = (path: string) => {
      revealed.push(path)
    }
  })
  const revealedPaths = (): Promise<string[]> =>
    app!.evaluate(() => [...((globalThis as { revealedPaths?: string[] }).revealedPaths ?? [])])
  await agentTab().click()
  const id = await claudeCard('agent', [...HEADER_FIXTURE, ...writeFile('w1', pdf, 10)])

  await outputRows().getByTestId('agent-output-open').click()
  await expect.poll(() => openedPaths(app!)).toEqual([pdf])
  await expect(outputs().getByTestId('agent-outputs-open-error')).toHaveCount(0)

  // Reveal shows on hover and focus, and is always in the Tab order.
  const reveal = outputRows().getByTestId('agent-output-reveal')
  await expect(reveal).toHaveAttribute('aria-label', 'Reveal a.pdf')
  await page.mouse.move(0, 0)
  await outputRows().getByTestId('agent-output-open').focus()
  await expect(reveal).toHaveCSS('opacity', '0')
  await page.keyboard.press('Tab')
  await expect(reveal).toBeFocused()
  await expect(reveal).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect.poll(revealedPaths).toEqual([pdf])

  // A path the summary never listed, asked for from the page: nothing opens or reveals.
  const asked = await page.evaluate(
    async ([session, path]) => {
      const api = (
        window as unknown as {
          bikube: {
            agentTab: {
              openOutput: (sessionId: string, path: string) => Promise<unknown>
              revealOutput: (sessionId: string, path: string) => Promise<boolean>
            }
          }
        }
      ).bikube.agentTab
      return [await api.openOutput(session, path), await api.revealOutput(session, path)]
    },
    [id, join(downloads, 'other.pdf')] as const
  )
  expect(asked).toEqual([{ ok: false, reason: 'refused' }, false])
  expect(await openedPaths(app!)).toEqual([pdf])
  expect(await revealedPaths()).toEqual([pdf])

  // Deleted after it was listed: gone within 3 s.
  rmSync(pdf)
  await expect(outputRows()).toHaveCount(0, { timeout: 3000 })
  await expect(outputsEmpty()).toHaveText('No files or artifacts yet.')
})

test('#79 AC5: artifacts from Artifact and Claude Docs results and the reply open their links', async () => {
  await launch()
  await createWorkspace(repo, 'repo')
  const opened = await (async () => {
    await app!.evaluate(({ shell }) => {
      const links: string[] = []
      ;(globalThis as { openedLinks?: string[] }).openedLinks = links
      shell.openExternal = async (url: string) => {
        links.push(url)
      }
    })
    return () =>
      app!.evaluate(() => [...((globalThis as { openedLinks?: string[] }).openedLinks ?? [])])
  })()
  await agentTab().click()
  const page1 = 'https://claude.ai/code/artifact/0b3c9d1e-5f2a-4c7b-9e8d-1a2b3c4d5e6f'
  const doc = 'https://claude.ai/artifact/plan123'
  const linked = 'https://claude.ai/artifact/linked456'
  await claudeCard('agent', [
    ...HEADER_FIXTURE,
    toolUse('a1', 'Artifact', { file_path: 'report.html' }, 10),
    bashResult('a1', JSON.stringify({ url: page1, title: 'Cost report' }), 11, false, {
      url: page1,
      title: 'Cost report'
    }),
    toolUse(
      'd1',
      'mcp__claude_ai_Claude_Docs__batch',
      { container: { kind: 'project', create: { name: 'Plan' } }, batch: [] },
      12
    ),
    bashResult('d1', JSON.stringify({ frame: { url: doc, slug: 'plan123' } }), 13),
    reply(`Here it is: ${linked}`, 14),
    // The same Artifact link again: one row, now the newest.
    reply(`Open ${page1} again.`, 15)
  ])
  await expect
    .poll(shownOutputs)
    .toEqual(['Cost report claude.ai Page', `${linked} claude.ai `, 'Plan claude.ai Doc'])

  await outputRows().filter({ hasText: 'Plan' }).getByTestId('agent-output-open').click()
  await expect.poll(opened).toEqual([doc])
  await expect(outputRows().getByTestId('agent-output-reveal')).toHaveCount(0)
})

test('#79 AC6: 12 outputs show 10 with Show all, and the group stays collapsed across cards', async () => {
  const downloads = outsideHome()
  const lines = [...HEADER_FIXTURE]
  for (let i = 0; i < 12; i++) {
    const path = join(downloads, `r${String(i).padStart(2, '0')}.pdf`)
    writeFileSync(path, 'pdf')
    lines.push(...writeFile(`w${i}`, path, 10 + 2 * i))
  }
  await launch()
  await createWorkspace(repo, 'repo')
  await agentTab().click()
  await claudeCard('agent', lines)

  const all = outputs().getByTestId('agent-outputs-show-all')
  await expect(outputRows()).toHaveCount(10)
  await expect(outputNames().first()).toHaveText('r11.pdf')
  await expect(outputs().getByTestId('agent-tab-group-count')).toHaveText('10')
  await expect(all).toHaveText('Show all (2 more)')
  await all.click()
  await expect(outputRows()).toHaveCount(12)
  await expect(outputs().getByTestId('agent-tab-group-count')).toHaveText('12')
  await expect(all).toHaveText('Show fewer')
  await all.click()
  await expect(outputRows()).toHaveCount(10)

  await groupToggle('Files and artifacts').click()
  await expect(groupToggle('Files and artifacts')).toHaveAttribute('aria-expanded', 'false')
  await expect(outputRows().first()).toBeHidden()
  await backToBoard(page)
  await claudeCard('second', lines)
  await expect(panel().getByTestId('agent-tab-model')).toHaveText('claude-opus-4-8')
  await expect(groupToggle('Files and artifacts')).toHaveAttribute('aria-expanded', 'false')
  await expect(groupToggle('Commands')).toHaveAttribute('aria-expanded', 'true')
})

test('#79 AC7: at 200 px a long file name truncates, and the rows use the theme’s colours', async () => {
  const downloads = outsideHome()
  const long = join(
    downloads,
    'A very long report name that goes on and on and on past the panel edge - final v2.pdf'
  )
  writeFileSync(long, 'pdf')
  writeFileSync(
    join(dataDir, 'bikube-settings.json'),
    '{"version":1,"settings":{"theme":"dark","fontSize":13,"fontFamily":"Menlo, Consolas, monospace","shell":"","terminalThemeDark":"Bikube Dark","terminalThemeLight":"Bikube Light","useGhosttyConfig":false,"sidePanelWidth":200,"sidePanelTab":"agent"}}'
  )
  await launch()
  await page.emulateMedia({ colorScheme: null })
  await createWorkspace(repo, 'repo')
  await claudeCard('agent', [
    ...HEADER_FIXTURE,
    toolUse('a1', 'Artifact', { file_path: 'report.html' }, 10),
    bashResult('a1', 'ok', 11, false, { url: 'https://claude.ai/artifact/p1', title: 'Page one' }),
    toolUse(
      'd1',
      'mcp__claude_ai_Claude_Docs__batch',
      { container: { kind: 'project', create: { name: 'Plan' } }, batch: [] },
      12
    ),
    bashResult('d1', JSON.stringify({ frame: { url: 'https://claude.ai/artifact/d1' } }), 13),
    ...writeFile('w1', long, 14)
  ])
  await expect(outputRows()).toHaveCount(3)
  await expect(panel()).toHaveCSS('width', '200px')

  const name = outputRows().first().getByTestId('agent-output-name')
  await expect(name).toHaveCSS('text-overflow', 'ellipsis')
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)

  const body = panel().getByTestId('agent-tab')
  const noSideways = (): Promise<boolean> =>
    panel()
      .locator('.side-panel-body')
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          (el.querySelector('[data-testid=agent-tab]') as HTMLElement).scrollWidth <=
            (el.querySelector('[data-testid=agent-tab]') as HTMLElement).clientWidth
      )
  const colours = (): Promise<Record<string, [string, string]>> =>
    body.evaluate((tab) => {
      const resolve = (token: string): string => {
        const probe = document.createElement('span')
        probe.style.color = `var(${token})`
        document.body.append(probe)
        const colour = getComputedStyle(probe).color
        probe.remove()
        return colour
      }
      const color = (selector: string): string => {
        const el = tab.querySelector(selector)
        return el ? getComputedStyle(el).color : 'missing'
      }
      return {
        name: [color('[data-testid=agent-output-name]'), resolve('--text')],
        detail: [color('[data-testid=agent-output-detail]'), resolve('--text-muted')],
        doc: [
          color('[data-testid=agent-output-badge][data-badge=Doc]'),
          resolve('--pill-working-text')
        ],
        page: [
          color('[data-testid=agent-output-badge][data-badge=Page]'),
          resolve('--pill-waiting-text')
        ]
      }
    })
  const expectThemed = async (): Promise<void> => {
    await expect.poll(noSideways).toBe(true)
    for (const [what, [shown, token]] of Object.entries(await colours())) {
      expect(shown, what).toBe(token)
    }
  }

  await expectThemed()
  const darkText = (await colours()).name[1]

  const settings = page.getByTestId('settings-dialog')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
  await settings.getByRole('radio', { name: 'Light' }).check()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await expect.poll(async () => (await colours()).name[1]).not.toBe(darkText)
  await expectThemed()
  const lightText = (await colours()).name[1]

  await pickAppTheme(page, 'Nord')
  await expect.poll(async () => (await colours()).name[1]).not.toBe(lightText)
  await expectThemed()
})
