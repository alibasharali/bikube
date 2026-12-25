import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { followAppFont } from './app-font'
import { installHoverHints } from './hover-hints'
import { applyLaunchAppTheme, followAppTheme } from './app-theme'
import { startAttention } from './attention'
import { startExtras } from './extras'
import { startAutoMoves } from './auto-move'
import { startStaleWorking } from './stale-working'
import { startSubagents } from './subagents'
import { startTemporaryShells } from './temporary-shells'
import { startInstalledAgents } from './installed-agents'
import { startInstalledEditors } from './installed-editors'
import { listenForBoardRequests } from './board-requests'
import { startMessageBoards } from './message-boards'
import { startMessageClocks } from './message-clocks'
import { startTranscriptBackups } from './transcript-backups'
import { startEditorDrafts } from './editor-drafts'
import { startReopenWriter } from './reopen-writer'
import { readLaunchRecord, reopenAtLaunch } from './reopen-launch'
import { askReopenAtLaunch } from './reopen-prompt'
import { loadWorkflows, startWorkflowScheduler } from './workflows'
import { loadNotifications, startNotificationButtons } from './notifications'
import { loadGhosttyConfig } from './ghostty'
import { loadHomeDir } from './home'
import { loadSettingsStore, settingsStore } from './settings'
import { loadSymbolsFont } from './symbols-font'
import { loadWorkspaceStore } from './store'
import { listenForSyncBoards, loadSyncStatus, receiveSyncBoards } from './sync'

// The App theme before anything else, so the first paint already shows it (#64 D7).
applyLaunchAppTheme()
// Every `title` shows as Bikube's own hint, at once (never in smoke tests, which read them).
if (!window.bikube.nativeTitles) installHoverHints(document)

// Boards from the sync folder are received from the start, so one sent while loading isn't lost.
receiveSyncBoards()

// The saved board, the settings and the sync status are loaded before the first render, so the
// app opens on them (#8 D5, D10; #10 D6; #13 D13).
// The Ghostty colours (when used) and the symbols font are ready before any terminal draws, since
// xterm caches the glyphs it draws first.
void Promise.all([
  loadWorkspaceStore(),
  loadSettingsStore().then(() => loadGhosttyConfig(settingsStore.get())),
  loadSyncStatus(),
  loadSymbolsFont(),
  loadHomeDir(),
  // Reopen at launch's record from the last run (#84 D9), read before the writer's first save.
  readLaunchRecord(),
  // This machine's workflows and notifications.
  loadWorkflows(),
  loadNotifications()
]).then(() => {
  followAppTheme()
  followAppFont()
  startExtras()
  listenForBoardRequests()
  startMessageBoards()
  startMessageClocks()
  startTranscriptBackups()
  startEditorDrafts()
  listenForSyncBoards()
  startAttention()
  startInstalledAgents()
  startInstalledEditors()
  startAutoMoves()
  startStaleWorking()
  startSubagents()
  startTemporaryShells()
  startWorkflowScheduler()
  startNotificationButtons()
  const asking = askReopenAtLaunch()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
  // What was open when Bikube last ran comes back, only the terminal in focus started (#84 D3, D9).
  const restored = reopenAtLaunch()
  // Reopen at launch's record (#84 D6), kept once that is back (so a quit meanwhile keeps the
  // launch record), or once its one-time prompt (D8) is answered: until then the record from the
  // last run stays as it is.
  if (!asking) startReopenWriter({ after: restored })
})
