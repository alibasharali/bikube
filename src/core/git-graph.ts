/**
 * The Git view's commit graph: what main reads of a repository (commits, refs, worktrees with
 * their uncommitted work, stashes) and how the graph is laid out in lanes, one row per commit, so
 * the renderer draws it. Node-free: main reads, the renderer lays out and draws.
 */

/** One commit as `git log` gives it. */
export interface GraphCommit {
  sha: string
  parents: string[]
  author: string
  email: string
  /** Author time, ms. */
  at: number
  subject: string
}

export type RefKind = 'local' | 'remote' | 'tag'

export interface GraphRef {
  kind: RefKind
  /** `develop`, `origin/develop`, `v1.2.0`. */
  name: string
  sha: string
}

export interface GraphWorktree {
  path: string
  /** The branch checked out there; null on a detached HEAD. */
  branch: string | null
  head: string
  /** The repository's own folder, not a linked worktree. */
  main: boolean
  /** The worktree the view was opened for. */
  current: boolean
  /** Uncommitted work there: files modified (or deleted, renamed) and files new. */
  modified: number
  added: number
}

export interface GraphStash {
  /** `stash@{0}`. */
  ref: string
  sha: string
  message: string
}

/** Everything the view shows of a repository. */
export interface GitGraph {
  /** Newest first, parents after their children. */
  commits: GraphCommit[]
  refs: GraphRef[]
  worktrees: GraphWorktree[]
  stashes: GraphStash[]
  /** The branch checked out in the view's folder; null on a detached HEAD. */
  branch: string | null
  head: string | null
  /** Whether older commits were left out (`limit` reached). */
  more: boolean
}

/** A commit's details, for the panel beside the graph. */
export interface CommitDetail {
  sha: string
  parents: string[]
  author: string
  email: string
  at: number
  subject: string
  body: string
  files: CommitFile[]
}

export interface CommitFile {
  path: string
  from?: string
  /** `A` added, `M` modified, `D` deleted, `R` renamed. */
  letter: 'A' | 'M' | 'D' | 'R'
  added: number
  removed: number
}

export const GRAPH_LIMIT = 400
export const GRAPH_LIMIT_MAX = 4000

const FIELD = '\x1f'
const RECORD = '\x1e'

/** The `--format` whose output `parseLog` reads. */
export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%s'].join('%x1f') + '%x1e'

/** `git log --format=<LOG_FORMAT>` as commits; a record cut off or malformed is dropped. */
export function parseLog(stdout: string): GraphCommit[] {
  const commits: GraphCommit[] = []
  for (const record of stdout.split(RECORD)) {
    const fields = record.replace(/^\n+/, '').split(FIELD)
    if (fields.length < 6 || !/^[0-9a-f]{7,64}$/.test(fields[0]!)) continue
    commits.push({
      sha: fields[0]!,
      parents: fields[1]!.split(' ').filter(Boolean),
      author: fields[2]!,
      email: fields[3]!,
      at: (Number(fields[4]) || 0) * 1000,
      subject: fields[5]!
    })
  }
  return commits
}

/** `git for-each-ref --format='%(objectname) %(*objectname) %(refname)'` as branches and tags. */
export function parseRefs(stdout: string): GraphRef[] {
  const refs: GraphRef[] = []
  for (const line of stdout.split('\n')) {
    const [sha, peeled, name] = line.split('\t')
    if (!sha || !name) continue
    // An annotated tag points at a tag object: the commit it names is the peeled one.
    const at = peeled || sha
    if (name.startsWith('refs/heads/')) {
      refs.push({ kind: 'local', name: name.slice(11), sha: at })
    } else if (name.startsWith('refs/remotes/')) {
      const short = name.slice(13)
      if (!short.endsWith('/HEAD')) refs.push({ kind: 'remote', name: short, sha: at })
    } else if (name.startsWith('refs/tags/')) {
      refs.push({ kind: 'tag', name: name.slice(10), sha: at })
    }
  }
  return refs
}

