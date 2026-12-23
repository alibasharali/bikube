/**
 * Reopen at launch (#84): the record of what was open when Bikube last ran (D5), built by the
 * renderer from the live state, checked entry by entry when read back, and planned against the
 * board at launch (D2, D3, D9). Node-free: the renderer builds and plans it; main validates what
 * it writes and reads (`bikube-session.json`, this machine's only, never synced).
 */
import type { EditorFileRef } from './editor-files-types'
import type { EditorTabsMemory } from './editor-tabs'
import { orchestratorId } from './orchestrator'
import {
  MAIN_PANE,
  MAX_PANES,
  MIN_SPLIT_RATIO,
  paneIds,
  type PaneLayout,
  type SplitTree
} from './split-tree'
import type { ViewMemory, WorkspaceViewEntry } from './view-memory'

export const REOPEN_RECORD_VERSION = 1

/** What a running entry is: a board card, a named shell, the Orchestrator or a `Terminal N`. */
export type ReopenKind = 'card' | 'shell' | 'orchestrator' | 'temporary'

const REOPEN_KINDS: readonly ReopenKind[] = ['card', 'shell', 'orchestrator', 'temporary']

/**
 * A running terminal's split layout (D1.4): the tree with its ratios, the focused pane and zoom,
 * and each extra pane's last reported local directory (the main pane is the terminal itself).
 */
export interface ReopenLayout {
  tree: SplitTree
  focused: string
  zoomed?: true
  panes: Record<string, { directory?: string }>
}

/** A terminal that was running; `name` and `directory` only for a temporary shell (D1.3). */
export interface ReopenRunning {
  id: string
  kind: ReopenKind
  name?: string
  directory?: string
  layout?: ReopenLayout
}

/**
 * The workspace's view (D1.5): an open card, shell, terminal or Orchestrator by id, Agent setup,
 * the file editor or the Message board (#85 D17).
 */
export type ReopenView = WorkspaceViewEntry

export type MarkdownMode = 'preview' | 'edit'

/** An editor tab (#83) by its reference, a Markdown tab with its mode. */
export interface ReopenTab {
  ref: EditorFileRef
  markdown?: MarkdownMode
}

/** A workspace's editor tabs in order; `active` is the tab in front's id (its real path). */
export interface ReopenTabs {
  active?: string
  items: ReopenTab[]
}

export interface ReopenWorkspace {
  running: ReopenRunning[]
  view?: ReopenView
  /** The workspace's Agent setup sidebar row was open (App's `openSetups`). */
  agentSetupOpen?: true
  /** The workspace's Message board sidebar row was open (App's `openBoards`, #85 D17). */
  messagesOpen?: true
  tabs?: ReopenTabs
}

export interface ReopenRecord {
  version: typeof REOPEN_RECORD_VERSION
  savedAt: number
  workspaces: Record<string, ReopenWorkspace>
}

/** Limits on what a record may hold, so a damaged file can't make the launch do much. */
export const REOPEN_LIMITS = Object.freeze({
  workspaces: 1000,
  running: 1000,
  tabs: 1000,
  id: 200,
  name: 200,
  path: 4096
})

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

const hasControl = (s: string): boolean => CONTROL_CHARS.test(s)

const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= REOPEN_LIMITS.id && !hasControl(v)

const isName = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= REOPEN_LIMITS.name && !hasControl(v)

const isAbsolutePath = (v: unknown): v is string =>
  typeof v === 'string' && v.startsWith('/') && v.length <= REOPEN_LIMITS.path && !v.includes('\0')

const isRelativePath = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  !v.startsWith('/') &&
  v.length <= REOPEN_LIMITS.path &&
  !v.includes('\0')

