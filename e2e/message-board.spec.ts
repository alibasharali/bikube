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
import { MESSAGE_BOARD_INSTRUCTION } from '../src/core/claude-hooks'
import { formatStamp, NEW_MESSAGES_HEADER } from '../src/core/message-board'
import { MESSAGE_BOARD_OFF } from '../src/core/message-board-answer'
import { MESSAGE_BOARD_EXPLANATION } from '../src/core/message-board-view'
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

/**
 * Creates workspace `name` on the repository, its message board turned on (#85 D19) unless
 * `messageBoard` says otherwise (`default` leaves the dialog's switch as Settings starts it).
 */
async function createWorkspace(
  name: string,
  messageBoard: boolean | 'default' = true
): Promise<void> {
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(repo)
  await page.getByTestId('workspace-name').fill(name)
  if (messageBoard !== 'default') {
    await page.getByTestId('workspace-message-board-switch').setChecked(messageBoard)
  }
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
  await openMessageBoard()
  await commentFromView('hi all')
  await back()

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

// The view (#85 S3): the toolbar's Message board and its badge, the view's groups, filter and
// deletes, live updates, opening a listed file in the file editor, and its looks.

const PALETTE = process.platform === 'darwin' ? 'Meta+K' : 'Control+Shift+P'
const messageBoardButton = (): Locator => page.getByTestId('toolbar-message-board')
const badge = (): Locator => messageBoardButton().getByTestId('message-board-badge')
const view = (): Locator => page.getByTestId('message-board')
const groups = (): Locator => view().getByTestId('message-group')
const group = (title: string): Locator =>
  view().locator(`[data-testid=message-group][data-author="${title}"]`)
const messageTexts = (where: Locator): Promise<string[]> =>
  where.getByTestId('message-text').allTextContents()
const sidebarRow = (): Locator => page.getByTestId('sidebar').getByTestId('workspace-message-board')
const emptyLine = (): Locator => view().getByTestId('message-board-empty')
const confirm = (): Locator => page.getByTestId('confirm-dialog')

/** Opens the view from the toolbar. */
async function openMessageBoard(): Promise<void> {
  await messageBoardButton().click()
  await expect(view()).toBeVisible()
}

/** Picks the palette's action row `label`. */
async function pickAction(label: string): Promise<void> {
  await page.keyboard.press(PALETTE)
  const palette = page.getByTestId('command-palette')
  await expect(palette).toBeVisible()
  await page.keyboard.type(label)
  await palette
    .getByTestId('palette-row')
    .filter({ has: page.getByTestId('palette-row-title').getByText(label, { exact: true }) })
    .click()
  await expect(palette).toHaveCount(0)
}

/** Posts each of `posts` (`board post`'s arguments) from new card `title`, then goes back. */
async function postFrom(title: string, ...posts: string[]): Promise<void> {
  await newCard(title)
  for (const post of posts) expect((await board(`board post ${post}`)).code).toBe(0)
  await back()
}

const MOD_ENTER = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'
const commentBox = (): Locator => view().getByTestId('message-comment')
const toSelect = (): Locator => view().getByTestId('message-comment-to')

/** Posts `text` from the view's comment box to `to` (`Everyone`, or a card's or shell's title). */
async function commentFromView(text: string, to = 'Everyone'): Promise<void> {
  await toSelect().selectOption({ label: to })
  await commentBox().fill(text)
  await view().getByTestId('message-comment-post').click()
  await expect(commentBox()).toHaveValue('')
}

/** `board messages` text with each stamp as `T`, so it reads the same whenever it runs. */
const unstamped = (text: string): string => text.replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, 'T')

