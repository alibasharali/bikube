/**
 * Whether a Claude Code session's last turn is over, read from its transcript's end: the check
 * behind a `working` activity that no hook ended. An interrupt (Esc) runs no Stop hook, and a hook
 * can land after the Stop one, so a card would spin on with its agent idle at its prompt.
 */
import { stat } from 'node:fs/promises'
import { isSessionId } from './agent-tab'
import { linesFromEnd } from './agent-reply'
import { findSessionTranscript } from './agent-transcript'

/** How much of the transcript's end is read; nothing decisive in it reads as not ended. */
const TAIL_BYTES = 256 * 1024
const CHUNK = 64 * 1024

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** System entries Claude Code writes once a turn is over. */
const TURN_END_SUBTYPES = new Set(['turn_duration', 'stop_hook_summary'])

/** A user entry's text, its first text block's when its content is a list; '' for none. */
function userText(message: unknown): string {
  if (!isObject(message)) return ''
  const { content } = message
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const block = content.find((b) => isObject(b) && b.type === 'text' && typeof b.text === 'string')
  return isObject(block) ? (block.text as string) : ''
}

/**
 * What one main-agent entry says about the turn: `ended` for a turn's end or an interrupt,
 * `active` for a prompt, a tool result or an assistant message, null for anything else (Claude
 * Code's bookkeeping entries, slash commands' output, subagent entries), which says nothing.
 */
export function turnEntry(line: string): 'ended' | 'active' | null {
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObject(entry) || entry.isSidechain === true) return null
  if (entry.type === 'system') {
    return typeof entry.subtype === 'string' && TURN_END_SUBTYPES.has(entry.subtype)
      ? 'ended'
      : null
  }
  if (entry.type === 'assistant') return 'active'
  if (entry.type !== 'user' || entry.isMeta === true) return null
  const text = userText(entry.message).trimStart()
  if (text.startsWith('[Request interrupted by user')) return 'ended'
  if (text.startsWith('<command-name>') || text.startsWith('<local-command-')) return null
  return 'active'
}

/** Whether the lines, read from the last, end in a finished turn; false when nothing tells. */
export async function turnEndedFrom(lines: AsyncIterable<string>): Promise<boolean> {
  for await (const line of lines) {
    const said = turnEntry(line)
    if (said !== null) return said === 'ended'
  }
  return false
}

/**
 * Main's read for a session id alone (a card's, a shell's or the Orchestrator's): refused unless
 * a UUID, its transcript found as a shell's is (`findSessionTranscript`), and only its last
 * `TAIL_BYTES` read; false when there is none or it can't be read.
 */
export async function readTurnEnded(sessionId: unknown, deps: { home: string }): Promise<boolean> {
  if (!isSessionId(sessionId)) return false
  const path = await findSessionTranscript(deps.home, sessionId)
  if (path === null) return false
  try {
    const info = await stat(path)
    if (!info.isFile()) return false
    let read = 0
    async function* tail(): AsyncGenerator<string> {
      for await (const line of linesFromEnd(path!, info.size, CHUNK)) {
        read += Buffer.byteLength(line) + 1
        if (read > TAIL_BYTES) return
        yield line
      }
    }
    return await turnEndedFrom(tail())
  } catch {
    return false
  }
}
