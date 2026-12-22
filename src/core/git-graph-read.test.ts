import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitIn, spawnRunner } from './git'
import { graphItems, layoutGraph, refChips } from './git-graph'
import { readCommit, readGitGraph, stash, stashPop } from './git-graph-read'

// The Git view's reads on a real throwaway repository: `main` with two commits, `feature` branched
// from the first with one of its own in a linked worktree, merged back, and a tag.

const realGit = gitIn(spawnRunner(spawn, process.platform), process.env)
let dir: string
let repo: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=Ali Bashar', '-c', 'user.email=ali@x', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' }
  ).trim()

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'bikube-graph-')))
  repo = join(dir, 'repo')
  git(dir, 'init', '-q', '-b', 'main', 'repo')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'first')
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', join(dir, 'wt'))
  writeFileSync(join(dir, 'wt', 'f.txt'), 'f\n')
  git(join(dir, 'wt'), 'add', '.')
  git(join(dir, 'wt'), 'commit', '-q', '-m', 'on feature')
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
  git(repo, 'commit', '-q', '-am', 'second')
  git(repo, 'merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature')
  git(repo, 'tag', 'v1')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('readGitGraph', () => {
  it('reads commits, refs, worktrees with their uncommitted work and stashes', async () => {
    writeFileSync(join(repo, 'a.txt'), 'changed\n')
    writeFileSync(join(repo, 'new.txt'), 'n\n')
    writeFileSync(join(dir, 'wt', 'g.txt'), 'g\n')
    const graph = (await readGitGraph(repo, realGit))!
    expect(graph.commits.map((c) => c.subject).sort()).toEqual([
      'Merge feature',
      'first',
      'on feature',
      'second'
    ])
    expect(graph.commits[0]).toMatchObject({
      subject: 'Merge feature',
      author: 'Ali Bashar',
      email: 'ali@x'
    })
    expect(graph.commits[0]!.parents).toHaveLength(2)
    expect(graph).toMatchObject({ branch: 'main', head: graph.commits[0]!.sha, more: false })
    expect(graph.refs.map((r) => `${r.kind} ${r.name}`).sort()).toEqual([
      'local feature',
      'local main',
      'tag v1'
    ])
    expect(graph.worktrees).toEqual([
      {
        path: repo,
        head: graph.head,
        branch: 'main',
        main: true,
        current: true,
        modified: 1,
        added: 1
      },
      {
        path: join(dir, 'wt'),
        head: graph.refs.find((r) => r.name === 'feature')!.sha,
        branch: 'feature',
        main: false,
        current: false,
        modified: 0,
        added: 1
      }
    ])
    // Drawn: the view's own work first, the merge under it, two lanes, the feature's work above
    // its head.
    const rows = layoutGraph(graphItems(graph)).rows
    expect(rows.map((r) => (r.item.kind === 'wip' ? 'wip' : r.item.commit.subject))).toContain(
      'wip'
    )
    expect(rows[0]!.item.kind).toBe('wip')
    // The merge's two lanes, and one for the feature worktree's work beside its head.
    expect(layoutGraph(graphItems(graph)).lanes).toBe(3)
    const chips = refChips(graph)
    expect(chips.get(graph.head!)!.map((c) => [c.name, c.kind, c.current, c.worktree])).toEqual([
      ['main', 'branch', true, true],
      ['v1', 'tag', false, false]
    ])

    // Stash takes the folder's work away, pop brings it back.
    expect(await stash(repo, realGit)).toEqual({ ok: true, note: 'Stashed' })
    const stashed = (await readGitGraph(repo, realGit))!
    expect(stashed.worktrees[0]).toMatchObject({ modified: 0, added: 0 })
    expect(stashed.stashes).toHaveLength(1)
    expect(stashed.stashes[0]).toMatchObject({ ref: 'stash@{0}' })
    expect(await stash(repo, realGit)).toEqual({ ok: true, note: 'Nothing to stash' })
    expect(await stashPop(repo, realGit)).toEqual({ ok: true, note: 'Popped' })
    expect((await readGitGraph(repo, realGit))!.worktrees[0]).toMatchObject({
      modified: 1,
      added: 1
    })
    expect((await stashPop(repo, realGit)).ok).toBe(false)
  })

  it('cuts at the limit and says there is more; null outside a repository', async () => {
    const graph = (await readGitGraph(repo, realGit, 2))!
    expect(graph.commits).toHaveLength(2)
    expect(graph.more).toBe(true)
    expect(await readGitGraph(dir, realGit)).toBeNull()
  })

  it('still reads the other branches while HEAD has no commit yet', async () => {
    git(repo, 'checkout', '-q', '--orphan', 'fresh')
    const graph = (await readGitGraph(repo, realGit))!
    expect(graph.commits.map((c) => c.subject)).toContain('first')
  })
})

describe('readCommit', () => {
  it("reads a commit's message and its files against its first parent", async () => {
    const second = git(repo, 'rev-parse', 'HEAD^1')
    expect(await readCommit(repo, second, realGit)).toMatchObject({
      sha: second,
      subject: 'second',
      author: 'Ali Bashar',
      files: [{ path: 'a.txt', letter: 'M', added: 1, removed: 0 }]
    })
    // A merge: what it brought in. A first commit: everything in it.
    const merge = git(repo, 'rev-parse', 'HEAD')
    expect((await readCommit(repo, merge, realGit))!.files).toEqual([
      { path: 'f.txt', letter: 'A', added: 1, removed: 0 }
    ])
    const first = git(repo, 'rev-list', '--max-parents=0', 'HEAD')
    expect((await readCommit(repo, first, realGit))!.files).toEqual([
      { path: 'a.txt', letter: 'A', added: 1, removed: 0 }
    ])
    expect(await readCommit(repo, '--all', realGit)).toBeNull()
    expect(await readCommit(repo, 'f'.repeat(40), realGit)).toBeNull()
  })
})