test('AC8: comments and a reply posted in the view reach board messages in B and A', async () => {
  await launch()
  await createWorkspace('P')
  await newCard('A')
  const a = await terminalId()
  expect((await board("board post 'Login form'")).code).toBe(0)
  await back()
  await postFrom('B', "'Signup'")
  await openMessageBoard()
  await expect(toSelect().locator('option')).toHaveText(['Everyone', 'A', 'B'])
  await expect(toSelect()).toHaveValue('')

  await commentFromView('Use the new API')
  // Mod+Enter posts too; Enter alone types a new line.
  await toSelect().selectOption({ label: 'B' })
  await commentBox().fill('Wait for A')
  await commentBox().press(MOD_ENTER)
  await expect(commentBox()).toHaveValue('')
  await expect(group('You').getByTestId('message-text')).toHaveText([
    'Wait for A',
    'Use the new API'
  ])

  // Reply under A's message: an inline box, focused, gone once posted.
  const aMessage = group('A').getByTestId('message')
  await aMessage.getByTestId('message-reply-button').click()
  const replyBox = aMessage.getByTestId('message-reply-input')
  await expect(replyBox).toBeFocused()
  await replyBox.fill('Looks good')
  await aMessage.getByTestId('message-reply-input-post').click()
  await expect(replyBox).toHaveCount(0)
  await expect(aMessage.getByTestId('message-reply')).toHaveCount(1)
  await expect(aMessage.getByTestId('message-reply')).toContainText('You')
  await expect(aMessage.getByTestId('message-reply').locator('.message-text')).toHaveText(
    'Looks good'
  )
  // Esc closes a reply box without posting.
  await aMessage.getByTestId('message-reply-button').click()
  await replyBox.fill('never sent')
  await replyBox.press('Escape')
  await expect(replyBox).toHaveCount(0)
  await expect(view()).toBeVisible()
  await expect(aMessage.getByTestId('message-reply')).toHaveCount(1)

  // The counter past 1,800 characters; Post off past 2,000.
  await commentBox().fill('x'.repeat(1800))
  await expect(view().getByTestId('message-comment-count')).toHaveCount(0)
  await commentBox().fill('x'.repeat(1801))
  await expect(view().getByTestId('message-comment-count')).toHaveText('1,801 / 2,000')
  await expect(view().getByTestId('message-comment-post')).toBeEnabled()
  await commentBox().fill('x'.repeat(2001))
  await expect(view().getByTestId('message-comment-count')).toHaveText('2,001 / 2,000')
  await expect(view().getByTestId('message-comment-post')).toBeDisabled()
  await commentBox().fill('')
  await expect(view().getByTestId('message-comment-post')).toBeDisabled()
  await back()

  await openCard('B')
  const inB = await board('board messages')
  expect(inB).toMatchObject({ code: 0, stderr: '' })
  expect(unstamped(inB.stdout)).toBe(
    [
      'For you:',
      '[T] Comment · You (user)',
      '  Wait for A',
      '',
      '[T] Comment · You (user)',
      '  Use the new API',
      '',
      `[T] Progress · A (card ${a}, branch main)`,
      '  Login form',
      '  ↳ You (T): Looks good',
      ''
    ].join('\n')
  )
  await back()

  await openCard('A')
  const inA = await board('board messages')
  expect(inA).toMatchObject({ code: 0, stderr: '' })
  expect(unstamped(inA.stdout)).toMatch(
    /^\[T\] Comment · You \(user\)\n {2}Use the new API\n\n\[T\] Progress · B \(card [^)]+\)\n {2}Signup\n\n\[T\] Progress · A \(card [^)]+\)\n {2}Login form\n {2}↳ You \(T\): Looks good\n$/
  )
  expect(inA.stdout).not.toContain('Wait for A')
})

