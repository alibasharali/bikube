/**
 * Asking App to show a workspace's architecture diagram, from anywhere in the page (the Agent
 * tab's View changelog lives in the side panel): with `changes`, the changelog of what the agent
 * of that card or shell changed in that view.
 */
import type { ArchitectureChangesOf } from '../../core/view-memory'

export interface ArchitectureRequest {
  workspaceId: string
  changes?: ArchitectureChangesOf
}

type Listener = (request: ArchitectureRequest) => void
const listeners = new Set<Listener>()

export function showArchitecture(request: ArchitectureRequest): void {
  for (const listener of [...listeners]) listener(request)
}

export function onShowArchitecture(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
