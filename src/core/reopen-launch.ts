/**
 * Reopen at launch's launch step (#84 D1, D3, D9): every reopened terminal listed as pending (a
 * temporary shell added again by name, not started), the workspaces' views shown, then only the
 * terminal in focus started. Plain TS: the renderer injects how a terminal is listed, added and
 * started.
 */
import type { ReopenPlan, ReopenRunning } from './reopen-record'

export interface ReopenLaunchDeps {
  /** True once nothing more may happen (the app quitting, whose stops must stay stopped). */
  cancelled?(): boolean
  /** True only for an existing directory (main checks it). */
  isDirectory(path: string): Promise<boolean>
  /**
   * Adds temporary shell `name` again (D1.3) in `directory`, else the workspace folder, without
   * starting it; its id, or null when none could be added.
   */
  addTemporary(workspaceId: string, name: string, directory: string | undefined): string | null
  /** Lists the terminal as pending (D3), `entry.id` its id now (a temporary shell's new one). */
  pend(workspaceId: string, entry: ReopenRunning): void
  /**
   * Shows what each workspace showed (D1.5), once every pending terminal is listed, so a view of
   * one stays; `ids` maps each temporary shell's recorded id to its new one.
   */
  showViews(ids: ReadonlyMap<string, string>): void
  /** Starts the terminal in focus (D3) as an open from the board would. */
  start(workspaceId: string, id: string): void
}

/**
 * Applies the plan's terminals (D3, D9): every card, named shell and Orchestrator listed pending at
 * once (so the record written meanwhile keeps them, D6), then each temporary shell's folder
 * checked (still an existing directory, else the workspace folder) and the shell added again and
 * listed, then the views shown and the terminal in focus, alone, started. Resolves with each
 * temporary shell's new id by the id the record had for it.
 */
export async function reopenLaunch(
  plan: ReopenPlan,
  deps: ReopenLaunchDeps
): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  for (const { workspaceId, entry } of plan.terminals) {
    if (entry.kind !== 'temporary') deps.pend(workspaceId, entry)
  }
  const folders = await Promise.all(
    plan.terminals.map(async ({ entry }) =>
      entry.kind === 'temporary' &&
      entry.directory !== undefined &&
      (await deps.isDirectory(entry.directory))
        ? entry.directory
        : undefined
    )
  )
  if (deps.cancelled?.()) return ids
  plan.terminals.forEach(({ workspaceId, entry }, i) => {
    if (entry.kind !== 'temporary') return
    const directory = folders[i]
    const id = deps.addTemporary(workspaceId, entry.name ?? '', directory)
    if (id === null) return
    ids.set(entry.id, id)
    const pending: ReopenRunning = { ...entry, id }
    delete pending.directory
    if (directory !== undefined) pending.directory = directory
    deps.pend(workspaceId, pending)
  })
  deps.showViews(ids)
  const { focus } = plan
  if (focus) {
    const id = ids.get(focus.entry.id) ?? focus.entry.id
    if (focus.entry.kind !== 'temporary' || ids.has(focus.entry.id))
      deps.start(focus.workspaceId, id)
  }
  return ids
}
