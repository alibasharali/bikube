/**
 * Main's side of the Agent tab (#75 D3, D4, D5): the request's checks, and the session's
 * transcript under `<home>/.claude/projects` tailed into its agent summary (`agent-summary.ts`).
 * fs is injected for Vitest; nothing outside that path is read.
 */
import { lstat, open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  addSubagentLine,
  addTranscriptLine,
  agentSummary,
  newTranscriptState,
  type AgentOutput,
  type AgentSummary,
  type TranscriptState
} from './agent-summary'
import type { ListedOutputs } from './agent-output-open'
import { isSessionId, type AgentSummaryRead, type RunningSubagent } from './agent-tab'
import { encodeProjectFolder } from './claude-stats'
import { isDirectory, isPathArg } from './directories'

export interface TranscriptFs {
  stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean }>
}

/** The session's transcript for a card in `folder` (D3). */
export const transcriptPath = (home: string, folder: string, sessionId: string): string =>
  join(home, '.claude', 'projects', encodeProjectFolder(folder), `${sessionId}.jsonl`)

const errorCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined

export interface TailFs {
  stat(path: string): Promise<{ isFile(): boolean; size: number; ino: number }>
  open(path: string): Promise<{
    read(
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number
    ): Promise<{ bytesRead: number }>
    close(): Promise<void>
  }>
  /** Lists a folder's names; Node's when left out. */
  readdir?(path: string): Promise<string[]>
}

const nodeTailFs: TailFs = { stat, open: (path) => open(path, 'r'), readdir }

export interface OutputFs {
  lstat(path: string): Promise<{ isFile(): boolean; isSymbolicLink(): boolean }>
  stat(path: string): Promise<{ isFile(): boolean }>
}

const nodeOutputFs: OutputFs = { lstat, stat }

/**
 * A file output's path on disk (#79 D9): `~/`, `$HOME/` or `${HOME}/` expanded with `home`, an
 * absolute path normalized; null for anything else.
 */
export function outputFilePath(path: string, home: string): string | null {
  const tilde = /^(?:~|\$HOME|\$\{HOME\})\//.exec(path)
  if (tilde) return resolve(home, path.slice(tilde[0].length))
  return path.startsWith('/') ? resolve(path) : null
}

/** Whether `path` is a regular file or a link to one (#79 D9); false on any error. */
export async function isOutputFile(path: string, fs: OutputFs = nodeOutputFs): Promise<boolean> {
  try {
    const info = await fs.lstat(path)
    if (info.isFile()) return true
    return info.isSymbolicLink() && (await fs.stat(path)).isFile()
  } catch {
    return false
  }
}

/** How many files are checked at once: a stalled mount then holds few of libuv's threads (#26). */
const CHECKS_AT_ONCE = 8

/** `outputs` without the files not on disk (#79 D9), at most 8 checked at a time. */
export async function outputsOnDisk(
  outputs: readonly AgentOutput[],
  home: string,
  fs: OutputFs
): Promise<AgentOutput[]> {
  const kept = outputs.map((output) => output.kind !== 'file')
  // One row per file however it was written (`~/a.pdf`, `/Users/me/a.pdf`): the newest wins.
  const paths = outputs.map((output) =>
    output.kind === 'file' ? outputFilePath(output.path, home) : null
  )
  const newest = new Map<string, number>()
  paths.forEach((path, i) => {
    if (path !== null) newest.set(path, i)
  })
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < outputs.length) {
      const i = next++
      const path = paths[i]
      if (outputs[i].kind !== 'file' || path === null || newest.get(path) !== i) continue
      kept[i] = await isOutputFile(path, fs)
    }
  }
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, worker))
  return outputs.filter((_, i) => kept[i])
}

/** The folder of a transcript's subagent transcripts (D3): `<session>/subagents` beside it. */
export const subagentsFolder = (path: string): string =>
  join(dirname(path), basename(path, '.jsonl'), 'subagents')

/** How many lines are parsed between two turns of main's event loop (as `claude-stats.ts`). */
const LINES_PER_TURN = 200
/** How long a transcript's tail state is kept after its last request (D5). */
export const TAIL_DROP_MS = 60_000
/** How many bytes are read at a time. */
const CHUNK = 1 << 20

const nextTurn = (): Promise<void> => new Promise((done) => setImmediate(done))

/** One file's tail: the bytes read and the line begun after them. */
interface FileTail {
  ino: number
  offset: number
  partial: Buffer
}

