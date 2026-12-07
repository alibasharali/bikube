import { STALE_CHECK_MS, StaleWorking } from '../../core/stale-working'
import { cardTerminals } from './card-terminals'
import { terminalSession } from './terminal-sessions'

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
  terminals.onActivity((id, activity) => stale.activity(id, activity))
  window.setInterval(() => void stale.check(), STALE_CHECK_MS)
}
