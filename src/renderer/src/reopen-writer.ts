import { buildReopenRecord } from '../../core/reopen-record'
import {
  ReopenWriter,
  reopenWriteMode,
  type ReopenWriterStart,
  type ReopenWriteMode
} from '../../core/reopen-writer'
import { splitDirectory } from '../../core/shell-marks'
import { MAIN_PANE } from '../../core/split-tree'
import { NO_VIEWS, type ViewMemory } from '../../core/view-memory'
import { cardPanes, cardTerminals, onQuitSave } from './card-terminals'
import { editorFiles } from './editor-files'
import { reopenPending } from './reopen-pending'
import { settingsStore } from './settings'
import { workspaceStore } from './store'

/** How often the live state is looked at for a change the stores don't announce (a `cd`, a split). */
const CHECK_INTERVAL_MS = 500

/**
 * Each workspace's view and the open Agent setup and Message board rows, as App last told (they
 * are App's state).
 */
let views: ViewMemory = NO_VIEWS
let openSetups: readonly string[] = []
let openBoards: readonly string[] = []
let writer: ReopenWriter | null = null

/** The pane's last reported local directory (#45 D8's rules), undefined when none or SSH. */
function paneDirectory(id: string, paneId: string, host: string | undefined): string | undefined {
  const screen = paneId === MAIN_PANE ? cardTerminals().screen(id) : cardPanes().screen(id, paneId)
  const directory = splitDirectory(screen?.marks.directory(), {
    cardDirectory: '',
    sshHost: host,
    localHostName: window.bikube.hostName
  })
  return directory || undefined
}

/** What is open now, as Reopen at launch's record (#84 D1, D5). */
function buildRecord(): ReturnType<typeof buildReopenRecord> {
  const { workspaces } = workspaceStore.getState()
  const hosts = new Map<string, string | undefined>()
  for (const workspace of workspaces) {
    for (const card of workspace.cards) hosts.set(card.id, card.host ?? workspace.host)
    for (const shell of workspace.shells) hosts.set(shell.id, workspace.host)
  }
  return buildReopenRecord({
    now: Date.now(),
    workspaces,
    isRunning: (id) => cardTerminals().runState(id)?.kind === 'running',
    // Not started yet (#84 D3), or starting: kept as the launch record had it until it runs, so a
    // quit loses nothing (D6).
    pending: (id) => reopenPending().recorded(id),
    layout: (id) => cardPanes().layout(id),
    directory: (id, paneId) => paneDirectory(id, paneId, hosts.get(id)),
    // A local pane that reported no folder keeps the one it started in (D6); an SSH pane's is remote.
    startedIn: (id, paneId) =>
      hosts.get(id) === undefined ? cardPanes().startedIn(id, paneId) : undefined,
    views,
    openSetups,
    openBoards,
    tabs: editorFiles.get(),
    markdownMode: (workspaceId, tabId) => editorFiles.mode(workspaceId, tabId)
  })
}

/** App's views and open Agent setup and Message board rows changed (#84 D1.5): the record follows. */
export function noteReopenViews(
  next: ViewMemory,
  setups: readonly string[],
  boards: readonly string[] = []
): void {
  views = next
  openSetups = setups
  openBoards = boards
  writer?.check()
}

/**
 * Keeps Reopen at launch's record (#84 D6–D8) in main's `bikube-session.json`: written 1 s after
 * the last change to what it holds and once more as the app starts quitting (before main is told
 * the quit saves were sent), never after; deleted instead while the setting is off and its offer
 * was answered. Call once the board and settings have loaded, after the launch read the record,
 * and only once the one-time prompt (D8) is answered when it shows; with `after` the launch's
 * restore (`launchRestored`), it writes nothing, not even at a quit, until that settles (D6).
 */
export function startReopenWriter(options: ReopenWriterStart = {}): void {
  if (writer) return
  const mode = (): ReopenWriteMode => reopenWriteMode(settingsStore.get())
  const keeper = new ReopenWriter({
    build: buildRecord,
    save: (record) => window.bikube.reopen.save(record),
    remove: () => window.bikube.reopen.delete(),
    mode
  })
  writer = keeper
  let lastMode = mode()
  settingsStore.subscribe(() => {
    const next = mode()
    if (next === lastMode) return
    lastMode = next
    keeper.modeChanged()
  })
  workspaceStore.subscribe(() => keeper.check())
  editorFiles.subscribe(() => keeper.check())
  reopenPending().subscribe(() => keeper.check())
  const interval = setInterval(() => keeper.check(), CHECK_INTERVAL_MS)
  onQuitSave(() => {
    clearInterval(interval)
    keeper.quit()
  })
  keeper.start(options)
}
