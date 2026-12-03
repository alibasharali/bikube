import { findTerminalCard } from '../../core/orchestrator'
import { STALE_CHECK_MS, StaleWorking } from '../../core/stale-working'
import { cardTerminals } from './card-terminals'
import { shellAgent } from './shell-agents'
import { workspaceStore } from './store'

/** A card's, shell's or Orchestrator's Claude Code session, as `board session .` last set it. */
function sessionOf(id: string): string | undefined {
  const shell = shellAgent(id)?.sessionId
  if (shell !== undefined) return shell
  for (const workspace of workspaceStore.getState().workspaces) {
    const card = findTerminalCard(workspace, id)
    if (card) return card.agentSessionId || undefined
  }
  return undefined
}

/** Clears a `working` that no hook ended once its transcript says the turn is over. */
export function startStaleWorking(): void {
  const terminals = cardTerminals()
  const stale = new StaleWorking({
    now: () => Date.now(),
    sessionOf,
    turnEnded: (sessionId) => window.bikube.agentTab.turnEnded(sessionId),
    clear: (id) => {
      if (terminals.status(id)?.activity === 'working') terminals.setActivity(id, null)
    }
  })
  terminals.onActivity((id, activity) => stale.activity(id, activity))
  window.setInterval(() => void stale.check(), STALE_CHECK_MS)
}
