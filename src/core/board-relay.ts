/**
 * Main's side of a `board` request (#9 D3, D10): main resolves nothing itself. It forwards a
 * valid request to the window whose page owns the calling card's session and relays that
 * window's answer. Plain TS, generic over the window so tests use plain objects.
 */
import type { BoardCommand } from './board-args'
import { NO_ANSWER } from './board-client'
import { NOT_IN_A_CARD } from './board-commands'
import { requestSignal } from './board-server'
import {
  MAX_REPLY_OUTPUT_LENGTH,
  MAX_REPLY_ERROR_LENGTH,
  relayTimeoutMs,
  type BoardReply,
  type BoardRequest
} from './board-protocol'

export const NO_WINDOW = 'board: Bikube has no open window'
/**
 * The window owning the card's live session; undefined when the card has no live session in
 * this run, null when it has one but its window is gone.
 */
export type CardOwnerLookup<Owner> = (cardId: string) => Owner | null | undefined

/** Sends the request to the window; throws when it can't (e.g. the window is gone). */
export type SendToOwner<Owner> = (
  owner: Owner,
  requestId: string,
  cardId: string,
  command: BoardCommand
) => void

/** Tells the window to drop a request its client no longer waits for (#81 D20). */
export type CancelAtOwner<Owner> = (owner: Owner, requestId: string) => void

interface Pending<Owner> {
  owner: Owner
  resolve: (reply: BoardReply) => void
  timer: ReturnType<typeof setTimeout>
  /** Stops watching the client's signal. */
  unwatch: () => void
}

/**
 * A reply as a window may send it: `{ ok: true }` with an optional output string, or an error
 * string, each of bounded length.
 */
function asReply(value: unknown): BoardReply | null {
  if (typeof value !== 'object' || value === null) return null
  const { ok, error, output } = value as { ok?: unknown; error?: unknown; output?: unknown }
  if (ok === true) {
    if (output === undefined) return { ok: true }
    if (typeof output === 'string' && output.length <= MAX_REPLY_OUTPUT_LENGTH) {
      return { ok: true, output }
    }
    return null
  }
  if (ok === false && typeof error === 'string' && error.length <= MAX_REPLY_ERROR_LENGTH) {
    return { ok: false, error }
  }
  return null
}

/** The command in a request, without its version and calling card. */
function commandOf(request: BoardRequest): BoardCommand {
  const where = request.command === 'workspaces' ? {} : workspaceOf(request)
  switch (request.command) {
    case 'workspaces':
      return { command: 'workspaces', format: request.format }
    case 'list':
      return { command: 'list', format: request.format, ...where }
    case 'create':
      return {
        command: 'create',
        column: request.column,
        title: request.title,
        ...where,
        ...(request.agent !== undefined && { agent: request.agent }),
        ...(request.description !== undefined && { description: request.description }),
        ...(request.worktree && { worktree: true as const }),
        ...(request.branch !== undefined && { branch: request.branch })
      }
    case 'rename':
      return { command: 'rename', card: request.card, title: request.title, ...where }
    case 'move':
      return { command: 'move', card: request.card, column: request.column, ...where }
    case 'status':
      return { command: 'status', card: request.card, text: request.text, ...where }
    case 'activity':
      return { command: 'activity', card: request.card, activity: request.activity }
    case 'session':
      return { command: 'session', card: request.card, session: request.session }
    case 'setup':
      return { command: 'setup', card: request.card, result: request.result }
    case 'usage':
      return { command: 'usage', card: request.card, usage: request.usage }
    case 'description':
      return { command: 'description', card: request.card, ...where }
    case 'pr':
      return { command: 'pr', card: request.card, url: request.url, ...where }
    case 'describe':
      return {
        command: 'describe',
        card: request.card,
        description: request.description,
        ...where
      }
    case 'guide':
      return { command: 'guide' }
    case 'start':
    case 'open':
    case 'close':
      return { command: request.command, card: request.card, ...where }
    case 'send':
      return { command: 'send', card: request.card, text: request.text }
    case 'wait':
      return {
        command: 'wait',
        card: request.card,
        ...(request.timeout !== undefined && { timeout: request.timeout })
      }
    case 'reply':
      return { command: 'reply', card: request.card }
    case 'turns':
      return {
        command: 'turns',
        card: request.card,
        ...where,
        ...(request.last !== undefined && { last: request.last })
      }
    case 'screen':
      return {
        command: 'screen',
        card: request.card,
        ...where,
        ...(request.lines !== undefined && { lines: request.lines })
      }
    case 'terminal':
      return {
        command: 'terminal',
        line: request.line,
        ...where,
        ...(request.show && { show: true })
      }
    case 'shell':
      return request.action === 'list'
        ? { command: 'shell', action: 'list', format: request.format, ...where }
        : {
            command: 'shell',
            action: 'create',
            name: request.name,
            ...(request.line !== undefined && { line: request.line }),
            ...where,
            ...(request.trigger && { trigger: true as const }),
            ...(request.autostart && { autostart: true as const }),
            ...(request.start && { start: true as const })
          }
    case 'palette':
      return request.action === 'run'
        ? { command: 'palette', action: 'run', label: request.label }
        : { command: 'palette', action: 'list' }
    case 'post':
      return {
        command: 'post',
        text: request.text,
        ...(request.kind !== undefined && { kind: request.kind }),
        ...(request.files !== undefined && { files: request.files })
      }
    case 'files':
      return { command: 'files', card: request.card, files: request.files, more: request.more }
    case 'messages':
      return {
        command: 'messages',
        format: request.format,
        ...(request.all && { all: true as const }),
        ...(request.allTime && { allTime: true as const }),
        ...(request.new && { new: true as const }),
        ...(request.guide && { guide: true as const })
      }
    case 'notify':
      return {
        command: 'notify',
        title: request.title,
        ...(request.body !== undefined && { body: request.body }),
        ...(request.tone !== undefined && { tone: request.tone }),
        ...(request.buttons !== undefined && { buttons: request.buttons })
      }
    case 'architecture':
    case 'workflow': {
      // Checked field by field by `parseRequestLine`: copied without `v` and `cardId`.
      const command: Record<string, unknown> = { ...request }
      delete command.v
      delete command.cardId
      return command as BoardCommand
    }
  }
}

