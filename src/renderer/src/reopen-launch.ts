import { planReopen, type ReopenPlan, type ReopenRecord } from '../../core/reopen-record'
import { runReopenStarts } from '../../core/reopen-launch'
import { startForBoard } from './board-starts'
import { cardTerminals, onQuitSave } from './card-terminals'
import { settingsStore } from './settings'
import { workspaceStore } from './store'

/**
 * Reopen at launch (#84 D9): the record of what was open when Bikube last ran, read once at launch
 * (after the board and settings loaded, before the writer's first save and the first autostart),
 * and the launch plan applied from it.
 */

/** The record read at this launch; null with none, or once applied or dropped. */
let launchRecord: ReopenRecord | null = null
let read = false

/**
 * Reads the previous run's record from main, once. Call before `startReopenWriter`, whose first
 * save would replace it, and before the first render (autostart shells start there).
 */
export async function readLaunchRecord(): Promise<void> {
  if (read) return
  read = true
  try {
    launchRecord = await window.bikube.reopen.read()
  } catch {
    launchRecord = null
  }
}

/** The launch record planned against the board as it is now (D2), null with no record. */
export function launchPlan(): ReopenPlan | null {
  if (!launchRecord) return null
  const { workspaces, activeId } = workspaceStore.getState()
  return planReopen(launchRecord, { activeWorkspaceId: activeId, workspaces })
}

/** Set as the app starts quitting: the shells main stops then are never started again (D6). */
let quitting = false
let watchingQuit = false

const isRunning = (id: string): boolean => cardTerminals().runState(id)?.kind === 'running'

/** Adds temporary shell `name` again in `directory` (D1.3) and starts it; its id, or null. */
async function startTemporary(
  workspaceId: string,
  name: string,
  directory: string | undefined
): Promise<string | null> {
  const added = workspaceStore.createTemporaryShell(workspaceId, '', {
    name,
    ...(directory !== undefined && { directory })
  })
  if (!added.ok) return null
  await startForBoard(workspaceId, added.value.id)
  return added.value.id
}

/**
 * Applies the launch plan once (D9; S4's Reopen calls this too): what each workspace shows first,
 * then D3's starts, one at a time, each awaited until its shell spawned or its start failed, as
 * `board start` waits (cards as an open from the board starts them, D1.1; named shells and the
 * Orchestrator, D1.2; temporary shells by name and folder, D1.3). A card that was in its own
 * window comes back on the board (D2). Resolves with the temporary shells' new ids by their old.
 */
export async function reopenFromLaunchRecord(): Promise<Map<string, string>> {
  const plan = launchPlan()
  launchRecord = null
  if (!plan) return new Map()
  if (!watchingQuit) {
    watchingQuit = true
    onQuitSave(() => {
      quitting = true
    })
  }
  // Views, Agent setup rows and editor tabs (`plan.workspaces`) are applied here, before any start
  // (#84 S3); each started terminal's extra panes follow its main pane's start.
  return runReopenStarts(plan.starts, {
    cancelled: () => quitting,
    isRunning,
    isDirectory: (path) => window.bikube.fs.isDirectory(path).catch(() => false),
    start: (workspaceId, id) => startForBoard(workspaceId, id),
    startTemporary
  })
}

/** At launch: reopens what was open while Reopen at launch is on (D9); otherwise nothing yet. */
export function reopenAtLaunch(): void {
  if (!settingsStore.get().reopenAtLaunch) return
  void reopenFromLaunchRecord()
}
