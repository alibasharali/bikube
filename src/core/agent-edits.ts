/**
 * What a session's agents wrote into one file, read from the transcript on demand: each `Edit`'s
 * and `MultiEdit`'s new text and each `Write`'s content naming that file, in the main transcript
 * and its subagents'. The editor finds these texts in the file as it is now and marks their
 * lines, so the reader sees what the agent changed whether or not it was committed since. Nothing
 * but the session's own transcript is read; the session id and the folder are checked first.
 */
import { readFile, readdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { isSessionId } from './agent-tab'
import { findSessionTranscript, subagentsFolder, transcriptPath } from './agent-transcript'

/** The most texts returned, and the longest one kept, in characters. */
export const MAX_EDIT_TEXTS = 300
export const MAX_EDIT_TEXT_LENGTH = 50_000
const MAX_TRANSCRIPT_BYTES = 200 * 1024 * 1024

export interface FileEditsRequest {
  /** The card's folder; null for a shell, whose transcript is found by its session alone. */
  folder: unknown
  sessionId: unknown
  /** The file, absolute. */
  path: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The new texts one tool use wrote into `target`; none for any other tool or file. */
export function editTexts(use: unknown, cwd: string | null, target: string): string[] {
  if (!isRecord(use) || use.type !== 'tool_use' || !isRecord(use.input)) return []
  const input = use.input
  const named = input.file_path ?? input.notebook_path
  if (typeof named !== 'string') return []
  const path = isAbsolute(named) ? resolve(named) : cwd ? resolve(cwd, named) : null
  if (path !== target) return []
  if (use.name === 'Edit') return typeof input.new_string === 'string' ? [input.new_string] : []
  if (use.name === 'Write') return typeof input.content === 'string' ? [input.content] : []
  if (use.name === 'NotebookEdit') {
    return typeof input.new_source === 'string' ? [input.new_source] : []
  }
  if (use.name === 'MultiEdit' && Array.isArray(input.edits)) {
    return input.edits.flatMap((edit) =>
      isRecord(edit) && typeof edit.new_string === 'string' ? [edit.new_string] : []
    )
  }
  return []
}

/** The edit texts in one transcript's lines, in order. */
export function transcriptEditTexts(text: string, target: string): string[] {
  const texts: string[] = []
  for (const line of text.split('\n')) {
    // Cheap skip: only an assistant's tool use can hold one.
    if (!line.includes('"tool_use"')) continue
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(entry) || !isRecord(entry.message)) continue
    const content = entry.message.content
    if (!Array.isArray(content)) continue
    const cwd = typeof entry.cwd === 'string' ? entry.cwd : null
    for (const block of content) texts.push(...editTexts(block, cwd, target))
  }
  return texts
}

/**
 * The texts the session's agents wrote into `path`, newest last, blank ones dropped and long ones
 * left out; empty when the request is refused or the transcript can't be read.
 */
export async function readFileEdits(request: FileEditsRequest, home: string): Promise<string[]> {
  const { sessionId, path, folder } = request
  if (!isSessionId(sessionId) || typeof path !== 'string' || !isAbsolute(path)) return []
  const transcript =
    typeof folder === 'string' && isAbsolute(folder)
      ? transcriptPath(home, resolve(folder), sessionId)
      : await findSessionTranscript(home, sessionId)
  if (!transcript) return []
  const target = resolve(path)
  const files = [transcript]
  for (const name of await readdir(subagentsFolder(transcript)).catch(() => [] as string[])) {
    if (name.endsWith('.jsonl')) files.push(join(subagentsFolder(transcript), name))
  }
  const texts: string[] = []
  let bytes = 0
  for (const file of files) {
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text === null) continue
    bytes += text.length
    if (bytes > MAX_TRANSCRIPT_BYTES) break
    texts.push(...transcriptEditTexts(text, target))
  }
  return [...new Set(texts)]
    .filter((t) => t.trim() !== '' && t.length <= MAX_EDIT_TEXT_LENGTH)
    .slice(-MAX_EDIT_TEXTS)
}
