import { describe, expect, it } from 'vitest'
import type { Workspace } from './workspace-store'
import {
  emptyMessageBoard,
  type BoardMessage,
  type MessageAuthor,
  type MessageBoard
} from './message-board'
import {
  authorOptions,
  badgeLabel,
  boardGroups,
  clearBoardQuestion,
  commentCounter,
  commentTargets,
  deleteAuthorQuestion,
  messageCountLabel,
  messageFileTarget,
  messageFilesFolder,
  type MessageFilter
} from './message-board-view'

// What the Message board view shows (#85 D16, D18) and its confirmations (D13).

const card = (id: string, title = id.toUpperCase()): MessageAuthor => ({ kind: 'card', id, title })
const you: MessageAuthor = { kind: 'user', title: 'You' }

let n = 0
function message(over: Partial<BoardMessage> = {}): BoardMessage {
  const at = over.updatedAt ?? 1000
  return {
    id: `m${++n}`,
    workspaceId: 'w',
    kind: 'progress',
    text: 'x',
    author: card('a'),
    postedAt: at,
    updatedAt: at,
    ...over
  }
}

const board = (...messages: BoardMessage[]): MessageBoard => ({ ...emptyMessageBoard(), messages })
const ALL: MessageFilter = { author: null, kind: 'all' }

describe('boardGroups (D18)', () => {
  const a1 = message({ id: 'a1', kind: 'plan', updatedAt: 10 })
  const a2 = message({ id: 'a2', kind: 'progress', updatedAt: 40 })
  const b1 = message({ id: 'b1', kind: 'plan', author: card('b'), updatedAt: 30, branch: 'main' })
  const r1 = message({ id: 'r1', kind: 'comment', author: you, replyTo: 'a1', updatedAt: 60 })
  const r0 = message({ id: 'r0', kind: 'comment', author: you, replyTo: 'a1', updatedAt: 50 })
  const c1 = message({ id: 'c1', kind: 'comment', author: you, updatedAt: 20 })
  const all = board(a1, a2, b1, r1, r0, c1)

  it('groups by author, groups by their newest message, messages newest first, replies under theirs', () => {
    const groups = boardGroups(all, ALL)
    expect(groups.map((g) => g.key)).toEqual(['a', 'b', ''])
    expect(groups[0].messages.map((m) => m.id)).toEqual(['a2', 'a1'])
    expect(groups[0].messages[1].replies.map((m) => m.id)).toEqual(['r0', 'r1'])
    expect(groups[0]).toMatchObject({ author: card('a'), total: 2 })
    expect(groups[1]).toMatchObject({ branch: 'main', total: 1 })
    expect(groups[2]).toMatchObject({ author: you, total: 1 })
  })

  it("titles a group by its newest message's author, as it was at posting", () => {
    const renamed = message({ author: card('a', 'Renamed'), updatedAt: 99 })
    expect(boardGroups(board(a1, renamed), ALL)[0].author.title).toBe('Renamed')
  })

  it('filters by kind and author, leaving out groups with nothing shown', () => {
    const plans = boardGroups(all, { author: null, kind: 'plan' })
    expect(plans.map((g) => g.messages.map((m) => m.id))).toEqual([['b1'], ['a1']])
    expect(plans[1].total).toBe(2)
    expect(boardGroups(all, { author: 'b', kind: 'progress' })).toEqual([])
    expect(boardGroups(all, { author: '', kind: 'all' }).map((g) => g.key)).toEqual([''])
  })

  it('lists each author by title for the Author select', () => {
    expect(authorOptions(all)).toEqual([
      { key: 'a', title: 'A' },
      { key: 'b', title: 'B' },
      { key: '', title: 'You' }
    ])
  })
})

describe('the badge, the count and the questions (D13, D16, D18)', () => {
  it('shows nothing at 0 and 99+ above 99', () => {
    expect(badgeLabel(0)).toBeNull()
    expect(badgeLabel(3)).toBe('3')
    expect(badgeLabel(99)).toBe('99')
    expect(badgeLabel(100)).toBe('99+')
  })

  it('says message for one', () => {
    expect(messageCountLabel(1)).toBe('1 message')
    expect(messageCountLabel(3)).toBe('3 messages')
    expect(deleteAuthorQuestion(1, 'B')).toBe('Delete 1 message from B?')
    expect(deleteAuthorQuestion(2, 'A')).toBe('Delete 2 messages from A?')
    expect(clearBoardQuestion(4, 'P')).toBe("Delete all 4 messages on P's message board?")
    expect(clearBoardQuestion(1, 'P')).toBe("Delete all 1 message on P's message board?")
  })
})

