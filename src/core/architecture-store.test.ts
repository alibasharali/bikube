import { execFile } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { branchChangelogKey } from './architecture'
import { ArchitectureStore, type CommandOutput } from './architecture-store'

/** The bundled Archify CLI, run with this Node: what main runs with Bikube's own executable. */
const CLI = join(
  __dirname,
  '..',
  '..',
  'resources',
  'archify',
  'skills',
  'archify',
  'bin',
  'archify.mjs'
)
const archify = (args: string[], cwd: string): Promise<CommandOutput> =>
  new Promise((done) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      {
        cwd,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ARCHIFY_UPDATE_CHECK_DISABLED: '1' }
      },
      (error, stdout, stderr) =>
        done({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout,
          stderr
        })
    )
  })

const overview = {
  schema_version: 1,
  diagram_type: 'architecture',
  meta: { title: 'Shop', output: 'shop.html', quality_profile: 'standard' },
  layout: { mode: 'auto' },
  components: [
    { id: 'web', type: 'frontend', label: 'Web', sublabel: 'React' },
    {
      id: 'api',
      type: 'backend',
      label: 'API',
      drilldowns: [{ href: 'api.html', label: 'Inside' }]
    },
    { id: 'db', type: 'database', label: 'Postgres' }
  ],
  boundaries: [{ kind: 'region', label: 'Cloud', wraps: ['api', 'db'] }],
  connections: [
    { from: 'web', to: 'api', label: 'HTTPS' },
    { from: 'api', to: 'db', label: 'SQL' }
  ]
}
const layer = {
  schema_version: 1,
  diagram_type: 'architecture',
  meta: { title: 'Inside the API', output: 'api.html', quality_profile: 'standard' },
  layout: { mode: 'auto' },
  components: [
    { id: 'routes', type: 'backend', label: 'Routes' },
    { id: 'auth', type: 'security', label: 'Auth' }
  ],
  connections: [{ from: 'routes', to: 'auth', label: 'verify' }]
}
const map = {
  summary: 'A shop.',
  stack: ['React', 'Postgres'],
  components: {
    web: { paths: ['src/web/'], tech: ['React'] },
    api: { paths: ['src/api/'], tech: ['Node'], runsOn: 'Fly' },
    routes: { paths: ['src/api/routes/'], tech: [] },
    auth: { paths: ['src/api/auth/'], tech: [] }
  }
}

