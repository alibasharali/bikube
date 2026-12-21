/**
 * The usage limits Claude Code reports, kept for the Agents panel. Claude Code gives them only to
 * a status line command (`rate_limits` in its JSON input, for claude.ai subscribers), so Bikube's
 * Claude settings name `board statusline` as one: it saves the limits to
 * `<userData>/bikube-limits.json` and then runs the user's own status line command with the same
 * input, printing what it prints, so the user's status line shows as before. No credential is
 * read anywhere. Node; the CLI runs it, main reads the file.
 */
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DAY_MS, HOUR_MS, type LimitWindow } from './agents-overview-types'

export const LIMITS_FILE = 'bikube-limits.json'
/** How long the user's own status line command gets. */
const USER_COMMAND_TIMEOUT_MS = 5000

export interface SavedLimits {
  version: 1
  claude?: { at: number; windows: LimitWindow[] }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** One of `rate_limits`' windows; null when it isn't there. */
function windowOf(raw: unknown, label: string, windowMs: number): LimitWindow | null {
  if (!isRecord(raw)) return null
  const used = raw.used_percentage
  if (typeof used !== 'number' || !isFinite(used)) return null
  const resets = raw.resets_at
  return {
    label,
    used: Math.max(0, Math.min(100, used)),
    // Unix epoch seconds.
    resetsAt: typeof resets === 'number' && isFinite(resets) && resets > 0 ? resets * 1000 : null,
    windowMs
  }
}

/** The limit windows in a status line's input; empty when it carries none. */
export function statusLineLimits(input: unknown): LimitWindow[] {
  const limits = isRecord(input) ? input.rate_limits : null
  if (!isRecord(limits)) return []
  return [
    windowOf(limits.five_hour, '5-hour', 5 * HOUR_MS),
    windowOf(limits.seven_day, 'Weekly', 7 * DAY_MS)
  ].filter((w): w is LimitWindow => w !== null)
}

/** The saved limits read back; windows that reset since are dropped. */
export function readSavedLimits(raw: unknown, now: number): SavedLimits['claude'] | undefined {
  if (!isRecord(raw) || !isRecord(raw.claude) || typeof raw.claude.at !== 'number') return undefined
  const windows = (Array.isArray(raw.claude.windows) ? raw.claude.windows : [])
    .filter(isRecord)
    .flatMap((w): LimitWindow[] =>
      typeof w.label === 'string' && typeof w.used === 'number' && isFinite(w.used)
        ? [
            {
              label: w.label.slice(0, 40),
              used: Math.max(0, Math.min(100, w.used)),
              resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt : null,
              windowMs: typeof w.windowMs === 'number' ? w.windowMs : null
            }
          ]
        : []
    )
    .filter((w) => w.resetsAt === null || w.resetsAt > now)
  return { at: raw.claude.at, windows }
}

/**
 * Keeps the windows a status line reported: each replaces the saved one of its label, a saved
 * window the input lacks stays until it resets (Claude Code sends each window independently).
 */
export async function saveLimits(file: string, windows: LimitWindow[], now: number): Promise<void> {
  if (windows.length === 0) return
  let saved: unknown
  try {
    saved = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    saved = undefined
  }
  const kept = (readSavedLimits(saved, now)?.windows ?? []).filter(
    (old) => !windows.some((w) => w.label === old.label)
  )
  const next: SavedLimits = { version: 1, claude: { at: now, windows: [...windows, ...kept] } }
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 })
  await fs.rename(tmp, file)
}

/** Bikube's own status line, as a user's settings would never name it. */
const OWN_COMMAND = /board"?\s+statusline\b/

/**
 * The user's own status line command for a session in `cwd`: the first of the project's local
 * and shared settings and the user's that names one, as Claude Code's precedence has it.
 */
export async function userStatusLine(cwd: string | null, home = homedir()): Promise<string | null> {
  const files = [
    ...(cwd
      ? [join(cwd, '.claude', 'settings.local.json'), join(cwd, '.claude', 'settings.json')]
      : []),
    join(home, '.claude', 'settings.json')
  ]
  for (const file of files) {
    try {
      const settings: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
      const line = isRecord(settings) ? settings.statusLine : null
      if (!isRecord(line) || typeof line.command !== 'string' || !line.command.trim()) continue
      if (line.type !== undefined && line.type !== 'command') continue
      return OWN_COMMAND.test(line.command) ? null : line.command
    } catch {
      // No such file, or not JSON: the next one.
    }
  }
  return null
}

/** Runs the user's command with the status line's input, its output ours; resolves when it ends. */
function runUserCommand(
  command: string,
  input: string,
  out: (text: string) => void
): Promise<void> {
  return new Promise((done) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'ignore'] })
    const timer = setTimeout(() => child.kill(), USER_COMMAND_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => out(chunk.toString('utf8')))
    child.on('error', () => {
      clearTimeout(timer)
      done()
    })
    child.on('close', () => {
      clearTimeout(timer)
      done()
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/**
 * `board statusline`: saves the limits in the input beside Bikube's data (found from the board
 * socket's place, `<userData>/board/board.sock`), then prints the user's own status line. Never
 * fails the status line: anything wrong prints nothing.
 */
export async function runStatusLine(
  input: string,
  env: Record<string, string | undefined>,
  out: (text: string) => void,
  now = Date.now()
): Promise<number> {
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    parsed = undefined
  }
  const socket = env.BIKUBE_SOCKET
  if (socket) {
    const file = join(dirname(dirname(socket)), LIMITS_FILE)
    await saveLimits(file, statusLineLimits(parsed), now).catch(() => {})
  }
  const workspace = isRecord(parsed) && isRecord(parsed.workspace) ? parsed.workspace : null
  const cwd =
    typeof workspace?.project_dir === 'string'
      ? workspace.project_dir
      : isRecord(parsed) && typeof parsed.cwd === 'string'
        ? parsed.cwd
        : null
  const command = await userStatusLine(cwd, env.HOME || homedir())
  if (command) await runUserCommand(command, input, out)
  return 0
}