/** `git worktree list --porcelain` as each worktree's path, head and branch. */
export function parseWorktrees(
  stdout: string
): Pick<GraphWorktree, 'path' | 'branch' | 'head' | 'main'>[] {
  const worktrees: Pick<GraphWorktree, 'path' | 'branch' | 'head' | 'main'>[] = []
  for (const block of stdout.split('\n\n')) {
    let path = ''
    let head = ''
    let branch: string | null = null
    let bare = false
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) path = line.slice(9)
      else if (line.startsWith('HEAD ')) head = line.slice(5)
      else if (line.startsWith('branch refs/heads/')) branch = line.slice(18)
      else if (line === 'bare') bare = true
    }
    if (path && head && !bare) worktrees.push({ path, head, branch, main: worktrees.length === 0 })
  }
  return worktrees
}

/** One row of the graph: a commit, or a worktree's uncommitted work above its head. */
export type GraphRowItem =
  { kind: 'commit'; commit: GraphCommit } | { kind: 'wip'; worktree: GraphWorktree }

/** A line of one row, in lane columns: from the row's top or middle to its middle or bottom. */
export interface GraphLine {
  from: number
  to: number
  /** `in` runs from the row's top to its middle, `out` from its middle to its bottom. */
  half: 'in' | 'out'
  color: number
  /** A worktree's uncommitted work hangs from its head by a dotted line. */
  dotted?: true
}

export interface GraphRow {
  item: GraphRowItem
  /** The lane its node sits in. */
  col: number
  /** The lane's colour, an index into the view's palette. */
  color: number
  lines: GraphLine[]
}

export interface GraphLayout {
  rows: GraphRow[]
  /** How many lanes the widest row uses. */
  lanes: number
}

interface Lane {
  /** The sha this lane waits for. */
  sha: string
  color: number
  dotted?: true
}

const wipId = (worktree: GraphWorktree): string => `wip:${worktree.path}`

/**
 * The rows in order: every commit, with each worktree's uncommitted work (when it has any) as a
 * row of its own right above that worktree's head, the view's own worktree's first of all.
 */
export function graphItems(graph: GitGraph): GraphRowItem[] {
  const shas = new Set(graph.commits.map((c) => c.sha))
  const dirty = graph.worktrees.filter((w) => w.modified + w.added > 0 && shas.has(w.head))
  const own = dirty.find((w) => w.current)
  const byHead = new Map<string, GraphWorktree[]>()
  for (const worktree of dirty) {
    if (worktree === own) continue
    byHead.set(worktree.head, [...(byHead.get(worktree.head) ?? []), worktree])
  }
  const items: GraphRowItem[] = own ? [{ kind: 'wip', worktree: own }] : []
  for (const commit of graph.commits) {
    for (const worktree of byHead.get(commit.sha) ?? []) items.push({ kind: 'wip', worktree })
    items.push({ kind: 'commit', commit })
  }
  return items
}

/**
 * Lays the rows out in lanes. Each lane waits for one commit; a commit takes the first lane
 * waiting for it (the others waiting for it join it there) or a new lane when it is a tip, then
 * hands its lane to its first parent and opens or joins a lane for each other parent. A lane
 * keeps its colour down its first-parent line, so a branch reads as one colour.
 */
