/**
 * Reopen at launch's starts (#84 D1, D3, D4): the plan's terminals started one at a time, each
 * start awaited (spawned or failed) before the next. Plain TS: the renderer injects how a card,
 * named shell or Orchestrator starts and how a temporary shell is made again.
 */
import {
  runStartQueue,
  type ReopenKind,
  type ReopenRunning,
  type ReopenStart
} from './reopen-record'

export interface ReopenStartDeps {
  /** True once nothing more may start (the app quitting, whose stops must stay stopped). */
  cancelled?(): boolean
  /** Whether the card's, shell's or Orchestrator's main pane runs now (an autostart shell may). */
  isRunning(id: string): boolean
  /** True only for an existing directory (main checks it). */
  isDirectory(path: string): Promise<boolean>
  /**
   * Starts a card, named shell or Orchestrator as an open from the board would; settles once its
   * shell has spawned or its start failed.
   */
  start(workspaceId: string, id: string, kind: Exclude<ReopenKind, 'temporary'>): Promise<unknown>
  /**
   * Adds a temporary shell named `name` (when still free) started in `directory`, else the
   * workspace folder, typing nothing (D1.3); settles with its new id once it spawned or failed,
   * null when none could be added.
   */
  startTemporary(
    workspaceId: string,
    name: string,
    directory: string | undefined
  ): Promise<string | null>
  /**
   * Runs after a terminal's start settled (or for one already running), before the next start
   * (D1.4, D3): its extra panes and its workspace's card view. `id` is its id now, a temporary
   * shell's new one.
   */
  afterStart?(workspaceId: string, entry: ReopenRunning, id: string): Promise<unknown>
}

/**
 * Runs the plan's starts in order (D3): one at a time, a failed one not stopping the rest, one
 * already running (an autostart shell, #42-era rule) not started twice; each followed by
 * `afterStart` before the next. Resolves with each temporary shell's new id by the id the record
 * had for it.
 */
export async function runReopenStarts(
  starts: readonly ReopenStart[],
  deps: ReopenStartDeps
): Promise<Map<string, string>> {
  const temporaryIds = new Map<string, string>()
  await runStartQueue(starts, async ({ workspaceId, entry }) => {
    if (deps.cancelled?.()) return
    if (entry.kind !== 'temporary') {
      if (!deps.isRunning(entry.id)) await deps.start(workspaceId, entry.id, entry.kind)
      await deps.afterStart?.(workspaceId, entry, entry.id)
      return
    }
    const directory =
      entry.directory !== undefined && (await deps.isDirectory(entry.directory))
        ? entry.directory
        : undefined
    if (deps.cancelled?.()) return
    const id = await deps.startTemporary(workspaceId, entry.name ?? '', directory)
    if (id === null) return
    temporaryIds.set(entry.id, id)
    await deps.afterStart?.(workspaceId, entry, id)
  })
  return temporaryIds
}