/**
 * A conversation's tail: its transcript's and each subagent transcript's (by file name), and the
 * one parse state they feed.
 */
interface Tail extends FileTail {
  subagents: Map<string, FileTail>
  state: TranscriptState
  version: number
  timer: ReturnType<typeof setTimeout> | undefined
  /** The summary made at a version, kept until the next. */
  summary?: { version: number; summary: AgentSummary }
  /** The last reply's version, for the tail version and on-disk files it was given at (#79 D9). */
  reply?: { version: number; tailVersion: number; files: string }
}

/** A read inside a path's queue: the tail and its summary, before the on-disk check. */
type TailRead =
  | { state: 'none' }
  | { state: 'error'; reason: string }
  | { state: 'read'; tail: Tail; summary: AgentSummary; tailVersion: number }

/** A subagent transcript that shrank or was replaced: the conversation is read again. */
class Restart extends Error {}

/**
 * Tails transcripts for the Agent tab (D4, D5): per path the byte offset read and the parse state,
 * so a request parses only the bytes appended since; the subagent transcripts under
 * `<session>/subagents/*.jsonl` are tailed the same way into the same state, a new one picked up
 * as it appears (S3); a file that shrank or was replaced is read from the start (a subagent's:
 * the whole conversation); a path's state is dropped 60 s after its last request. Requests for
 * one path run one at a time. Versions are unique across paths and drops, so a stale one never
 * reads unchanged.
 */
export class TranscriptTailer {
  private readonly fs: TailFs
  private readonly outputFs: OutputFs
  private readonly yieldToLoop: () => Promise<void>
  private readonly tails = new Map<string, Tail>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private versions = 0

  constructor(deps: { fs?: TailFs; outputFs?: OutputFs; yieldToLoop?: () => Promise<void> } = {}) {
    this.fs = deps.fs ?? nodeTailFs
    this.outputFs = deps.outputFs ?? nodeOutputFs
    this.yieldToLoop = deps.yieldToLoop ?? nextTurn
  }

  /**
   * The summary of `path` with its file outputs not on disk left out (#79 D9, `~` being `home`), or
   * `unchanged` when `since` is the version it would carry; the version changes with the
   * transcript and with the set of files on disk.
   */
  async read(path: string, since?: number, home: string = homedir()): Promise<AgentSummaryRead> {
    const read = await this.queued(path)
    if (read.state !== 'read') return read
    // Checked outside the queue, so a slow disk never holds the next read.
    const { tail, summary, tailVersion } = read
    const outputs = summary.outputs && (await outputsOnDisk(summary.outputs, home, this.outputFs))
    const files = (outputs ?? []).flatMap((o) => (o.kind === 'file' ? [o.path] : [])).join('\0')
    if (tail.reply?.tailVersion !== tailVersion || tail.reply.files !== files) {
      tail.reply = { version: ++this.versions, tailVersion, files }
    }
    const version = tail.reply.version
    if (since === version) return { state: 'unchanged' }
    const shown = { ...summary }
    if (outputs && outputs.length > 0) shown.outputs = outputs
    else delete shown.outputs
    return { state: 'conversation', version, summary: shown }
  }

  /**
   * The subagents of `path`'s conversation still running, oldest first, for the sidebar. One that
   * never had any is told by its missing `subagents` folder, its transcript unread.
   */
  async runningSubagents(path: string): Promise<RunningSubagent[]> {
    try {
      const names = await (this.fs.readdir ?? readdir)(subagentsFolder(path))
      if (!names.some((name) => name.endsWith('.jsonl'))) return []
    } catch {
      return []
    }
    const read = await this.queued(path)
    if (read.state !== 'read') return []
    return (read.summary.agents ?? [])
      .filter((task) => task.kind === 'subagent' && task.status === 'running')
      .map(({ id, name, description, startedAt }) => ({ id, name, description, startedAt }))
  }

  /** Reads what was appended to `path`, after the reads of it already asked for. */
  private async queued(path: string): Promise<TailRead> {
    const previous = this.queues.get(path) ?? Promise.resolve()
    const run = previous.then(() => this.readNow(path))
    const queued = run.catch(() => undefined)
    this.queues.set(path, queued)
    void queued.then(() => {
      if (this.queues.get(path) === queued) this.queues.delete(path)
    })
    return run
  }

