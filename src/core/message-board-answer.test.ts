import { describe, expect, it } from 'vitest'
import { answerBoardCommand, answerBoardRequest } from './board-answer'
import type { BoardCommand } from './board-args'
import { INVALID_REQUEST } from './board-protocol'
import {
  addMessage,
  emptyMessageBoard,
  markRead,
  newMessage,
  type MessageBoard,
  type MessageDraft
} from './message-board'
import { authorBranchSource, type MessageBoardAnswers } from './message-board-answer'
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
        workspace('ssh', [card('r', 'R', { host: 'me@box' })], { host: 'me@box' })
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