describe('messageFileTarget (D18)', () => {
  it('opens a relative path or an absolute one inside the folder', () => {
    expect(messageFileTarget('/repo', 'src/a.ts')).toBe('src/a.ts')
    expect(messageFileTarget('/repo', './src//a.ts')).toBe('src/a.ts')
    expect(messageFileTarget('/repo/', '/repo/src/a.ts')).toBe('src/a.ts')
  })

  it('takes nothing outside it', () => {
    for (const path of ['../x.ts', 'src/../../x', '/etc/passwd', '/repo2/a', '~/a', '.', '']) {
      expect(messageFileTarget('/repo', path), path).toBeNull()
    }
    expect(messageFileTarget('relative', 'a.ts')).toBeNull()
  })
})

describe('messageFilesFolder (D18, #85 review)', () => {
  // A workspace in a repository's subfolder: a worktree card runs in the same subfolder of its
  // worktree, where `board files` makes its paths relative.
  const ws = {
    directory: '/repo/app',
    cards: [
      {
        id: 'wt',
        directory: '/data/worktrees/wt/app',
        worktree: { path: '/data/worktrees/wt', branch: 'b', repo: '/repo' }
      },
      { id: 'plain', directory: '/repo/app' }
    ],
    shells: [
      { id: 'in-wt', name: 'S', runIn: 'wt' },
      { id: 'in-gone', name: 'S2', runIn: 'plain' },
      { id: 'here', name: 'S3' }
    ]
  } as unknown as Workspace
  const by = (kind: MessageAuthor['kind'], id?: string): MessageAuthor =>
    id === undefined ? { kind, title: 'T' } : { kind, id, title: 'T' }

  it("resolves a worktree card's or its runIn shell's paths where it runs in that worktree", () => {
    expect(messageFilesFolder(ws, by('card', 'wt'))).toBe('/data/worktrees/wt/app')
    expect(messageFilesFolder(ws, by('shell', 'in-wt'))).toBe('/data/worktrees/wt/app')
    const folder = messageFilesFolder(ws, by('card', 'wt'))
    expect(messageFileTarget(folder, 'src/a.ts')).toBe('src/a.ts')
    expect(messageFileTarget(folder, '/repo/app/src/a.ts')).toBeNull()
  })

  it('takes the workspace folder for anyone else', () => {
    for (const author of [
      by('card', 'plain'),
      by('card', 'deleted'),
      by('shell', 'in-gone'),
      by('shell', 'here'),
      by('orchestrator', 'orchestrator:w'),
      by('user')
    ]) {
      expect(messageFilesFolder(ws, author)).toBe('/repo/app')
    }
    expect(messageFilesFolder({ ...ws, host: 'h' } as Workspace, by('shell', 'in-wt'))).toBe(
      '/repo/app'
    )
  })
})

describe('the comment box (D10, D18)', () => {
  it('offers each card and named shell by title, never a temporary shell', () => {
    const workspace = {
      cards: [
        { id: 'c2', title: 'beta' },
        { id: 'c1', title: 'Alpha' }
      ],
      shells: [
        { id: 's1', name: 'Dev server' },
        { id: 't1', name: 'Terminal 1', temporary: true }
      ]
    } as unknown as Workspace
    expect(commentTargets(workspace)).toEqual([
      { id: 'c1', title: 'Alpha' },
      { id: 'c2', title: 'beta' },
      { id: 's1', title: 'Dev server' }
    ])
  })

  it('counts past 1,800 characters once cleaned, over past 2,000', () => {
    expect(commentCounter('x'.repeat(1800))).toBeNull()
    expect(commentCounter(` ${'x'.repeat(1800)}\n`)).toBeNull()
    expect(commentCounter('x'.repeat(1801))).toEqual({ label: '1,801 / 2,000', over: false })
    expect(commentCounter('é'.repeat(2001))).toEqual({ label: '2,001 / 2,000', over: true })
  })
})