test('AC9: the badge counts agents’ posts; the view groups them; its sidebar row, Back, the palette and close', async () => {
  await launch()
  await createWorkspace('P')
  await expect(messageBoardButton()).toHaveText('Message board')
  await expect(badge()).toHaveCount(0)
  await postFrom('B', "--kind done 'from b'")
  await postFrom('A', "--kind plan 'first'", "'second'")
  await expect(badge()).toHaveText('3')

  await openMessageBoard()
  await expect(view().getByTestId('message-board-title')).toHaveText('P › Message board')
  await expect(view().getByTestId('message-board-count')).toHaveText('3 messages')
  await expect(groups()).toHaveCount(2)
  await expect(groups().getByTestId('message-group-title')).toHaveText(['A', 'B'])
  // Newest first, each with its kind pill.
  expect(await messageTexts(group('A'))).toEqual(['second', 'first'])
  await expect(group('A').getByTestId('message-kind')).toHaveText(['Progress', 'Plan'])
  await expect(group('A').getByTestId('message-time')).toHaveText(['now', 'now'])
  await expect(group('A').getByTestId('message-group-branch')).toHaveText('main')
  await expect(sidebarRow()).toHaveAttribute('aria-current', 'true')

  // Back: the board, the badge gone, the row still there and no longer current.
  await back()
  await expect(view()).toHaveCount(0)
  await expect(badge()).toHaveCount(0)
  await expect(sidebarRow()).toBeVisible()
  await expect(sidebarRow()).not.toHaveAttribute('aria-current', 'true')

  // The sidebar row and the palette open it again.
  await sidebarRow().click()
  await expect(view()).toBeVisible()
  await back()
  await pickAction('Message board')
  await expect(view()).toBeVisible()
  await expect(sidebarRow()).toHaveAttribute('aria-current', 'true')

  // Its close button: no row, and the card shown before it is back.
  await view().getByTestId('message-board-close').click()
  await expect(view()).toHaveCount(0)
  await expect(sidebarRow()).toHaveCount(0)
  await expect(page.getByTestId('card-view')).toBeVisible()
  await back()
  await expect(page.getByTestId('board')).toBeVisible()

  // A post while the board shows counts again; the user's own comment never does.
  await openCard('A')
  expect((await board("board post 'third'")).code).toBe(0)
  await back()
  await app!.evaluate(
    (_, [ws, text]) =>
      (
        globalThis as unknown as { __bikubeMessageComment: (w: string, t: string) => unknown }
      ).__bikubeMessageComment(ws, text),
    [workspaceId(), 'a note']
  )
  await expect(badge()).toHaveText('1')
})

test('AC10: the Kind and Author filter, Open, Delete, Delete all and Clear board', async () => {
  await launch()
  await createWorkspace('P')
  await postFrom('B', "'b progress'")
  await postFrom('A', "--kind plan 'a plan'", "'a progress'")
  await openMessageBoard()

  await view().getByTestId('message-board-kind-plan').click()
  await expect(view().getByTestId('message-board-kind-plan')).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await expect(groups()).toHaveCount(1)
  await expect(view().getByTestId('message-kind')).toHaveText(['Plan'])
  await view().getByTestId('message-board-author').selectOption({ label: 'B' })
  await expect(groups()).toHaveCount(0)
  await expect(emptyLine()).toHaveText('No messages match the filter.')
  await view().getByTestId('message-board-author').selectOption({ label: 'All' })
  await view().getByTestId('message-board-kind-all').click()
  await expect(groups()).toHaveCount(2)

  // Open on A's group opens A at full size; the view stays in the sidebar.
  await group('A').getByTestId('message-group-menu').click()
  await page.getByTestId('message-group-open').click()
  await expectCardOpen(page, 'A')
  await back()
  await sidebarRow().click()
  await expect(view()).toBeVisible()

  // Delete on one message: gone at once, no question.
  await group('A')
    .getByTestId('message')
    .filter({ hasText: 'a progress' })
    .getByTestId('message-delete')
    .click()
  expect(await messageTexts(group('A'))).toEqual(['a plan'])
  await expect(confirm()).toHaveCount(0)

  // Delete all on B asks first.
  await group('B').getByTestId('message-group-menu').click()
  await page.getByTestId('message-group-delete-all').click()
  await expect(confirm()).toContainText('Delete 1 message from B?')
  await page.getByTestId('confirm-delete').click()
  await expect(group('B')).toHaveCount(0)
  await expect(view().getByTestId('message-board-count')).toHaveText('1 message')

  // Clear board asks, then leaves the empty line; each id is remembered (D13).
  await view().getByTestId('message-board-clear').click()
  await expect(confirm()).toContainText("Delete all 1 message on P's message board?")
  await page.getByTestId('confirm-delete').click()
  await expect(emptyLine()).toHaveText('No messages yet. Agents post here with board post.')
  await expect(view().getByTestId('message-board-clear')).toBeDisabled()
  const id = workspaceId()
  await expect
    .poll(() => Object.keys(JSON.parse(readText(boardFile(id)) || '{}').tombstones ?? {}).length)
    .toBe(3)
})

