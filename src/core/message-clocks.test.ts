import { describe, expect, it } from 'vitest'
import {
  absentAuthorChanges,
  boardKnows,
  doneChanges,
  goneTerminals,
  notePullRequestRead,
  worktreeCardsWithMessages
} from './message-clocks'
import { emptyMessageBoard, type BoardMessage, type MessageBoard } from './message-board'
import type { Card, Workspace, WorkspaceState } from './workspace-store'

// Which authors' clocks change as the board changes (#85 D11).

const card = (id: string, columnId: string, worktree = false): Card =>
  ({
    id,
    columnId,
    title: id,
    directory: `/p/${id}`,
    ...(worktree && { worktree: { path: `/wt/${id}`, branch: `b/${id}`, repo: '/p' } })
  }) as Card

const workspace = (id: string, cards: Card[], shells: string[] = []): Workspace =>
  ({
    id,
    columns: [
      { id: 'todo', name: 'To do' },
      { id: 'done', name: 'Done' }
    ],
    cards,
    shells: shells.map((s) => ({ id: s, name: s }))
  }) as Workspace

const state = (...workspaces: Workspace[]): WorkspaceState => ({
  workspaces,
  activeId: workspaces[0]?.id ?? null
})

describe('doneChanges (D11)', () => {
  it('marks cards in the last column done and others not, only when that changed', () => {
    const s = state(workspace('w', [card('a', 'done'), card('b', 'todo')]))
    const sent = new Map<string, boolean>()
    expect(doneChanges(s, new Set(), new Set(), sent)).toEqual([
      { workspaceId: 'w', authorId: 'a', change: { done: true } },
      { workspaceId: 'w', authorId: 'b', change: { done: false } }
    ])
    expect(sent).toEqual(
      new Map([
        ['a', true],
        ['b', false]
      ])
    )
    expect(doneChanges(s, new Set(), new Set(), sent)).toEqual([])
    const moved = state(workspace('w', [card('a', 'todo'), card('b', 'done')]))
    expect(doneChanges(moved, new Set(), new Set(), sent)).toEqual([
      { workspaceId: 'w', authorId: 'a', change: { done: false } },
      { workspaceId: 'w', authorId: 'b', change: { done: true } }
    ])
  })

  it('keeps a merged card done in any column', () => {
    const s = state(workspace('w', [card('a', 'todo', true)]))
    const sent = new Map([['a', true]])
    expect(doneChanges(s, new Set(['a']), new Set(), sent)).toEqual([])
  })

  it("waits for a worktree card's first PR read before saying it isn't done", () => {
    const s = state(workspace('w', [card('a', 'todo', true)]))
    const sent = new Map<string, boolean>()
    expect(doneChanges(s, new Set(), new Set(), sent)).toEqual([])
    expect(doneChanges(s, new Set(), new Set(['a']), sent)).toEqual([
      { workspaceId: 'w', authorId: 'a', change: { done: false } }
    ])
  })
})

describe('goneTerminals (D11)', () => {
  it('lists cards and shells removed from a workspace that is still there', () => {
    const before = state(
      workspace('w', [card('a', 'todo'), card('b', 'todo')], ['s1', 's2']),
      workspace('v', [card('c', 'todo')])
    )
    const after = state(workspace('w', [card('b', 'todo')], ['s2']))
    expect(goneTerminals(before, after)).toEqual([
      { workspaceId: 'w', id: 'a' },
      { workspaceId: 'w', id: 's1' }
    ])
  })
})

describe('boardKnows (D11)', () => {
  it('knows a terminal by its clock, read mark, messages or comments to it', () => {
    const board = emptyMessageBoard()
    expect(boardKnows(board, 'a')).toBe(false)
    expect(boardKnows({ ...board, authors: { a: { doneAt: 1, at: 1 } } }, 'a')).toBe(true)
    expect(boardKnows({ ...board, readMarks: { a: 1 } }, 'a')).toBe(true)
  })
})

