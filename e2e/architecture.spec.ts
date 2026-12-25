import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeProjectFolder } from '../src/core/claude-stats'
import { SYSTEM_WORKFLOWS } from '../src/core/system-workflows'
import { cardView, expectCardOpen, openTerminal } from './card-view'
import { claudeLogLines, fakeClaudeHome, type FakeClaudeHome } from './fake-claude'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// The architecture diagram: the toolbar's Architecture button asking before anything is made,
// yes making the workspace's system workflow and running it, the diagram drawn from what the run
// published (Archify's own layout, computed by the bundled Archify that main runs), a component's
// panel, a layer, the system workflow in the Workflows tab (seen, switched, removed, never an
// agent's to change), the New workspace dialog's switch, and the changelog: what a Claude Code
// card's agent changed, on the diagram, with the summary a run writes.
//
// The fake `claude` on the fake login PATH is the run's agent when started with
// `run-settings.json` (the architecture workflow's): it reads its guide, copies the fixture's files into its work
// folder (beside its `--settings` file) and runs the real `board architecture publish`, or, handed a
// `changelog <key>` payload, saves the fixture's changelog. Any other start is #5's fake.

const OVERVIEW = {
  schema_version: 1,
  diagram_type: 'architecture',
  meta: { title: 'Shop', output: 'shop.html', quality_profile: 'standard' },
  layout: { mode: 'auto' },
  components: [
    {
      id: 'web',
      type: 'frontend',
      label: 'Web',
      sublabel: 'React',
      explanation: 'The storefront.'
    },
    {
      id: 'api',
      type: 'backend',
      label: 'API',
      sublabel: 'Node',
      drilldowns: [{ href: 'api.html', label: 'Inside the API' }]
    },
    { id: 'db', type: 'database', label: 'Postgres' }
  ],
  boundaries: [{ kind: 'region', label: 'Fly', wraps: ['api', 'db'] }],
  connections: [
    { from: 'web', to: 'api', label: 'HTTPS' },
    { from: 'api', to: 'db', label: 'SQL' }
  ]
}

const LAYER = {
  schema_version: 1,
  diagram_type: 'architecture',
  meta: { title: 'Inside the API', output: 'api.html', quality_profile: 'standard' },
  layout: { mode: 'auto' },
  components: [
    { id: 'routes', type: 'backend', label: 'Routes' },
    { id: 'auth', type: 'security', label: 'Auth' }
  ],
  connections: [{ from: 'routes', to: 'auth', label: 'verify' }]
}

const MAP = {
  summary: 'A small shop: a React storefront over a Node API and Postgres.',
  stack: ['React', 'Node', 'Postgres'],
  components: {
    web: { paths: ['src/web/'], tech: ['React', 'Vite'], runsOn: 'Vercel' },
    api: { paths: ['src/api/'], tech: ['Node'], runsOn: 'Fly' },
    routes: { paths: ['src/api/routes/'], tech: [] },
    auth: { paths: ['src/api/auth/', 'src/api/session.ts'], tech: [] },
    db: { paths: ['schema.sql'], tech: ['PostgreSQL'] }
  }
}

const CHANGELOG = {
  title: 'Adds sign-in',
  summary: 'Users can sign in; the API checks a session on every route.',
  changes: [
    {
      kind: 'feature',
      title: 'People can sign in',
      what: 'The shop now has accounts: a visitor signs in and stays signed in.',
      components: ['auth', 'web']
    },
    {
      kind: 'behavior',
      title: 'Every request is checked',
      what: 'Before, any request was served. Now one without a valid session is turned away.',
      components: ['routes']
    }
  ],
  components: [{ id: 'auth', change: 'added', what: 'A new session check built on JWT.' }],
  risks: ['Tokens never expire yet.']
}

