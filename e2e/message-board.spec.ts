import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { formatStamp, NEW_MESSAGES_HEADER } from '../src/core/message-board'
import { backToBoard, expectCardOpen, openTerminal } from './card-view'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// The workspace message board (#85 S1): `board post` and `board messages` typed in cards and a
// `Terminal 1`, read back exactly. Each command's stdout and stderr go to files in this test's
// folder and its exit code is echoed, as in `e2e/board-cli.spec.ts`. The workspace folder is a
// git repository on `main`, so messages carry their author's branch (D4).

let app: ElectronApplication | undefined
let page: Page
let root: string
let repo: string
let outs: string
let dataDir: string

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bikube-messages-'))
  repo = join(root, 'repo')
  outs = join(root, 'out')
  mkdirSync(repo)
  mkdirSync(outs)
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')
  git('commit', '-q', '--allow-empty', '-m', 'first')
  dataDir = newDataDir()
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
  rmSync(root, { recursive: true, force: true })
})

async function launch(): Promise<void> {
  ;({ app, page } = await launchApp({ dataDir }))
}

async function createWorkspace(name: string): Promise<void> {
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(repo)
  await page.getByTestId('workspace-name').fill(name)
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
}

const terminalFocused = (): Promise<boolean> =>
  page.evaluate(
    () => document.activeElement?.closest('[data-testid=card-view] [data-testid=terminal]') != null
  )

function card(title: string): Locator {
  return page
    .getByTestId('card')
    .filter({ has: page.getByTestId('card-title').getByText(title, { exact: true }) })
}

/** Creates card `title` in Backlog, `worktree` in its own worktree; it opens focused. */
async function newCard(title: string, worktree = false): Promise<void> {
  await page.getByTestId('column').first().getByTestId('new-card').click()
  await page.getByTestId('new-card-input').fill(title)
  if (worktree) await page.getByTestId('new-card-worktree').check()
  await page.getByTestId('new-card-input').press('Enter')
  await expectCardOpen(page, title)
  await expect.poll(terminalFocused).toBe(true)
}

async function openCard(title: string): Promise<void> {
  await card(title).getByTestId('card-open').click()
  await expectCardOpen(page, title)
  await expect.poll(terminalFocused).toBe(true)
}

async function back(): Promise<void> {
  await backToBoard(page)
}

/** The open terminal's buffer, one trimmed string per line. */
function bufferLines(): Promise<string[]> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-testid=card-view] [data-testid=terminal]') as
      | (HTMLElement & {
          __xterm?: {
            buffer: {
              active: {
                length: number
                getLine(i: number): { translateToString(trim: boolean): string } | undefined
              }
            }
          }
        })
      | null
    const buffer = host?.__xterm?.buffer.active
    if (!buffer) return []
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true).trim() ?? '')
    }
    return lines
  })
}

