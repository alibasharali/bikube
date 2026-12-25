/**
 * The `board` socket protocol (#9 D6): one JSON request line from the CLI, one JSON reply line
 * from main, then the connection closes. Plain TS, importable by main, the CLI and the renderer.
 */

import { isActivityValue } from './activity'
import {
  isBoardAgent,
  isChangelogKey,
  isListFormat,
  isSessionId,
  isSetupResult,
  isWaitTimeout,
  isTurnsCount,
  isScreenLines,
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS
} from './board-args'
import type { BoardCommand } from './board-args'
import type { ClaudeUsage } from './claude-usage-types'
import { isPostKind, MAX_FILE_PATH, MAX_MESSAGE_FILES } from './message-board'
import {
  isButtonMode,
  isNotificationTone,
  MAX_BUTTON_COMMAND,
  MAX_BUTTON_LABEL,
  MAX_NOTIFICATION_BUTTONS,
  type NotificationButton
} from './notifications'

export const BOARD_PROTOCOL_VERSION = 1
/**
 * Longest request line main reads, in UTF-8 bytes without the newline (#9 D6): room for a
 * `describe` carrying a whole description (#69 D5).
 */
export const MAX_REQUEST_LINE_BYTES = 512 * 1024
/**
 * Longest string field a request may carry besides a description, in UTF-8 bytes: the old 8 KiB
 * line limit, so titles, column refs, workspaces and texts stay bounded as before #69.
 */
export const MAX_FIELD_BYTES = 8 * 1024

export const INVALID_REQUEST = 'board: invalid request'
export const REQUEST_TOO_LONG = 'board: request too long'
/** The board did not answer: timed out, failed, or its page reloaded or crashed (#9 D9). */
export const NO_ANSWER = 'board: no answer from Bikube'
/** How long `board` waits for main's reply (#9 D9), locally and in SSH cards (#25 D5). */
export const ANSWER_TIMEOUT_MS = 5000

/**
 * The longest the renderer waits for `board start`, `open` or `terminal`'s start before
 * answering that it is still starting (#81 D17).
 */
export const START_WAIT_MS = 60_000

/**
 * The longest the renderer waits for `board close`'s terminal to stop before answering that it is
 * still closing: a shell ignoring the hangup is killed after a few seconds.
 */
export const CLOSE_WAIT_MS = 15_000

/** The longest `board architecture` waits for main to check and render the diagram. */
export const ARCHITECTURE_WAIT_MS = 120_000

/**
 * How long `board` waits for main's reply to `command`: #9's 5 s, a `wait`'s timeout plus 5 s
 * (#81 D20, never over 3600 s however the value came), and 65 s for a start (D17).
 */
export function answerTimeoutMs(command: BoardCommand): number {
  if (command.command === 'wait') {
    const seconds = Number.isFinite(command.timeout)
      ? Math.min(Math.max(command.timeout as number, 1), WAIT_MAX_SECONDS)
      : WAIT_DEFAULT_SECONDS
    return seconds * 1000 + ANSWER_TIMEOUT_MS
  }
  if (command.command === 'start' || command.command === 'open' || command.command === 'terminal') {
    return START_WAIT_MS + ANSWER_TIMEOUT_MS
  }
  if (command.command === 'shell' && command.action === 'create' && command.start) {
    return START_WAIT_MS + ANSWER_TIMEOUT_MS
  }
  if (command.command === 'close') return CLOSE_WAIT_MS + ANSWER_TIMEOUT_MS
  if (command.command === 'architecture') return ARCHITECTURE_WAIT_MS + ANSWER_TIMEOUT_MS
  return ANSWER_TIMEOUT_MS
}

/** How long main waits for the window's answer: 1 s under the CLI, so the CLI hears why (#9 D9). */
export const relayTimeoutMs = (command: BoardCommand): number => answerTimeoutMs(command) - 1000

/** A request as sent: the calling card's id plus one command. */
export type BoardRequest = { v: typeof BOARD_PROTOCOL_VERSION; cardId: string } & BoardCommand

/** `output`, when present, is what the CLI prints to stdout (`board list`, `board create`). */
export type BoardReply = { ok: true; output?: string } | { ok: false; error: string }

/** Longest error a reply may carry, in characters. */
export const MAX_REPLY_ERROR_LENGTH = 8192

/** Longest output a reply may carry, in characters. */
export const MAX_REPLY_OUTPUT_LENGTH = 1_000_000

export type ParsedRequest = { ok: true; request: BoardRequest } | { ok: false; error: string }