  private drop(path: string): void {
    const tail = this.tails.get(path)
    if (tail?.timer !== undefined) clearTimeout(tail.timer)
    this.tails.delete(path)
  }

  private async readNow(path: string, again = false): Promise<TailRead> {
    let info: { isFile(): boolean; size: number; ino: number }
    try {
      info = await this.fs.stat(path)
    } catch (error) {
      this.drop(path)
      const code = errorCode(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'none' }
      return { state: 'error', reason: code ?? 'unreadable' }
    }
    if (!info.isFile()) {
      this.drop(path)
      return { state: 'none' }
    }
    let tail = this.tails.get(path)
    if (tail && (tail.ino !== info.ino || info.size < tail.offset)) {
      this.drop(path)
      tail = undefined
    }
    if (!tail) {
      tail = {
        ino: info.ino,
        offset: 0,
        partial: Buffer.alloc(0),
        subagents: new Map(),
        state: newTranscriptState(),
        version: ++this.versions,
        timer: undefined
      }
      this.tails.set(path, tail)
    }
    if (tail.timer !== undefined) clearTimeout(tail.timer)
    tail.timer = setTimeout(() => this.drop(path), TAIL_DROP_MS)
    tail.timer.unref?.()

    const state = tail.state
    const lines = { count: 0 }
    try {
      let read = false
      if (info.size > tail.offset) {
        read = await this.readAppended(path, tail, info.size, lines, (line) =>
          addTranscriptLine(state, line, null)
        )
      }
      if (await this.readSubagents(path, tail, lines)) read = true
      if (read) tail.version = ++this.versions
    } catch (error) {
      // Half a read leaves the state unsure: the next request starts again.
      this.drop(path)
      if (error instanceof Restart && !again) return this.readNow(path, true)
      return { state: 'error', reason: errorCode(error) ?? 'unreadable' }
    }
    if (tail.summary?.version !== tail.version) {
      tail.summary = { version: tail.version, summary: agentSummary(tail.state) }
    }
    return { state: 'read', tail, summary: tail.summary.summary, tailVersion: tail.version }
  }

  /** Parses what was appended to each subagent transcript; whether any whole line was read. */
  private async readSubagents(
    path: string,
    tail: Tail,
    lines: { count: number }
  ): Promise<boolean> {
    const folder = subagentsFolder(path)
    let names: string[]
    try {
      names = await (this.fs.readdir ?? readdir)(folder)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') return false
      throw error
    }
    let read = false
    for (const name of names.filter((n) => n.endsWith('.jsonl')).sort()) {
      const file = join(folder, name)
      let info: { isFile(): boolean; size: number; ino: number }
      try {
        info = await this.fs.stat(file)
      } catch (error) {
        if (errorCode(error) === 'ENOENT') continue
        throw error
      }
      if (!info.isFile()) continue
      let sub = tail.subagents.get(name)
      if (sub && (sub.ino !== info.ino || info.size < sub.offset)) throw new Restart()
      if (!sub) {
        sub = { ino: info.ino, offset: 0, partial: Buffer.alloc(0) }
        tail.subagents.set(name, sub)
      }
      if (info.size <= sub.offset) continue
      const key = name.slice(0, -'.jsonl'.length)
      const state = tail.state
      if (
        await this.readAppended(file, sub, info.size, lines, (line) =>
          addSubagentLine(state, key, line)
        )
      ) {
        read = true
      }
    }
    return read
  }

  /**
   * Parses the bytes of `path` from the tail's offset to `size` with `add`, giving the event loop
   * a turn every 200 lines across the request; whether any whole line was read.
   */
  private async readAppended(
    path: string,
    tail: FileTail,
    size: number,
    counter: { count: number },
    add: (line: string) => void
  ): Promise<boolean> {
    const handle = await this.fs.open(path)
    let lines = 0
    try {
      let position = tail.offset
      let partial = tail.partial
      while (position < size) {
        const buffer = Buffer.alloc(Math.min(CHUNK, size - position))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
        if (bytesRead === 0) break
        position += bytesRead
        const bytes = Buffer.concat([partial, buffer.subarray(0, bytesRead)])
        const end = bytes.lastIndexOf(0x0a)
        if (end === -1) {
          partial = bytes
          continue
        }
        partial = bytes.subarray(end + 1)
        for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
          add(line)
          lines++
          if (++counter.count % LINES_PER_TURN === 0) await this.yieldToLoop()
        }
      }
      tail.offset = position
      tail.partial = Buffer.from(partial)
    } finally {
      await handle.close()
    }
    return lines > 0
  }
}

