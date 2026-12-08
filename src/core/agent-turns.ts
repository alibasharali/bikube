/**
 * `board turns`: a Claude Code session's last turns as text for another agent to read: each
 * prompt, then everything the main agent wrote in order, one line per tool it used with how that
 * went, and whether the turn was interrupted or is still going. Main reads it (`readTurns`).
 */
import { stat } from 'node:fs/promises'
import { linesFromEnd } from './agent-reply'
import { typedPromptText } from './agent-summary'
import { isSessionId } from './agent-tab'
import { turnEntry } from './agent-turn'
import { findSessionTranscript } from './agent-transcript'
import type { TurnsRead } from './agent-turns-types'

export type { TurnsRead }

/** The most turns `board turns` prints. */
export const TURNS_MAX = 20

/** The most characters `board turns` prints; a longer read keeps its end. */
export const MAX_TURNS_LENGTH = 100_000

/** A tool use's line is cut to this many characters. */
const TOOL_LINE = 200

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

/** Whether a transcript line starts a turn: a prompt the user (or `board send`) typed. */
export function isPromptLine(line: string): boolean {
  const entry = parse(line)
  return entry !== null && entry.type === 'user' && entry.isSidechain !== true
    ? typedPromptText(entry) !== null
    : false
}

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > TOOL_LINE ? `${flat.slice(0, TOOL_LINE - 1)}…` : flat
}

/** What a tool use was about, in a few words: its command, file, pattern or description. */
function toolDetail(name: string, input: Record<string, unknown>): string {
  for (const key of [
    'command',
    'file_path',
    'notebook_path',
    'pattern',
    'description',
    'url',
    'query'
  ]) {
    const value = input[key]
    if (typeof value === 'string' && value.trim() !== '') return oneLine(value)
  }
  return name === 'TodoWrite' ? 'updated the todo list' : ''
}

interface Turn {
  prompt: string
  at: string | null
  /** Text blocks and tool lines in order; a tool line's index in `tools` by its id. */
  parts: string[]
  tools: Map<string, number>
  ended: 'done' | 'interrupted' | null
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** The entry's local date and time, `2026-12-07 14:25`; null without a valid timestamp. */
const timeOf = (entry: Record<string, unknown>): string | null => {
  if (typeof entry.timestamp !== 'string') return null
  const at = new Date(entry.timestamp)
  if (Number.isNaN(at.getTime())) return null
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * The turns in `lines` (the transcript's lines in order, starting at a prompt), formatted. Only
 * main-agent entries count; thinking is left out.
 */
export function formatTurns(lines: readonly string[]): string {
  const turns: Turn[] = []
  for (const line of lines) {
    const entry = parse(line)
    if (!entry || entry.isSidechain === true) continue
    const said = turnEntry(line)
    const turn = turns[turns.length - 1]
    if (entry.type === 'user') {
      const typed = typedPromptText(entry)
      if (typed !== null) {
        turns.push({
          prompt: typed.trim() || '(an image)',
          at: timeOf(entry),
          parts: [],
          tools: new Map(),
          ended: null
        })
        continue
      }
      if (!turn) continue
      if (said === 'ended') {
        turn.ended = 'interrupted'
        continue
      }
      const message = entry.message
      if (!isObject(message) || !Array.isArray(message.content)) continue
      for (const block of message.content) {
        if (!isObject(block) || block.type !== 'tool_result') continue
        const at =
          typeof block.tool_use_id === 'string' ? turn.tools.get(block.tool_use_id) : undefined
        if (at !== undefined && block.is_error === true) turn.parts[at] += ' (failed)'
      }
      continue
    }
    if (!turn) continue
    if (entry.type === 'system') {
      if (said === 'ended' && turn.ended === null) turn.ended = 'done'
      continue
    }
    if (entry.type !== 'assistant' || !isObject(entry.message)) continue
    const content = entry.message.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!isObject(block)) continue
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        turn.parts.push(block.text.trim())
      } else if (block.type === 'tool_use' && typeof block.name === 'string') {
        const detail = toolDetail(block.name, isObject(block.input) ? block.input : {})
        if (typeof block.id === 'string') turn.tools.set(block.id, turn.parts.length)
        turn.parts.push(`→ ${block.name}${detail ? `: ${detail}` : ''}`)
      }
    }
  }
  return turns.map(formatTurn).join('\n')
}

const isTool = (part: string): boolean => part.startsWith('→ ')

function formatTurn(turn: Turn): string {
  const status =
    turn.ended === 'done'
      ? ''
      : turn.ended === 'interrupted'
        ? '(interrupted)\n'
        : '(still working)\n'
  // Tool lines in a row stay together; text blocks get a blank line around them.
  const joined = turn.parts.reduce(
    (out, part, i) =>
      i === 0 ? part : `${out}${isTool(part) && isTool(turn.parts[i - 1]) ? '\n' : '\n\n'}${part}`,
    ''
  )
  const response = turn.parts.length > 0 ? `${joined}\n` : '(no response yet)\n'
  return `── Prompt${turn.at ? ` · ${turn.at}` : ''} ──\n${turn.prompt}\n\n── Response ──\n${response}${status}`
}

/** `text` cut to `MAX_TURNS_LENGTH` characters, keeping its end with `…` first. */
export function cutTurns(text: string): string {
  if (text.length <= MAX_TURNS_LENGTH) return text
  return `…${text.slice(text.length - (MAX_TURNS_LENGTH - 1))}`
}

/**
 * `board turns`' read by session id alone (a card's, a terminal's or the Orchestrator's), its
 * transcript found as a shell's is: read from the end back to the `last`th prompt, then
 * formatted in order and cut to `MAX_TURNS_LENGTH`.
 */
export async function readTurns(
  request: { sessionId: unknown; last: unknown },
  deps: { home: string; chunk?: number }
): Promise<TurnsRead> {
  const { sessionId, last } = request
  if (!isSessionId(sessionId)) return { state: 'error', reason: 'invalid session id' }
  if (typeof last !== 'number' || !Number.isInteger(last) || last < 1 || last > TURNS_MAX) {
    return { state: 'error', reason: 'invalid count' }
  }
  const path = await findSessionTranscript(deps.home, sessionId)
  if (path === null) return { state: 'none' }
  try {
    const info = await stat(path)
    if (!info.isFile()) return { state: 'none' }
    const lines: string[] = []
    let prompts = 0
    for await (const line of linesFromEnd(path, info.size, deps.chunk ?? 1 << 20)) {
      lines.push(line)
      if (isPromptLine(line) && ++prompts === last) break
    }
    if (prompts === 0) return { state: 'none' }
    return { state: 'turns', text: cutTurns(formatTurns(lines.reverse())) }
  } catch {
    return { state: 'none' }
  }
}
