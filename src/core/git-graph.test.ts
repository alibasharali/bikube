import { describe, expect, it } from 'vitest'
import {
  graphItems,
  initials,
  layoutGraph,
  LOG_FORMAT,
  parseLog,
  parseRefs,
  parseWorktrees,
  refChips,
  type GitGraph,
  type GraphCommit,
  type GraphRowItem,
  type GraphWorktree
} from './git-graph'

const commit = (sha: string, ...parents: string[]): GraphCommit => ({
  sha,
  parents,
  author: 'A',
  email: 'a@x',
  at: 0,
  subject: sha
})
const items = (...commits: GraphCommit[]): GraphRowItem[] =>
  commits.map((c) => ({ kind: 'commit', commit: c }))
/** Each row as `col:color` and its lines as `half from>to`. */
const drawn = (rows: ReturnType<typeof layoutGraph>['rows']): string[] =>
  rows.map(
    (r) =>
      `${r.col}:${r.color} ` +
      r.lines.map((l) => `${l.half} ${l.from}>${l.to}${l.dotted ? '.' : ''}`).join(', ')
  )

describe('layoutGraph', () => {
  it('keeps a straight history in one lane and one colour', () => {
    const layout = layoutGraph(items(commit('c', 'b'), commit('b', 'a'), commit('a')))
    expect(layout.lanes).toBe(1)
    expect(drawn(layout.rows)).toEqual(['0:0 out 0>0', '0:0 in 0>0, out 0>0', '0:0 in 0>0'])
  })

  it('opens a lane for a branch and joins it back at the commit both come from', () => {
    // d (main) and x (feature) both come from b.
    const layout = layoutGraph(
      items(commit('d', 'b'), commit('x', 'b'), commit('b', 'a'), commit('a'))
    )
    expect(layout.lanes).toBe(2)
    expect(drawn(layout.rows)).toEqual([
      '0:0 out 0>0',
      // The feature tip takes lane 1, and its parent already has lane 0: it curves into it.
      '1:1 in 0>0, out 1>0, out 0>0',
      '0:0 in 0>0, out 0>0',
      '0:0 in 0>0'
    ])
  })

  it('draws a merge: its second parent opens a lane that ends where that branch began', () => {
    const layout = layoutGraph(
      items(commit('m', 'd', 'x'), commit('d', 'b'), commit('x', 'b'), commit('b'))
    )
    expect(drawn(layout.rows)).toEqual([
      '0:0 out 0>0, out 0>1',
      '0:0 in 0>0, in 1>1, out 0>0, out 1>1',
      '1:1 in 0>0, in 1>1, out 1>0, out 0>0',
      '0:0 in 0>0'
    ])
    expect(layout.rows[2]!.color).toBe(1)
  })

  it("hangs a worktree's uncommitted work above its head by a dotted line", () => {
    const worktree: GraphWorktree = {
      path: '/w',
      branch: 'f',
      head: 'x',
      main: false,
      current: false,
      modified: 1,
      added: 0
    }
    const graph: GitGraph = {
      commits: [commit('d', 'b'), commit('x', 'b'), commit('b')],
      refs: [],
      worktrees: [
        {
          ...worktree,
          path: '/main',
          branch: 'main',
          head: 'd',
          main: true,
          current: true,
          added: 2
        },
        worktree,
        { ...worktree, path: '/clean', modified: 0 }
      ],
      stashes: [],
      branch: 'main',
      head: 'd',
      more: false
    }
    const rows = graphItems(graph)
    // The view's own first, the other right above its head; a clean worktree has none.
    expect(rows.map((r) => (r.kind === 'wip' ? `wip ${r.worktree.path}` : r.commit.sha))).toEqual([
      'wip /main',
      'd',
      'wip /w',
      'x',
      'b'
    ])
    expect(drawn(layoutGraph(rows).rows).slice(0, 2)).toEqual([
      '0:0 out 0>0.',
      '0:0 in 0>0., out 0>0'
    ])
  })
})

describe('reading git', () => {
  it('parses log records, refs and worktrees', () => {
    expect(LOG_FORMAT).toBe('%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1e')
    const log =
      `${'a'.repeat(40)}\x1f${'b'.repeat(40)} ${'c'.repeat(40)}\x1fAli\x1fa@x\x1f100\x1fMerge it\x1e\n` +
      `${'b'.repeat(40)}\x1f\x1fBo\x1fb@x\x1f50\x1ffirst\x1e\nbroken`
    expect(parseLog(log)).toEqual([
      {
        sha: 'a'.repeat(40),
        parents: ['b'.repeat(40), 'c'.repeat(40)],
        author: 'Ali',
        email: 'a@x',
        at: 100_000,
        subject: 'Merge it'
      },
      { sha: 'b'.repeat(40), parents: [], author: 'Bo', email: 'b@x', at: 50_000, subject: 'first' }
    ])
    expect(
      parseRefs(
        'a1\t\trefs/heads/develop\na1\t\trefs/remotes/origin/develop\nzz\t\trefs/remotes/origin/HEAD\nt1\tc9\trefs/tags/v1\n'
      )
    ).toEqual([
      { kind: 'local', name: 'develop', sha: 'a1' },
      { kind: 'remote', name: 'origin/develop', sha: 'a1' },
      { kind: 'tag', name: 'v1', sha: 'c9' }
    ])
    expect(
      parseWorktrees(
        'worktree /repo\nHEAD a1\nbranch refs/heads/develop\n\nworktree /w/x\nHEAD b2\ndetached\n\n'
      )
    ).toEqual([
      { path: '/repo', head: 'a1', branch: 'develop', main: true },
      { path: '/w/x', head: 'b2', branch: null, main: false }
    ])
  })

  it('makes one chip of a branch that is local and on a remote, the checked-out one first', () => {
    const graph: GitGraph = {
      commits: [],
      refs: [
        { kind: 'remote', name: 'origin/develop', sha: 'a' },
        { kind: 'tag', name: 'v1', sha: 'a' },
        { kind: 'local', name: 'develop', sha: 'a' },
        { kind: 'local', name: 'attic', sha: 'a' },
        { kind: 'remote', name: 'origin/feature/x', sha: 'a' },
        { kind: 'remote', name: 'origin/behind', sha: 'b' },
        { kind: 'local', name: 'behind', sha: 'a' }
      ],
      worktrees: [
        {
          path: '/r',
          branch: 'develop',
          head: 'a',
          main: true,
          current: true,
          modified: 0,
          added: 0
        }
      ],
      stashes: [],
      branch: 'develop',
      head: 'a',
      more: false
    }
    const chips = refChips(graph)
    expect(
      chips.get('a')!.map((c) => [c.name, c.local, c.remotes.join(), c.worktree, c.current])
    ).toEqual([
      ['develop', true, 'origin', true, true],
      ['attic', true, '', false, false],
      ['behind', true, '', false, false],
      ['feature/x', false, 'origin', false, false],
      ['v1', false, '', false, false]
    ])
    expect(chips.get('b')!.map((c) => c.name)).toEqual(['behind'])
  })

  it('gives a name its initials', () => {
    expect(['Ali Bashar Ali', 'dependabot[bot]', 'x', ''].map(initials)).toEqual([
      'AA',
      'D',
      'X',
      '?'
    ])
  })
})