test('AC11: a post appears in its group within 1 s while the view shows', async () => {
  await launch()
  await createWorkspace('P')
  await newCard('A')
  expect((await board("board post 'first'")).code).toBe(0)
  // Posts once the test writes its trigger, from the background, while the view shows.
  const trigger = join(outs, 'go')
  await run(`(while [ ! -f ${trigger} ]; do sleep 0.05; done; board post 'live one') &`)
  await back()
  await openMessageBoard()
  expect(await messageTexts(group('A'))).toEqual(['first'])

  await view().evaluate((el) => {
    ;(el as HTMLElement & { __marked?: boolean }).__marked = true
  })
  writeFileSync(trigger, '')
  await expect(group('A').getByTestId('message-text').first()).toHaveText('live one', {
    timeout: 1000
  })
  // The same view, with no click: it was redrawn, not reopened.
  expect(await view().evaluate((el) => (el as HTMLElement & { __marked?: boolean }).__marked)).toBe(
    true
  )
  await expect(badge()).toHaveCount(0)
})

test('AC14: a card dragged to Done loses its message once the expiry has passed', async () => {
  await launch({ ...(process.env as Record<string, string>), BIKUBE_MESSAGES_EXPIRY_MS: '2000' })
  await createWorkspace('P')
  await postFrom('A', "'a note'")
  await postFrom('B', "'b note'")
  await openMessageBoard()
  await expect(groups().getByTestId('message-group-title')).toHaveText(['B', 'A'])
  await back()

  // Every column on screen, so the drag doesn't scroll the board.
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1800, 800))
  const done = page
    .getByTestId('column')
    .filter({ has: page.getByRole('heading', { name: 'Done', exact: true }) })
  await expect
    .poll(() => done.evaluate((el) => el.getBoundingClientRect().right))
    .toBeLessThan(1700)
  const from = await card('A').getByTestId('card-open').boundingBox()
  const to = await done.boundingBox()
  if (!from || !to) throw new Error('nothing to drag')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 5, from.y + from.height / 2 + 5, { steps: 3 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
  await page.mouse.up()
  await expect(done.getByTestId('card-title')).toHaveText(['A'])

  await openMessageBoard()
  await expect(groups().getByTestId('message-group-title')).toHaveText(['B'], { timeout: 15_000 })
  await back()
  await openCard('B')
  const all = await board('board messages --all')
  expect(all.code).toBe(0)
  expect(all.stdout).toContain('b note')
  expect(all.stdout).not.toContain('a note')
})

test('AC12: a listed file inside the folder opens in the file editor; one outside is plain text', async () => {
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
  await launch()
  await createWorkspace('P')
  await postFrom('A', "--file src/a.ts --file /etc/hosts --file ../out.ts 'Files'")
  await openMessageBoard()
  const files = group('A').getByTestId('message-file')
  await expect(files).toHaveText(['src/a.ts', '/etc/hosts', '../out.ts'])
  expect(await files.evaluateAll((els) => els.map((el) => el.tagName))).toEqual([
    'BUTTON',
    'SPAN',
    'SPAN'
  ])
  await files.first().click()
  const editor = page.getByTestId('file-editor')
  await expect(editor).toBeVisible()
  await expect(editor.getByTestId('file-editor-tab')).toHaveText(['a.ts'])
  // The Message board stays in the sidebar beside the open file.
  await expect(sidebarRow()).toBeVisible()
})

