import { describe, expect, it } from 'vitest'
import { answerBoardCommand, answerBoardRequest } from './board-answer'
import type { BoardCommand } from './board-args'
import { INVALID_REQUEST } from './board-protocol'
import {
  addMessage,
  emptyMessageBoard,
  markRead,
  newMessage,
  type FilesDraft,
  type MessageBoard,
  type MessageDraft
} from './message-board'
import { MESSAGE_BOARD_INSTRUCTION } from './claude-hooks'
import {
  authorBranchSource,
  MESSAGE_BOARD_OFF,
  type MessageBoardAnswers
} from './message-board-answer'
import { InMemoryWorkspaceStore, type Card, type Workspace } from './workspace-store'

// `board post` and `board messages` answered by the renderer (#85 D4, D5, D7, D8, D14).

const card = (id: string, title: string, over: Partial<Card> = {}): Card => ({
  id,
  columnId: 'backlog',
  title,
  directory: '/repo',
  startup: { kind: 'shell' },
  agentSessionId: 'x',
  claudeStarted: false,
  startedAgents: [],
  ...over
})

const workspace = (id: string, cards: Card[], over: Partial<Workspace> = {}): Workspace => ({
  id,
  name: id,
  directory: '/repo',
  columns: [{ id: 'backlog', name: 'Backlog' }],
  cards,
  nextCardNumber: 1,
  defaultStartup: { kind: 'claude' },
  shells: [],
  worktreeSetup: '',
  ...over
})

const worktreeCard = card('w', 'W', {
  directory: '/wt/w',
  worktree: { path: '/wt/w', branch: 'bikube/w', repo: '/repo' }
})

function setup(): InMemoryWorkspaceStore {
  const store = new InMemoryWorkspaceStore({
    initialState: {
      workspaces: [
        workspace('p', [card('a', 'A'), card('b', 'B'), worktreeCard], {
          // Its message board is on (#85 D19); `off` below has it off.
          messageBoard: true,
          shells: [
            {
              id: 's1',
              name: 'Terminal 1',
              command: '',
              autostart: false,
              type: 'shell',
              temporary: true
            },
            { id: 's2', name: 'Dev', command: '', autostart: false, type: 'shell', runIn: 'w' }
          ]
        }),
        workspace('ssh', [card('r', 'R', { host: 'me@box' })], { host: 'me@box' }),
        workspace('off', [card('o', 'O')])
      ],
      activeId: 'p'
    }
  })
  store.ensureOrchestrator('p')
  return store
}

/** Main's store, kept in memory: posts stamped by a clock, reads marking. */
function fakeMain(): MessageBoardAnswers & {
  boards: Map<string, MessageBoard>
  drafts: MessageDraft[]
} {
  const boards = new Map<string, MessageBoard>()
  const drafts: MessageDraft[] = []
  let clock = 1000
  let n = 0
  const get = (id: string): MessageBoard => boards.get(id) ?? emptyMessageBoard()
  return {
    boards,
    drafts,
    branch: async (folder) => (folder === '/repo' ? 'main' : undefined),
    post: async (workspaceId, draft) => {
      drafts.push(draft)
      const message = newMessage(workspaceId, `m${++n}`, clock++, draft)
      boards.set(workspaceId, addMessage(get(workspaceId), message))
      return { ok: true, message }
    },
    read: async (workspaceId, terminalId) => {
      const board = get(workspaceId)
      const marked = markRead(board, terminalId)
      boards.set(workspaceId, marked.board)
      return { board, ...(marked.since !== undefined && { since: marked.since }) }
    },
    stamp: (ms) => `T${ms}`
  }
}

const ask = (
  store: InMemoryWorkspaceStore,
  from: string,
  command: BoardCommand,
  messages: MessageBoardAnswers
): ReturnType<typeof answerBoardRequest> =>
  answerBoardRequest(
    store,
    from,
    command,
    () => true,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    messages
  )