const FAKE_ARCHITECT = `#!/bin/bash
case " $* " in
  *"/run-settings.json "*) ;;
  *) exec "$(dirname "$0")/claude-card" "$@" ;;
esac
echo "$*" >> "$BIKUBE_CLAUDE_LOG"
settings= prev=
for a in "$@"; do [ "$prev" = --settings ] && settings=$a; prev=$a; done
work="$(dirname "$settings")/work"
guide=$("$BIKUBE_BIN/board" guide 2>/dev/null)
printf '%s' "$guide" > "$FAKE_ARCH_DIR/guide.txt"
key=$(printf '%s\\n' "$guide" | sed -n 's/^changelog \\([A-Za-z0-9_-]*\\)$/\\1/p' | head -1)
if [ -n "$key" ]; then
  cp "$FAKE_ARCH_DIR/changelog.json" "$work/changelog.json"
  "$BIKUBE_BIN/board" architecture changelog "$key" > "$FAKE_ARCH_DIR/out.txt" 2>&1
else
  [ -e "$FAKE_ARCH_DIR/hold" ] && "$BIKUBE_BIN/board" activity . question
  while [ -e "$FAKE_ARCH_DIR/hold" ]; do sleep 0.2; done
  cp "$FAKE_ARCH_DIR"/src/*.json "$work"/
  "$BIKUBE_BIN/board" architecture publish > "$FAKE_ARCH_DIR/out.txt" 2>&1
fi
"$BIKUBE_BIN/board" workflow done 'Drew the diagram'
`

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let root: string
let repo: string
let fixture: string
let fake: FakeClaudeHome

test.beforeEach(() => {
  dataDir = newDataDir()
  root = mkdtempSync(join(tmpdir(), 'bikube-architecture-'))
  repo = join(root, 'shop')
  mkdirSync(repo)
  fake = fakeClaudeHome(root)
  renameSync(join(fake.home, 'bin', 'claude'), join(fake.home, 'bin', 'claude-card'))
  writeFileSync(join(fake.home, 'bin', 'claude'), FAKE_ARCHITECT)
  chmodSync(join(fake.home, 'bin', 'claude'), 0o755)
  fixture = join(root, 'fixture')
  mkdirSync(join(fixture, 'src'), { recursive: true })
  writeFileSync(join(fixture, 'src', 'architecture.json'), JSON.stringify(OVERVIEW))
  writeFileSync(join(fixture, 'src', 'api.architecture.json'), JSON.stringify(LAYER))
  writeFileSync(join(fixture, 'src', 'map.json'), JSON.stringify(MAP))
  writeFileSync(join(fixture, 'changelog.json'), JSON.stringify(CHANGELOG))
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
  rmSync(root, { recursive: true, force: true })
})

async function launch(): Promise<void> {
  ;({ app, page } = await launchApp({
    dataDir,
    env: { ...fake.env, BIKUBE_HOME_DIR: fake.home, FAKE_ARCH_DIR: fixture }
  }))
}

/** Creates the workspace with plain cards; `diagram` leaves the dialog's switch on. */
async function createWorkspace(diagram = false): Promise<void> {
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  if (diagram) await page.getByTestId('workspace-architecture-switch').check()
  await page.getByTestId('workspace-directory').fill(repo)
  await page.getByTestId('workspace-name').fill('Shop')
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
}

interface SavedWorkflow {
  name: string
  enabled: boolean
  schedule: string
  system?: string
  runs: { outcome: string; summary?: string }[]
}

function savedWorkflows(): SavedWorkflow[] {
  const path = join(dataDir, 'bikube-workflows.json')
  if (!existsSync(path)) return []
  const file = JSON.parse(readFileSync(path, 'utf8')) as {
    workspaces?: Record<string, SavedWorkflow[]>
  }
  return Object.values(file.workspaces ?? {}).flat()
}

const view = (): Locator => page.getByTestId('architecture')
const nodes = (): Locator => view().getByTestId('architecture-node')
const node = (id: string): Locator =>
  view().locator(`[data-testid=architecture-node][data-component="${id}"]`)
const sidePanel = (): Locator => view().getByTestId('architecture-panel')

/** Opens the view and has the fake agent draw the fixture's diagram. */
async function drawDiagram(): Promise<void> {
  await page.getByTestId('toolbar-architecture').click()
  await view().getByTestId('architecture-create').click()
  await expect(nodes()).toHaveText(['WebReact', 'APINode', 'Postgres'], { timeout: 30_000 })
}

