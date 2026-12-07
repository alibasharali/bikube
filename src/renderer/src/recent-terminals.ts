import { noteShown } from '../../core/switcher'

/**
 * The terminals shown at full size in the main window, most recent first, with when each was last
 * shown: the session switcher's order and the terminal a closed one gives way to. Runtime only.
 */
let recent: readonly string[] = []
const shownAt = new Map<string, number>()

/** The terminal is shown now. */
export function noteTerminalShown(id: string): void {
  if (recent[0] !== id) recent = noteShown(recent, id)
  shownAt.set(id, Date.now())
}

/** The ids, most recently shown first. */
export function recentTerminals(): readonly string[] {
  return recent
}

/** When the terminal was last shown, in ms; undefined when never in this run. */
export function lastShownAt(id: string): number | undefined {
  return shownAt.get(id)
}
