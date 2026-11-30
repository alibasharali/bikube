import {
  planReopen,
  type ReopenLayout,
  type ReopenPlan,
  type ReopenRecord,
  type ReopenRunning,
  type ReopenWorkspacePlan
} from '../../core/reopen-record'
import { runReopenStarts } from '../../core/reopen-launch'
import { startForBoard } from './board-starts'
import { cardPanes, cardTerminals, onQuitSave } from './card-terminals'
import { draftsRestored } from './editor-drafts'
import { editorFiles } from './editor-files'
import { findTerminalIn } from './orchestrator'
import { showReopenedView } from './reopen-views'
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

/** The prompt's Not now or Don't ask again (S4, D8): this launch reopens nothing. */
export function dropLaunchRecord(): void {
  launchRecord = null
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

const workspaceExists = (workspaceId: string): boolean =>
  workspaceStore.getState().workspaces.some((w) => w.id === workspaceId)

/**
 * What the workspaces showed (D1.5, D9), before any start: each Agent setup row, an Agent setup
 * view at once and a file editor view once its tabs are back (after the drafts, which win, D11).
 * A card view waits for its terminal's start (`afterStart`), since a Stopped card's view closes.
 */
function showWorkspaces(workspaces: readonly ReopenWorkspacePlan[]): Promise<void> {
  for (const { workspaceId, agentSetupOpen, view } of workspaces) {
    if (agentSetupOpen) showReopenedView({ kind: 'agentSetupRow', workspaceId })
    if (view?.kind === 'agentSetup') showReopenedView({ kind: 'view', workspaceId, view })
  }
  return draftsRestored().then(async () => {
    for (const { workspaceId, tabs, view } of workspaces) {
      if (!tabs || !workspaceExists(workspaceId)) continue
      try {
        await editorFiles.restoreTabs(workspaceId, tabs)
      } catch (err) {
        console.error('tabs not reopened:', err)
        continue
      }
      if (view?.kind === 'files' && workspaceExists(workspaceId)) {
        showReopenedView({ kind: 'view', workspaceId, view })
      }
    }
  })
}

/**
 * After a terminal's start (D1.4, D1.5, D3): its workspace's card view when it was the one shown,
 * then its extra panes, each started in turn in its folder, before the next terminal starts.
 */
async function afterStart(
  workspaceId: string,
  entry: ReopenRunning,
  id: string,
  views: ReadonlyMap<string, string>
): Promise<void> {
  if (views.get(workspaceId) === entry.id) {
    showReopenedView({ kind: 'view', workspaceId, view: { kind: 'card', cardId: id } })
  }
  if (entry.layout && isRunning(id)) await restorePanes(workspaceId, id, entry.layout)
}

async function restorePanes(workspaceId: string, id: string, layout: ReopenLayout): Promise<void> {
  const card = findTerminalIn(workspaceId, id)
  if (card) await cardPanes().restore(card, layout)
}

/**
 * Applies the launch plan once (D9; S4's Reopen calls this too): what each workspace shows first,
 * then D3's starts, one at a time, each awaited until its shell spawned or its start failed (and
 * then its card view and extra panes, D1.4), as `board start` waits (cards as an open from the
 * board starts them, D1.1; named shells and the Orchestrator, D1.2; temporary shells by name and
 * folder, D1.3). A card that was in its own window comes back on the board (D2). Resolves with
 * the temporary shells' new ids by their old, once the tabs are back and every start is done,
 * skipped or cancelled (the writer saves nothing until then, D6).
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
  const tabs = showWorkspaces(plan.workspaces).catch((err: unknown) => {
    console.error('views not reopened:', err)
  })
  const cardViews = new Map<string, string>()
  for (const { workspaceId, view } of plan.workspaces) {
    if (view?.kind === 'card') cardViews.set(workspaceId, view.cardId)
  }
  const starts = runReopenStarts(plan.starts, {
    cancelled: () => quitting,
    isRunning,
    isDirectory: (path) => window.bikube.fs.isDirectory(path).catch(() => false),
    // One deleted or removed by sync meanwhile is skipped, never waited for (D2).
    start: (workspaceId, id) =>
      findTerminalIn(workspaceId, id) ? startForBoard(workspaceId, id) : Promise.resolve(),
    startTemporary,
    afterStart: (workspaceId, entry, id) => afterStart(workspaceId, entry, id, cardViews)
  })
  const [temporaryIds] = await Promise.all([starts, tabs])
  return temporaryIds
}

/**
 * At launch: reopens what was open while Reopen at launch is on (D9); otherwise nothing yet.
 * Returns the reopen while one runs, settling once it is over, for the writer to wait on (D6).
 */
export function reopenAtLaunch(): Promise<unknown> | undefined {
  if (!settingsStore.get().reopenAtLaunch) return undefined
  return reopenFromLaunchRecord()
}