test('Architecture asks first; yes makes the system workflow and draws the diagram', async () => {
  await launch()
  await createWorkspace()
  // Nothing was made with the workspace: the switch was off.
  await page.getByTestId('toolbar-architecture').click()
  await expect(view().getByTestId('architecture-title')).toHaveText('Shop › Architecture')
  await expect(view().getByTestId('architecture-first-run')).toContainText(
    `Adds the system workflow “${SYSTEM_WORKFLOWS.architecture.name}”`
  )
  await page.waitForTimeout(500)
  expect(savedWorkflows()).toEqual([])
  expect(claudeLogLines(fake.log)).toEqual([])

  await view().getByTestId('architecture-create').click()
  await expect
    .poll(() => savedWorkflows().map((w) => [w.name, w.system, w.enabled, w.schedule]))
    .toEqual([['Architecture diagram', 'architecture', true, '0 10 * * *']])
  await expect(nodes()).toHaveText(['WebReact', 'APINode', 'Postgres'], { timeout: 30_000 })
  expect(readFileSync(join(fixture, 'out.txt'), 'utf8')).toContain(
    'Published: 2 diagrams, 5 components.'
  )

  // The run: Claude Code with Archify as a plugin and its own settings: Bikube's hooks, edits
  // accepted in its work folder, only the job's commands allowed, no skipped permissions.
  const [started] = claudeLogLines(fake.log)
  expect(started).toContain('--plugin-dir ')
  expect(started).not.toContain('dangerously')
  const settingsPath = /--settings (\S+run-settings\.json)/.exec(started)?.[1] ?? ''
  expect(settingsPath.startsWith(join(dataDir, 'architecture'))).toBe(true)
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
    hooks: Record<string, unknown>
    permissions: { allow: string[]; defaultMode: string; additionalDirectories: string[] }
  }
  expect(Object.keys(settings.hooks)).toContain('SessionStart')
  expect(settings.permissions.defaultMode).toBe('auto')
  expect(settings.permissions.additionalDirectories[0]).toBe(join(settingsPath, '..', 'work'))
  expect(settings.permissions.allow).toContain('Bash(board architecture:*)')
  const guide = readFileSync(join(fixture, 'guide.txt'), 'utf8')
  expect(guide).toContain('You are running as the workflow "Architecture diagram"')
  expect(guide).toContain(`The project: ${repo}`)
  expect(guide).toContain('board architecture publish')
  await expect.poll(() => savedWorkflows()[0]?.runs[0]?.outcome).toBe('done')

  // Open, it is listed under its workspace like Agent setup, marked current; its row stays when
  // the workspace goes back to its board and brings the diagram back.
  const row = page.getByTestId('sidebar').getByTestId('workspace-architecture')
  await expect(row).toHaveAttribute('aria-current', 'true')
  await page.getByTestId('sidebar').getByTestId('workspace-item').first().click()
  await expect(view()).toHaveCount(0)
  await expect(row).not.toHaveAttribute('aria-current')
  await row.click()
  await expect(nodes()).toHaveCount(3)

  // What it shows: the totals, the boundary, the labels, the overview's panel.
  await expect(view().getByTestId('architecture-subtitle')).toContainText('5 components · 1 layer')
  await expect(view().getByTestId('architecture-fresh')).toHaveText('Up to date')
  // Nothing to redraw: Update is off.
  await expect(view().getByTestId('architecture-update')).toBeDisabled()
  await expect(view().locator('.arch-boundary-label')).toHaveText(['Fly'])
  await expect(view().locator('.arch-edge-label')).toHaveText(['HTTPS', 'SQL'])
  await expect(sidePanel().getByTestId('architecture-summary')).toHaveText(MAP.summary)
  await expect(sidePanel().locator('.arch-chip')).toHaveText(['React', 'Node', 'Postgres'])
  await expect(view().getByTestId('architecture-archify')).toBeVisible()

  // A component: what it is built with, where it runs, its code and connections.
  await node('api').click()
  const component = sidePanel().getByTestId('architecture-component')
  await expect(component).toContainText('Service · Node')
  await expect(component).toContainText('Fly')
  await expect(component.locator('.arch-path')).toHaveText(['src/api/'])
  await expect(component.locator('.arch-row-text')).toHaveText(['Postgres', 'Web'])
  await expect(node('api')).toHaveAttribute('aria-pressed', 'true')

  // Its layer, and back by the trail.
  await view().getByTestId('architecture-drill').click()
  await expect(nodes()).toHaveText(['Routes', 'Auth'])
  await expect(view().getByTestId('architecture-trail')).toHaveText('ShopInside the API')
  await view().getByTestId('architecture-trail').getByRole('button', { name: 'Shop' }).click()
  await expect(nodes()).toHaveCount(3)

  // Kept across a restart, in Bikube's own data and neither state nor project.
  expect(existsSync(join(dataDir, 'architecture'))).toBe(true)
  expect(readFileSync(join(dataDir, 'bikube-state.json'), 'utf8')).not.toContain('Postgres')
  expect(existsSync(join(repo, '.archify'))).toBe(false)
  await app!.close()
  await launch()
  await page.getByTestId('toolbar-architecture').click()
  await expect(nodes()).toHaveText(['WebReact', 'APINode', 'Postgres'])
})