async function run(command: string): Promise<void> {
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

let commands = 0

/** Runs `command` in the open terminal; returns its exit code, stdout and stderr. */
async function board(command: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const tag = `c${++commands}`
  const out = join(outs, `${tag}.out`)
  const err = join(outs, `${tag}.err`)
  await run(`${command} >${out} 2>${err}; echo "${tag} rc=$?"`)
  const pattern = new RegExp(`^${tag} rc=(\\d+)`)
  let code = -1
  await expect
    .poll(
      async () => {
        const line = (await bufferLines()).find((l) => pattern.test(l))
        code = line ? Number(pattern.exec(line)![1]) : -1
        return code
      },
      { timeout: 15_000 }
    )
    .toBeGreaterThanOrEqual(0)
  return { code, stdout: readFileSync(out, 'utf8'), stderr: readFileSync(err, 'utf8') }
}

/** The open terminal's `BIKUBE_CARD_ID`. */
async function terminalId(): Promise<string> {
  const read = await board('printf %s "$BIKUBE_CARD_ID"')
  expect(read.code).toBe(0)
  return read.stdout
}

const refused = (error: string): { code: number; stdout: string; stderr: string } => ({
  code: 1,
  stdout: '',
  stderr: `${error}\n`
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\n$/

/** A block's first line as printed now: the minute may have just turned. */
function headerNow(rest: string): RegExp {
  const now = Date.now()
  const stamps = [formatStamp(now - 60_000), formatStamp(now)].map((s) => s.replace(/[-:]/g, '.'))
  return new RegExp(`^\\[(${stamps.join('|')})\\] ${rest.replace(/[()]/g, '\\$&')}`)
}

function stateFile(): string {
  return readFileSync(join(dataDir, 'bikube-state.json'), 'utf8')
}

const workspaceId = (): string =>
  (JSON.parse(stateFile()) as { state: { workspaces: { id: string }[] } }).state.workspaces[0].id

const boardsDir = (): string => join(dataDir, 'message-boards')
const boardFile = (id: string): string =>
  join(boardsDir(), `${createHash('sha256').update(id).digest('hex')}.json`)

test('AC1: a card posts, a terminal reads it; the card sees it only with --all; --json', async () => {
  await launch()
  await createWorkspace('P')
  await newCard('A')
  const a = await terminalId()
  const posted = await board("board post --kind plan --file src/a.ts --file src/b.ts 'Add login'")
  expect(posted).toMatchObject({ code: 0, stderr: '' })
  expect(posted.stdout).toMatch(UUID)
  await back()

  await openTerminal(page)
  await expect.poll(terminalFocused).toBe(true)
  const read = await board('board messages')
  expect(read).toMatchObject({ code: 0, stderr: '' })
  expect(read.stdout).toMatch(headerNow(`Plan · A (card ${a}, branch main)`))
  expect(read.stdout.split('\n').slice(1)).toEqual([
    '  Add login',
    '  Files: src/a.ts, src/b.ts',
    ''
  ])
  const json = await board('board messages --json')
  expect(json.code).toBe(0)
  const parsed = JSON.parse(json.stdout) as {
    messages: { id: string; kind: string; author: { title: string }; files: string[] }[]
  }
  expect(parsed.messages).toHaveLength(1)
  expect(parsed.messages[0]).toMatchObject({
    id: posted.stdout.trim(),
    kind: 'plan',
    author: { title: 'A' },
    files: ['src/a.ts', 'src/b.ts']
  })
  await back()

  await openCard('A')
  expect(await board('board messages')).toEqual({ code: 0, stdout: 'No messages.\n', stderr: '' })
  expect((await board('board messages --all')).stdout).toBe(read.stdout)
})

test('AC2: a bad post exits 1 with its reason; stdin posts as Progress', async () => {
  await launch()
  await createWorkspace('P')
  await newCard('A')
  expect(await board("board post ''")).toEqual(refused('board: post needs a text'))
  expect(await board(`board post "$(printf 'x%.0s' $(seq 2001))"`)).toEqual(
    refused('board: text is over 2,000 characters')
  )
  expect(await board('board post --kind big x')).toEqual(refused('board: unknown kind "big"'))
  expect(
    await board(`board post $(for i in $(seq 51); do printf -- '--file f%s ' $i; done) x`)
  ).toEqual(refused('board: at most 50 files'))
  expect((await board("printf 'from stdin' | board post -")).code).toBe(0)

  await back()
  await newCard('B')
  const read = await board('board messages')
  expect(read.stdout).toMatch(headerNow('Progress · A ('))
  expect(read.stdout.split('\n').slice(1)).toEqual(['  from stdin', ''])
})

test('AC3: a worktree card posts its own branch, a plain card the folder’s', async () => {
  await launch()
  await createWorkspace('P')
  await newCard('W', true)
  expect((await board('board post from-w')).code).toBe(0)
  await back()
  await newCard('A')
  expect((await board('board post from-a')).code).toBe(0)
  const read = await board('board messages --all')
  const headers = read.stdout.split('\n').filter((l) => l.startsWith('['))
  expect(headers).toHaveLength(2)
  expect(headers[0]).toMatch(/ · A \(card [^,]+, branch main\)$/)
  expect(headers[1]).toMatch(/ · W \(card [^,]+, branch bikube\/w\)$/)
})

test("AC4: --new prints what's new since the last read once, a user comment included", async () => {
  await launch()
  await createWorkspace('P')
  await newCard('B')
  expect(await board('board messages')).toEqual({ code: 0, stdout: 'No messages.\n', stderr: '' })
  await back()
  await newCard('A')
  expect((await board('board post one')).code).toBe(0)
  await back()
  await expect.poll(() => existsSync(join(dataDir, 'bikube-state.json'))).toBe(true)
  const id = workspaceId()
  await app!.evaluate(
    (_, [ws, text]) =>
      (
        globalThis as unknown as { __bikubeMessageComment: (w: string, t: string) => unknown }
      ).__bikubeMessageComment(ws, text),
    [id, 'hi all']
  )

  await openCard('B')
  const fresh = await board('board messages --new')
  expect(fresh.code).toBe(0)
  const lines = fresh.stdout.split('\n')
  expect(lines[0]).toBe(NEW_MESSAGES_HEADER)
  expect(lines[1]).toMatch(headerNow('Comment · You (user)'))
  expect(lines[2]).toBe('  hi all')
  expect(lines[4]).toMatch(headerNow('Progress · A (card '))
  expect(lines[5]).toBe('  one')
  expect(await board('board messages --new')).toEqual({ code: 0, stdout: '', stderr: '' })
})

test('AC16: messages and read marks survive a restart, 0700 and 0600, gone with the workspace', async () => {
  await launch()
  await createWorkspace('P')
  await newCard('B')
  await back()
  await newCard('A')
  expect((await board("board post 'kept across restarts'")).code).toBe(0)
  await back()
  await openCard('B')
  const before = await board('board messages')
  expect(before.stdout).toContain('  kept across restarts\n')
  const id = workspaceId()
  await expect.poll(() => existsSync(boardFile(id))).toBe(true)

  await app!.close()
  app = undefined
  expect(statSync(boardsDir()).mode & 0o777).toBe(0o700)
  expect(statSync(boardFile(id)).mode & 0o777).toBe(0o600)
  expect(stateFile()).not.toContain('kept across restarts')

  await launch()
  await openCard('B')
  // B's read mark from before the restart holds: nothing is new.
  expect(await board('board messages --new')).toEqual({ code: 0, stdout: '', stderr: '' })
  expect(await board('board messages')).toEqual(before)
  await back()

  await page.getByTestId('workspace-item').filter({ hasText: 'P' }).click()
  await page.getByTestId('workspace-delete').click()
  await page.getByTestId('confirm-delete').click()
  await expect(page.getByTestId('workspace-item')).toHaveCount(0)
  await expect.poll(() => existsSync(boardFile(id))).toBe(false)
})
