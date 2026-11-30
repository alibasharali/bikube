import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { formatStamp, NEW_MESSAGES_HEADER } from '../src/core/message-board'
import { backToBoard, expectCardOpen, openTerminal } from './card-view'
import { fakeClaudeHome } from './fake-claude'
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

async function launch(env?: Record<string, string>): Promise<void> {
  ;({ app, page } = await launchApp({ dataDir, ...(env && { env }) }))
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

/** A file's text, or '' while it doesn't exist. */
function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

test("AC5: the fake claude's UserPromptSubmit hook hands it what is new on the board", async () => {
  const fake = fakeClaudeHome(join(root, 'fake'))
  const hookLog = join(root, 'hook.txt')
  const promptLog = `${hookLog}.prompt`
  await launch({ ...fake.env, FAKE_CLAUDE_HOOK_LOG: hookLog })
  await createWorkspace('P')
  await newCard('A')
  await back()
  await newCard('C')

  /** Runs the fake claude with Bikube's settings, sends it a prompt; what its hook printed. */
  const prompted = async (): Promise<string> => {
    rmSync(promptLog, { force: true })
    rmSync(hookLog, { force: true })
    await run('claude --settings "$BIKUBE_CLAUDE_SETTINGS"')
    // Its SessionStart hook has run: it reads the prompt next.
    await expect.poll(() => readText(hookLog), { timeout: 15_000 }).not.toBe('')
    await run('hello')
    await expect.poll(() => existsSync(promptLog), { timeout: 15_000 }).toBe(true)
    return readText(promptLog)
  }

  // Nothing on the board yet: nothing printed.
  expect(await prompted()).toBe('')
  await back()
  await openCard('A')
  expect((await board("board post 'heads up'")).code).toBe(0)
  await back()
  await openCard('C')
  const news = await prompted()
  expect(news.split('\n')[0]).toBe(NEW_MESSAGES_HEADER)
  expect(news).toContain('  heads up\n')
  // Nothing new since: none of the header.
  const again = await prompted()
  expect(again).not.toContain(NEW_MESSAGES_HEADER)
  expect(again).toBe('')
})

const T0 = Date.parse('2026-11-30T10:00:00.000Z')
const line = (value: object): string => `${JSON.stringify(value)}\n`
/** A fixture transcript's `Edit` (or `Write`) of `path` and its result, at second `n`. */
const changed = (n: number, name: 'Edit' | 'Write', path: string): string =>
  line({
    type: 'assistant',
    timestamp: new Date(T0 + n * 1000).toISOString(),
    isSidechain: false,
    cwd: repo,
    message: {
      model: 'claude-opus-4-8',
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: `t${n}`,
          name,
          input:
            name === 'Write'
              ? { file_path: path, content: 'x\n' }
              : { file_path: path, old_string: 'a', new_string: 'b' }
        }
      ]
    }
  }) +
  line({
    type: 'user',
    timestamp: new Date(T0 + n * 1000 + 500).toISOString(),
    isSidechain: false,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'ok' }]
    }
  })

test("AC7: board files posts the session's changed files as one rolling Files message", async () => {
  await launch()
  await createWorkspace('P')
  await newCard('B')
  await back()
  await newCard('C')
  const c = await terminalId()
  const transcript = join(root, 'session.jsonl')
  writeFileSync(
    transcript,
    line({
      type: 'user',
      timestamp: new Date(T0).toISOString(),
      isSidechain: false,
      cwd: repo,
      message: { role: 'user', content: 'Go' }
    }) +
      changed(1, 'Write', join(repo, 'src/x.ts')) +
      changed(2, 'Edit', join(repo, 'README.md'))
  )
  // The Stop hook's command, as it runs it: silent.
  expect(await board(`board files . '${transcript}'`)).toEqual({ code: 0, stdout: '', stderr: '' })
  await back()
  await openCard('B')

  type Listed = {
    messages: { id: string; kind: string; files: string[]; author: { id: string } }[]
  }
  const listed = async (): Promise<Listed['messages']> => {
    const read = await board('board messages --json')
    expect(read.code).toBe(0)
    return (JSON.parse(read.stdout) as Listed).messages
  }
  const read = await board('board messages')
  expect(read.stdout).toMatch(headerNow(`Files · C (card ${c}, branch main)`))
  expect(read.stdout.split('\n').slice(1)).toEqual(['  Files: src/x.ts, README.md', ''])
  const first = await listed()
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ kind: 'files', author: { id: c } })

  // An Edit appended: still one message, with the same id, now three files.
  appendFileSync(transcript, changed(3, 'Edit', join(repo, 'src/y.ts')))
  await back()
  await openCard('C')
  expect(await board(`board files . '${transcript}'`)).toEqual({ code: 0, stdout: '', stderr: '' })
  await back()
  await openCard('B')
  const second = await listed()
  expect(second).toHaveLength(1)
  expect(second[0].id).toBe(first[0].id)
  expect(second[0].files).toEqual(['src/x.ts', 'README.md', 'src/y.ts'])

  // A session with 60 changed files: the first 50 and (+10 more).
  const many = join(root, 'many.jsonl')
  writeFileSync(
    many,
    Array.from({ length: 60 }, (_, i) => changed(10 + i, 'Edit', join(repo, `f${i}.ts`))).join('')
  )
  await back()
  await openCard('C')
  expect((await board(`board files . '${many}'`)).code).toBe(0)
  await back()
  await openCard('B')
  const text = (await board('board messages')).stdout
  const names = Array.from({ length: 50 }, (_, i) => `f${i}.ts`).join(', ')
  expect(text.split('\n')[1]).toBe(`  Files: ${names} (+10 more)`)
  expect((await listed())[0].id).toBe(first[0].id)
})