test('the system workflow shows what it is for, is switched and removed by the user only', async () => {
  await launch()
  await createWorkspace()
  await drawDiagram()
  // Its close button takes it out of the sidebar too.
  await view().getByTestId('architecture-close').click()
  await expect(page.getByTestId('workspace-architecture')).toHaveCount(0)

  await page.getByTestId('side-panel-tab-workflows').click()
  const row = page.locator('[data-testid=workflow][data-workflow-name="Architecture diagram"]')
  await expect(row.getByTestId('workflow-system')).toHaveText('System')
  await expect(row.getByTestId('workflow-purpose')).toHaveText(
    SYSTEM_WORKFLOWS.architecture.purpose
  )

  // Its dialog: what it is, when it runs; the prompt read-only and the name not there to change.
  await row.getByTestId('workflow-menu').click()
  await expect(page.getByTestId('workflow-menu-run-with')).toHaveCount(0)
  await page.getByTestId('workflow-menu-edit').click()
  const dialog = page.getByTestId('workflow-dialog')
  await expect(dialog.getByTestId('workflow-system-note')).toContainText(
    'Bikube made this workflow when you asked for an architecture diagram.'
  )
  await expect(dialog.getByTestId('workflow-name')).toHaveCount(0)
  await expect(dialog.getByTestId('workflow-prompt')).toHaveAttribute('readonly', '')
  await dialog.getByTestId('workflow-schedule-kind').selectOption('weekly')
  await dialog.getByTestId('workflow-submit').click()
  await expect(dialog).toHaveCount(0)
  await expect
    .poll(() => savedWorkflows().map((w) => [w.name, w.system, w.schedule]))
    .toEqual([['Architecture diagram', 'architecture', '0 10 * * 1']])

  // Off, like any workflow.
  await row.getByTestId('workflow-enabled').uncheck()
  await expect.poll(() => savedWorkflows()[0].enabled).toBe(false)

  // An agent can't change, remove or shadow it.
  await openTerminal(page)
  const refused = join(root, 'refused.txt')
  await cardView(page).getByTestId('terminal').first().click()
  await page.keyboard.type(
    `{ bikube workflow delete 'Architecture diagram'; bikube workflow enable 'Architecture diagram'; bikube workflow create 'architecture diagram' x; } > '${refused}' 2>&1; echo done >> '${refused}'`
  )
  await page.keyboard.press('Enter')
  await expect
    .poll(() => (existsSync(refused) ? readFileSync(refused, 'utf8') : ''))
    .toContain('done')
  const said = readFileSync(refused, 'utf8')
  expect(
    said.split(
      'board: a system workflow is turned on, off or removed only by the user, in the Workflows tab'
    )
  ).toHaveLength(3)
  expect(said).toContain('board: "architecture diagram" is a system workflow\'s name')
  expect(savedWorkflows()).toHaveLength(1)
  expect(savedWorkflows()[0].enabled).toBe(false)

  // Removed by the user: the diagram stays, and nothing makes the workflow again unasked.
  await row.getByTestId('workflow-menu').click()
  await page.getByTestId('workflow-menu-delete').click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect.poll(savedWorkflows).toEqual([])
})

