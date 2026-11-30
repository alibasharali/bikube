import { useSyncExternalStore } from 'react'
import { reopenCounts } from '../../core/reopen-record'
import { showReopenPrompt, type ReopenPromptCounts } from '../../core/reopen-prompt'
import { dropLaunchRecord, launchPlan, reopenFromLaunchRecord } from './reopen-launch'
import { startReopenWriter } from './reopen-writer'
import { settingsStore } from './settings'

/**
 * Reopen at launch's one-time prompt (#84 D8): asked at a launch with the setting off and never
 * asked, when the record names something on the board. While it is open nothing in D1 starts,
 * autostart shells wait (App), and the record isn't written, so a quit or crash with
 * the prompt still open keeps the record to offer at the next launch.
 */

export type ReopenAnswer = 'reopen' | 'notNow' | 'never'

/** What the open prompt offers; null once answered, or when it never asked. */
let pending: ReopenPromptCounts | null = null
const listeners = new Set<() => void>()

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * At launch, after the launch record was read (D9): opens the prompt when it applies and returns
 * true; otherwise false, and the caller starts the writer as usual.
 */
export function askReopenAtLaunch(): boolean {
  const plan = launchPlan()
  const counts = plan ? reopenCounts(plan) : { terminals: 0, files: 0 }
  const skipped = window.bikube?.noReopenPrompt ?? false
  if (!showReopenPrompt(settingsStore.get(), counts, skipped)) return false
  pending = counts
  return true
}

/** The open prompt's counts, null while none shows. */
export function useReopenPrompt(): ReopenPromptCounts | null {
  return useSyncExternalStore(subscribe, () => pending)
}

/**
 * The prompt's answer. Reopen turns the setting on and reopens now (D1); Not now reopens nothing
 * and keeps the record on disk until this run has something to offer; Don't ask again deletes it
 * (the writer starts in delete mode) and never asks again.
 */
export function answerReopenPrompt(answer: ReopenAnswer): void {
  if (pending === null) return
  pending = null
  if (answer === 'reopen') {
    settingsStore.update({ reopenAtLaunch: true, reopenAsked: true })
    // The writer keeps the launch record as it is until the reopen settles (D6).
    startReopenWriter({ until: reopenFromLaunchRecord() })
  } else if (answer === 'notNow') {
    dropLaunchRecord()
    startReopenWriter({ keepUntilContent: true })
  } else {
    settingsStore.update({ reopenAsked: true })
    dropLaunchRecord()
    startReopenWriter()
  }
  for (const listener of listeners) listener()
}
