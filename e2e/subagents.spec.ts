import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeProjectFolder } from '../src/core/claude-stats'
import { backToBoard, expectCardOpen } from './card-view'
import { fakeClaudeHome } from './fake-claude'
import { launchApp, removeDataDirs } from './launch'

// A session's running subagents nested under its sidebar row, and a click on one switching Claude
// Code's own view to it. The fake `claude` draws Claude Code's fullscreen agent list and takes
// its clicks; the subagents come from a transcript the test writes.

const SESSION = '5e0b6f1c-5d2a-4c1b-9a8e-3f1d2c4b5a69'
const AGENTS = ['Alpha task', 'Beta task', 'Gamma task']

const FAKE_TUI = `
const agents = ${JSON.stringify(AGENTS)}
let viewed = -1
const draw = () => {
  const line = '─'.repeat(40)
  const rows = [
    'view: ' + (viewed < 0 ? 'main' : agents[viewed]),
    viewed < 0 ? line : line + ' ' + agents[viewed] + ' ─',
    '❯ ', line, '  auto mode on', '',
    '  ' + (viewed < 0 ? '⏺' : '◯') + ' main',
    ...agents.map((_, i) => '  ' + (viewed === i ? '⏺' : '◯') + ' general-purpose  Working')
  ]
  process.stdout.write('\\x1b[2J\\x1b[H' + rows.join('\\r\\n'))
}
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => {
  const press = /\\x1b\\[<0;\\d+;(\\d+)M/.exec(String(data))
  if (press) viewed = Number(press[1]) - 8
  if (String(data) === 'q') {
    process.stdout.write('\\x1b[?1000l\\x1b[?1004l\\x1b[?1049l')
    process.exit()
  }
  draw()
})
process.stdout.write('\\x1b[?1049h\\x1b[?1000h\\x1b[?1006h\\x1b[?1004h\\x1b]7501;?\\x07')
draw()
`

let app: ElectronApplication
let page: Page
let root: string
let transcript: string

const entry = (type: 'assistant' | 'user', content: unknown): string =>
  JSON.stringify({
    type,
    timestamp: new Date().toISOString(),
    message: { role: type, content: [content] }
  }) + '\n'

const launchAgent = (description: string, i: number): string =>
  entry('assistant', {
    type: 'tool_use',
    id: `task${i}`,
    name: 'Agent',
    input: { subagent_type: 'general-purpose', description, prompt: description }
  })

test.beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bikube-subagents-')))
  const fake = fakeClaudeHome(root)
  writeFileSync(join(root, 'tui.cjs'), FAKE_TUI)
  writeFileSync(
    join(fake.home, 'bin', 'claude'),
    `#!/bin/bash
"$BIKUBE_BIN/board" session . ${SESSION}
ELECTRON_RUN_AS_NODE=1 exec "$BIKUBE_EXECUTABLE" "${join(root, 'tui.cjs')}"
`
  )
  chmodSync(join(fake.home, 'bin', 'claude'), 0o755)
  const project = join(fake.home, '.claude', 'projects', encodeProjectFolder(root))
  transcript = join(project, `${SESSION}.jsonl`)
  mkdirSync(join(project, SESSION, 'subagents'), { recursive: true })
  writeFileSync(join(project, SESSION, 'subagents', 'agent-1.jsonl'), '')
  writeFileSync(transcript, '')
  ;({ app, page } = await launchApp({ env: { ...fake.env, BIKUBE_HOME_DIR: fake.home } }))
})

test.afterEach(async () => {
  await app?.close()
  removeDataDirs()
  rmSync(root, { recursive: true, force: true })
})

const subagents = (): Locator => page.getByTestId('workspace-subagent')
const screen = (): Promise<string> =>
  page
    .getByTestId('card-view')
    .getByTestId('terminal')
    .evaluate((el) => {
      const { buffer } = (el as unknown as { __xterm: import('@xterm/xterm').Terminal }).__xterm
      return buffer.active.getLine(buffer.active.baseY)?.translateToString(true) ?? ''
    })

test('running subagents nest under their session, and a click shows one in Claude Code', async () => {
  await page.getByTestId('workspace-add').click()
  await page.getByTestId('workspace-directory').fill(root)
  await page.getByTestId('workspace-name').fill('alpha')
  const diagram = page.getByTestId('workspace-architecture-switch')
  // On, then off, so the choice is the test's whenever the installed-agents check answers.
  await diagram.check()
  await diagram.uncheck()
  await page.getByTestId('workspace-submit').click()
  await page.getByTestId('column').first().getByTestId('new-card').click()
  await page.getByTestId('new-card-input').fill('Overhaul')
  await page.getByTestId('new-card-input').press('Enter')
  await expectCardOpen(page, 'Overhaul')
  await expect.poll(screen, { timeout: 15_000 }).toBe('view: main')
  await expect(subagents()).toHaveCount(0)

  appendFileSync(transcript, AGENTS.map(launchAgent).join(''))
  await expect(subagents()).toHaveText(AGENTS)
  // Under the session's own row, which stays the only terminal listed.
  await expect(page.getByTestId('workspace-terminal')).toHaveCount(1)

  // From the board: the terminal opens, on that agent, its row marked.
  await backToBoard(page)
  await subagents().nth(1).click()
  await expectCardOpen(page, 'Overhaul')
  await expect.poll(screen).toBe('view: Beta task')
  await expect(subagents().nth(1)).toHaveAttribute('aria-current', 'true')

  // Another while it is open, then the session's own row: back to main.
  await subagents().nth(2).click()
  await expect.poll(screen).toBe('view: Gamma task')
  await page.getByTestId('workspace-terminal').click()
  await expect.poll(screen).toBe('view: main')
  await expect(page.locator('[data-testid=workspace-subagent][aria-current]')).toHaveCount(0)

  // One that finished leaves; the rest go with the `claude` that ran them.
  appendFileSync(
    transcript,
    entry('user', { type: 'tool_result', tool_use_id: 'task0', content: '' })
  )
  await expect(subagents()).toHaveText(['Beta task', 'Gamma task'])
  await page.getByTestId('card-view').getByTestId('terminal').click()
  await page.keyboard.type('q')
  await expect(subagents()).toHaveCount(0)
})