test('the New workspace dialog’s switch draws the diagram with the workspace', async () => {
  writeFileSync(join(fixture, 'hold'), '')
  await launch()
  await createWorkspace(true)
  await expect.poll(() => savedWorkflows().map((w) => w.system)).toEqual(['architecture'])

  // The run going: the view says so, with what to do meanwhile.
  await page.getByTestId('toolbar-architecture').click()
  // Its agent stopped to ask: the view, its header and the toolbar say so, not a spinner.
  const progress = view().getByTestId('architecture-progress')
  await expect(progress).toContainText('Waiting for your answer')
  await expect(progress.getByTestId('architecture-open-terminal')).toHaveText(
    'Answer in its terminal'
  )
  await expect(view().getByTestId('architecture-asking')).toHaveText('Needs your answer')
  await expect(view().getByTestId('architecture-stop')).toBeVisible()
  rmSync(join(fixture, 'hold'))
  await expect(nodes()).toHaveCount(3, { timeout: 30_000 })
})

// The changelog: a Claude Code card's transcript, as #75's tests write one.

const T0 = Date.parse('2026-11-01T10:00:00Z')
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString()
const line = (entry: object): string => `${JSON.stringify(entry)}\n`

const userPrompt = (text: string, seconds: number): string =>
  line({
    type: 'user',
    timestamp: at(seconds),
    isSidechain: false,
    uuid: randomUUID(),
    cwd: repo,
    message: { role: 'user', content: text }
  })

/** A `Write` creating `path` (relative to the repo) with `lines` lines, and its result. */
const writeNew = (id: string, path: string, lines: number, seconds: number): string[] => [
  line({
    type: 'assistant',
    timestamp: at(seconds),
    isSidechain: false,
    uuid: randomUUID(),
    cwd: repo,
    message: {
      model: 'claude-opus-4-8',
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id,
          name: 'Write',
          input: { file_path: join(repo, path), content: 'a\n'.repeat(lines) }
        }
      ]
    }
  }),
  line({
    type: 'user',
    timestamp: at(seconds + 1),
    isSidechain: false,
    uuid: randomUUID(),
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          content: 'File created successfully',
          is_error: false
        }
      ]
    },
    toolUseResult: { type: 'create', filePath: join(repo, path) }
  })
]

/** An `Edit` of `path` replacing one line with two, and its result. */
const edit = (id: string, path: string, seconds: number): string[] => [
  line({
    type: 'assistant',
    timestamp: at(seconds),
    isSidechain: false,
    uuid: randomUUID(),
    cwd: repo,
    message: {
      model: 'claude-opus-4-8',
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id,
          name: 'Edit',
          input: { file_path: join(repo, path), old_string: 'one', new_string: 'one\ntwo' }
        }
      ]
    }
  }),
  line({
    type: 'user',
    timestamp: at(seconds + 1),
    isSidechain: false,
    uuid: randomUUID(),
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          content: 'The file has been updated.',
          is_error: false
        }
      ]
    },
    toolUseResult: { filePath: join(repo, path) }
  })
]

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

