import {
  planReopen,
  type ReopenPlan,
  type ReopenRecord,
  type ReopenWorkspacePlan
} from '../../core/reopen-record'
import { reopenLaunch } from '../../core/reopen-launch'
import { startCard } from './card-actions'
import { onQuitSave } from './card-terminals'
import { draftsRestored } from './editor-drafts'
import { editorFiles } from './editor-files'
import { reopenPending } from './reopen-pending'
import { showReopenedView } from './reopen-views'
import { settingsStore } from './settings'
import { workspaceStore } from './store'

/**
 * Reopen at launch (#84 D9): the record of what was open when Bikube last ran, read once at launch
 * (after the board and settings loaded, before the writer's first save and the first autostart),
 * and the launch plan applied from it: every reopened terminal pending (`reopen-pending.ts`), the
 * views and tabs back, and only the terminal in focus started (D3).
 */

/** The record read at this launch; null with none, or once applied or dropped. */
let launchRecord: ReopenRecord | null = null
let read = false

/**
 * Reads the previous run's record from main, once. Call before `startReopenWriter`, whose first
 * save would replace it (it waits for the restore, D6), and before the first render (autostart
 * shells start there).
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

/** Adds temporary shell `name` again in `directory` (D1.3), not started; its id, or null. */
function addTemporary(
  workspaceId: string,
  name: string,
  directory: string | undefined
): string | null {
  const added = workspaceStore.createTemporaryShell(workspaceId, '', {
    name,
    ...(directory !== undefined && { directory })
  })
  return added.ok ? added.value.id : null
}

const workspaceExists = (workspaceId: string): boolean =>
  workspaceStore.getState().workspaces.some((w) => w.id === workspaceId)

/**
 * What the workspaces showed (D1.5, D9), once every reopened terminal is pending: each Agent setup
 * row, an Agent setup or card view at once (a pending terminal's view stays, and starts it when
 * shown, D3; a temporary shell's by its new id), and a file editor view once its tabs are back
 * (after the drafts, which win, D11).
 */
function showWorkspaces(
  workspaces: readonly ReopenWorkspacePlan[],
  ids: ReadonlyMap<string, string>
): Promise<void> {
  for (const { workspaceId, agentSetupOpen, messagesOpen, view } of workspaces) {
    if (agentSetupOpen) showReopenedView({ kind: 'agentSetupRow', workspaceId })
    if (messagesOpen) showReopenedView({ kind: 'messagesRow', workspaceId })
    if (view?.kind === 'agentSetup' || view?.kind === 'messages')
      showReopenedView({ kind: 'view', workspaceId, view })
    if (view?.kind === 'card') {
      const cardId = ids.get(view.cardId) ?? view.cardId
      showReopenedView({ kind: 'view', workspaceId, view: { kind: 'card', cardId } })
    }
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
 * Applies the launch plan once (D9; S4's Reopen calls this too): every reopened terminal listed
 * pending (a temporary shell added again by name and folder, D1.3, not started), what each
 * workspace shows, then only the terminal in focus started (D3), as an open from the board starts
 * it (D1.1, D1.2), its layout back once it spawned (D1.4). A card that was in its own window
 * comes back on the board (D2). Resolves with the temporary shells' new ids by their old.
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
  let tabs: Promise<void> = Promise.resolve()
  const ids = await reopenLaunch(plan, {
    cancelled: () => quitting,
    isDirectory: (path) => window.bikube.fs.isDirectory(path).catch(() => false),
    addTemporary,
    pend: (workspaceId, entry) => reopenPending().add(workspaceId, entry),
    showViews: (temporaryIds) => {
      tabs = showWorkspaces(plan.workspaces, temporaryIds).catch((err: unknown) => {
        console.error('views not reopened:', err)
      })
    },
    start: (workspaceId, id) => startCard(workspaceId, id)
  })
  await tabs
  return ids
}

/** The writer waits at most this long for a launch's restore (D6): main may never answer. */
const RESTORE_HOLD_MS = 15_000

/**
 * Settles once a launch's restore is over (its views, tabs, Agent setup rows and pending
 * terminals back, D6), after App has taken the views, or after `RESTORE_HOLD_MS`: the writer's
 * `after`, so nothing replaces the launch record before what it holds is back.
 */
export function launchRestored(restore: Promise<unknown>): Promise<void> {
  const settled = restore.then(
    () => undefined,
    (err: unknown) => console.error('reopen not applied:', err)
  )
  const cap = new Promise<void>((resolve) => setTimeout(resolve, RESTORE_HOLD_MS))
  // A turn more, so App's effects have told the writer the views it was handed.
  return Promise.race([settled, cap]).then(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

/**
 * At launch: reopens what was open while Reopen at launch is on (D9); otherwise nothing yet.
 * Settles once that restore is over (`launchRestored`), at once when nothing is reopened.
 */
export function reopenAtLaunch(): Promise<void> {
  if (!settingsStore.get().reopenAtLaunch) return Promise.resolve()
  return launchRestored(reopenFromLaunchRecord())
}