/** A split tree with unique leaf ids, the main pane among them, at most `MAX_PANES` panes. */
function parseTree(value: unknown, depth = 0): SplitTree | null {
  if (!isObject(value) || depth > MAX_PANES) return null
  if (value.kind === 'leaf') return isId(value.id) ? { kind: 'leaf', id: value.id } : null
  if (value.kind !== 'split') return null
  if (value.direction !== 'right' && value.direction !== 'down') return null
  const first = parseTree(value.first, depth + 1)
  const second = parseTree(value.second, depth + 1)
  if (!first || !second) return null
  const tree: SplitTree = { kind: 'split', direction: value.direction, first, second }
  if (value.ratio !== undefined) {
    const { ratio } = value
    if (
      typeof ratio !== 'number' ||
      !Number.isFinite(ratio) ||
      ratio < MIN_SPLIT_RATIO ||
      ratio > 1 - MIN_SPLIT_RATIO
    )
      return null
    tree.ratio = ratio
  }
  return tree
}

/** A running entry's layout as read back; null for anything that isn't a valid one. */
export function parseReopenLayout(value: unknown): ReopenLayout | null {
  if (!isObject(value)) return null
  const tree = parseTree(value.tree)
  if (!tree) return null
  const ids = paneIds(tree)
  if (ids.length > MAX_PANES || new Set(ids).size !== ids.length || !ids.includes(MAIN_PANE))
    return null
  if (typeof value.focused !== 'string' || !ids.includes(value.focused)) return null
  if (value.zoomed !== undefined && value.zoomed !== true) return null
  if (!isObject(value.panes)) return null
  const panes: ReopenLayout['panes'] = {}
  for (const [paneId, pane] of Object.entries(value.panes)) {
    if (paneId === MAIN_PANE || !ids.includes(paneId) || !isObject(pane)) return null
    panes[paneId] = isAbsolutePath(pane.directory) ? { directory: pane.directory } : {}
  }
  const layout: ReopenLayout = { tree, focused: value.focused, panes }
  if (value.zoomed === true) layout.zoomed = true
  return layout
}

function parseRunning(value: unknown): ReopenRunning | null {
  if (!isObject(value) || !isId(value.id)) return null
  const kind = value.kind as ReopenKind
  if (!REOPEN_KINDS.includes(kind)) return null
  const entry: ReopenRunning = { id: value.id, kind }
  if (kind === 'temporary') {
    if (!isName(value.name)) return null
    entry.name = value.name
    if (isAbsolutePath(value.directory)) entry.directory = value.directory
  }
  if (value.layout !== undefined) {
    const layout = parseReopenLayout(value.layout)
    if (layout) entry.layout = layout
  }
  return entry
}

function parseView(value: unknown): ReopenView | null {
  if (!isObject(value)) return null
  if (value.kind === 'card')
    return isId(value.cardId) ? { kind: 'card', cardId: value.cardId } : null
  if (value.kind === 'agentSetup') return { kind: 'agentSetup' }
  if (value.kind === 'files') return { kind: 'files' }
  if (value.kind === 'messages') return { kind: 'messages' }
  if (value.kind === 'architecture') return { kind: 'architecture' }
  if (value.kind === 'git') return { kind: 'git' }
  return null
}

/** An editor reference's shape (#83 D6); main checks the file itself on every request. */
export function parseReopenRef(value: unknown): EditorFileRef | null {
  if (!isObject(value) || !isAbsolutePath(value.folder)) return null
  if (value.kind === 'folder' && isRelativePath(value.path))
    return { kind: 'folder', folder: value.folder, path: value.path }
  if (value.kind === 'listed' && isAbsolutePath(value.path))
    return { kind: 'listed', folder: value.folder, path: value.path }
  return null
}

function parseTabs(value: unknown): ReopenTabs | null {
  if (!isObject(value) || !Array.isArray(value.items)) return null
  const items: ReopenTab[] = []
  for (const item of value.items.slice(0, REOPEN_LIMITS.tabs)) {
    if (!isObject(item)) continue
    const ref = parseReopenRef(item.ref)
    if (!ref) continue
    const tab: ReopenTab = { ref }
    if (item.markdown === 'preview' || item.markdown === 'edit') tab.markdown = item.markdown
    items.push(tab)
  }
  if (items.length === 0) return null
  const tabs: ReopenTabs = { items }
  if (isAbsolutePath(value.active)) tabs.active = value.active
  return tabs
}