/** The request line the CLI writes, newline included. */
export function serializeRequest(cardId: string, command: BoardCommand): string {
  return `${JSON.stringify({ v: BOARD_PROTOCOL_VERSION, cardId, ...command })}\n`
}

/** Whether `text` is over `limit` bytes in UTF-8. */
function isOverBytes(text: string, limit: number): boolean {
  // Every UTF-16 code unit is 1 to 3 UTF-8 bytes, so length decides most texts unencoded.
  if (text.length > limit) return true
  if (text.length * 3 <= limit) return false
  return new TextEncoder().encode(text).length > limit
}

/** Whether `line` is over `MAX_REQUEST_LINE_BYTES` in UTF-8. */
export function isOverLineLimit(line: string): boolean {
  return isOverBytes(line, MAX_REQUEST_LINE_BYTES)
}

/** Each command's required fields besides `v`, `cardId` and `command`. */
const FIELDS: Record<BoardCommand['command'], readonly string[]> = {
  workspaces: ['format'],
  list: ['format'],
  create: ['column', 'title'],
  rename: ['card', 'title'],
  move: ['card', 'column'],
  status: ['card', 'text'],
  activity: ['card', 'activity'],
  session: ['card', 'session'],
  setup: ['card', 'result'],
  usage: ['card', 'usage'],
  description: ['card'],
  describe: ['card', 'description'],
  pr: ['card', 'url'],
  guide: [],
  start: ['card'],
  open: ['card'],
  close: ['card'],
  send: ['card', 'text'],
  wait: ['card'],
  reply: ['card'],
  turns: ['card'],
  screen: ['card'],
  terminal: ['line'],
  shell: ['action'],
  palette: ['action'],
  post: ['text'],
  messages: ['format'],
  files: ['card'],
  notify: ['title'],
  workflow: ['action'],
  architecture: ['action']
}

/** The commands that take a `workspace` (#69 D6). */
const TAKES_WORKSPACE = new Set([
  'list',
  'create',
  'rename',
  'move',
  'status',
  'description',
  'describe',
  'pr',
  'start',
  'open',
  'close',
  'turns',
  'screen',
  'terminal',
  'shell'
])

/** Each command's optional string fields (#69 D6, D8; #81 D23). */
function optionalFields(command: BoardCommand['command']): readonly string[] {
  if (command === 'create') return ['workspace', 'agent', 'description', 'branch']
  if (command === 'shell') return ['workspace', 'format', 'name', 'line']
  if (command === 'palette') return ['label']
  if (command === 'post') return ['kind']
  if (command === 'notify') return ['body', 'tone']
  if (command === 'architecture') return ['key']
  if (command === 'workflow') {
    return ['format', 'workflow', 'payload', 'text', 'name', 'prompt', 'schedule', 'agent']
  }
  return TAKES_WORKSPACE.has(command) ? ['workspace'] : []
}

/** Each command's optional fields that aren't strings: checked by `asRequest`. */
function otherFields(command: BoardCommand['command']): readonly string[] {
  if (command === 'create') return ['worktree']
  if (command === 'wait') return ['timeout']
  if (command === 'turns') return ['last']
  if (command === 'screen') return ['lines']
  if (command === 'terminal') return ['show']
  if (command === 'shell') return ['trigger', 'autostart', 'start']
  if (command === 'post') return ['files']
  if (command === 'messages') return ['all', 'allTime', 'new', 'guide']
  if (command === 'files') return ['files', 'more']
  if (command === 'notify') return ['buttons']
  if (command === 'workflow') return ['catchUp', 'disabled']
  return []
}

const COMMANDS = new Set(Object.keys(FIELDS))

/** Longest model name a usage may carry (#50 D5). */
export const MAX_USAGE_MODEL_LENGTH = 200

const USAGE_COUNTS = ['input', 'output', 'cacheWrite', 'cacheRead', 'tokens', 'context'] as const

/**
 * A usage as `board usage` sends it (#50 D5): exactly the six counts as non-negative safe
 * integers and the model as a string of at most 200 characters or null. Null for anything else.
 */
