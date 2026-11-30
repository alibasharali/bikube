/**
 * Reopen at launch's one-time prompt (#84 D8): whether the launch asks, and its count line.
 * Plain TS, no Electron imports.
 */

/**
 * The renderer argument main passes when the prompt must not show: only the development build
 * does, for smoke tests (`BIKUBE_E2E_NO_REOPEN_PROMPT=1`, set by `e2e/launch.ts`), whose restarts
 * would otherwise start behind it.
 */
export const NO_REOPEN_PROMPT_ARG = '--bikube-no-reopen-prompt'

/** What the launch plan reopens (`reopenCounts`). */
export interface ReopenPromptCounts {
  terminals: number
  files: number
}

/**
 * Whether the launch asks: the setting off, never asked, and the record names at least one
 * running terminal or editor tab in a workspace on the board. With no workspace (the first
 * launch's view prompt) the plan holds nothing, so it never shows over that prompt.
 */
export function showReopenPrompt(
  settings: { reopenAtLaunch: boolean; reopenAsked: boolean },
  counts: ReopenPromptCounts,
  skipped: boolean
): boolean {
  if (skipped || settings.reopenAtLaunch || settings.reopenAsked) return false
  return counts.terminals > 0 || counts.files > 0
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** `<n> terminals and <m> files`, each part only when non-zero, singular for 1. */
export function reopenPromptLine(counts: ReopenPromptCounts): string {
  const parts: string[] = []
  if (counts.terminals > 0) parts.push(plural(counts.terminals, 'terminal'))
  if (counts.files > 0) parts.push(plural(counts.files, 'file'))
  return parts.join(' and ')
}