function parseWorkspace(value: unknown): ReopenWorkspace | null {
  if (!isObject(value) || !Array.isArray(value.running)) return null
  const running: ReopenRunning[] = []
  const seen = new Set<string>()
  for (const item of value.running.slice(0, REOPEN_LIMITS.running)) {
    const entry = parseRunning(item)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    running.push(entry)
  }
  const workspace: ReopenWorkspace = { running }
  const view = value.view === undefined ? null : parseView(value.view)
  if (view) workspace.view = view
  if (value.agentSetupOpen === true) workspace.agentSetupOpen = true
  if (value.messagesOpen === true) workspace.messagesOpen = true
  const tabs = value.tabs === undefined ? null : parseTabs(value.tabs)
  if (tabs) workspace.tabs = tabs
  return workspace
}

/**
 * A record as read from the file or sent by the renderer (D5): anything malformed is dropped
 * entry by entry; a file that isn't a version 1 record at all is null (no record).
 */
export function validateReopenRecord(value: unknown): ReopenRecord | null {
  if (!isObject(value) || value.version !== REOPEN_RECORD_VERSION) return null
  const { savedAt } = value
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt) || savedAt < 0) return null
  if (!isObject(value.workspaces)) return null
  const workspaces: Record<string, ReopenWorkspace> = {}
  for (const [id, entry] of Object.entries(value.workspaces).slice(0, REOPEN_LIMITS.workspaces)) {
    if (!isId(id)) continue
    const workspace = parseWorkspace(entry)
    if (workspace) workspaces[id] = workspace
  }
  return { version: REOPEN_RECORD_VERSION, savedAt, workspaces }
}

/** What the record is built from: the board's workspaces and the renderer's live state (D1). */
export interface ReopenBuildInput {
  now: number
  /** The board's workspaces in sidebar order, their cards in board order. */
  workspaces: readonly {
    id: string
    cards: readonly { id: string }[]
    /** A temporary shell's `directory` is the folder it was added in (D1.3). */
    shells: readonly {
      id: string
      name: string
      temporary?: true
      directory?: string
      workflow?: string
      background?: true
    }[]
  }[]
  /** Whether the card's, shell's or Orchestrator's main pane runs now. */
  isRunning(id: string): boolean
  /**
   * A reopened terminal not started yet (D3), as the launch record had it: kept as a running
   * entry with that layout and folder (D6). Undefined for every other terminal.
   */
  pending?(id: string): ReopenRunning | undefined
  /** Its split layout, undefined with no extra pane. */
  layout(id: string): PaneLayout | undefined
  /** A pane's last reported local directory (`splitDirectory`'s rules, #45 D8), else undefined. */
  directory(id: string, paneId: string): string | undefined
  /**
   * The local folder an extra pane started in (a restored one's recorded folder), kept while it
   * reported none (D6: `/bin/sh`, or shell integration off). Undefined when unknown.
   */
  startedIn?(id: string, paneId: string): string | undefined
  views: ViewMemory
  /** The workspaces whose Agent setup sidebar row is open (App's `openSetups`). */
  openSetups: readonly string[]
  /** The workspaces whose Message board sidebar row is open (App's `openBoards`, #85 D17). */
  openBoards?: readonly string[]
  tabs: EditorTabsMemory
  /** A Markdown tab's mode, null for any other tab. */
  markdownMode(workspaceId: string, tabId: string): MarkdownMode | null
}

function recordLayout(input: ReopenBuildInput, id: string): ReopenLayout | undefined {
  const layout = input.layout(id)
  if (!layout) return undefined
  const ids = paneIds(layout.tree)
  if (ids.length < 2) return undefined
  const panes: ReopenLayout['panes'] = {}
  for (const paneId of ids) {
    if (paneId === MAIN_PANE) continue
    const directory = input.directory(id, paneId) ?? input.startedIn?.(id, paneId)
    panes[paneId] = isAbsolutePath(directory) ? { directory } : {}
  }
  const recorded: ReopenLayout = { tree: layout.tree, focused: layout.focused, panes }
  if (layout.zoomed) recorded.zoomed = true
  return recorded
}

