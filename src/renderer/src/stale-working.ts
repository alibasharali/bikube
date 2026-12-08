import type { Activity } from '../../core/activity'
import { STALE_CHECK_MS, StaleWorking } from '../../core/stale-working'
import { cardTerminals } from './card-terminals'
import { terminalSession } from './terminal-sessions'

let watcher: StaleWorking | null = null

/** Every `board activity` set, the same value too (`listenForBoardRequests`). */
export function noteActivitySet(id: string, activity: Activity | null): void {
  watcher?.set(id, activity)
}

/** Clears a `working` that no hook ended once its transcript says the turn is over. */
export function startStaleWorking(): void {
  const terminals = cardTerminals()
  const stale = new StaleWorking({
    now: () => Date.now(),
    sessionOf: terminalSession,
    turnEnded: (sessionId) => window.bikube.agentTab.turnEnded(sessionId),
    clear: (id) => {
      if (terminals.status(id)?.activity === 'working') terminals.setActivity(id, null)
    }
  })
  watcher = stale
  terminals.onActivity((id, activity) => stale.activity(id, activity))
  window.setInterval(() => void stale.check(), STALE_CHECK_MS)
}
