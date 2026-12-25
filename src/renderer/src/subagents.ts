import { useEffect, useState, useSyncExternalStore } from 'react'
import type { RunningSubagent } from '../../core/agent-tab'
import {
  MAIN_VIEW,
  readAgentList,
  showAgent,
  titleNames,
  type AgentListTerminal,
  type AgentTarget
} from '../../core/claude-agent-list'
import { cardTerminals, claudeCodeTerminals, type XtermScreen } from './card-terminals'
import { terminalSession } from './terminal-sessions'
import { anyWindowFocused } from './window-focus'

/**
 * The subagents each terminal's Claude Code is running, for the sidebar's rows under it, and the
 * switch of Claude Code's own view to one. Runtime only.
 */

/** How often the running sessions' transcripts are asked about, focused and not. */
const POLL_MS = 1500
const UNFOCUSED_POLL_MS = 5000
/** How often the open terminal's screen is read for the agent in view. */
const VIEW_MS = 500

const NONE: readonly RunningSubagent[] = []
const running = new Map<string, readonly RunningSubagent[]>()
const listeners = new Set<() => void>()

/**
 * When each terminal's present `claude` started, and on which screen. A subagent from before it
 * died with the `claude` that ran it, though a resumed transcript never says so.
 */
const starts = new Map<string, { screen: XtermScreen; at: number }>()

/** The terminals running Claude Code when `noteStarts` last looked. */
let active: ReadonlySet<string> = new Set()

function noteStarts(): void {
  for (const cardId of claudeCodeTerminals.snapshot()) {
    const screen = cardTerminals().screen(cardId)
    const known = starts.get(cardId)
    if (!screen || active.has(cardId)) continue
    // Back from an editor it opened, not started anew: its command never ended.
    const same =
      known?.screen === screen &&
      screen.marks.prompts().length > 0 &&
      !screen.marks.commands().some((command) => (command.end ?? 0) > known.at)
    if (!same) starts.set(cardId, { screen, at: Date.now() })
  }
  active = claudeCodeTerminals.snapshot()
}
function set(cardId: string, next: readonly RunningSubagent[]): boolean {
  const last = running.get(cardId) ?? NONE
  if (last.length === next.length && last.every((s, i) => s.id === next[i].id)) return false
  if (next.length === 0) running.delete(cardId)
  else running.set(cardId, next)
  return true
}

async function readAll(): Promise<void> {
  const ids = [...claudeCodeTerminals.snapshot()]
  const reads = await Promise.all(
    ids.map(async (cardId): Promise<[string, readonly RunningSubagent[]]> => {
      const session = terminalSession(cardId)
      if (session === undefined) return [cardId, NONE]
      const since = starts.get(cardId)?.at ?? 0
      const found = await window.bikube.agentTab.subagents(session).catch(() => NONE)
      return [cardId, found.filter((s) => s.startedAt === null || s.startedAt >= since)]
    })
  )
  const still = claudeCodeTerminals.snapshot()
  let changed = false
  for (const [cardId, found] of reads) {
    if (still.has(cardId) && set(cardId, found)) changed = true
  }
  if (changed) for (const listener of [...listeners]) listener()
}

/** Follows every terminal running Claude Code from now on. */
export function startSubagents(): void {
  const poll = (): void => {
    void readAll().finally(() => setTimeout(poll, anyWindowFocused() ? POLL_MS : UNFOCUSED_POLL_MS))
  }
  claudeCodeTerminals.subscribe(() => {
    noteStarts()
    // A `claude` that ended takes its subagents with it.
    let changed = false
    for (const cardId of [...running.keys()]) {
      if (!active.has(cardId)) changed = set(cardId, NONE) || changed
    }
    if (changed) for (const listener of [...listeners]) listener()
  })
  noteStarts()
  poll()
}

/** The subagents running in the terminal's main pane, oldest first, live. */
export function useSubagents(cardId: string): readonly RunningSubagent[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => running.get(cardId) ?? NONE
  )
}

const linesOf = (cardId: string): string[] => cardTerminals().screen(cardId)?.screen().lines ?? []

/** The subagent whose conversation the terminal's Claude Code shows now, or null. */
function viewedSubagent(cardId: string): string | null {
  const list = readAgentList(linesOf(cardId))
  if (!list || list.viewed === null || list.viewed === MAIN_VIEW) return null
  const subagents = running.get(cardId) ?? NONE
  const { title, viewed } = list
  if (title === null) return subagents[viewed]?.id ?? null
  const named = subagents.filter((s) => titleNames(title, s.description ?? s.name))
  return (named.find((s) => s === subagents[viewed]) ?? named[0])?.id ?? null
}

/** `viewedSubagent`, live while `follow` (the terminal is open and has subagents). */
export function useViewedSubagent(cardId: string, follow: boolean): string | null {
  const [viewed, setViewed] = useState<string | null>(null)
  useEffect(() => {
    if (!follow) return
    const read = (): void => setViewed(viewedSubagent(cardId))
    read()
    const timer = setInterval(read, VIEW_MS)
    return () => clearInterval(timer)
  }, [cardId, follow])
  return follow ? viewed : null
}

/** Each terminal's switches run one at a time, only the last one asked for of those waiting. */
const switches = new Map<string, Promise<unknown>>()
const wanted = new Map<string, symbol>()

function switchTo(cardId: string, target: AgentTarget | 'main'): void {
  const screen = cardTerminals().screen(cardId)
  if (!screen) return
  const ask = Symbol()
  wanted.set(cardId, ask)
  const here = (): boolean => cardTerminals().screen(cardId) === screen
  const terminal: AgentListTerminal = {
    lines: () => screen.screen().lines,
    mouse: () => screen.takesMouse(),
    type: (data) => {
      if (here()) screen.type(data)
    },
    wait: (ms) => new Promise((done) => setTimeout(() => done(here()), ms))
  }
  const run = (switches.get(cardId) ?? Promise.resolve()).then(async () => {
    if (wanted.get(cardId) !== ask || !here()) return
    await showAgent(terminal, target)
    if (wanted.get(cardId) === ask) wanted.delete(cardId)
  })
  switches.set(
    cardId,
    run.catch(() => undefined)
  )
  // Its row took the keyboard: the terminal has it back, as after opening one.
  screen.focus()
}

/** Switches the terminal's Claude Code, just opened, to the subagent's conversation. */
export function showSubagent(cardId: string, subagentId: string): void {
  const subagents = running.get(cardId) ?? NONE
  const place = subagents.findIndex((s) => s.id === subagentId)
  if (place === -1) return
  switchTo(cardId, { place, description: subagents[place].description })
}

/** Back to the session's own conversation, if a subagent's is in view or on its way. */
export function showMainAgent(cardId: string): void {
  const list = readAgentList(linesOf(cardId))
  if (wanted.has(cardId) || (list !== null && list.viewed !== MAIN_VIEW)) switchTo(cardId, 'main')
}