export function layoutGraph(items: readonly GraphRowItem[]): GraphLayout {
  const lanes: (Lane | null)[] = []
  let nextColor = 0
  let widest = 0
  const rows: GraphRow[] = []
  const free = (): number => {
    const at = lanes.indexOf(null)
    return at < 0 ? lanes.length : at
  }
  for (const item of items) {
    const id = item.kind === 'commit' ? item.commit.sha : wipId(item.worktree)
    const parents = item.kind === 'commit' ? item.commit.parents : [item.worktree.head]
    const waiting = lanes.flatMap((lane, index) => (lane?.sha === id ? [index] : []))
    const lines: GraphLine[] = []
    let col: number
    let color: number
    if (waiting.length > 0) {
      col = waiting[0]!
      color = (lanes[col] as Lane).color
    } else {
      col = free()
      color = nextColor++
    }
    // Into the row: every lane runs to the middle, the ones waiting for this commit to its node.
    lanes.forEach((lane, index) => {
      if (!lane) return
      lines.push({
        from: index,
        to: lane.sha === id ? col : index,
        half: 'in',
        color: lane.color,
        ...(lane.dotted && { dotted: true })
      })
    })
    for (const index of waiting) lanes[index] = null
    /** The lanes this row opens or hands on: they run out from its node. */
    const fromNode = new Set<number>()
    // Out of it: the first parent keeps the lane and its colour, each other parent joins the
    // lane already waiting for it or opens one.
    parents.forEach((parent, order) => {
      const existing = lanes.findIndex((lane) => lane?.sha === parent)
      if (order === 0 && existing < 0) {
        lanes[col] = { sha: parent, color, ...(item.kind === 'wip' && { dotted: true }) }
        fromNode.add(col)
        return
      }
      if (existing >= 0) {
        lines.push({
          from: col,
          to: existing,
          half: 'out',
          color: order === 0 ? color : (lanes[existing] as Lane).color,
          ...(item.kind === 'wip' && { dotted: true })
        })
        return
      }
      const at = free()
      lanes[at] = { sha: parent, color: nextColor++ }
      fromNode.add(at)
    })
    // Every lane still open runs on from the middle: straight down, or from this node when the
    // row opened it.
    lanes.forEach((lane, index) => {
      if (!lane) return
      lines.push({
        from: fromNode.has(index) ? col : index,
        to: index,
        half: 'out',
        color: lane.color,
        ...(lane.dotted && { dotted: true })
      })
    })
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop()
    widest = Math.max(
      widest,
      col + 1,
      lanes.length,
      ...lines.map((l) => Math.max(l.from, l.to) + 1)
    )
    rows.push({ item, col, color, lines })
  }
  return { rows, lanes: widest }
}

/** A branch as the graph's chip shows it: where it is, and whether a worktree has it. */
export interface RefChip {
  /** The branch's name without its remote, or the tag's. */
  name: string
  kind: 'branch' | 'tag'
  /** A local branch of this name is here. */
  local: boolean
  /** The remotes whose branch of this name is here (`origin`). */
  remotes: string[]
  /** A worktree has it checked out. */
  worktree: boolean
  /** It is the branch checked out in the view's folder. */
  current: boolean
}

/**
 * The chips of each commit: a local branch and the remote branches of the same name at the same
 * commit as one chip, the checked-out branch first, then local ones, remote-only ones and tags.
 */
export function refChips(graph: GitGraph): Map<string, RefChip[]> {
  const bySha = new Map<string, Map<string, RefChip>>()
  const chip = (sha: string, key: string, name: string, kind: RefChip['kind']): RefChip => {
    let chips = bySha.get(sha)
    if (!chips) bySha.set(sha, (chips = new Map()))
    let found = chips.get(key)
    if (!found) {
      found = { name, kind, local: false, remotes: [], worktree: false, current: false }
      chips.set(key, found)
    }
    return found
  }
  const checkedOut = new Set(graph.worktrees.map((w) => w.branch).filter(Boolean))
  for (const ref of graph.refs) {
    if (ref.kind === 'tag') {
      chip(ref.sha, `tag:${ref.name}`, ref.name, 'tag')
    } else if (ref.kind === 'local') {
      const found = chip(ref.sha, `branch:${ref.name}`, ref.name, 'branch')
      found.local = true
      found.worktree = checkedOut.has(ref.name)
      found.current = graph.branch === ref.name
    } else {
      const slash = ref.name.indexOf('/')
      const found = chip(
        ref.sha,
        `branch:${ref.name.slice(slash + 1)}`,
        ref.name.slice(slash + 1),
        'branch'
      )
      found.remotes.push(ref.name.slice(0, slash))
    }
  }
  const rank = (c: RefChip): number => (c.current ? 0 : c.kind === 'tag' ? 3 : c.local ? 1 : 2)
  const chips = new Map<string, RefChip[]>()
  for (const [sha, found] of bySha) {
    chips.set(
      sha,
      [...found.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    )
  }
  return chips
}

/** A name's initials for its node: `Ali Bashar Ali` is `AA`, `dependabot[bot]` is `D`. */
export function initials(name: string): string {
  const words = name
    .replace(/\[.*?\]/g, '')
    .split(/[\s._-]+/)
    .filter(Boolean)
  if (words.length === 0) return '?'
  const first = words[0]![0] ?? ''
  const last = words.length > 1 ? (words[words.length - 1]![0] ?? '') : ''
  return (first + last).toUpperCase()
}