/** The request's `workspace` (#69 D6) as fields to spread: none when it names none. */
function workspaceOf(request: BoardRequest): { workspace?: string } {
  return 'workspace' in request && request.workspace !== undefined
    ? { workspace: request.workspace }
    : {}
}

export class BoardRelay<Owner> {
  private readonly pending = new Map<string, Pending<Owner>>()
  private nextId = 1

  constructor(
    private readonly ownerOfCard: CardOwnerLookup<Owner>,
    private readonly send: SendToOwner<Owner>,
    /** One limit for every request, or each command's (`relayTimeoutMs` by default). */
    private readonly timeoutMs: number | ((command: BoardCommand) => number) = relayTimeoutMs,
    /** Called for a request whose client left before its answer. */
    private readonly cancel: CancelAtOwner<Owner> = () => {}
  ) {}

  /**
   * The reply for a parsed request; never rejects. When `signal` aborts before the answer (its
   * client left: an interrupted `board wait`, #81 D20), the request is dropped at once and its
   * window told to cancel it.
   */
  handle(request: BoardRequest, signal = requestSignal(request)): Promise<BoardReply> {
    if (signal?.aborted) return Promise.resolve({ ok: false, error: NO_ANSWER })
    const owner = this.ownerOfCard(request.cardId)
    if (owner === undefined) return Promise.resolve({ ok: false, error: NOT_IN_A_CARD })
    if (owner === null) return Promise.resolve({ ok: false, error: NO_WINDOW })
    const { cardId } = request
    const command = commandOf(request)
    const requestId = String(this.nextId++)
    const timeoutMs = typeof this.timeoutMs === 'number' ? this.timeoutMs : this.timeoutMs(command)
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.settle(requestId, { ok: false, error: NO_ANSWER }),
        timeoutMs
      )
      const left = (): void => {
        if (!this.pending.has(requestId)) return
        this.settle(requestId, { ok: false, error: NO_ANSWER })
        try {
          this.cancel(owner, requestId)
        } catch {
          // The window is gone: nothing there to cancel.
        }
      }
      signal?.addEventListener('abort', left, { once: true })
      const unwatch = (): void => signal?.removeEventListener('abort', left)
      this.pending.set(requestId, { owner, resolve, timer, unwatch })
      try {
        this.send(owner, requestId, cardId, command)
      } catch {
        this.settle(requestId, { ok: false, error: NO_WINDOW })
      }
    })
  }

  /**
   * A window's answer: taken only from the window the request went to, for a request still
   * waiting, and only when it is a well-formed reply. Returns whether it was taken.
   */
  answer(owner: Owner, requestId: unknown, reply: unknown): boolean {
    if (typeof requestId !== 'string') return false
    const pending = this.pending.get(requestId)
    if (!pending || pending.owner !== owner) return false
    const valid = asReply(reply)
    if (!valid) return false
    this.settle(requestId, valid)
    return true
  }

  /** The window is gone: its outstanding requests get `NO_WINDOW` at once. */
  release(owner: Owner): void {
    this.settleAll(owner, NO_WINDOW)
  }

  /**
   * The window's page reloaded or crashed (#9 D9): its outstanding requests get `NO_ANSWER` at
   * once, so the new page can't answer what was sent to the old one.
   */
  releasePage(owner: Owner): void {
    this.settleAll(owner, NO_ANSWER)
  }

  private settleAll(owner: Owner, error: string): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.owner === owner) this.settle(requestId, { ok: false, error })
    }
  }

  private settle(requestId: string, reply: BoardReply): void {
    const pending = this.pending.get(requestId)
    if (!pending) return
    this.pending.delete(requestId)
    clearTimeout(pending.timer)
    pending.unwatch()
    pending.resolve(reply)
  }
}