test('AC19: text, muted text and pills readable in Dark, Light and Nord; nothing sideways at 320 px', async () => {
  await launch()
  await page.emulateMedia({ colorScheme: null })
  await createWorkspace('P')
  await newCard('A')
  for (const post of [
    "--kind plan --file src/a.ts --file /outside/b.ts 'plan'",
    "'progress'",
    "--kind done 'done'",
    `--kind warning '${'a-long-word-without-breaks'.repeat(12)}'`
  ]) {
    expect((await board(`board post ${post}`)).code).toBe(0)
  }
  const transcript = join(root, 'session.jsonl')
  writeFileSync(transcript, changed(1, 'Write', join(repo, 'src/x.ts')))
  expect((await board(`board files . '${transcript}'`)).code).toBe(0)
  await back()
  await openMessageBoard()
  await commentFromView('a comment')
  await expect(view().getByTestId('message')).toHaveCount(6)
  // A reply, a reply box open, and text in the comment box, so Post is on.
  const plan = view().locator('[data-testid=message][data-kind=plan]')
  await plan.getByTestId('message-reply-button').click()
  await plan.getByTestId('message-reply-input').fill('a reply')
  await plan.getByTestId('message-reply-input-post').click()
  await expect(plan.getByTestId('message-reply')).toHaveCount(1)
  await plan.getByTestId('message-reply-button').click()
  await plan.getByTestId('message-reply-input').fill('a-long-reply-without-breaks'.repeat(12))
  await commentBox().fill('a draft')

  const selectors = [
    '[data-testid=message-board-title]',
    '.message-board-filter-label',
    '[data-testid=message-group-title]',
    '.message-group-kind',
    '[data-testid=message-group-branch]',
    '[data-testid=message-text]',
    '[data-testid=message-time]',
    'button[data-testid=message-file]',
    'span[data-testid=message-file]',
    '[data-testid=message-comment]',
    '[data-testid=message-comment-post]',
    '[data-testid=message-reply] .message-reply-author',
    '[data-testid=message-reply] .message-text',
    '[data-testid=message-reply-time]',
    '[data-testid=message-reply-input]',
    '[data-testid=message-reply-input-cancel]',
    ...['plan', 'progress', 'done', 'warning', 'files', 'comment'].map(
      (kind) => `[data-testid=message][data-kind=${kind}] [data-testid=message-kind]`
    )
  ]
  const body = (): Promise<string> =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  for (const [step, theme] of [
    ['Theme: Dark', 'dark'],
    ['Theme: Light', 'light'],
    ['App theme: Nord', 'nord light'],
    ['Theme: Dark', 'nord dark']
  ] as const) {
    const before = await body()
    await pickAction(step)
    await expect.poll(body).not.toBe(before)
    for (const selector of selectors) {
      expect(await textContrast(selector), `${theme} ${selector}`).toBeGreaterThanOrEqual(4.5)
    }
  }

  // At a 320 px main area (panel hidden, sidebar collapsed) nothing scrolls sideways.
  await pickAction('Toggle panel')
  await expect(page.getByTestId('side-panel')).toHaveCount(0)
  await page.getByTestId('sidebar-toggle').click()
  await page.waitForTimeout(500)
  const sidebar = await page
    .getByTestId('sidebar')
    .evaluate((el) => el.getBoundingClientRect().width)
  await app!.evaluate(
    ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]?.setSize(width, 700),
    Math.ceil(320 + sidebar)
  )
  await expect
    .poll(() => page.locator('main.main').evaluate((el) => Math.round(el.clientWidth)))
    .toBeLessThanOrEqual(330)
  await expect
    .poll(() =>
      page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll(
            'main.main, .message-board, .message-board-body, .message-group, .message, .message-compose'
          )
        ].every((el) => el.scrollWidth <= el.clientWidth)
      )
    )
    .toBe(true)
})

/** The WCAG contrast of the first `selector`'s text in the view on what is under it. */
function textContrast(selector: string): Promise<number> {
  return view().evaluate((root, sel) => {
    const el = root.querySelector(sel) as HTMLElement
    const rgb = (c: string): number[] => (c.match(/[\d.]+/g) ?? []).map(Number)
    const lum = ([r, g, b]: number[]): number => {
      const ch = (v: number): number => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
    }
    // The first opaque background from the element up, with any translucent ones over it.
    const layers: number[][] = []
    for (let at: HTMLElement | null = el; at; at = at.parentElement) {
      const bg = rgb(getComputedStyle(at).backgroundColor)
      const alpha = bg.length > 3 ? bg[3] : 1
      if (alpha === 0) continue
      layers.push([...bg.slice(0, 3), alpha])
      if (alpha === 1) break
    }
    let under = layers.pop()!.slice(0, 3)
    for (const [r, g, b, a] of layers.reverse()) {
      under = [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)]
    }
    const fg = rgb(getComputedStyle(el).color).slice(0, 3)
    const [hi, lo] = [lum(fg), lum(under)].sort((a, b) => b - a)
    return (hi + 0.05) / (lo + 0.05)
  }, selector)
}

