/**
 * Each workspace's architecture diagram on disk, in `<userData>/architecture/<folderKey>/`, this
 * machine's only (never in the state or sync file):
 *
 *   current/   what Bikube shows: `diagrams.json` (Archify's sources merged with its layout),
 *              `map.json`, `meta.json`, `sources/` (the agent's files as published) and
 *              `html/index.html`, Archify's own page
 *   work/      the workflow run's folder, emptied and seeded with `current/sources` before a run
 *   changelogs/<key>.json   the changelogs an agent wrote
 *   history/<time>/         the last few diagrams replaced
 *
 * `publish` is the only way in: it reads the work folder, has Archify check and lay out every
 * diagram, and swaps the result in whole, so a failed run leaves the last good diagram. Archify
 * and git are injected; folders are 0700 and files 0600.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  CHILD_SUFFIX,
  MAIN_DIAGRAM,
  MAIN_SOURCE_FILE,
  MAP_FILE,
  MAX_DIAGRAMS,
  folderKey,
  isBranchName,
  mergeArchitecture,
  parseArchitectureMap,
  parseNarrative,
  readDiagrams,
  readMeta,
  readNarrative,
  type ArchitectureMeta,
  type ArchitectureRun,
  type ArchitectureSnapshot,
  type ArchitectureStatus,
  type ChangelogNarrative,
  type Diagram
} from './architecture'

export interface CommandOutput {
  code: number | null
  stdout: string
  stderr: string
}

export interface ArchitectureStoreOptions {
  /** `<userData>/architecture`. */
  root: string
  /** Runs the bundled Archify CLI with `args` in `cwd`. */
  archify: (args: string[], cwd: string) => Promise<CommandOutput>
  /** Runs a read-only git command in `cwd`. */
  git: (cwd: string, args: string[]) => Promise<CommandOutput>
  now?: () => number
}

export type PublishResult = { ok: true; output: string } | { ok: false; error: string }

/** What the last prepared run draws: its target branch and commit. */
const RUN_FILE = 'run.json'
const HISTORY_KEPT = 5
const MAX_SOURCE_BYTES = 512 * 1024
const KEY = /^[A-Za-z0-9_-]{1,120}$/

