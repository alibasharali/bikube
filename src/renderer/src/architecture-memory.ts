import type { ViewTransform } from '../../core/architecture-draw'
import type { ArchitectureChangesOf } from '../../core/view-memory'

/**
 * What each workspace's architecture view was showing, for the run of the app: the changelog on
 * it, the layer in front, the selected component and each layer's pan and zoom. The view is
 * unmounted whenever another view is in front (a card, the board), so coming back to it from its
 * sidebar row reads this and shows it as it was left, like a window brought back from the Dock.
 * Forgotten when the view is closed. Runtime only.
 */
export interface ArchitectureMemory {
  changes?: ArchitectureChangesOf
  diagramId?: string
  selectedId?: string | null
  /** Each layer's pan and zoom once the user moved it; a layer without one is fitted. */
  transforms: Record<string, ViewTransform>
}

const memory = new Map<string, ArchitectureMemory>()

/** The workspace's memory, made empty the first time. */
export function architectureMemory(workspaceId: string): ArchitectureMemory {
  let own = memory.get(workspaceId)
  if (!own) {
    own = { transforms: {} }
    memory.set(workspaceId, own)
  }
  return own
}

/** The view was closed: the next time it opens fresh. */
export function forgetArchitecture(workspaceId: string): void {
  memory.delete(workspaceId)
}