describe('worktreeCardsWithMessages (D11)', () => {
  it('lists the worktree cards with a message on their board', () => {
    const w = workspace('w', [card('a', 'todo', true), card('b', 'todo', true), card('c', 'todo')])
    const board = {
      ...emptyMessageBoard(),
      messages: ['a', 'c'].map((id) => ({
        id: `m-${id}`,
        workspaceId: 'w',
        kind: 'plan' as const,
        text: 'x',
        author: { kind: 'card' as const, id, title: id },
        postedAt: 1,
        updatedAt: 1
      }))
    }
    expect(worktreeCardsWithMessages(w, board).map((c) => c.id)).toEqual(['a'])
  })
})

const posted = (id: string, over: Partial<BoardMessage> = {}): BoardMessage => ({
  id: `m-${id}`,
  workspaceId: 'w',
  kind: 'plan',
  text: 'x',
  author: { kind: 'card', id, title: id },
  postedAt: 1,
  updatedAt: 1,
  ...over
})

describe('absentAuthorChanges (D11, #85 review)', () => {
  it('takes a card the board names and the workspace no longer holds as gone', () => {
    const board: MessageBoard = {
      ...emptyMessageBoard(),
      messages: [
        posted('a'),
        posted('x'),
        posted('c1', { author: { kind: 'user', title: 'You' }, kind: 'comment', to: 'y' }),
        posted('t', { author: { kind: 'shell', id: 't', title: 'Terminal 1' } }),
        posted('o', { author: { kind: 'card', id: 's1', title: 'S1' } })
      ],
      authors: { z: { goneAt: 5, at: 5 } }
    }
    const w = workspace('w', [card('a', 'todo')], ['s1'])
    expect(absentAuthorChanges(w, board)).toEqual([
      { workspaceId: 'w', authorId: 'x', change: { gone: true } },
      { workspaceId: 'w', authorId: 'y', change: { gone: true } }
    ])
  })

  it('takes a card held again after it was taken as gone as returned', () => {
    const board: MessageBoard = {
      ...emptyMessageBoard(),
      messages: [posted('a')],
      authors: { a: { goneAt: 5, at: 5 }, s1: { goneAt: 5, at: 5 }, b: { doneAt: 5, at: 5 } }
    }
    const w = workspace('w', [card('a', 'todo'), card('b', 'done')], ['s1'])
    expect(absentAuthorChanges(w, board)).toEqual([
      { workspaceId: 'w', authorId: 'a', change: { returned: true } },
      { workspaceId: 'w', authorId: 's1', change: { returned: true } }
    ])
  })

  it("never takes a comment to a shell or the workspace's Orchestrator as a gone card", () => {
    const board: MessageBoard = {
      ...emptyMessageBoard(),
      messages: [
        posted('c1', {
          author: { kind: 'user', title: 'You' },
          kind: 'comment',
          to: 'gone-shell',
          toShell: true
        }),
        posted('orchestrator:w')
      ]
    }
    expect(absentAuthorChanges(workspace('w', []), board)).toEqual([])
  })
})

describe('notePullRequestRead (D11, #85 review)', () => {
  it('lets only a read with a PR decide: a failed or empty read changes nothing', () => {
    const merged = new Set<string>()
    const prRead = new Set<string>()
    notePullRequestRead('a', { pr: null }, merged, prRead)
    expect([...prRead]).toEqual([])
    const s = state(workspace('w', [card('a', 'todo', true)]))
    const sent = new Map([['a', true]])
    // A card done from a merged PR at an earlier launch stays done.
    expect(doneChanges(s, merged, prRead, new Map())).toEqual([])
    notePullRequestRead('a', { pr: { state: 'merged' } }, merged, prRead)
    expect([...merged]).toEqual(['a'])
    expect([...prRead]).toEqual(['a'])
    notePullRequestRead('a', { pr: null }, merged, prRead)
    expect(doneChanges(s, merged, prRead, sent)).toEqual([])
    const open = new Set<string>()
    notePullRequestRead('b', { pr: { state: 'open' } }, new Set(), open)
    expect([...open]).toEqual(['b'])
  })
})
