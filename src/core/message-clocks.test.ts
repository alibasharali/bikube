import { describe, expect, it } from 'vitest'
import { boardKnows, doneChanges, goneTerminals, worktreeCardsWithMessages } from './message-clocks'
import { emptyMessageBoard } from './message-board'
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