/**
 * The record of what is open now (D1, D5): per workspace on the board, its running Orchestrator,
 * cards, named shells and temporary shells (with name and last directory), each with its split
 * layout, then its view, open Agent setup and Message board rows and editor tabs. A workspace with none is left out.
 * A pending terminal (D3) is written as the launch record had it (D6).
 */
export function buildReopenRecord(input: ReopenBuildInput): ReopenRecord {
  const workspaces: Record<string, ReopenWorkspace> = {}
  for (const workspace of input.workspaces) {
    const running: ReopenRunning[] = []
    const add = (entry: ReopenRunning): void => {
      if (!input.isRunning(entry.id)) {
        const pending = input.pending?.(entry.id)
        if (pending?.kind !== entry.kind) return
        const kept: ReopenRunning = { ...pending, id: entry.id }
        // A temporary shell under the name it was added with (another may have taken the old one).
        if (entry.kind === 'temporary') {
          kept.name = entry.name
          if (entry.directory !== undefined) kept.directory = entry.directory
        }
        running.push(kept)
        return
      }
      const layout = recordLayout(input, entry.id)
      running.push(layout ? { ...entry, layout } : entry)
    }
    add({ id: orchestratorId(workspace.id), kind: 'orchestrator' })
    for (const card of workspace.cards) add({ id: card.id, kind: 'card' })
    for (const shell of workspace.shells) if (!shell.temporary) add({ id: shell.id, kind: 'shell' })
    for (const shell of workspace.shells) {
      // A workflow's run and a button's background command are never reopened.
      if (!shell.temporary || shell.workflow !== undefined || shell.background) continue
      // Its reported folder, else the one it was added in (D6: none reported under `/bin/sh`).
      const directory = input.directory(shell.id, MAIN_PANE) ?? shell.directory
      add({
        id: shell.id,
        kind: 'temporary',
        name: shell.name,
        ...(isAbsolutePath(directory) ? { directory } : {})
      })
    }
    const entry: ReopenWorkspace = { running }
    if (Object.hasOwn(input.views, workspace.id)) {
      const view = input.views[workspace.id]
      // The diagram comes back, a card's changelog on it doesn't: its agent may be gone.
      entry.view = view.kind === 'architecture' ? { kind: 'architecture' } : { ...view }
    }
    if (input.openSetups.includes(workspace.id)) entry.agentSetupOpen = true
    if (input.openBoards?.includes(workspace.id)) entry.messagesOpen = true
    const tabs = Object.hasOwn(input.tabs, workspace.id) ? input.tabs[workspace.id] : undefined
    if (tabs && tabs.tabs.length > 0) {
      const items = tabs.tabs.map((tab): ReopenTab => {
        const mode = input.markdownMode(workspace.id, tab.id)
        return mode ? { ref: { ...tab.ref }, markdown: mode } : { ref: { ...tab.ref } }
      })
      entry.tabs = tabs.activeId ? { active: tabs.activeId, items } : { items }
    }
    if (
      running.length > 0 ||
      entry.view ||
      entry.agentSetupOpen ||
      entry.messagesOpen ||
      entry.tabs
    )
      workspaces[workspace.id] = entry
  }
  return { version: REOPEN_RECORD_VERSION, savedAt: input.now, workspaces }
}

/** The board a launch plans against (D2): its workspaces in sidebar order and the active one. */
export interface ReopenBoard {
  activeWorkspaceId: string | null
  workspaces: readonly {
    id: string
    /** Set for an SSH workspace, which has no Orchestrator. */
    host?: string
    cards: readonly { id: string }[]
    shells: readonly { id: string; temporary?: true; type?: string }[]
  }[]
}

/** One reopened terminal, in its workspace. */
export interface ReopenStart {
  workspaceId: string
  entry: ReopenRunning
}