test('the changelog puts what a card’s agent changed on the diagram, and a run explains it', async () => {
  await launch()
  await createWorkspace()
  await drawDiagram()
  await view().getByTestId('architecture-close').click()

  // A Claude Code card whose agent changed the API's auth and the web app, in two prompts.
  await page.getByTestId('side-panel-tab-agent').click()
  await page
    .getByTestId('column')
    .filter({ has: page.getByRole('heading', { name: 'Backlog', exact: true }) })
    .getByTestId('new-card')
    .click()
  await page.getByTestId('new-card-input').fill('Sign in')
  await page.getByTestId('new-card-startup').selectOption({ label: 'Claude Code' })
  await page.getByTestId('new-card-input').press('Enter')
  await expectCardOpen(page, 'Sign in')
  const session = await sessionIdOf('Sign in')
  const transcript = join(
    fake.home,
    '.claude',
    'projects',
    encodeProjectFolder(repo),
    `${session}.jsonl`
  )
  mkdirSync(join(transcript, '..'), { recursive: true })
  writeFileSync(
    transcript,
    [
      userPrompt('Add the login page', 100),
      ...writeNew('w1', 'src/web/Login.tsx', 12, 101),
      userPrompt('Check sessions in the API', 200),
      ...writeNew('w2', 'src/api/auth/jwt.ts', 30, 201),
      ...writeNew('w3', 'src/api/session.ts', 8, 203),
      ...edit('e1', 'src/api/routes/index.ts', 205),
      ...edit('e2', 'README.md', 207)
    ].join('')
  )

  // The Agent tab names the components, not the files.
  const changes = page
    .getByTestId('side-panel')
    .getByTestId('agent-tab-group')
    .filter({ hasText: 'What changed' })
  await expect(changes.getByTestId('agent-changes-heading')).toHaveText('2 parts changed')
  await expect(changes.locator('.agent-changes-component-name')).toHaveText(['Auth', 'Routes'])
  await expect(changes.locator('.agent-changes-rest')).toHaveText(['1 file outside the diagram'])

  // View changelog: the diagram with the changed parts marked and numbered.
  await changes.getByTestId('agent-changes-open').click()
  await expect(view().getByTestId('architecture-title')).toHaveText(
    'Shop › Architecture › Changelog'
  )
  await expect(view().getByTestId('architecture-changes-stats')).toHaveText(
    '2 parts of the project changed'
  )
  // The overview lights the API, whose layer holds both changed parts.
  await expect(node('api')).toHaveAttribute('data-change', 'modified')
  await expect(node('web')).not.toHaveAttribute('data-change')
  const entries = sidePanel().getByTestId('architecture-entry')
  await expect(entries.locator('.arch-entry-name')).toHaveText(['Auth', 'Routes'])
  await expect(entries.locator('.arch-badge')).toHaveText(['New', 'Changed'])
  // Unexplained, it says where, offers the explanation, and keeps the files folded away.
  await expect(sidePanel().getByTestId('architecture-unexplained')).toContainText(
    '2 parts of the project changed'
  )
  const files = sidePanel().getByTestId('architecture-files')
  await expect(files.locator('summary')).toHaveText('4 files changed')
  await expect(files.getByTestId('architecture-file').first()).toBeHidden()
  await expect(entries.first()).not.toContainText('jwt.ts')

  // An entry shows its component on the layer that holds it.
  await entries.first().locator('.arch-entry-head').click()
  await expect(nodes()).toHaveText(['Routes', /^Auth/])
  await expect(node('auth')).toHaveAttribute('data-change', 'added')
  await expect(node('auth').locator('..').getByTestId('architecture-marker')).toHaveText(/^1/)

  // Like a window brought back: another view in front, then its sidebar row, and it shows what it
  // did: the changelog, the layer, the selection and the zoom.
  await view().getByRole('button', { name: 'Zoom in' }).click()
  const zoom = await view().getByTestId('architecture-zoom').textContent()
  await page.getByTestId('workspace-terminal-title').filter({ hasText: 'Sign in' }).click()
  await expectCardOpen(page, 'Sign in')
  await page.getByTestId('sidebar').getByTestId('workspace-architecture').click()
  await expect(view().getByTestId('architecture-title')).toHaveText(
    'Shop › Architecture › Changelog'
  )
  await expect(nodes()).toHaveText(['Routes', /^Auth/])
  await expect(node('auth')).toHaveAttribute('aria-pressed', 'true')
  await expect(view().getByTestId('architecture-zoom')).toHaveText(zoom!)
  await expect(entries.locator('.arch-entry-name')).toHaveText(['Auth', 'Routes'])

  // Another view of the same card.
  const select = view().getByTestId('architecture-changes-view')
  await expect(select.locator('option')).toHaveText([
    'Last prompt',
    'Whole session',
    '#1 Add the login page'
  ])
  await select.selectOption({ label: '#1 Add the login page' })
  await expect(view().getByTestId('architecture-changes-stats')).toHaveText(
    '1 part of the project changed'
  )
  await expect(entries.locator('.arch-entry-name')).toHaveText(['Web'])
  await select.selectOption({ label: 'Last prompt' })

  // Explain: the workflow's run is handed the files, and says what is different now.
  await sidePanel().getByTestId('architecture-explain').click()
  const narrative = sidePanel().getByTestId('architecture-narrative')
  await expect(narrative).toContainText('Adds sign-in', { timeout: 30_000 })
  await expect(narrative).toContainText(CHANGELOG.summary)
  await expect(entries.first().locator('.arch-entry-what')).toHaveText(CHANGELOG.components[0].what)
  await expect(sidePanel()).toContainText('Tokens never expire yet.')
  const items = sidePanel().getByTestId('architecture-change')
  await expect(items.locator('.arch-change-kind')).toHaveText(['New', 'Behaviour'])
  await expect(items.locator('.arch-change-title')).toHaveText([
    'People can sign in',
    'Every request is checked'
  ])
  await expect(items.first().locator('.arch-chip-part')).toHaveText(['Auth', 'Web'])
  // A part named by a change shows on the diagram that holds it.
  await items.first().locator('.arch-chip-part', { hasText: 'Web' }).click()
  await expect(nodes()).toHaveCount(3)
  await expect(node('web')).toHaveAttribute('aria-pressed', 'true')
  const guide = readFileSync(join(fixture, 'guide.txt'), 'utf8')
  expect(guide).toContain(`changelog ${session}-p2`)
  expect(guide).toContain('New src/api/auth/jwt.ts +30 -0 [auth]')
  expect(guide).toContain('Edited README.md +1 -0 [no component]')

  // Pointing at a changed component says what changed there, at once and in the app's look.
  await sidePanel().getByTestId('architecture-entry').first().locator('.arch-entry-head').click()
  await node('auth').hover()
  const card = view().getByTestId('architecture-hover')
  await expect(card).toContainText('Auth')
  await expect(card).toContainText(CHANGELOG.components[0].what)
  await expect(card).toContainText('People can sign in')
  await expect(node('auth')).not.toHaveAttribute('title')
  await node('routes').hover()
  await expect(card).toContainText('Every request is checked')
  await view().getByTestId('architecture-zoom').hover()
  await expect(card).toHaveCount(0)

  // Back to the plain diagram.
  await view().getByTestId('architecture-changes-exit').click()
  await expect(view().getByTestId('architecture-title')).toHaveText('Shop › Architecture')
  await expect(view().getByTestId('architecture-changebar')).toHaveCount(0)

  // A changed file opens with the lines the agent wrote marked, the first in view.
  mkdirSync(join(repo, 'src', 'api', 'routes'), { recursive: true })
  writeFileSync(join(repo, 'src', 'api', 'routes', 'index.ts'), 'zero\none\ntwo\nthree\n')
  await page.getByTestId('workspace-terminal-title').filter({ hasText: 'Sign in' }).click()
  await expectCardOpen(page, 'Sign in')
  await page.getByTestId('side-panel').getByTestId('agent-changes-open').click()
  await sidePanel().getByTestId('architecture-files').locator('summary').click()
  await sidePanel()
    .getByTestId('architecture-file')
    .filter({ hasText: 'index.ts' })
    .getByRole('button')
    .click()
  const editor = page.getByTestId('file-editor')
  await expect(editor.getByTestId('file-editor-path')).toHaveText('src/api/routes/index.ts')
  await expect(editor.locator('.cm-changed-line')).toHaveText(['one', 'two'])
  await expect(editor.getByTestId('file-editor-marks')).toContainText('2 changed lines highlighted')
  await editor.getByTestId('file-editor-marks').getByRole('button', { name: 'Clear' }).click()
  await expect(editor.locator('.cm-changed-line')).toHaveCount(0)
  await expect(editor.getByTestId('file-editor-marks')).toHaveCount(0)
})

