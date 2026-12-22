/**
 * Reads the Git view's graph from a repository with git injected (`Git`, as `git.ts`), so Vitest
 * drives real throwaway repositories: the commits of every branch, remote branch and tag, the
 * refs, each worktree with its uncommitted work, the stashes; one commit's details; and the
 * view's stash and pop.
 */
import { gitError, type Git, type SyncResult } from './git'
import {
  GRAPH_LIMIT,
  GRAPH_LIMIT_MAX,
  LOG_FORMAT,
  parseLog,
  parseRefs,
  parseWorktrees,
  type CommitDetail,
  type CommitFile,
  type GitGraph,
  type GraphStash,
  type GraphWorktree
} from './git-graph'
import { parseNumstat } from './git-status'

/** The most worktrees whose uncommitted work is counted per read. */
const WORKTREES_COUNTED = 40

const isSha = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{7,64}$/.test(value)

/** A worktree's uncommitted work: files changed and files new, from `status --porcelain -z`. */
async function uncommitted(path: string, git: Git): Promise<{ modified: number; added: number }> {
  const status = await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'])
  let modified = 0
  let added = 0
  if (status.code !== 0) return { modified, added }
  const records = status.stdout.split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!
    if (record.length < 3) continue
    const code = record.slice(0, 2)
    if (code === '??' || code.includes('A')) added++
    else modified++
    // A rename's old path follows as a record of its own.
    if (code.includes('R') || code.includes('C')) i++
  }
  return { modified, added }
}

/**
 * The graph of the repository `folder` is in: its newest `limit` commits over every branch,
 * remote branch and tag (and HEAD), newest first; null outside a repository.
 */
export async function readGitGraph(
  folder: string,
  git: Git,
  limit = GRAPH_LIMIT
): Promise<GitGraph | null> {
  const count = Math.max(1, Math.min(GRAPH_LIMIT_MAX, Math.floor(limit) || GRAPH_LIMIT))
  const top = await git(folder, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0) return null
  const root = top.stdout.trim()
  const [log, refs, listed, stashed] = await Promise.all([
    git(folder, [
      'log',
      '--date-order',
      `-n${count + 1}`,
      `--format=${LOG_FORMAT}`,
      // An unborn HEAD (`checkout --orphan`, a fetch before the first checkout) is left out,
      // not a failure that empties the graph.
      '--ignore-missing',
      '--branches',
      '--remotes',
      '--tags',
      'HEAD'
    ]),
    git(folder, [
      'for-each-ref',
      '--format=%(objectname)%09%(*objectname)%09%(refname)',
      'refs/heads',
      'refs/remotes',
      'refs/tags'
    ]),
    git(folder, ['worktree', 'list', '--porcelain']),
    git(folder, ['stash', 'list', '--format=%H%x1f%gd%x1f%gs'])
  ])
  // A repository with no commit yet has no log: an empty graph, not a failure.
  const all = log.code === 0 ? parseLog(log.stdout) : []
  const commits = all.slice(0, count)
  const worktrees: GraphWorktree[] = []
  for (const worktree of listed.code === 0 ? parseWorktrees(listed.stdout) : []) {
    const counted =
      worktrees.length < WORKTREES_COUNTED
        ? await uncommitted(worktree.path, git).catch(() => ({ modified: 0, added: 0 }))
        : { modified: 0, added: 0 }
    worktrees.push({ ...worktree, current: worktree.path === root, ...counted })
  }
  const own = worktrees.find((w) => w.current)
  const stashes: GraphStash[] = (stashed.code === 0 ? stashed.stdout : '')
    .split('\n')
    .flatMap((line) => {
      const [sha, ref, message] = line.split('\x1f')
      return sha && ref ? [{ sha, ref, message: message ?? '' }] : []
    })
  return {
    commits,
    refs: refs.code === 0 ? parseRefs(refs.stdout) : [],
    worktrees,
    stashes,
    branch: own?.branch ?? null,
    head: own?.head ?? null,
    more: all.length > count
  }
}

/** `git diff --name-status -z` (with `-M`) and its `--numstat` as a commit's files. */
function commitFiles(nameStatus: string, numstat: string): CommitFile[] {
  const sizes = parseNumstat(numstat)
  const files: CommitFile[] = []
  const parts = nameStatus.split('\0')
  for (let i = 0; i + 1 < parts.length;) {
    const code = parts[i]!
    const renamed = code.startsWith('R') || code.startsWith('C')
    const path = parts[i + (renamed ? 2 : 1)]
    if (!path) break
    const size = sizes.get(path) ?? { added: 0, removed: 0 }
    files.push({
      path,
      ...(code.startsWith('R') && { from: parts[i + 1] }),
      letter:
        code.startsWith('A') || code.startsWith('C')
          ? 'A'
          : code.startsWith('D')
            ? 'D'
            : code.startsWith('R')
              ? 'R'
              : 'M',
      ...size
    })
    i += renamed ? 3 : 2
    if (files.length >= 2000) break
  }
  return files
}

/**
 * One commit: who, when, its whole message and the files it changed against its first parent (a
 * first commit against nothing); null when `sha` isn't a commit of the repository.
 */
export async function readCommit(
  folder: string,
  sha: unknown,
  git: Git
): Promise<CommitDetail | null> {
  if (!isSha(sha)) return null
  const shown = await git(folder, [
    'show',
    '--no-patch',
    '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b',
    `${sha}^{commit}`
  ])
  if (shown.code !== 0) return null
  const [full, parents, author, email, at, subject, ...body] = shown.stdout.split('\x1f')
  if (!full || !isSha(full)) return null
  const first = (parents ?? '').split(' ').filter(Boolean)[0]
  // The empty tree, for a commit with no parent.
  const base = first ?? '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
  const [names, sizes] = await Promise.all([
    git(folder, ['diff', '--name-status', '-M', '-z', base, full]),
    git(folder, ['-c', 'core.quotePath=false', 'diff', '--numstat', '-M', '-z', base, full])
  ])
  return {
    sha: full,
    parents: (parents ?? '').split(' ').filter(Boolean),
    author: author ?? '',
    email: email ?? '',
    at: (Number(at) || 0) * 1000,
    subject: subject ?? '',
    body: body.join('\x1f').trim(),
    files: names.code === 0 ? commitFiles(names.stdout, sizes.code === 0 ? sizes.stdout : '') : []
  }
}

/** Stashes the folder's uncommitted work, untracked files included: `Stashed`, or git's reason. */
export async function stash(folder: string, git: Git): Promise<SyncResult> {
  const output = await git(folder, ['stash', 'push', '--include-untracked'])
  if (output.code !== 0) return { ok: false, reason: gitError(output, 'stash') }
  return {
    ok: true,
    note: /No local changes to save/i.test(output.stdout + output.stderr)
      ? 'Nothing to stash'
      : 'Stashed'
  }
}

/** Applies the newest stash and drops it: `Popped`, or why not (none, a conflict). */
export async function stashPop(folder: string, git: Git): Promise<SyncResult> {
  const output = await git(folder, ['stash', 'pop'])
  if (output.code !== 0) return { ok: false, reason: gitError(output, 'stash pop') }
  return { ok: true, note: 'Popped' }
}