/**
 * Answers the tab's request: a session id that isn't a UUID or a folder that isn't an absolute
 * existing directory is refused before anything is read; else the transcript's summary from
 * `tailer`, `unchanged` when `since` is the version the asker holds.
 */
export async function readAgentSummary(
  request: { folder: unknown; sessionId: unknown; since?: unknown },
  deps: { home: string; fs?: TranscriptFs; tailer?: TranscriptTailer; listed?: ListedOutputs }
): Promise<AgentSummaryRead> {
  const fs = deps.fs ?? { stat }
  if (!isSessionId(request.sessionId)) return { state: 'error', reason: 'invalid session id' }
  if (!isPathArg(request.folder) || !(await isDirectory(request.folder, fs))) {
    return { state: 'error', reason: 'not a folder' }
  }
  const path = transcriptPath(deps.home, resolve(request.folder), request.sessionId)
  const since = Number.isSafeInteger(request.since) ? (request.since as number) : undefined
  const read = await (deps.tailer ?? new TranscriptTailer()).read(path, since, deps.home)
  deps.listed?.record(request.sessionId, read, deps.home)
  return read
}

export interface LookupFs {
  readdir(path: string): Promise<string[]>
  stat(path: string): Promise<{ isFile(): boolean; mtimeMs: number }>
}

/**
 * A shell's transcript (D3a): Claude Code may have run in any folder the user `cd`'d to, so the
 * session's file is looked for one level under `<home>/.claude/projects`, the most recently
 * written when several match; null when none does. `sessionId` must already be checked.
 */
export async function findSessionTranscript(
  home: string,
  sessionId: string,
  fs: LookupFs = { readdir, stat }
): Promise<string | null> {
  const projects = join(home, '.claude', 'projects')
  let folders: string[]
  try {
    folders = await fs.readdir(projects)
  } catch {
    return null
  }
  let found: { path: string; mtimeMs: number } | null = null
  for (const name of folders) {
    const path = join(projects, name, `${sessionId}.jsonl`)
    try {
      const info = await fs.stat(path)
      if (info.isFile() && (found === null || info.mtimeMs > found.mtimeMs)) {
        found = { path, mtimeMs: info.mtimeMs }
      }
    } catch {
      // Not in this folder.
    }
  }
  return found?.path ?? null
}

/**
 * Answers a shell's request (D3a, D4), which names the session alone: a session id that isn't a
 * UUID is refused before anything is read; else the summary of the transcript
 * `findSessionTranscript` finds, `none` while there is none.
 */
export async function readSessionSummary(
  request: { sessionId: unknown; since?: unknown },
  deps: { home: string; fs?: LookupFs; tailer?: TranscriptTailer; listed?: ListedOutputs }
): Promise<AgentSummaryRead> {
  if (!isSessionId(request.sessionId)) return { state: 'error', reason: 'invalid session id' }
  const path = await findSessionTranscript(deps.home, request.sessionId.toLowerCase(), deps.fs)
  const since = Number.isSafeInteger(request.since) ? (request.since as number) : undefined
  const read: AgentSummaryRead =
    path === null
      ? { state: 'none' }
      : await (deps.tailer ?? new TranscriptTailer()).read(path, since, deps.home)
  deps.listed?.record(request.sessionId, read, deps.home)
  return read
}

/**
 * Answers the sidebar's request: the subagents a session is running now, its transcript found by
 * the session id alone; none when the id isn't a UUID (nothing read) or there is no transcript.
 * `found` keeps each session's transcript path between requests, looked for again once it is gone.
 */
export async function readRunningSubagents(
  sessionId: unknown,
  deps: { home: string; tailer: TranscriptTailer; found: Map<string, string>; fs?: LookupFs }
): Promise<RunningSubagent[]> {
  if (!isSessionId(sessionId)) return []
  const id = sessionId.toLowerCase()
  const fs = deps.fs ?? { readdir, stat }
  let path = deps.found.get(id) ?? null
  if (path !== null) {
    const kept = await fs.stat(path).catch(() => null)
    if (!kept?.isFile()) path = null
  }
  path ??= await findSessionTranscript(deps.home, id, fs)
  if (path === null) {
    deps.found.delete(id)
    return []
  }
  deps.found.set(id, path)
  return deps.tailer.runningSubagents(path)
}