export function asUsage(value: unknown): ClaudeUsage | null {
  if (!isRecord(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== USAGE_COUNTS.length + 1) return null
  const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
  if (!USAGE_COUNTS.every((key) => count(value[key]))) return null
  const { model } = value
  if (!('model' in value)) return null
  if (model !== null && (typeof model !== 'string' || model.length > MAX_USAGE_MODEL_LENGTH)) {
    return null
  }
  return {
    input: value.input as number,
    output: value.output as number,
    cacheWrite: value.cacheWrite as number,
    cacheRead: value.cacheRead as number,
    tokens: value.tokens as number,
    context: value.context as number,
    model
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The request in one received line (a trailing newline is ignored), or the error reason to
 * reply with: anything but exactly a version-1 workspaces or list (format `text` or `json`, #69
 * D6), create, rename, move, status, activity (#31 D12), session, setup (#39 D4), usage (#50 D5),
 * description or describe (#69 D5) with string fields (each but a description at most
 * `MAX_FIELD_BYTES`, else `request too long`), a `workspace` only on the commands D6
 * names, create's `agent` one `board` takes (#69 D8), create's `worktree` true with an optional `branch`
 * (D10), an activity's or a setup's value being one
 * `board` takes and a usage shaped as `asUsage` checks, is refused.
 */
export function parseRequestLine(line: string): ParsedRequest {
  const text = line.endsWith('\n') ? line.slice(0, -1) : line
  if (isOverLineLimit(text)) return { ok: false, error: REQUEST_TOO_LONG }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, error: INVALID_REQUEST }
  }
  if (!isRecord(value) || value.v !== BOARD_PROTOCOL_VERSION) {
    return { ok: false, error: INVALID_REQUEST }
  }
  const command = value.command
  if (typeof command !== 'string' || !COMMANDS.has(command)) {
    return { ok: false, error: INVALID_REQUEST }
  }
  const name = command as BoardCommand['command']
  const required = FIELDS[name]
  const optional = optionalFields(name)
  const keys = Object.keys(value)
  const known = (key: string): boolean =>
    key === 'v' ||
    key === 'cardId' ||
    key === 'command' ||
    required.includes(key) ||
    optional.includes(key) ||
    otherFields(name).includes(key)
  const shaped =
    typeof value.cardId === 'string' &&
    keys.every(known) &&
    required.every((f) => f in value && (f === 'usage' || typeof value[f] === 'string')) &&
    optional.every((f) => value[f] === undefined || typeof value[f] === 'string')
  if (!shaped) return { ok: false, error: INVALID_REQUEST }
  // Only a description and a send's text get the 512 KiB line's room (#69 D5, #81 D19); every
  // other string keeps 8 KiB.
  const roomy = (key: string): boolean =>
    key === 'description' ||
    ((name === 'send' || name === 'post') && key === 'text') ||
    // A workflow's prompt and a run's payload, each up to 20,000 characters.
    (name === 'workflow' && (key === 'prompt' || key === 'payload'))
  const overLong = keys.some((key) => {
    const field = (value as Record<string, unknown>)[key]
    return !roomy(key) && typeof field === 'string' && isOverBytes(field, MAX_FIELD_BYTES)
  })
  if (overLong) return { ok: false, error: REQUEST_TOO_LONG }
  const request = asRequest(name, value as Record<string, unknown>)
  if (!request) return { ok: false, error: INVALID_REQUEST }
  return { ok: true, request }
}

/** The request in a shaped value, its fields checked per command; null when one is wrong. */
function asRequest(
  command: BoardCommand['command'],
  value: Record<string, unknown>
): BoardRequest | null {
  const str = (key: string): string => value[key] as string
  const cardId = str('cardId')
  const card = str('card')
  const where = value.workspace !== undefined ? { workspace: str('workspace') } : {}
  switch (command) {
    case 'workspaces':
      return isListFormat(value.format) ? { v: 1, cardId, command, format: value.format } : null
    case 'list':
      return isListFormat(value.format)
        ? { v: 1, cardId, command, format: value.format, ...where }
        : null
    case 'create': {
      const { agent, worktree } = value
      if (agent !== undefined && !isBoardAgent(agent)) return null
      // `worktree` is true or absent, and a branch comes only with it (#69 D10).
      if (worktree !== undefined && worktree !== true) return null
      if (value.branch !== undefined && worktree !== true) return null
      return {
        v: 1,
        cardId,
        command,
        column: str('column'),
        title: str('title'),
        ...where,
        ...(agent !== undefined && { agent }),
        ...(value.description !== undefined && { description: str('description') }),
        ...(worktree === true && { worktree: true as const }),
        ...(value.branch !== undefined && { branch: str('branch') })
      }
    }
    case 'rename':
      return { v: 1, cardId, command, card, title: str('title'), ...where }
    case 'move':
      return { v: 1, cardId, command, card, column: str('column'), ...where }
    case 'status':
      return { v: 1, cardId, command, card, text: str('text'), ...where }
    case 'description':
      return { v: 1, cardId, command, card, ...where }
    case 'pr':
      return { v: 1, cardId, command, card, url: str('url'), ...where }
    case 'describe':
      return { v: 1, cardId, command, card, description: str('description'), ...where }
    case 'session':
      return isSessionId(value.session)
        ? { v: 1, cardId, command, card, session: value.session }
        : null
    case 'usage': {
      const usage = asUsage(value.usage)
      return usage ? { v: 1, cardId, command, card, usage } : null
    }
    case 'setup':
      return isSetupResult(value.result)
        ? { v: 1, cardId, command, card, result: value.result }
        : null
    case 'activity':
      return isActivityValue(value.activity)
        ? { v: 1, cardId, command, card, activity: value.activity }
        : null
    case 'guide':
      return { v: 1, cardId, command }
    case 'start':
    case 'open':
    case 'close':
      return { v: 1, cardId, command, card, ...where }
    case 'reply':
      return { v: 1, cardId, command, card }
    case 'turns': {
      const { last } = value
      if (last !== undefined && !isTurnsCount(last)) return null
      return { v: 1, cardId, command, card, ...where, ...(last !== undefined && { last }) }
    }
    case 'screen': {
      const { lines } = value
      if (lines !== undefined && !isScreenLines(lines)) return null
      return { v: 1, cardId, command, card, ...where, ...(lines !== undefined && { lines }) }
    }
    case 'send':
      return { v: 1, cardId, command, card, text: str('text') }
    case 'wait': {
      const { timeout } = value
      if (timeout !== undefined && !isWaitTimeout(timeout)) return null
      return { v: 1, cardId, command, card, ...(timeout !== undefined && { timeout }) }
    }
    case 'terminal': {
      const { show } = value
      if (show !== undefined && show !== true) return null
      return { v: 1, cardId, command, line: str('line'), ...where, ...(show && { show }) }
    }
    case 'shell': {
      const flags = ['trigger', 'autostart', 'start'] as const
      if (flags.some((flag) => value[flag] !== undefined && value[flag] !== true)) return null
      if (value.action === 'list') {
        const extra = ['name', 'line', ...flags].some((key) => value[key] !== undefined)
        return !extra && isListFormat(value.format)
          ? { v: 1, cardId, command, action: 'list', format: value.format, ...where }
          : null
      }
      if (value.action !== 'create' || value.name === undefined || value.format !== undefined) {
        return null
      }
      return {
        v: 1,
        cardId,
        command,
        action: 'create',
        name: str('name'),
        ...(value.line !== undefined && { line: str('line') }),
        ...where,
        ...(value.trigger === true && { trigger: true as const }),
        ...(value.autostart === true && { autostart: true as const }),
        ...(value.start === true && { start: true as const })
      }
    }
    case 'palette':
      if (value.action === 'list' && value.label === undefined) {
        return { v: 1, cardId, command, action: 'list' }
      }
      if (value.action === 'run' && value.label !== undefined) {
        return { v: 1, cardId, command, action: 'run', label: str('label') }
      }
      return null
    case 'post': {
      // Checked again by the board (#85 D5): here only its shape, and the files' 50 and 1,024.
      const { kind, files } = value
      if (kind !== undefined && !isPostKind(kind)) return null
      if (files !== undefined && !isPostFiles(files)) return null
      return {
        v: 1,
        cardId,
        command,
        text: str('text'),
        ...(kind !== undefined && { kind }),
        ...(files !== undefined && { files })
      }
    }
    case 'files': {
      // The session's changed files (#85 D6): 1 to 50 paths and a count of the rest.
      const { files, more } = value
      if (!isPostFiles(files) || files.length === 0) return null
      if (typeof more !== 'number' || !Number.isSafeInteger(more) || more < 0) return null
      return { v: 1, cardId, command, card, files, more }
    }
    case 'notify': {
      // Checked again by the board (`checkNotification`): here only its shape and limits.
      const { tone, buttons } = value
      if (tone !== undefined && !isNotificationTone(tone)) return null
      if (buttons !== undefined && !isNotifyButtons(buttons)) return null
      return {
        v: 1,
        cardId,
        command,
        title: str('title'),
        ...(value.body !== undefined && { body: str('body') }),
        ...(tone !== undefined && { tone }),
        ...(buttons !== undefined && {
          buttons: buttons.map((b) => ({
            label: b.label,
            command: b.command,
            ...(b.mode !== undefined && { mode: b.mode })
          }))
        })
      }
    }
    case 'workflow':
      return asWorkflowRequest(cardId, value)
    case 'architecture':
      if (value.action === 'publish' && value.key === undefined) {
        return { v: 1, cardId, command, action: 'publish' }
      }
      return value.action === 'changelog' && isChangelogKey(value.key)
        ? { v: 1, cardId, command, action: 'changelog', key: value.key }
        : null
    case 'messages': {
      if (!isListFormat(value.format)) return null
      const flags = ['all', 'allTime', 'new', 'guide'] as const
      if (flags.some((flag) => value[flag] !== undefined && value[flag] !== true)) return null
      return {
        v: 1,
        cardId,
        command,
        format: value.format,
        ...(value.all === true && { all: true as const }),
        ...(value.allTime === true && { allTime: true as const }),
        ...(value.new === true && { new: true as const }),
        ...(value.guide === true && { guide: true as const })
      }
    }
  }
}

/** A post's `files` (#85 D5): at most 50 strings of at most 1,024 characters. */
const isPostFiles = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= MAX_MESSAGE_FILES &&
  value.every((f) => typeof f === 'string' && Array.from(f).length <= MAX_FILE_PATH)

/**
 * A `workflow` request: its action with exactly the fields that action takes, each a string (the
 * flags `true`); null for anything else. The board checks the values again.
 */
function asWorkflowRequest(cardId: string, value: Record<string, unknown>): BoardRequest | null {
  const command = 'workflow' as const
  const { action } = value
  const fields = Object.keys(value).filter((k) => !['v', 'cardId', 'command', 'action'].includes(k))
  const only = (...allowed: string[]): boolean => fields.every((k) => allowed.includes(k))
  const str = (key: string): string => value[key] as string
  const has = (key: string): boolean => typeof value[key] === 'string'
  const flag = (key: string): boolean => value[key] === undefined || value[key] === true
  switch (action) {
    case 'list':
      return only('format') && isListFormat(value.format)
        ? { v: 1, cardId, command, action, format: value.format }
        : null
    case 'show':
    case 'enable':
    case 'disable':
    case 'delete':
      return only('workflow') && has('workflow')
        ? { v: 1, cardId, command, action, workflow: str('workflow') }
        : null
    case 'done':
    case 'failed':
      return only('text') && has('text')
        ? { v: 1, cardId, command, action, text: str('text') }
        : null
    case 'run':
      return only('workflow', 'payload') && has('workflow')
        ? {
            v: 1,
            cardId,
            command,
            action,
            workflow: str('workflow'),
            ...(value.payload !== undefined && { payload: str('payload') })
          }
        : null
    case 'create': {
      const { agent } = value
      if (!only('name', 'prompt', 'schedule', 'agent', 'catchUp', 'disabled')) {
        return null
      }
      if (!has('name') || !has('prompt')) return null
      if (agent !== undefined && !isBoardAgent(agent)) return null
      if (!flag('catchUp') || !flag('disabled')) return null
      return {
        v: 1,
        cardId,
        command,
        action,
        name: str('name'),
        prompt: str('prompt'),
        ...(value.schedule !== undefined && { schedule: str('schedule') }),
        ...(agent !== undefined && { agent }),
        ...(value.catchUp === true && { catchUp: true as const }),
        ...(value.disabled === true && { disabled: true as const })
      }
    }
    default:
      return null
  }
}

/** A notify's `buttons`: at most 5, each a label and a command within their lengths. */
const isNotifyButtons = (value: unknown): value is NotificationButton[] =>
  Array.isArray(value) &&
  value.length <= MAX_NOTIFICATION_BUTTONS &&
  value.every(
    (b) =>
      isRecord(b) &&
      typeof b.label === 'string' &&
      Array.from(b.label).length <= MAX_BUTTON_LABEL * 4 &&
      typeof b.command === 'string' &&
      Array.from(b.command).length <= MAX_BUTTON_COMMAND * 2 &&
      (b.mode === undefined || isButtonMode(b.mode))
  )

/** The reply line main writes, newline included. */
export function serializeReply(reply: BoardReply): string {
  if (!reply.ok) return `${JSON.stringify({ ok: false, error: reply.error })}\n`
  return `${JSON.stringify(reply.output === undefined ? { ok: true } : { ok: true, output: reply.output })}\n`
}

/** The reply in one received line, or null when it is not a reply. */
export function parseReplyLine(line: string): BoardReply | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(value)) return null
  if (value.ok === true) {
    if (value.output === undefined) return { ok: true }
    return typeof value.output === 'string' ? { ok: true, output: value.output } : null
  }
  if (value.ok === false && typeof value.error === 'string')
    return { ok: false, error: value.error }
  return null
}