/** What a workspace shows once reopened (D1.5), applied before the terminal in focus starts (D9). */
export interface ReopenWorkspacePlan {
  workspaceId: string
  view?: ReopenView
  agentSetupOpen: boolean
  /** Its Message board sidebar row comes back (#85 D17). */
  messagesOpen?: true
  tabs?: ReopenTabs
}

export interface ReopenPlan {
  /** Each workspace still on the board that the record names, in sidebar order. */
  workspaces: ReopenWorkspacePlan[]
  /** Every reopened terminal (D1.1–D1.3): the active workspace's first, then sidebar order. */
  terminals: ReopenStart[]
  /**
   * The one terminal started at launch (D3): the active workspace's view when it is one of the
   * reopened terminals; null when none is. Every other terminal is pending until shown.
   */
  focus: ReopenStart | null
}

/**
 * The record filtered against the board (D2, D9): a workspace, card or named shell no longer
 * there is skipped, a trigger is never reopened (D1.2), an SSH workspace has no Orchestrator,
 * and a temporary shell (never on the saved board) is added again by name. A card view stays only
 * for a reopened terminal.
 */
export function planReopen(record: ReopenRecord, board: ReopenBoard): ReopenPlan {
  const workspaces: ReopenWorkspacePlan[] = []
  const startsOf = new Map<string, ReopenStart[]>()
  for (const workspace of board.workspaces) {
    if (!Object.hasOwn(record.workspaces, workspace.id)) continue
    const saved = record.workspaces[workspace.id]
    const keeps = (entry: ReopenRunning): boolean => {
      switch (entry.kind) {
        case 'card':
          return workspace.cards.some((c) => c.id === entry.id)
        case 'shell':
          return workspace.shells.some(
            (s) => s.id === entry.id && !s.temporary && s.type !== 'trigger'
          )
        case 'orchestrator':
          return workspace.host === undefined && entry.id === orchestratorId(workspace.id)
        case 'temporary':
          return true
      }
    }
    // An SSH workspace's temporary shell starts in the workspace's remote folder: a recorded
    // directory is a local path (checked on local disk), never handed to the remote side.
    const remoteSafe = (entry: ReopenRunning): ReopenRunning => {
      if (workspace.host === undefined || entry.kind !== 'temporary') return entry
      if (entry.directory === undefined) return entry
      const rest = { ...entry }
      delete rest.directory
      return rest
    }
    const starts = saved.running
      .filter(keeps)
      .map((entry): ReopenStart => ({ workspaceId: workspace.id, entry: remoteSafe(entry) }))
    startsOf.set(workspace.id, starts)
    const plan: ReopenWorkspacePlan = {
      workspaceId: workspace.id,
      agentSetupOpen: saved.agentSetupOpen === true
    }
    const { view } = saved
    if (saved.messagesOpen) plan.messagesOpen = true
    if (view && (view.kind !== 'card' || starts.some((s) => s.entry.id === view.cardId)))
      plan.view = view
    if (saved.tabs) plan.tabs = saved.tabs
    workspaces.push(plan)
  }
  const order = board.workspaces.map((w) => w.id)
  const active = board.activeWorkspaceId
  if (active !== null && order.includes(active))
    order.sort((a, b) => Number(b === active) - Number(a === active))
  const terminals = order.flatMap((id) => startsOf.get(id) ?? [])
  const shown = workspaces.find((w) => w.workspaceId === active)?.view
  const focus =
    shown?.kind === 'card'
      ? (terminals.find((t) => t.workspaceId === active && t.entry.id === shown.cardId) ?? null)
      : null
  return { workspaces, terminals, focus }
}

/** How many terminals and files a plan reopens (D8's `<n> terminals and <m> files`). */
export function reopenCounts(plan: ReopenPlan): { terminals: number; files: number } {
  return {
    terminals: plan.terminals.length,
    files: plan.workspaces.reduce((n, w) => n + (w.tabs?.items.length ?? 0), 0)
  }
}
