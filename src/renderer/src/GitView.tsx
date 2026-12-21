import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  GitBranch,
  GitBranchPlus,
  GitCommitHorizontal,
  House,
  Inbox,
  Laptop,
  LoaderCircle,
  PackageMinus,
  PackagePlus,
  Pencil,
  Plus,
  RefreshCw,
  SquareTerminal,
  Tag,
  TreePine,
  X,
  type LucideIcon
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SyncResult } from '../../core/git'
import {
  GRAPH_LIMIT,
  graphItems,
  initials,
  layoutGraph,
  refChips,
  type CommitDetail,
  type GitGraph,
  type GraphLine,
  type GraphRow,
  type GraphWorktree,
  type RefChip
} from '../../core/git-graph'
import type { FileChange } from '../../core/git-status'
import { keymapAction } from '../../core/keymap'
import { formatAgo } from '../../core/workflows'
import type { Workspace } from '../../core/workspace-store'
import { registerCardViewActions } from './card-view-actions'
import { setChangeMarks } from './change-marks'
import { editorFiles } from './editor-files'
import { remembered } from './git-view'
import { ICON, SMALL_ICON } from './icons'
import { currentKeymap } from './settings'
import { useRedrawClock } from './status-times'
import Tooltip from './Tooltip'
import { dialogOpenIn, useViewWindow } from './view-window'
import { onAnyWindowFocus } from './window-focus'

/** A row's height and a lane's width, in px: the graph's geometry. */
const ROW = 30
const LANE = 18
const PAD = 14
/** How many lane colours there are (`.git-c0` … in the stylesheet). */
const COLORS = 8
/** How often the graph is read again while the view shows. */
const REFRESH_MS = 15_000

const laneX = (col: number): number => PAD + col * LANE

const wipKey = (worktree: GraphWorktree): string => `wip:${worktree.path}`
const rowKey = (row: GraphRow): string =>
  row.item.kind === 'commit' ? row.item.commit.sha : wipKey(row.item.worktree)

