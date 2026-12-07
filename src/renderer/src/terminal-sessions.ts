import { findTerminalCard } from '../../core/orchestrator'
import { shellAgent } from './shell-agents'
import { workspaceStore } from './store'

/**
 * A card's, shell's or Orchestrator's Claude Code session, as `board session .` last set it;
 * undefined for none. Every card has a session id from its creation: only one Claude Code
 * reported (`claudeStarted`) names a conversation.
 */
export function terminalSession(id: string): string | undefined {
  const shell = shellAgent(id)?.sessionId
  if (shell !== undefined) return shell
  for (const workspace of workspaceStore.getState().workspaces) {
    const card = findTerminalCard(workspace, id)
    if (card) return card.claudeStarted ? card.agentSessionId || undefined : undefined
  }
  return undefined
}