describe('ArchitectureStore', () => {
  let root: string
  let store: ArchitectureStore
  let now = 1000
  let commit = 'a'.repeat(40)
  const git = async (_cwd: string, args: string[]): Promise<CommandOutput> => {
    // The only branch there is: `main`.
    if (args[0] === 'rev-parse' && args.some((a) => a.startsWith('refs/') && !a.includes('main'))) {
      return { code: 1, stdout: '', stderr: '' }
    }
    if (args[0] === 'rev-parse') return { code: 0, stdout: `${commit}\n`, stderr: '' }
    if (args[0] === 'symbolic-ref') return { code: 0, stdout: 'main\n', stderr: '' }
    if (args[0] === 'rev-list') return { code: 0, stdout: '2\n', stderr: '' }
    if (args[0] === 'diff') return { code: 0, stdout: 'a.ts\nb.ts\n\n', stderr: '' }
    if (args[0] === 'worktree') return { code: 0, stdout: '', stderr: '' }
    return { code: 1, stdout: '', stderr: '' }
  }
  const write = (work: string, name: string, value: unknown): void =>
    writeFileSync(join(work, name), JSON.stringify(value))

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bikube-arch-'))
    now = 1000
    store = new ArchitectureStore({ root, archify, git, now: () => now })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('has nothing for a workspace until a run publishes', async () => {
    expect(await store.read('w1')).toBeNull()
    expect(await store.status('w1', root)).toEqual({
      exists: false,
      updatedAt: null,
      behind: null,
      changedFiles: null,
      defaultBranch: 'main',
      currentBranch: 'main'
    })
    const { work } = await store.prepareRun('w1', root, null)
    expect(work).toBe(join(root, 'w1', 'work'))
    expect(await store.publish('w1', root)).toMatchObject({ ok: false })
  })

  it("publishes the work folder's diagrams with Archify's layout, the map and Archify's page", async () => {
    const { work } = await store.prepareRun('w1', root, null)
    write(work, 'architecture.json', overview)
    write(work, 'api.architecture.json', layer)
    write(work, 'map.json', map)
    const published = await store.publish('w1', root)
    expect(published).toEqual({
      ok: true,
      output:
        'Published: 2 diagrams, 5 components.\nNo paths in map.json for: db (fine for external services; add paths for anything in this repository and publish again).\n'
    })
    const snapshot = await store.read('w1')
    expect(snapshot?.meta).toEqual({ updatedAt: 1000, commit, branch: 'main' })
    expect(snapshot?.diagrams.map((d) => [d.id, d.title, d.parent])).toEqual([
      ['main', 'Shop', undefined],
      ['api', 'Inside the API', 'main']
    ])
    const [main] = snapshot!.diagrams
    expect(main.width).toBeGreaterThan(0)
    expect(main.components.map((c) => c.id)).toEqual(['web', 'api', 'db'])
    expect(main.components.every((c) => c.width > 0 && c.height > 0)).toBe(true)
    expect(main.components[1].drilldowns).toEqual(['api'])
    expect(main.connections.every((c) => c.points.length >= 2)).toBe(true)
    expect(main.boundaries[0]).toMatchObject({ label: 'Cloud', wraps: ['api', 'db'] })
    expect(snapshot?.map.components.api).toEqual({
      paths: ['src/api/'],
      tech: ['Node'],
      runsOn: 'Fly'
    })
    expect(snapshot?.hasHtml).toBe(true)
    expect(readFileSync((await store.htmlPath('w1'))!, 'utf8')).toContain('<svg')
    expect(await store.status('w1', root)).toMatchObject({
      exists: true,
      updatedAt: 1000,
      behind: 2,
      changedFiles: 2
    })
  }, 60_000)

  it('keeps the last good diagram when a later publish fails, and seeds the next run with it', async () => {
    let { work } = await store.prepareRun('w1', root, null)
    write(work, 'architecture.json', overview)
    write(work, 'map.json', map)
    // The layer is gone: its drilldown is dropped, the overview alone publishes.
    expect((await store.publish('w1', root)).ok).toBe(true)
    expect((await store.read('w1'))?.diagrams[0].components[1].drilldowns).toEqual([])

    // The commit a run is prepared at is the one its diagram is recorded for.
    commit = 'b'.repeat(40)
    ;({ work } = await store.prepareRun('w1', root, null))
    expect(readdirSync(work).sort()).toEqual(['architecture.json', 'map.json'])
    write(work, 'architecture.json', { ...overview, connections: [{ from: 'web', to: 'nowhere' }] })
    now = 2000
    const failed = await store.publish('w1', root)
    expect(failed.ok).toBe(false)
    expect(!failed.ok && failed.error).toContain('architecture.json did not pass Archify')
    expect((await store.read('w1'))?.meta.updatedAt).toBe(1000)

    write(work, 'architecture.json', overview)
    expect((await store.publish('w1', root)).ok).toBe(true)
    expect((await store.read('w1'))?.meta).toMatchObject({ updatedAt: 2000, commit })
    expect(readdirSync(join(root, 'w1', 'history'))).toEqual(['2000'])
  }, 60_000)

  it('refuses a component id used in two files, and a missing map', async () => {
    const { work } = await store.prepareRun('w1', root, null)
    write(work, 'architecture.json', overview)
    write(work, 'api.architecture.json', {
      ...layer,
      components: [...layer.components, overview.components[0]]
    })
    write(work, 'map.json', map)
    const twice = await store.publish('w1', root)
    expect(!twice.ok && twice.error).toContain(
      'component id "web" is in architecture.json and api.architecture.json'
    )
    rmSync(join(work, 'api.architecture.json'))
    rmSync(join(work, 'map.json'))
    const noMap = await store.publish('w1', root)
    expect(!noMap.ok && noMap.error).toContain('map.json is missing')
  }, 60_000)

  it('saves and reads a changelog by key, and removes and prunes workspaces', async () => {
    const { work } = await store.prepareRun('w1', root, null)
    expect(await store.saveChangelog('w1', '../x')).toMatchObject({ ok: false })
    expect(await store.saveChangelog('w1', 's-p1')).toMatchObject({ ok: false })
    write(work, 'changelog.json', { title: 'Adds login', summary: 'Sign in.', components: [] })
    now = 77
    expect(await store.saveChangelog('w1', 's-p1')).toEqual({
      ok: true,
      output: 'Changelog saved.\n'
    })
    expect(await store.readChangelog('w1', 's-p1')).toMatchObject({
      title: 'Adds login',
      writtenAt: 77
    })
    expect(await store.readChangelog('w1', 's-p2')).toBeNull()

    mkdirSync(join(root, 'gone'))
    await store.prune(['w1'])
    expect(readdirSync(root)).toEqual(['w1'])
    await store.remove('w1')
    expect(existsSync(join(root, 'w1'))).toBe(false)
  })
})

