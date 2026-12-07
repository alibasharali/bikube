/**
 * The session switcher (Option+Tab on macOS, Ctrl+Tab elsewhere): every open terminal, grouped by
 * workspace or most recently shown first, the previous one picked when it opens, so a tap goes
 * back and forth between two. Plain TS with no DOM imports: the renderer runs it.
 */
import type { OpenTerminal } from './open-terminals'

/** How the switcher orders its rows (Settings' Session switcher order). */
export const SWITCHER_ORDERS = ['workspace', 'recent'] as const
export type SwitcherOrder = (typeof SWITCHER_ORDERS)[number]

/** The most recently shown terminals first, as ids; at most `MAX_RECENT`. */
export const MAX_RECENT = 200

/** `recent` with `id` moved to its front. */
export function noteShown(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter((r) => r !== id)].slice(0, MAX_RECENT)
}

export interface SwitcherGroup {
  workspaceId: string
  /** The workspace's name; null in Recent order, which has one group of every row. */
  name: string | null
  rows: OpenTerminal[]
}

/**
 * The rows to show: by workspace in sidebar order, each group's rows in sidebar order; or, in
 * Recent order, every row most recently shown first, then those never shown in sidebar order.
 */
export function switcherGroups(
  rows: readonly OpenTerminal[],
  workspaceNames: ReadonlyMap<string, string>,
  recent: readonly string[],
  order: SwitcherOrder
): SwitcherGroup[] {
  if (rows.length === 0) return []
  if (order === 'recent') {
    const rank = (id: string): number => {
      const at = recent.indexOf(id)
      return at < 0 ? Number.MAX_SAFE_INTEGER : at
    }
    const sorted = rows
      .map((row, at) => ({ row, at }))
      .sort((a, b) => rank(a.row.cardId) - rank(b.row.cardId) || a.at - b.at)
      .map(({ row }) => row)
    return [{ workspaceId: '', name: null, rows: sorted }]
  }
  const groups: SwitcherGroup[] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (last?.workspaceId === row.workspaceId) last.rows.push(row)
    else {
      groups.push({
        workspaceId: row.workspaceId,
        name: workspaceNames.get(row.workspaceId) ?? '',
        rows: [row]
      })
    }
  }
  return groups
}

/**
 * The row picked when the switcher opens, as an index into the shown rows: the most recently shown
 * one that isn't the terminal in view (`currentId`), else the first that isn't; 0 for none.
 */
export function initialPick(
  shown: readonly OpenTerminal[],
  recent: readonly string[],
  currentId: string | null
): number {
  for (const id of recent) {
    if (id === currentId) continue
    const at = shown.findIndex((row) => row.cardId === id)
    if (at >= 0) return at
  }
  const other = shown.findIndex((row) => row.cardId !== currentId)
  return other < 0 ? 0 : other
}

/** The index `step` rows on from `at`, wrapping. */
export function stepPick(at: number, step: number, count: number): number {
  if (count === 0) return 0
  return (((at + step) % count) + count) % count
}

/**
 * The terminal to show once `closedId` closed in its workspace, as a closed browser tab gives way
 * to the one shown before it: the most recently shown other one of that workspace still open
 * (`open`), else null for its board.
 */
export function previousInWorkspace(
  recent: readonly string[],
  closedId: string,
  open: readonly OpenTerminal[],
  workspaceId: string
): string | null {
  for (const id of recent) {
    if (id === closedId) continue
    const row = open.find((r) => r.cardId === id)
    if (row && row.workspaceId === workspaceId) return id
  }
  return null
}