const dateTime = (at: number): string =>
  new Date(at).toLocaleString(undefined, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/**
 * A workspace's Git view in the main area: the repository's commit graph over every branch,
 * remote branch and tag, each commit in its lane's colour with its branches and tags beside it,
 * each worktree's uncommitted work above its head; the branches, worktrees and stashes listed
 * at the side; a commit's details and files when one is picked; and fetch, pull, push, a new
 * branch, stash and pop. Read again on focus, every 15 s and after each action.
 */
function GitView({
  workspace,
  onBack,
  onClose,
  onNewTerminal
}: {
  workspace: Workspace
  onBack: () => void
  onClose: () => void
  /** Opens a new terminal in the workspace, as the toolbar's button does. */
  onNewTerminal: () => void
}): React.JSX.Element {
  const view = useViewWindow()
  const actions = useRef({ onBack, onClose })
  useEffect(() => {
    actions.current = { onBack, onClose }
  })
  useEffect(() => {
    const run = (action: string): void => {
      if (action === 'back') actions.current.onBack()
      else if (action === 'closePane' || action === 'closeCard') actions.current.onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = keymapAction(event, currentKeymap())
      if (action !== 'back' && action !== 'closePane' && action !== 'closeCard') return
      if (dialogOpenIn(view)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) run(action)
    }
    view.addEventListener('keydown', onKeyDown, true)
    const unregister = registerCardViewActions(run)
    return () => {
      view.removeEventListener('keydown', onKeyDown, true)
      unregister()
    }
  }, [view])

  const id = workspace.id
  const folder = workspace.directory
  const local = workspace.host === undefined
  const kept = remembered(id)
  const [limit, setLimit] = useState(kept.limit)
  const [selected, setSelected] = useState<string | null>(kept.selected)
  /** `undefined` until read, `null` outside a repository. */
  const [graph, setGraph] = useState<GitGraph | null | undefined>(kept.graph)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null)
  const [naming, setNaming] = useState(false)
  useEffect(() => {
    const own = remembered(id)
    own.selected = selected
    own.limit = limit
  }, [id, selected, limit])

  const read = useCallback(() => {
    if (!local) return
    void window.bikube.git
      .graph(folder, limit)
      .catch(() => null)
      .then((read) => {
        remembered(id).graph = read
        setGraph(read)
      })
  }, [folder, id, limit, local])
  useEffect(() => {
    read()
    const timer = setInterval(read, REFRESH_MS)
    const off = onAnyWindowFocus(read)
    return () => {
      clearInterval(timer)
      off()
    }
  }, [read])

  /** Runs one of the folder's commands, says what came of it, and reads the graph again. */
  const act = (name: string, command: () => Promise<SyncResult>): void => {
    if (busy) return
    setBusy(name)
    setNote(null)
    void command()
      .catch((): SyncResult => ({ ok: false, reason: 'No answer from Bikube' }))
      .then((result) => {
        setNote(result.ok ? { text: result.note, ok: true } : { text: result.reason, ok: false })
        setBusy(null)
        read()
      })
  }
  const switchTo = (chip: Pick<RefChip, 'name' | 'local' | 'remotes'>): void => {
    if (chip.name === graph?.branch) return
    act('switch', async () => {
      const result = chip.local
        ? await window.bikube.git.switch(folder, chip.name)
        : await window.bikube.git.track(folder, chip.remotes[0] ?? 'origin', chip.name)
      return result.ok ? { ok: true, note: `Switched to ${chip.name}` } : result
    })
  }

  const layout = useMemo(() => (graph ? layoutGraph(graphItems(graph)) : null), [graph])
  const chips = useMemo(() => (graph ? refChips(graph) : new Map<string, RefChip[]>()), [graph])
  const dirty = graph?.worktrees.find((w) => w.current)
  const subtitle = graph
    ? [
        graph.branch ? `On ${graph.branch}` : 'Detached HEAD',
        `${graph.commits.length}${graph.more ? '+' : ''} commits`,
        ...(dirty && dirty.modified + dirty.added > 0
          ? [`${dirty.modified + dirty.added} uncommitted`]
          : [])
      ].join(' · ')
    : 'Commits, branches, worktrees and stashes'

  const scroller = useRef<HTMLDivElement>(null)
  // Back where it was scrolled to when another view came in front.
  useLayoutEffect(() => {
    if (layout && scroller.current) scroller.current.scrollTop = remembered(id).scrollTop
    // Once, when the first graph is in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout === null, id])
  /** Picks a commit and brings its row into view. */
  const reveal = (sha: string): void => {
    setSelected(sha)
    scroller.current
      ?.querySelector(`[data-row="${CSS.escape(sha)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  const ACTIONS: {
    name: string
    label: string
    description: string
    icon: LucideIcon
    run: () => void
  }[] = [
    {
      name: 'fetch',
      label: 'Fetch',
      description: 'Gets every remote’s branches and prunes the ones gone there',
      icon: RefreshCw,
      run: () => act('fetch', () => window.bikube.git.fetch(folder))
    },
    {
      name: 'pull',
      label: 'Pull',
      description: 'Fast-forwards the current branch to its upstream; never merges',
      icon: ArrowDownToLine,
      run: () => act('pull', () => window.bikube.git.pull(folder))
    },
    {
      name: 'push',
      label: 'Push',
      description: 'Pushes the current branch, to origin when it has no upstream; never forced',
      icon: ArrowUpFromLine,
      run: () => act('push', () => window.bikube.git.push(folder))
    },
    {
      name: 'branch',
      label: 'Branch',
      description: 'A new branch here, switched to',
      icon: GitBranchPlus,
      run: () => setNaming(true)
    },
    {
      name: 'stash',
      label: 'Stash',
      description: 'Puts the uncommitted work away, new files included',
      icon: PackagePlus,
      run: () => act('stash', () => window.bikube.git.stash(folder))
    },
    {
      name: 'pop',
      label: 'Pop',
      description: 'Brings the newest stash back and drops it',
      icon: PackageMinus,
      run: () => act('pop', () => window.bikube.git.stashPop(folder))
    }
  ]

  return (
    <section className="gitv" data-testid="git-view" aria-label="Git">
      <header className="agent-setup-header gitv-header">
        <span className="agent-setup-header-icon" aria-hidden="true">
          <GitBranch size={20} />
        </span>
        <div className="agent-setup-header-text">
          <h2 className="agent-setup-title gitv-title" data-testid="git-title">
            {workspace.name} › Git
          </h2>
          <p className="agent-setup-subtitle" data-testid="git-subtitle">
            {subtitle}
          </p>
        </div>
        {graph && (
          <div className="gitv-actions" role="toolbar" aria-label="Git actions">
            {ACTIONS.map((action) => (
              <Tooltip
                key={action.name}
                label={action.label}
                description={action.description}
                align="end"
              >
                <button
                  type="button"
                  className="gitv-action"
                  data-testid={`git-${action.name}`}
                  disabled={busy !== null}
                  onClick={action.run}
                >
                  {busy === action.name ? (
                    <LoaderCircle {...ICON} className="gitv-spin" />
                  ) : (
                    <action.icon {...ICON} />
                  )}
                  <span>{action.label}</span>
                </button>
              </Tooltip>
            ))}
            <span className="gitv-actions-rule" aria-hidden="true" />
            <Tooltip label="Terminal" description="A new terminal in the workspace" align="end">
              <button
                type="button"
                className="gitv-action"
                data-testid="git-terminal"
                onClick={onNewTerminal}
              >
                <SquareTerminal {...ICON} />
                <span>Terminal</span>
              </button>
            </Tooltip>
          </div>
        )}
        <Tooltip label="Close" description="Takes it out of the sidebar" align="end">
          <button
            type="button"
            className="icon-btn"
            data-testid="git-close"
            aria-label="Close Git"
            onClick={onClose}
          >
            <X {...ICON} />
          </button>
        </Tooltip>
      </header>
      {naming && (
        <NewBranch
          onCancel={() => setNaming(false)}
          onCreate={(name) => {
            setNaming(false)
            act('branch', async () => {
              const result = await window.bikube.git.create(folder, name)
              return result.ok ? { ok: true, note: `Created ${name}` } : result
            })
          }}
        />
      )}
      {note && (
        <p
          className={note.ok ? 'gitv-note' : 'gitv-note gitv-note-error'}
          role={note.ok ? 'status' : 'alert'}
          data-testid="git-note"
        >
          <span>{note.text}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss"
            onClick={() => setNote(null)}
          >
            <X {...SMALL_ICON} />
          </button>
        </p>
      )}
      {!local ? (
        <p className="gitv-empty">The Git view isn’t available over SSH.</p>
      ) : graph === undefined ? (
        <div className="gitv-empty" />
      ) : graph === null ? (
        <p className="gitv-empty" data-testid="git-empty">
          {baseName(folder)} is not a git repository.
        </p>
      ) : (
        <div className="gitv-body">
          <Lists graph={graph} onReveal={reveal} selected={selected} />
          <div
            className="gitv-table"
            ref={scroller}
            // The graph answers the pointer at once: who made a commit, a branch's full name.
            data-hint-now=""
            onScroll={(event) => {
              remembered(id).scrollTop = event.currentTarget.scrollTop
            }}
          >
            <div
              className="gitv-head"
              style={{ '--graph-w': `${graphWidth(layout)}px` } as React.CSSProperties}
            >
              <span>Branch / Tag</span>
              <span>Graph</span>
              <span>Commit message</span>
              <span>Commit date / time</span>
            </div>
            {layout && layout.rows.length === 0 && (
              <p className="gitv-empty" data-testid="git-no-commits">
                No commits yet.
              </p>
            )}
            <div
              className="gitv-rows"
              role="listbox"
              aria-label="Commits"
              style={{ '--graph-w': `${graphWidth(layout)}px` } as React.CSSProperties}
            >
              {layout?.rows.map((row) => (
                <Row
                  key={rowKey(row)}
                  row={row}
                  chips={row.item.kind === 'commit' ? (chips.get(row.item.commit.sha) ?? []) : []}
                  selected={selected === rowKey(row)}
                  onSelect={() => setSelected(rowKey(row))}
                  onSwitch={switchTo}
                />
              ))}
            </div>
            {graph.more && (
              <button
                type="button"
                className="gitv-more"
                data-testid="git-more"
                onClick={() => setLimit(limit + GRAPH_LIMIT)}
              >
                Show older commits
              </button>
            )}
          </div>
          {selected && (
            <Detail
              key={selected}
              workspace={workspace}
              graph={graph}
              selected={selected}
              onSelect={reveal}
              onClose={() => setSelected(null)}
            />
          )}
        </div>
      )}
    </section>
  )
}

const graphWidth = (layout: { lanes: number } | null): number =>
  Math.min(360, PAD * 2 + Math.max(1, layout?.lanes ?? 1) * LANE)

/** The name of a new branch, asked under the header. */
function NewBranch({
  onCreate,
  onCancel
}: {
  onCreate: (name: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  return (
    <form
      className="gitv-newbranch"
      data-testid="git-new-branch"
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim()) onCreate(name.trim())
      }}
    >
      <GitBranchPlus {...SMALL_ICON} />
      <input
        autoFocus
        aria-label="New branch name"
        placeholder="New branch name"
        value={name}
        spellCheck={false}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
          }
        }}
      />
      <button type="submit" className="btn btn-small btn-primary" disabled={!name.trim()}>
        Create and switch
      </button>
      <button type="button" className="btn btn-small" onClick={onCancel}>
        Cancel
      </button>
    </form>
  )
}

/** A line of a row as an SVG path: straight in its lane, a curve between two. */
function linePath(line: GraphLine): string {
  const y1 = line.half === 'in' ? 0 : ROW / 2
  const y2 = line.half === 'in' ? ROW / 2 : ROW
  const x1 = laneX(line.from)
  const x2 = laneX(line.to)
  if (x1 === x2) return `M${x1} ${y1} V${y2}`
  // Leaves along its lane and arrives along the other, so lanes meet smoothly.
  return line.half === 'in'
    ? `M${x1} ${y1} C${x1} ${y2} ${x2} ${y1} ${x2} ${y2}`
    : `M${x1} ${y1} C${x1} ${y2 - 2} ${x2} ${y1 + 2} ${x2} ${y2}`
}

function Row({
  row,
  chips,
  selected,
  onSelect,
  onSwitch
}: {
  row: GraphRow
  chips: RefChip[]
  selected: boolean
  onSelect: () => void
  onSwitch: (chip: RefChip) => void
}): React.JSX.Element {
  const { item } = row
  const x = laneX(row.col)
  const wip = item.kind === 'wip'
  const merge = item.kind === 'commit' && item.commit.parents.length > 1
  return (
    <div
      role="option"
      tabIndex={0}
      aria-selected={selected}
      className={`gitv-row git-c${row.color % COLORS}${selected ? ' gitv-row-selected' : ''}${wip ? ' gitv-row-wip' : ''}`}
      data-testid="git-row"
      data-row={rowKey(row)}
      style={{ '--node-x': `${x}px` } as React.CSSProperties}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        }
      }}
    >
      <span className="gitv-refs">
        {chips.length > 0 && <Chips chips={chips} onSwitch={onSwitch} />}
      </span>
      <span className="gitv-graph">
        <svg width="100%" height={ROW} aria-hidden="true">
          {chips.length > 0 && (
            <line className="gitv-tie" x1={0} y1={ROW / 2} x2={x} y2={ROW / 2} />
          )}
          {row.lines.map((line, index) => (
            <path
              key={index}
              className={`gitv-line git-c${line.color % COLORS}${line.dotted ? ' gitv-line-dotted' : ''}`}
              d={linePath(line)}
            />
          ))}
        </svg>
        <span
          className={`gitv-node${wip ? ' gitv-node-wip' : merge ? ' gitv-node-merge' : ''}`}
          style={{ left: x }}
          title={
            item.kind === 'commit'
              ? `${item.commit.author} <${item.commit.email}>`
              : `Uncommitted work in ${item.worktree.path}`
          }
        >
          {item.kind === 'commit' && !merge && initials(item.commit.author)}
        </span>
      </span>
      {item.kind === 'commit' ? (
        <>
          <span className="gitv-message" title={item.commit.subject}>
            {item.commit.subject}
          </span>
          <span className="gitv-date">{dateTime(item.commit.at)}</span>
        </>
      ) : (
        <>
          <span className="gitv-message gitv-wip" data-testid="git-wip">
            <span className="gitv-wip-label">{'// WIP'}</span>
            {item.worktree.modified > 0 && (
              <span className="gitv-wip-modified" title="Files changed">
                <Pencil size={11} aria-hidden="true" />
                {item.worktree.modified}
              </span>
            )}
            {item.worktree.added > 0 && (
              <span className="gitv-wip-added" title="Files new">
                <Plus size={11} aria-hidden="true" />
                {item.worktree.added}
              </span>
            )}
            {!item.worktree.current && (
              <span className="gitv-wip-on">
                on {item.worktree.branch ?? baseName(item.worktree.path)}
              </span>
            )}
          </span>
          <span className="gitv-date" />
        </>
      )}
    </div>
  )
}

/** Where a branch is, as its chip's icons. */
function ChipIcons({ chip }: { chip: RefChip }): React.JSX.Element {
  if (chip.kind === 'tag') return <Tag size={12} aria-label="Tag" />
  return (
    <>
      {chip.worktree && !chip.current && (
        <TreePine size={12} aria-label="Checked out in a worktree" />
      )}
      {chip.local && <Laptop size={12} aria-label="Local" />}
      {chip.remotes.length > 0 && <Cloud size={12} aria-label={`On ${chip.remotes.join(', ')}`} />}
    </>
  )
}

const chipTitle = (chip: RefChip): string =>
  chip.kind === 'tag'
    ? `Tag ${chip.name}`
    : [
        chip.name,
        chip.current ? 'checked out here' : chip.worktree ? 'checked out in a worktree' : '',
        chip.local ? 'local' : '',
        ...chip.remotes.map((remote) => `on ${remote}`)
      ]
        .filter(Boolean)
        .join(' · ') + (chip.current ? '' : '\nDouble-click to switch to it')

/**
 * A commit's branches and tags: the first as a chip, the rest counted; pointing at them lists
 * every one. A double-click on a branch switches to it.
 */
function Chips({
  chips,
  onSwitch
}: {
  chips: RefChip[]
  onSwitch: (chip: RefChip) => void
}): React.JSX.Element {
  const one = (chip: RefChip): React.JSX.Element => (
    <span
      key={`${chip.kind}:${chip.name}`}
      className={`gitv-chip${chip.current ? ' gitv-chip-current' : ''}${chip.kind === 'tag' ? ' gitv-chip-tag' : ''}`}
      data-testid="git-chip"
      title={chipTitle(chip)}
      onDoubleClick={(event) => {
        event.stopPropagation()
        if (chip.kind === 'branch') onSwitch(chip)
      }}
    >
      {chip.current && <Check size={12} aria-label="Checked out" />}
      <span className="gitv-chip-name">{chip.name}</span>
      <ChipIcons chip={chip} />
    </span>
  )
  return (
    <span className="gitv-chips">
      {one(chips[0]!)}
      {chips.length > 1 && <span className="gitv-chip-more">+{chips.length - 1}</span>}
      {chips.length > 1 && <span className="gitv-chips-all">{chips.map(one)}</span>}
    </span>
  )
}

/** A collapsible list at the side, with its count. */
function ListSection({
  title,
  icon: Icon,
  count,
  children
}: {
  title: string
  icon: LucideIcon
  count: number
  children: React.ReactNode
}): React.JSX.Element | null {
  const [open, setOpen] = useState(true)
  if (count === 0) return null
  return (
    <section className="gitv-list">
      <button
        type="button"
        className="gitv-list-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          {...SMALL_ICON}
          className={open ? 'gitv-chevron gitv-chevron-open' : 'gitv-chevron'}
        />
        <Icon {...SMALL_ICON} />
        <span>{title}</span>
        <span className="gitv-list-count">{count}</span>
      </button>
      {open && <ul>{children}</ul>}
    </section>
  )
}

/** The side lists: worktrees, stashes and tags (branches are the graph's chips). */
function Lists({
  graph,
  selected,
  onReveal
}: {
  graph: GitGraph
  selected: string | null
  onReveal: (sha: string) => void
}): React.JSX.Element {
  const tags = graph.refs.filter((r) => r.kind === 'tag')
  const row = (
    key: string,
    sha: string,
    body: React.ReactNode,
    title: string,
    onDouble?: () => void
  ): React.JSX.Element => (
    <li key={key}>
      <button
        type="button"
        className={selected === sha ? 'gitv-list-row gitv-list-row-current' : 'gitv-list-row'}
        title={title}
        onClick={() => onReveal(sha)}
        onDoubleClick={onDouble}
      >
        {body}
      </button>
    </li>
  )
  return (
    <aside className="gitv-lists" data-testid="git-lists">
      <ListSection title="Worktrees" icon={TreePine} count={graph.worktrees.length}>
        {graph.worktrees.map((worktree) =>
          row(
            worktree.path,
            worktree.head,
            <>
              {worktree.main ? <House {...SMALL_ICON} /> : <TreePine {...SMALL_ICON} />}
              <span className="gitv-list-name">{worktree.branch ?? 'detached'}</span>
              <span className="gitv-list-dim">{baseName(worktree.path)}</span>
              {worktree.modified + worktree.added > 0 && (
                <span
                  className="gitv-list-dot"
                  title={`${worktree.modified + worktree.added} uncommitted`}
                />
              )}
            </>,
            worktree.path
          )
        )}
      </ListSection>
      <ListSection title="Stashes" icon={Inbox} count={graph.stashes.length}>
        {graph.stashes.map((stash) => (
          <li key={stash.ref}>
            <span
              className="gitv-list-row gitv-list-row-plain"
              title={`${stash.ref}: ${stash.message}`}
            >
              <Inbox {...SMALL_ICON} />
              <span className="gitv-list-name">{stash.message}</span>
            </span>
          </li>
        ))}
      </ListSection>
      <ListSection title="Tags" icon={Tag} count={tags.length}>
        {tags.map((ref) =>
          row(
            `tag:${ref.name}`,
            ref.sha,
            <>
              <Tag {...SMALL_ICON} />
              <span className="gitv-list-name">{ref.name}</span>
            </>,
            ref.name
          )
        )}
      </ListSection>
    </aside>
  )
}

const LETTERS: Record<string, string> = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  U: 'New',
  C: 'Conflicted'
}

interface DetailFile {
  path: string
  from?: string
  letter: string
  added?: number
  removed?: number
}

/**
 * What is picked, beside the graph: a commit's message, author and the files it changed, or a
 * worktree's uncommitted files. A file opens in the editor (a deleted one doesn't).
 */
function Detail({
  workspace,
  graph,
  selected,
  onSelect,
  onClose
}: {
  workspace: Workspace
  graph: GitGraph
  selected: string
  onSelect: (sha: string) => void
  onClose: () => void
}): React.JSX.Element {
  const now = useRedrawClock()
  const worktree = selected.startsWith('wip:')
    ? graph.worktrees.find((w) => wipKey(w) === selected)
    : undefined
  const [commit, setCommit] = useState<CommitDetail | null | undefined>(undefined)
  const [changes, setChanges] = useState<FileChange[] | undefined>(undefined)
  const [copied, setCopied] = useState(false)
  // The uncommitted counts are the read's key: a save or a commit reads the files again.
  const stamp = worktree ? `${worktree.modified}:${worktree.added}:${worktree.head}` : ''
  useEffect(() => {
    let current = true
    if (worktree) {
      void window.bikube.files
        .status(worktree.path)
        .catch(() => null)
        .then((status) => {
          if (current) setChanges(status && status.ok ? status.changes : [])
        })
    } else if (!selected.startsWith('wip:')) {
      void window.bikube.git
        .commit(workspace.directory, selected)
        .catch(() => null)
        .then((read) => {
          if (current) setCommit(read)
        })
    }
    return () => {
      current = false
    }
    // `stamp` stands for the worktree's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, workspace.directory, stamp])

  const openFile = (folder: string, path: string, marks: boolean): void => {
    const lines = marks
      ? window.bikube.files.changedLines(folder, path).catch(() => [] as number[])
      : Promise.resolve([] as number[])
    void lines.then((found) => {
      setChangeMarks(workspace.id, path, [], found)
      void editorFiles.open(workspace.id, { kind: 'folder', folder, path })
    })
  }
  const files: DetailFile[] | undefined = worktree
    ? changes?.map((c) => ({ ...c }))
    : (commit?.files ?? (commit === null ? [] : undefined))
  const folder = worktree?.path ?? workspace.directory

  return (
    <aside className="gitv-detail" data-testid="git-detail">
      <div className="gitv-detail-head">
        <h3>
          {worktree
            ? `Uncommitted work${worktree.current ? '' : ` on ${worktree.branch ?? baseName(worktree.path)}`}`
            : (commit?.subject ?? (commit === null ? 'Commit not found' : ''))}
        </h3>
        <button type="button" className="icon-btn" aria-label="Close details" onClick={onClose}>
          <X {...SMALL_ICON} />
        </button>
      </div>
      {worktree && <p className="gitv-detail-dim gitv-mono">{worktree.path}</p>}
      {commit && (
        <>
          {commit.body && <p className="gitv-detail-body">{commit.body}</p>}
          <div className="gitv-author">
            <span className="gitv-node gitv-node-large" aria-hidden="true">
              {initials(commit.author)}
            </span>
            <div>
              <strong>{commit.author}</strong>
              <span>{commit.email}</span>
            </div>
          </div>
          <dl className="gitv-facts">
            <div>
              <dt>When</dt>
              <dd>
                {dateTime(commit.at)} · {formatAgo(commit.at, now)}
              </dd>
            </div>
            <div>
              <dt>Commit</dt>
              <dd>
                <button
                  type="button"
                  className="gitv-sha"
                  data-testid="git-sha"
                  title="Copy the full hash"
                  onClick={() => {
                    void window.bikube.clipboard.write(commit.sha)
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1200)
                  }}
                >
                  <GitCommitHorizontal {...SMALL_ICON} />
                  {commit.sha.slice(0, 10)}
                  {copied ? <Check {...SMALL_ICON} /> : <Copy {...SMALL_ICON} />}
                </button>
              </dd>
            </div>
            {commit.parents.length > 0 && (
              <div>
                <dt>{commit.parents.length > 1 ? 'Parents' : 'Parent'}</dt>
                <dd className="gitv-parents">
                  {commit.parents.map((parent) => (
                    <button
                      key={parent}
                      type="button"
                      className="gitv-sha"
                      onClick={() => onSelect(parent)}
                    >
                      {parent.slice(0, 10)}
                    </button>
                  ))}
                </dd>
              </div>
            )}
          </dl>
        </>
      )}
      <h4 className="gitv-files-title">
        {files === undefined
          ? 'Reading…'
          : `${files.length} ${files.length === 1 ? 'file' : 'files'} changed`}
      </h4>
      <ul className="gitv-files">
        {files?.map((file) => {
          const name = baseName(file.path)
          const dir = file.path.slice(0, file.path.length - name.length)
          const body = (
            <>
              <span
                className={`gitv-letter gitv-letter-${file.letter}`}
                title={LETTERS[file.letter]}
              >
                {file.letter}
              </span>
              <span
                className="gitv-file-path"
                title={file.from ? `${file.from} → ${file.path}` : file.path}
              >
                <span className="gitv-file-dir">{dir}</span>
                {name}
              </span>
              {(file.added ?? 0) + (file.removed ?? 0) > 0 && (
                <span className="gitv-file-size">
                  {(file.added ?? 0) > 0 && <span className="arch-plus">+{file.added}</span>}
                  {(file.removed ?? 0) > 0 && <span className="arch-minus">−{file.removed}</span>}
                </span>
              )}
            </>
          )
          return (
            <li key={file.path} data-testid="git-file">
              {file.letter === 'D' ? (
                <span className="gitv-file">{body}</span>
              ) : (
                <button
                  type="button"
                  className="gitv-file"
                  onClick={() => openFile(folder, file.path, worktree !== undefined)}
                >
                  {body}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </aside>
  )
}

export default GitView
