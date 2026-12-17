import { useEffect, useState } from 'react'
import type { AgentSummary } from '../../core/agent-summary'
import type { AgentSummaryRead } from '../../core/agent-tab'

/** How long after an answer the summary is asked for again while it shows (#75 D5). */
const POLL_MS = 1000

/** What the tab shows from main's answers: the last summary is kept below an error (D12). */
export type Shown =
  | { state: 'none' }
  | { state: 'conversation'; summary: AgentSummary }
  | { state: 'error'; reason: string; summary?: AgentSummary }

/**
 * Main's answers for this folder and session (a shell's by the session alone, D3a), asked again
 * 1 s after each answer (D5) while mounted; an `unchanged` answer changes nothing. Undefined
 * until the first answer.
 */
export function useAgentSummary(
  folder: string | null,
  sessionId: string | null,
  shell: boolean
): Shown | undefined {
  const [answer, setAnswer] = useState<{ key: string; shown: Shown }>()
  const key =
    folder !== null && sessionId !== null ? `${shell ? 'shell' : folder}\0${sessionId}` : null
  useEffect(() => {
    if (folder === null || sessionId === null || key === null) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let version: number | undefined
    let last: AgentSummary | undefined
    const ask = (): void => {
      const request = shell
        ? window.bikube.agentTab.sessionSummary(sessionId, version)
        : window.bikube.agentTab.summary(folder, sessionId, version)
      void request
        .catch((): AgentSummaryRead => ({ state: 'error', reason: 'request failed' }))
        .then((read) => {
          if (!current) return
          if (read.state === 'conversation') {
            version = read.version
            last = read.summary
            setAnswer({ key, shown: { state: 'conversation', summary: read.summary } })
          } else if (read.state === 'none') {
            version = undefined
            last = undefined
            setAnswer({ key, shown: { state: 'none' } })
          } else if (read.state === 'error') {
            version = undefined
            setAnswer({ key, shown: { state: 'error', reason: read.reason, summary: last } })
          }
          timer = setTimeout(ask, POLL_MS)
        })
    }
    ask()
    return () => {
      current = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [folder, sessionId, shell, key])
  return answer && answer.key === key ? answer.shown : undefined
}