// Opt-in (#85 S7, D19–D21): a workspace's board is off until turned on; Settings' default for new
// workspaces; the hooks' guide only while on.

const offPrompt = (): Locator => view().getByTestId('message-board-off')
const savedSettings = (): Record<string, unknown> => {
  try {
    const file = JSON.parse(readFileSync(join(dataDir, 'bikube-settings.json'), 'utf8')) as {
      settings: Record<string, unknown>
    }
    return file.settings
  } catch {
    return {}
  }
}

test('AC20, AC6: a new workspace starts off: board refuses or prints nothing; Turn on', async () => {
  await launch()
  await createWorkspace('P', 'default')
  await newCard('A')
  expect(await board('board post x')).toEqual(refused(MESSAGE_BOARD_OFF))
  expect(await board('board messages')).toEqual(refused(MESSAGE_BOARD_OFF))
  const silent = { code: 0, stdout: '', stderr: '' }
  expect(await board('board messages --new')).toEqual(silent)
  const transcript = join(root, 'off.jsonl')
  writeFileSync(transcript, changed(1, 'Write', join(repo, 'src/x.ts')))
  expect(await board(`board files . '${transcript}'`)).toEqual(silent)
  expect(await board('board messages --guide')).toEqual(silent)
  // The Orchestrator's guide leaves the board's lines out while off (D21).
  const offGuide = await board('board guide')
  expect(offGuide.code).toBe(0)
  expect(offGuide.stdout).toContain('board palette run')
  expect(offGuide.stdout).not.toContain('board post')
  expect(offGuide.stdout).not.toContain('board messages')
  // The hidden flag isn't in board help.
  expect((await board('board help')).stdout).not.toContain('--guide')
  await back()

  // No badge, though the board holds nothing anyway; the view shows the off prompt.
  await expect(badge()).toHaveCount(0)
  await openMessageBoard()
  await expect(view().getByTestId('message-board-off-heading')).toHaveText(
    'The message board is off for P'
  )
  await expect(offPrompt()).toContainText(MESSAGE_BOARD_EXPLANATION)
  await expect(offPrompt()).toContainText(
    'New workspaces can start with it on in Settings > Agents.'
  )
  await expect(view().getByTestId('message-comment')).toHaveCount(0)
  await expect(view().getByTestId('message-board-author')).toHaveCount(0)
  // No Clear board while off (D21).
  await expect(view().getByTestId('message-board-clear')).toHaveCount(0)
  await view().getByTestId('message-board-turn-on').click()
  await expect(offPrompt()).toHaveCount(0)
  await expect(view().getByTestId('message-board-clear')).toBeVisible()
  await expect(emptyLine()).toHaveText('No messages yet. Agents post here with board post.')
  await expect.poll(stateFile).toContain('"messageBoard":true')

  await back()
  await openCard('A')
  expect((await board('board post x')).code).toBe(0)
  // AC6: on, the guide prints the message board's instruction.
  const guide = await board('board messages --guide')
  expect(guide).toEqual({ code: 0, stdout: `${MESSAGE_BOARD_INSTRUCTION}\n`, stderr: '' })
  expect(guide.stdout).toContain('board" messages')
  expect(guide.stdout).toContain('board" post --kind plan')
  // And the Orchestrator's guide lists the board's commands again.
  const onGuide = await board('board guide')
  expect(onGuide.stdout).toContain('board post --kind plan')
  expect(onGuide.stdout).toContain('Before handing out work, run board messages')
})

