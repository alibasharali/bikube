import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readOnlyGit, spawnRunner, type Git } from './git'
import {
  CHANGES_MAX,
  changedFolders,
  hunkLines,
  parseNumstat,
  parseStatus,
  readChangedLines,
  readStatus,
  type FileChange
} from './git-status'

// The Files tab's changes (#55 D10, D16) on real throwaway repositories: `repo` has committed
// `README.md`, `src/a.ts`, `src/b.ts` and a `.gitignore` with `dist/`.

let dir: string
let repo: string

const realGit = readOnlyGit(spawnRunner(spawn, process.platform), process.env)

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8'
  })

const write = (path: string, text = ''): void => {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bikube-status-'))
  repo = join(dir, 'repo')
  mkdirSync(repo)
  write('README.md', '# repo\n')
  write('src/a.ts', 'a\n')
  write('src/b.ts', 'export const b = 2\n')
  write('.gitignore', 'dist/\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  write('dist/out.js', 'built\n')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** The changes as `path letter[ from]`, sorted. */
async function changes(folder: string, gitImpl: Git = realGit): Promise<string[]> {
  const status = await readStatus(folder, gitImpl)
  if (!status.ok) throw new Error(status.reason)
  return status.changes.map((c) => `${c.path} ${c.letter}${c.from ? ` ${c.from}` : ''}`).sort()
}

describe('readStatus', () => {
  it('#55 AC16: letters for modified, untracked, deleted, renamed and added, ignored ones left out', async () => {
    write('src/a.ts', 'changed\n')
    write('src/new.ts')
    unlinkSync(join(repo, 'README.md'))
    git(repo, 'mv', 'src/b.ts', 'src/c.ts')
    write('added.ts')
    git(repo, 'add', 'added.ts')
    write('with space "q".ts')
    expect(await changes(repo)).toEqual([
      'README.md D',
      'added.ts A',
      'src/a.ts M',
      'src/c.ts R src/b.ts',
      'src/new.ts U',
      'with space "q".ts U'
    ])
  })

  it('combines staged and unstaged into one letter', async () => {
    write('src/a.ts', 'staged\n')
    git(repo, 'add', 'src/a.ts')
    write('src/a.ts', 'and again\n')
    write('fresh.ts', 'one\n')
    git(repo, 'add', 'fresh.ts')
    write('fresh.ts', 'two\n')
    git(repo, 'rm', '-q', '--cached', 'src/b.ts')
    // Removed from the index but still on disk: deleted against HEAD, one row.
    expect(await changes(repo)).toEqual(['fresh.ts A', 'src/a.ts M', 'src/b.ts D'])
  })

  it('marks a conflicted file C', async () => {
    git(repo, 'switch', '-q', '-c', 'other')
    write('src/a.ts', 'other\n')
    git(repo, 'commit', '-q', '-am', 'other')
    git(repo, 'switch', '-q', 'main')
    write('src/a.ts', 'main\n')
    git(repo, 'commit', '-q', '-am', 'main')
    try {
      git(repo, 'merge', '-q', 'other')
    } catch {
      // The conflict.
    }
    expect(await changes(repo)).toEqual(['src/a.ts C'])
  })

  it('in a subfolder: only paths inside it, relative to it; a rename from outside still marks', async () => {
    write('src/a.ts', 'changed\n')
    write('top.ts')
    git(repo, 'mv', 'README.md', 'src/readme.md')
    expect(await changes(join(repo, 'src'))).toEqual(['a.ts M', 'readme.md R README.md'])
  })

  it('reads a worktree as its own repository', async () => {
    const tree = join(dir, 'tree')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature', tree)
    writeFileSync(join(tree, 'src', 'a.ts'), 'tree\n')
    write('src/b.ts', 'main\n')
    expect(await changes(tree)).toEqual(['src/a.ts M'])
  })

  it('says when the folder is not a repository, and runs read-only git without optional locks', async () => {
    const plain = join(dir, 'plain')
    mkdirSync(plain)
    expect(await readStatus(plain, realGit)).toEqual({ ok: false, reason: 'not-repository' })
    const calls: string[][] = []
    const spy: Git = (cwd, args) => {
      calls.push(args)
      return realGit(cwd, args)
    }
    await readStatus(repo, spy)
    expect(calls.length).toBeGreaterThan(0)
    for (const args of calls) {
      expect(['status', 'rev-parse', 'diff']).toContain(
        args.find((a) => !a.startsWith('-') && !a.includes('='))
      )
    }
  })

  it('fails without claiming a repository when git times out', async () => {
    const slow: Git = async () => ({ code: 1, stdout: '', stderr: '', timedOut: true })
    expect(await readStatus(repo, slow)).toEqual({ ok: false, reason: 'failed' })
  })
})

/** `git status` answers from `stdout` after a plain `rev-parse --show-prefix`. */
const fakeStatus =
  (stdout: string, truncated = false): Git =>
  async (_cwd, args) =>
    args.includes('rev-parse')
      ? { code: 0, stdout: '\n', stderr: '' }
      : { code: 0, stdout, stderr: '', ...(truncated ? { truncated: true } : {}) }

describe('lines against HEAD', () => {
  it('gives each changed file its lines added and removed, an untracked file all added', async () => {
    write('src/a.ts', 'a\nb\nc\n')
    write('src/b.ts', 'export const b = 3\n')
    git(repo, 'add', 'src/b.ts')
    write('src/new.ts', 'one\ntwo\n')
    unlinkSync(join(repo, 'README.md'))
    const counted: string[] = []
    const status = await readStatus(repo, realGit, async (path) => {
      counted.push(path)
      return 2
    })
    if (!status.ok) throw new Error(status.reason)
    const sizes = Object.fromEntries(
      status.changes.map((c) => [c.path, [c.letter, c.added, c.removed]])
    )
    expect(sizes).toEqual({
      'README.md': ['D', 0, 1],
      'src/a.ts': ['M', 2, 0],
      // Staged or not, against HEAD.
      'src/b.ts': ['M', 1, 1],
      'src/new.ts': ['U', 2, 0]
    })
    expect(counted).toEqual(['src/new.ts'])
    // In a subfolder the sizes follow the paths; without a counter an untracked file has none.
    const sub = await readStatus(join(repo, 'src'), realGit)
    if (!sub.ok) throw new Error(sub.reason)
    expect(sub.changes.map((c) => [c.path, c.added])).toEqual([
      ['a.ts', 2],
      ['b.ts', 1],
      ['new.ts', undefined]
    ])
  })

  it('reads the lines of a file that differ from HEAD', async () => {
    write('README.md', '# repo\n\nmore\nlines\n')
    write('src/a.ts', 'A\n')
    expect(await readChangedLines(repo, 'README.md', realGit)).toEqual([2, 3, 4])
    expect(await readChangedLines(repo, 'src/a.ts', realGit)).toEqual([1])
    expect(await readChangedLines(join(repo, 'src'), 'a.ts', realGit)).toEqual([1])
    expect(await readChangedLines(repo, 'src/b.ts', realGit)).toEqual([])
    expect(await readChangedLines(repo, '--output=x', realGit)).toEqual([])
    // A path is that file only, never a glob or pathspec magic matching others.
    expect(await readChangedLines(repo, 'src/*.ts', realGit)).toEqual([])
    expect(await readChangedLines(repo, ':(glob)**/a.ts', realGit)).toEqual([])
    expect(hunkLines('@@ -3 +3,2 @@\n@@ -9,2 +10,0 @@\n@@ -20 +21 @@')).toEqual([3, 4, 21])
  })

  it('reads numstat records, a rename by its new path and no binary file', () => {
    expect([...parseNumstat('3\t1\ta.ts\0-\t-\tpic.png\x002\t0\t\0old.ts\0new.ts\0')]).toEqual([
      ['a.ts', { added: 3, removed: 1 }],
      ['new.ts', { added: 2, removed: 0 }]
    ])
  })
})

describe('parseStatus', () => {
  it('drops a last record cut off before its NUL', () => {
    const out = '? kept.ts\0? cut-of'
    expect(parseStatus(out)).toEqual([{ path: 'kept.ts', letter: 'U' }])
  })

  it('reads intent-to-add (.A) as added, and keeps D for a file removed from the index', () => {
    const entry = (xy: string, path: string): string =>
      `1 ${xy} N... 100644 100644 100644 abc abc ${path}\0`
    expect(
      parseStatus(
        entry('.A', 'n.ts') + entry('.M', 'm.ts') + entry('D.', 'd.ts') + entry('A.', 'a.ts')
      )
    ).toEqual([
      { path: 'n.ts', letter: 'A' },
      { path: 'm.ts', letter: 'M' },
      { path: 'd.ts', letter: 'D' },
      { path: 'a.ts', letter: 'A' }
    ])
  })
})

describe('readStatus limits', () => {
  it('fails, keeping the status before, when git said more than the runner kept', async () => {
    expect(await readStatus(repo, fakeStatus('? a.ts\0', true))).toEqual({
      ok: false,
      reason: 'failed'
    })
  })

  it(`returns at most ${CHANGES_MAX} changes`, async () => {
    const out = Array.from({ length: CHANGES_MAX + 10 }, (_, i) => `? f${i}.ts\0`).join('')
    const status = await readStatus(repo, fakeStatus(out))
    expect(status.ok && status.changes.length).toBe(CHANGES_MAX)
  })

  it('reads intent-to-add as A in a real repository', async () => {
    write('later.ts', 'x\n')
    git(repo, 'add', '-N', 'later.ts')
    expect(await changes(repo)).toEqual(['later.ts A'])
  })
})

describe('changedFolders', () => {
  it('#55 AC16: every folder leading to a change, the root included', () => {
    const list: FileChange[] = [
      { path: 'src/deep/x.ts', letter: 'M' },
      { path: 'README.md', letter: 'D' }
    ]
    expect([...changedFolders(list)].sort()).toEqual(['', 'src', 'src/deep'])
    expect([...changedFolders([])]).toEqual([])
  })
})