const writeJson = async (path: string, value: unknown): Promise<void> => {
  await fs.writeFile(`${path}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  await fs.rename(`${path}.tmp`, path)
}

async function readJson(path: string): Promise<unknown> {
  try {
    const stat = await fs.stat(path)
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return undefined
    return JSON.parse(await fs.readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

const exists = (path: string): Promise<boolean> =>
  fs.stat(path).then(
    () => true,
    () => false
  )

/** The first lines of what Archify said was wrong, for the agent to act on. */
function archifyError(output: CommandOutput): string {
  try {
    const parsed = JSON.parse(output.stdout) as {
      diagnostics?: { code?: string; message?: string }[]
      error?: string
    }
    const lines = (parsed.diagnostics ?? [])
      .slice(0, 8)
      .map((d) => `${d.code ?? 'error'}: ${d.message ?? ''}`.trim())
    if (lines.length > 0) return lines.join('\n')
    if (parsed.error) return parsed.error
  } catch {
    // Not JSON: its text is the reason.
  }
  return (output.stderr || output.stdout || 'Archify failed').trim().slice(0, 2000)
}

export class ArchitectureStore {
  private readonly root: string
  private readonly now: () => number
  /** One publish or prepare at a time per workspace. */
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly options: ArchitectureStoreOptions) {
    this.root = options.root
    this.now = options.now ?? Date.now
  }

  dir(workspaceId: string): string {
    return join(this.root, folderKey(workspaceId))
  }

  workDir(workspaceId: string): string {
    return join(this.dir(workspaceId), 'work')
  }

  private current(workspaceId: string): string {
    return join(this.dir(workspaceId), 'current')
  }

  private queued<T>(workspaceId: string, task: () => Promise<T>): Promise<T> {
    const before = this.queues.get(workspaceId) ?? Promise.resolve()
    const next = before.then(task, task)
    this.queues.set(
      workspaceId,
      next.catch(() => {})
    )
    return next
  }

  /** The diagram as shown; null when the workspace has none (or it can't be read). */
  async read(workspaceId: string): Promise<ArchitectureSnapshot | null> {
    const current = this.current(workspaceId)
    const meta = readMeta(await readJson(join(current, 'meta.json')))
    if (!meta) return null
    const diagrams = readDiagrams(await readJson(join(current, 'diagrams.json')))
    if (!diagrams.some((d) => d.id === MAIN_DIAGRAM)) return null
    const ids = new Set(diagrams.flatMap((d) => d.components.map((c) => c.id)))
    const map = parseArchitectureMap(await readJson(join(current, MAP_FILE)), ids)
    return { meta, diagrams, map, hasHtml: await exists(join(current, 'html', 'index.html')) }
  }

  /** Archify's own page of the diagram; null when there is none. */
  async htmlPath(workspaceId: string): Promise<string | null> {
    const path = join(this.current(workspaceId), 'html', 'index.html')
    return (await exists(path)) ? path : null
  }

  /**
   * Before a run: the work folder emptied and seeded with the current diagram's sources (so an
   * update starts from what is shown), and what the run draws: the workspace folder as it is
   * checked out, or `branch` in a detached worktree of Bikube's own (`source/`), so the user's
   * checkout is never touched. The target's commit is kept for `publish`. Throws with the
   * reason when the branch can't be read.
   */
  prepareRun(workspaceId: string, folder: string, branch: string | null): Promise<ArchitectureRun> {
    return this.queued(workspaceId, async () => {
      const dir = this.dir(workspaceId)
      const work = this.workDir(workspaceId)
      await fs.rm(work, { recursive: true, force: true })
      await fs.mkdir(work, { recursive: true, mode: 0o700 })
      const sources = join(this.current(workspaceId), 'sources')
      for (const name of await fs.readdir(sources).catch(() => [] as string[])) {
        if (name.endsWith('.json')) await fs.copyFile(join(sources, name), join(work, name))
      }
      let project = folder
      let target = await this.head(folder)
      const source = join(dir, 'source')
      // An earlier run's checkout, whatever branch it was.
      await this.options.git(folder, ['worktree', 'remove', '--force', source]).catch(() => null)
      await fs.rm(source, { recursive: true, force: true })
      await this.options.git(folder, ['worktree', 'prune']).catch(() => null)
      if (branch !== null) {
        if (!isBranchName(branch)) throw new Error(`"${branch}" is not a branch name`)
        const commit = await this.resolveBranch(folder, branch)
        if (!commit) throw new Error(`branch "${branch}" was not found in this repository`)
        const added = await this.options.git(folder, [
          'worktree',
          'add',
          '--detach',
          source,
          commit
        ])
        if (added.code !== 0) {
          throw new Error(`couldn't check out "${branch}": ${added.stderr.trim().slice(0, 300)}`)
        }
        project = source
        target = { commit, branch }
      }
      await writeJson(join(dir, RUN_FILE), target)
      const meta = readMeta(await readJson(join(this.current(workspaceId), 'meta.json')))
      const since = meta
        ? await this.since(folder, meta.commit, target.commit, branch === null)
        : null
      return {
        work,
        project,
        target,
        base: meta,
        behind: since?.behind ?? null,
        changedFiles: since?.changedFiles ?? null
      }
    })
  }

  /** The commit `branch` is at: the local branch, else `origin`'s, else any remote's. */
  private async resolveBranch(folder: string, branch: string): Promise<string | null> {
    const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`, `refs/remotes/${branch}`]
    for (const ref of refs) {
      const found = await this.options
        .git(folder, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
        .catch(() => null)
      if (found && found.code === 0 && found.stdout.trim()) return found.stdout.trim()
    }
    return null
  }

  /**
   * Commits and files between `from` and `to`; with `workingTree`, uncommitted changes to
   * tracked files count too. Null when git can't say.
   */
  private async since(
    folder: string,
    from: string | null,
    to: string | null,
    workingTree: boolean
  ): Promise<{ behind: number; changedFiles: number } | null> {
    if (!from || !to) return null
    const count = await this.options
      .git(folder, ['rev-list', '--count', `${from}..${to}`])
      .catch(() => null)
    const diff = await this.options
      .git(folder, ['diff', '--name-only', from, ...(workingTree ? [] : [to])])
      .catch(() => null)
    if (!count || count.code !== 0 || !diff || diff.code !== 0) return null
    return {
      behind: Number(count.stdout.trim()) || 0,
      changedFiles: diff.stdout.split('\n').filter((l) => l.trim()).length
    }
  }

  /**
   * Makes the work folder's diagram the workspace's: every source checked and laid out by
   * Archify, merged, the map read, Archify's page rendered (its failure is not the diagram's),
   * and the whole swapped in, the diagram before kept in `history`. The error is for the agent.
   */
  publish(workspaceId: string, folder: string): Promise<PublishResult> {
    return this.queued(workspaceId, () => this.publishNow(workspaceId, folder))
  }

  private async publishNow(workspaceId: string, folder: string): Promise<PublishResult> {
    const work = this.workDir(workspaceId)
    const names = (await fs.readdir(work).catch(() => [] as string[])).sort()
    if (!names.includes(MAIN_SOURCE_FILE)) {
      return { ok: false, error: `board: ${join(work, MAIN_SOURCE_FILE)} is missing` }
    }
    const children = names.filter((n) => n.endsWith(CHILD_SUFFIX))
    if (children.length + 1 > MAX_DIAGRAMS) {
      return { ok: false, error: `board: at most ${MAX_DIAGRAMS - 1} layer diagrams` }
    }
    const files = [
      { id: MAIN_DIAGRAM, name: MAIN_SOURCE_FILE },
      ...children.map((name) => ({ id: name.slice(0, -CHILD_SUFFIX.length), name }))
    ]
    const diagrams: Diagram[] = []
    const seen = new Map<string, string>()
    for (const file of files) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/.test(file.id)) {
        return {
          ok: false,
          error: `board: ${file.name}: name a layer with letters, digits, - and _`
        }
      }
      const path = join(work, file.name)
      const stat = await fs.stat(path).catch(() => null)
      if (!stat?.isFile() || stat.size > MAX_SOURCE_BYTES) {
        return { ok: false, error: `board: ${file.name} is not a file under 512 KB` }
      }
      const source = await readJson(path)
      if (source === undefined) return { ok: false, error: `board: ${file.name} is not valid JSON` }
      const laid = await this.options.archify(
        ['validate', 'architecture', path, '--layout-json', '--quality', 'standard'],
        work
      )
      let layout: unknown
      try {
        layout = JSON.parse(laid.stdout)
      } catch {
        layout = undefined
      }
      if (laid.code !== 0 || (layout as { ok?: unknown } | undefined)?.ok !== true) {
        // The layout output names no diagnostics: ask again for them.
        const why = await this.options.archify(
          ['validate', 'architecture', path, '--json', '--quality', 'standard'],
          work
        )
        return {
          ok: false,
          error: `board: ${file.name} did not pass Archify:\n${archifyError(why)}`
        }
      }
      const merged = mergeArchitecture(file.id, source, layout)
      if (!merged.ok) return { ok: false, error: `board: ${merged.error}` }
      for (const component of merged.value.components) {
        const other = seen.get(component.id)
        if (other !== undefined) {
          return {
            ok: false,
            error: `board: component id "${component.id}" is in ${other} and ${file.name}: ids are unique across every file`
          }
        }
        seen.set(component.id, file.name)
      }
      diagrams.push(merged.value)
    }
    const rawMap = await readJson(join(work, MAP_FILE))
    if (rawMap === undefined) {
      return { ok: false, error: `board: ${join(work, MAP_FILE)} is missing or not valid JSON` }
    }
    const map = parseArchitectureMap(rawMap, new Set(seen.keys()))
    const checked = readDiagrams(diagrams)
    // What the run was prepared to draw, so a checkout that moved meanwhile doesn't count.
    const prepared = await readJson(join(this.dir(workspaceId), RUN_FILE))
    const target = readMeta({ updatedAt: 0, ...(prepared as object | undefined) })
    const drawn =
      target && target.commit
        ? { commit: target.commit, branch: target.branch }
        : await this.head(folder)
    const meta: ArchitectureMeta = { updatedAt: this.now(), ...drawn }

    const dir = this.dir(workspaceId)
    const next = join(dir, 'next')
    await fs.rm(next, { recursive: true, force: true })
    await fs.mkdir(join(next, 'sources'), { recursive: true, mode: 0o700 })
    await writeJson(join(next, 'diagrams.json'), checked)
    await writeJson(join(next, MAP_FILE), map)
    await writeJson(join(next, 'meta.json'), meta)
    for (const name of [...files.map((f) => f.name), MAP_FILE]) {
      await fs.copyFile(join(work, name), join(next, 'sources', name))
    }
    await this.renderHtml(work, files, join(next, 'html'))
    const current = this.current(workspaceId)
    if (await exists(current)) {
      const history = join(dir, 'history')
      await fs.mkdir(history, { recursive: true, mode: 0o700 })
      await fs.rename(current, join(history, String(meta.updatedAt)))
      const kept = (await fs.readdir(history)).sort((a, b) => Number(b) - Number(a))
      for (const old of kept.slice(HISTORY_KEPT)) {
        await fs.rm(join(history, old), { recursive: true, force: true })
      }
    }
    await fs.rename(next, current)
    const unmapped = [...seen.keys()].filter((id) => (map.components[id]?.paths.length ?? 0) === 0)
    const components = checked.reduce((n, d) => n + d.components.length, 0)
    return {
      ok: true,
      output:
        `Published: ${checked.length} ${checked.length === 1 ? 'diagram' : 'diagrams'}, ${components} components.\n` +
        (unmapped.length > 0
          ? `No paths in map.json for: ${unmapped.join(', ')} (fine for external services; add paths for anything in this repository and publish again).\n`
          : '')
    }
  }

  /** Archify's own pages, the overview as `index.html` and each layer as `<id>.html`. */
  private async renderHtml(
    work: string,
    files: { id: string; name: string }[],
    out: string
  ): Promise<void> {
    try {
      await fs.mkdir(out, { recursive: true, mode: 0o700 })
      for (const file of files) {
        const html = join(out, file.id === MAIN_DIAGRAM ? 'index.html' : `${file.id}.html`)
        const made = await this.options.archify(
          [
            'deliver',
            'architecture',
            join(work, file.name),
            html,
            '--json',
            '--no-update-notice',
            '--quality',
            'standard'
          ],
          work
        )
        if (made.code !== 0 && file.id === MAIN_DIAGRAM) {
          await fs.rm(out, { recursive: true, force: true })
          return
        }
      }
      // Archify's receipts beside each page are its own bookkeeping.
      for (const name of await fs.readdir(out)) {
        if (!name.endsWith('.html')) await fs.rm(join(out, name), { recursive: true, force: true })
      }
    } catch {
      await fs.rm(out, { recursive: true, force: true }).catch(() => {})
    }
  }

  private async head(folder: string): Promise<{ commit: string | null; branch: string | null }> {
    const commit = await this.options.git(folder, ['rev-parse', 'HEAD']).catch(() => null)
    if (!commit || commit.code !== 0) return { commit: null, branch: null }
    const branch = await this.options
      .git(folder, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
      .catch(() => null)
    return {
      commit: commit.stdout.trim() || null,
      branch: branch && branch.code === 0 ? branch.stdout.trim() || null : null
    }
  }

  /**
   * How far the code moved since the diagram: against `branch` when the workflow draws one,
   * else against what is checked out, uncommitted changes included.
   */
  async status(
    workspaceId: string,
    folder: string,
    branch: string | null = null
  ): Promise<ArchitectureStatus> {
    const meta = readMeta(await readJson(join(this.current(workspaceId), 'meta.json')))
    if (!meta) return { exists: false, updatedAt: null, behind: null, changedFiles: null }
    const none = { exists: true, updatedAt: meta.updatedAt, behind: null, changedFiles: null }
    const to =
      branch !== null && isBranchName(branch)
        ? await this.resolveBranch(folder, branch)
        : (await this.head(folder)).commit
    const since = await this.since(folder, meta.commit, to, branch === null)
    return since ? { ...none, ...since } : none
  }

  /** Saves the work folder's `changelog.json` as the changelog `key`. */
  async saveChangelog(workspaceId: string, key: string): Promise<PublishResult> {
    if (!KEY.test(key)) return { ok: false, error: 'board: not a changelog key' }
    const path = join(this.workDir(workspaceId), 'changelog.json')
    const raw = await readJson(path)
    if (raw === undefined)
      return { ok: false, error: `board: ${path} is missing or not valid JSON` }
    const parsed = parseNarrative(raw, this.now())
    if (!parsed.ok) return { ok: false, error: `board: ${parsed.error}` }
    const dir = join(this.dir(workspaceId), 'changelogs')
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    await writeJson(join(dir, `${key}.json`), parsed.value)
    return { ok: true, output: 'Changelog saved.\n' }
  }

  async readChangelog(workspaceId: string, key: string): Promise<ChangelogNarrative | null> {
    if (!KEY.test(key)) return null
    return readNarrative(await readJson(join(this.dir(workspaceId), 'changelogs', `${key}.json`)))
  }

  /** Removes everything kept for the workspace. */
  async remove(workspaceId: string): Promise<void> {
    await this.queued(workspaceId, () =>
      fs.rm(this.dir(workspaceId), { recursive: true, force: true })
    )
  }

  /** Removes the folders of workspaces not in `workspaceIds`. */
  async prune(workspaceIds: readonly string[]): Promise<void> {
    const kept = new Set(workspaceIds.map(folderKey))
    for (const name of await fs.readdir(this.root).catch(() => [] as string[])) {
      if (!kept.has(name)) await fs.rm(join(this.root, name), { recursive: true, force: true })
    }
  }
}