describe('ArchitectureStore on a chosen branch', () => {
  let root: string
  let repo: string
  const run = (args: string[], cwd: string): Promise<CommandOutput> =>
    new Promise((done) => {
      execFile(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
        { cwd },
        (error, stdout, stderr) =>
          done({
            code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout,
            stderr
          })
      )
    })
  const git = (cwd: string, args: string[]): Promise<CommandOutput> => run(args, cwd)

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'bikube-arch-branch-'))
    repo = join(root, 'repo')
    mkdirSync(repo)
    await run(['init', '-q', '-b', 'main'], repo)
    writeFileSync(join(repo, 'a.txt'), 'main\n')
    await run(['add', '.'], repo)
    await run(['commit', '-q', '-m', 'one'], repo)
    await run(['switch', '-q', '-c', 'develop'], repo)
    writeFileSync(join(repo, 'dev.txt'), 'develop\n')
    await run(['add', '.'], repo)
    await run(['commit', '-q', '-m', 'two'], repo)
    await run(['switch', '-q', 'main'], repo)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it("draws the branch from a checkout of its own and records that branch's commit", async () => {
    const store = new ArchitectureStore({ root: join(root, 'data'), archify, git, now: () => 5 })
    const develop = (await run(['rev-parse', 'develop'], repo)).stdout.trim()
    const prepared = await store.prepareRun('w1', repo, 'develop')
    expect(prepared.project).toBe(join(root, 'data', 'w1', 'source'))
    expect(prepared.target).toEqual({ commit: develop, branch: 'develop' })
    expect(prepared.base).toBeNull()
    // The user's checkout is untouched; the run's own has the branch's files.
    expect(existsSync(join(repo, 'dev.txt'))).toBe(false)
    expect(readFileSync(join(prepared.project, 'dev.txt'), 'utf8')).toBe('develop\n')
    expect((await run(['symbolic-ref', '--short', 'HEAD'], repo)).stdout.trim()).toBe('main')

    writeFileSync(join(prepared.work, 'architecture.json'), JSON.stringify(overview))
    writeFileSync(join(prepared.work, 'map.json'), JSON.stringify(map))
    expect((await store.publish('w1', repo)).ok).toBe(true)
    expect((await store.read('w1'))?.meta).toEqual({
      updatedAt: 5,
      commit: develop,
      branch: 'develop'
    })

    // Up to date against the branch, though main (checked out) is another commit.
    expect(await store.status('w1', repo, 'develop')).toMatchObject({ behind: 0, changedFiles: 0 })
    const again = await store.prepareRun('w1', repo, 'develop')
    expect(again).toMatchObject({ behind: 0, changedFiles: 0, base: { commit: develop } })
    expect(readdirSync(again.work).sort()).toEqual(['architecture.json', 'map.json'])

    // The branch moves on: one commit and one file behind.
    await run(['switch', '-q', 'develop'], repo)
    writeFileSync(join(repo, 'more.txt'), 'x\n')
    await run(['add', '.'], repo)
    await run(['commit', '-q', '-m', 'three'], repo)
    await run(['switch', '-q', 'main'], repo)
    expect(await store.status('w1', repo, 'develop')).toMatchObject({ behind: 1, changedFiles: 1 })
    const next = await store.prepareRun('w1', repo, 'develop')
    expect(next).toMatchObject({ behind: 1, changedFiles: 1 })
    expect(existsSync(join(next.project, 'more.txt'))).toBe(true)
  }, 60_000)

  it('says why when a named branch is not there, and finds the default branch itself', async () => {
    const store = new ArchitectureStore({ root: join(root, 'data'), archify, git })
    await expect(store.prepareRun('w1', repo, 'nope')).rejects.toThrow(
      'branch "nope" was not found in this repository'
    )
    await expect(store.prepareRun('w1', repo, '--upload-pack=x')).rejects.toThrow(
      'is not a branch name'
    )
    // No branch named: never the checkout (main here), but the repository's development branch.
    expect((await store.defaultBranch(repo))?.name).toBe('develop')
    const prepared = await store.prepareRun('w1', repo, null)
    expect(prepared.project).toBe(join(root, 'data', 'w1', 'source'))
    expect(prepared.target.branch).toBe('develop')
    expect(await store.status('w1', repo)).toMatchObject({
      defaultBranch: 'develop',
      currentBranch: 'main'
    })
    // A development branch wins over origin's own default (git flow: HEAD is the release branch),
    // and the picked one over both.
    await run(['update-ref', 'refs/remotes/origin/main', 'main'], repo)
    await run(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repo)
    expect((await store.defaultBranch(repo))?.name).toBe('develop')
    expect((await store.defaultBranch(repo, 'main'))?.name).toBe('main')
  })

  it('reads what the checked-out branch changed against the default branch', async () => {
    const store = new ArchitectureStore({ root: join(root, 'data'), archify, git })
    // On the default branch itself there is nothing to compare.
    await run(['switch', '-q', 'develop'], repo)
    expect(await store.branchChanges(repo)).toBeNull()

    await run(['switch', '-q', '-c', 'feature/login'], repo)
    writeFileSync(join(repo, 'dev.txt'), 'develop\nmore\nlines\n')
    writeFileSync(join(repo, 'login.ts'), 'export const a = 1\n')
    await run(['mv', 'a.txt', 'b.txt'], repo)
    await run(['add', '.'], repo)
    await run(['commit', '-q', '-m', 'login'], repo)
    // Uncommitted and untracked work counts too.
    writeFileSync(join(repo, 'login.ts'), 'export const a = 1\nexport const b = 2\n')
    writeFileSync(join(repo, 'notes.md'), 'todo\n')

    const changes = await store.branchChanges(repo)
    expect(changes).toMatchObject({ branch: 'feature/login', base: 'develop', commits: 1 })
    expect(changes?.files).toEqual([
      { path: 'b.txt', from: 'a.txt', badge: 'Renamed', added: 0, removed: 0 },
      { path: 'dev.txt', badge: 'Edited', added: 2, removed: 0 },
      { path: 'login.ts', badge: 'New', added: 2, removed: 0 },
      { path: 'notes.md', badge: 'New', added: 0, removed: 0 }
    ])
    expect(await store.branchFileLines(repo, 'dev.txt')).toEqual([2, 3])
    expect(await store.branchFileLines(repo, 'login.ts')).toEqual([1, 2])
    expect(await store.branchFileLines(repo, '--output=x')).toEqual([])
    expect(branchChangelogKey('feature/login', changes!.head)).toBe(
      `b-feature-login-${changes!.head.slice(0, 10)}`
    )
  })
})