test("AC6: the fake claude's SessionStart hook gets the board's guide only while it is on", async () => {
  const fake = fakeClaudeHome(join(root, 'fake'))
  const hookLog = join(root, 'hook.txt')
  await launch({ ...fake.env, FAKE_CLAUDE_HOOK_LOG: hookLog })
  await createWorkspace('P', false)
  await newCard('C')

  /** Runs the fake claude with Bikube's settings; what its SessionStart hook printed. */
  const started = async (): Promise<string> => {
    rmSync(hookLog, { force: true })
    await run('claude --settings "$BIKUBE_CLAUDE_SETTINGS"')
    await expect.poll(() => readText(hookLog), { timeout: 15_000 }).not.toBe('')
    const text = readText(hookLog)
    await page.keyboard.press('Control+C')
    return text
  }
  const off = await started()
  expect(off).toContain('board" status .')
  expect(off).not.toContain('board" post')
  await back()
  await page.getByTestId('workspace-edit').click()
  await page.getByTestId('workspace-message-board-switch').check()
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
  await openCard('C')
  const on = await started()
  expect(on).toContain('board" status .')
  expect(on).toContain(MESSAGE_BOARD_INSTRUCTION)
})

test("AC21: Settings' default starts new workspaces on, never an existing one; Edit turns it off and on", async () => {
  await launch()
  await createWorkspace('Old', 'default')

  await page.getByTestId('settings-open').click()
  await page.getByTestId('settings-section-agents').click()
  const setting = page.getByTestId('settings-message-board-default')
  await expect(setting).not.toBeChecked()
  await expect(page.getByRole('switch', { name: 'Message board for new workspaces' })).toBeVisible()
  await expect(page.getByTestId('settings-dialog')).toContainText(MESSAGE_BOARD_EXPLANATION)
  expect('messageBoardDefault' in savedSettings()).toBe(false)
  await setting.click()
  await expect(setting).toBeChecked()
  await page.getByTestId('settings-done').click()
  await expect.poll(() => savedSettings().messageBoardDefault).toBe(true)

  // The New workspace dialog's switch starts on, with its line; the workspace is on.
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await expect(page.getByTestId('workspace-message-board-switch')).toBeChecked()
  await expect(page.getByTestId('workspace-dialog')).toContainText(
    'Agents share what they plan, do and changed here.'
  )
  await page.getByTestId('workspace-directory').fill(repo)
  await page.getByTestId('workspace-name').fill('New')
  await page.getByTestId('workspace-submit').click()
  await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
  await newCard('A')
  expect((await board('board post kept')).code).toBe(0)
  await back()
  await openMessageBoard()
  await expect(view().getByTestId('message-text')).toHaveText(['kept'])
  await back()

  // The existing workspace stays off.
  const saved = (): { name: string; messageBoard?: boolean }[] =>
    (
      JSON.parse(stateFile()) as {
        state: { workspaces: { name: string; messageBoard?: boolean }[] }
      }
    ).state.workspaces
  await expect
    .poll(() => saved().map((w) => [w.name, w.messageBoard ?? false]))
    .toEqual([
      ['Old', false],
      ['New', true]
    ])

  // An agent's post the user hasn't seen: the badge counts it.
  await openCard('A')
  expect((await board('board post unseen')).code).toBe(0)
  await back()
  await expect(badge()).toHaveText('1')

  // Edit turns New off: its messages are kept, the prompt shows; on again, they show again.
  const edit = async (on: boolean): Promise<void> => {
    await page.getByTestId('workspace-edit').click()
    const sw = page.getByTestId('workspace-message-board-switch')
    await expect(sw).toBeChecked({ checked: !on })
    await sw.setChecked(on)
    await page.getByTestId('workspace-submit').click()
    await expect(page.getByTestId('workspace-dialog')).toHaveCount(0)
  }
  await edit(false)
  await expect(badge()).toHaveCount(0)
  await openMessageBoard()
  await expect(offPrompt()).toBeVisible()
  await expect(view().getByTestId('message-text')).toHaveCount(0)
  await back()
  // The off prompt marked nothing seen (D21): on again, the badge still counts the post.
  await edit(true)
  await expect(badge()).toHaveText('1')
  await openMessageBoard()
  await expect(view().getByTestId('message-text')).toHaveText(['unseen', 'kept'])
  await expect(badge()).toHaveCount(0)
})