test('on another branch, What changed compares it with the default branch the diagram is drawn from', async () => {
  const git = (...args: string[]): string =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, encoding: 'utf8' }
    ).trim()
  git('init', '-q', '-b', 'main')
  mkdirSync(join(repo, 'src', 'api', 'auth'), { recursive: true })
  mkdirSync(join(repo, 'src', 'web'), { recursive: true })
  writeFileSync(join(repo, 'src', 'api', 'auth', 'jwt.ts'), 'one\ntwo\n')
  writeFileSync(join(repo, 'src', 'web', 'app.tsx'), 'app\n')
  git('add', '.')
  git('commit', '-q', '-m', 'first')
  const main = git('rev-parse', 'HEAD')
  // The user is on a feature branch when the diagram is drawn: it is drawn from main all the same.
  git('switch', '-q', '-c', 'feature/login')
  writeFileSync(join(repo, 'src', 'api', 'auth', 'jwt.ts'), 'one\ntwo\nthree\n')
  writeFileSync(join(repo, 'src', 'web', 'Login.tsx'), 'login\n')
  git('add', '.')
  git('commit', '-q', '-m', 'login')

  await launch()
  await createWorkspace()
  await drawDiagram()
  await expect(view().getByTestId('architecture-subtitle')).toContainText('drawn from main')
  const guide = readFileSync(join(fixture, 'guide.txt'), 'utf8')
  expect(guide).toContain(`You draw the branch "main" at commit ${main.slice(0, 10)}`)
  expect(guide).toContain(join(dataDir, 'architecture'))
  expect(git('symbolic-ref', '--short', 'HEAD')).toBe('feature/login')
  // Up to date against main, though the checkout is ahead of it.
  await expect(view().getByTestId('architecture-fresh')).toHaveText('Up to date')

  // The branch's own changes, on the diagram, as a card's show.
  await view().getByTestId('architecture-branch-changes').click()
  await expect(view().getByTestId('architecture-title')).toHaveText(
    'Shop › Architecture › Changelog'
  )
  await expect(view().locator('.arch-changebar-card')).toHaveText(
    'feature/login compared with main'
  )
  await expect(view().getByTestId('architecture-changes-stats')).toHaveText(
    '2 parts of the project changed'
  )
  await expect(view().getByTestId('architecture-changes-view')).toHaveCount(0)
  const entries = sidePanel().getByTestId('architecture-entry')
  await expect(entries.locator('.arch-entry-name')).toHaveText(['Auth', 'Web'])
  await expect(entries.locator('.arch-badge')).toHaveText(['Changed', 'New'])

  // Explained by the same run, handed the branch's range.
  await sidePanel().getByTestId('architecture-explain').click()
  await expect(sidePanel().getByTestId('architecture-narrative')).toContainText('Adds sign-in', {
    timeout: 30_000
  })
  const asked = readFileSync(join(fixture, 'guide.txt'), 'utf8')
  expect(asked).toContain('the branch "feature/login" compared with "main"')
  expect(asked).toContain(`git diff ${main}`)
  expect(asked).toContain('Edited src/api/auth/jwt.ts +1 -0 [auth]')

  // A changed file opens with git's changed lines marked.
  await sidePanel().getByTestId('architecture-files').locator('summary').click()
  await sidePanel()
    .getByTestId('architecture-file')
    .filter({ hasText: 'jwt.ts' })
    .getByRole('button')
    .click()
  const editor = page.getByTestId('file-editor')
  await expect(editor.locator('.cm-changed-line')).toHaveText(['three'])

  // On the default branch there is nothing to compare, so no button.
  git('switch', '-q', 'main')
  // The closed editor gives way to the diagram, shown before it.
  await page.getByTestId('file-editor-close').click()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(view().getByTestId('architecture-title')).toBeVisible()
  await expect(view().getByTestId('architecture-branch-changes')).toHaveCount(0)
})