describe('board post (#85 D5)', () => {
  it("posts as the calling card with its workspace folder's branch, printing the id (AC1, AC3)", async () => {
    const store = setup()
    const main = fakeMain()
    const posted = await ask(
      store,
      'a',
      { command: 'post', text: 'Add login', kind: 'plan', files: ['src/a.ts', 'src/b.ts'] },
      main
    )
    expect(posted).toEqual({ ok: true, output: 'm1\n' })
    expect(main.drafts[0]).toEqual({
      kind: 'plan',
      text: 'Add login',
      files: ['src/a.ts', 'src/b.ts'],
      author: { kind: 'card', id: 'a', title: 'A' },
      branch: 'main'
    })
    await ask(store, 'w', { command: 'post', text: 'x' }, main)
    expect(main.drafts[1]).toMatchObject({ kind: 'progress', branch: 'bikube/w', files: [] })
  })

  it('posts as a shell (its runIn worktree branch) and as the Orchestrator', async () => {
    const store = setup()
    const main = fakeMain()
    await ask(store, 's1', { command: 'post', text: 'x' }, main)
    await ask(store, 's2', { command: 'post', text: 'x' }, main)
    await ask(store, 'orchestrator:p', { command: 'post', text: 'x' }, main)
    expect(main.drafts.map((d) => [d.author, d.branch])).toEqual([
      [{ kind: 'shell', id: 's1', title: 'Terminal 1' }, 'main'],
      [{ kind: 'shell', id: 's2', title: 'Dev' }, 'bikube/w'],
      [{ kind: 'orchestrator', id: 'orchestrator:p', title: 'Orchestrator' }, 'main']
    ])
  })

  it('checks the post again, and leaves the branch out outside a repository', async () => {
    const store = setup()
    const main = { ...fakeMain(), branch: async () => undefined }
    expect(await ask(store, 'a', { command: 'post', text: ' ' }, main)).toEqual({
      ok: false,
      error: 'board: post needs a text'
    })
    await ask(store, 'a', { command: 'post', text: 'x' }, main)
    expect(main.drafts[0].branch).toBeUndefined()
  })

  it("refuses an SSH card's post and messages", async () => {
    const store = setup()
    const main = fakeMain()
    for (const command of [
      { command: 'post', text: 'x' },
      { command: 'messages', format: 'text' }
    ] as BoardCommand[]) {
      expect(await ask(store, 'r', command, main)).toEqual({ ok: false, error: INVALID_REQUEST })
      expect(
        answerBoardCommand(
          store,
          'r',
          command,
          () => true,
          () => {}
        )
      ).toEqual({
        ok: false,
        error: INVALID_REQUEST
      })
    }
    expect(main.drafts).toEqual([])
  })
})

describe('board messages (#85 D7, D8)', () => {
  it("prints others' messages to another terminal, none of the caller's own (AC1)", async () => {
    const store = setup()
    const main = fakeMain()
    await ask(
      store,
      'a',
      { command: 'post', text: 'Add login', kind: 'plan', files: ['src/a.ts'] },
      main
    )
    const forShell = await ask(store, 's1', { command: 'messages', format: 'text' }, main)
    expect(forShell).toEqual({
      ok: true,
      output: '[T1000] Plan · A (card a, branch main)\n  Add login\n  Files: src/a.ts\n'
    })
    expect(await ask(store, 'a', { command: 'messages', format: 'text' }, main)).toEqual({
      ok: true,
      output: 'No messages.\n'
    })
    const all = await ask(store, 'a', { command: 'messages', format: 'text', all: true }, main)
    expect(all).toEqual(forShell)
    const json = await ask(store, 's1', { command: 'messages', format: 'json' }, main)
    if (!json.ok || json.output === undefined) throw new Error('no output')
    expect(JSON.parse(json.output).messages[0]).toMatchObject({
      kind: 'plan',
      author: { title: 'A' },
      files: ['src/a.ts']
    })
  })

  it('prints only what is new since the last read, then nothing (AC4)', async () => {
    const store = setup()
    const main = fakeMain()
    expect(await ask(store, 'b', { command: 'messages', format: 'text' }, main)).toEqual({
      ok: true,
      output: 'No messages.\n'
    })
    await ask(store, 'a', { command: 'post', text: 'one' }, main)
    const fresh = await ask(store, 'b', { command: 'messages', format: 'text', new: true }, main)
    expect(fresh).toEqual({
      ok: true,
      output:
        "New on this workspace's message board since you last read it:\n[T1000] Progress · A (card a, branch main)\n  one\n"
    })
    expect(await ask(store, 'b', { command: 'messages', format: 'text', new: true }, main)).toEqual(
      {
        ok: true,
        output: ''
      }
    )
  })
})

describe('authorBranchSource (D4)', () => {
  it("names a worktree card's branch, a runIn shell's, else the workspace folder", () => {
    const ws = setup().getState().workspaces[0]
    expect(authorBranchSource(ws, 'w')).toEqual({ branch: 'bikube/w' })
    expect(authorBranchSource(ws, 's2')).toEqual({ branch: 'bikube/w' })
    expect(authorBranchSource(ws, 'a')).toEqual({ folder: '/repo' })
    expect(authorBranchSource(ws, 'orchestrator:p')).toEqual({ folder: '/repo' })
  })
})

describe('board files (#85 D6, AC7)', () => {
  const withFiles = (): ReturnType<typeof fakeMain> & {
    reports: FilesDraft[]
  } => {
    const reports: FilesDraft[] = []
    return {
      ...fakeMain(),
      reports,
      postFiles: async (_workspaceId, draft) => {
        reports.push(draft)
        return { ok: false, error: 'unused' }
      }
    }
  }

  it("reports the calling terminal's files relative to its folder, silently", async () => {
    const store = setup()
    const main = withFiles()
    const files = ['/repo/src/x.ts', '/repo/README.md', '/other/y.ts', '/repo/src/x.ts']
    main.postFiles = async (workspaceId, draft) => {
      main.reports.push(draft)
      const message = newMessage(workspaceId, 'f1', 1, { ...draft, kind: 'plan', text: 'x' })
      return { ok: true, message }
    }
    expect(await ask(store, 'a', { command: 'files', card: '.', files, more: 3 }, main)).toEqual({
      ok: true
    })
    expect(main.reports[0]).toEqual({
      files: ['src/x.ts', 'README.md', '/other/y.ts'],
      more: 3,
      author: { kind: 'card', id: 'a', title: 'A' },
      branch: 'main'
    })
    // A worktree card's folder is its worktree; a runIn shell's its worktree too.
    await ask(store, 'w', { command: 'files', card: 'w', files: ['/wt/w/a.ts'], more: 0 }, main)
    await ask(store, 's2', { command: 'files', card: '.', files: ['/wt/w/b.ts'], more: 0 }, main)
    expect(main.reports.slice(1).map((r) => [r.files, r.branch])).toEqual([
      [['a.ts'], 'bikube/w'],
      [['b.ts'], 'bikube/w']
    ])
  })

  it('takes only the calling terminal, and refuses an SSH card', async () => {
    const store = setup()
    const main = withFiles()
    expect(
      await ask(store, 'a', { command: 'files', card: 'b', files: ['/repo/x'], more: 0 }, main)
    ).toEqual({ ok: false, error: 'board: files reports only . (the calling terminal)' })
    expect(
      await ask(store, 'r', { command: 'files', card: '.', files: ['/repo/x'], more: 0 }, main)
    ).toEqual({ ok: false, error: INVALID_REQUEST })
    expect(main.reports).toEqual([])
  })
})

describe('a message board turned off (#85 D21, AC20)', () => {
  it('refuses post and messages, and prints nothing for --new and files, which post nothing', async () => {
    const store = setup()
    const main = { ...fakeMain(), postFiles: async () => ({ ok: false as const, error: 'posted' }) }
    expect(MESSAGE_BOARD_OFF).toBe('board: the message board is off for this workspace')
    for (const command of [
      { command: 'post', text: 'x' },
      { command: 'messages', format: 'text' },
      { command: 'messages', format: 'json', all: true }
    ] as BoardCommand[]) {
      expect(await ask(store, 'o', command, main)).toEqual({ ok: false, error: MESSAGE_BOARD_OFF })
    }
    expect(await ask(store, 'o', { command: 'messages', format: 'text', new: true }, main)).toEqual(
      { ok: true, output: '' }
    )
    expect(
      await ask(store, 'o', { command: 'files', card: '.', files: ['/repo/a'], more: 0 }, main)
    ).toEqual({ ok: true })
    expect(main.drafts).toEqual([])
    expect(main.boards.size).toBe(0)
  })

  it('prints the guide only while the board is on, reading nothing', async () => {
    const store = setup()
    const main = fakeMain()
    const guide: BoardCommand = { command: 'messages', format: 'text', guide: true }
    expect(await ask(store, 'o', guide, main)).toEqual({ ok: true, output: '' })
    expect(await ask(store, 'a', guide, main)).toEqual({
      ok: true,
      output: `${MESSAGE_BOARD_INSTRUCTION}\n`
    })
    expect(main.boards.size).toBe(0)
    // Turned on, the same workspace answers as any other.
    store.updateWorkspace('off', { messageBoard: true })
    expect(await ask(store, 'o', { command: 'post', text: 'x' }, main)).toEqual({
      ok: true,
      output: 'm1\n'
    })
  })
})
