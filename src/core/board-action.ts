/**
 * A notification button that runs a Bikube action: one `board` command line (`create Todo 'Fix
 * it'`, `open <card>`, `close <card>`), run by the app itself when the user clicks, with no
 * terminal. Plain TS: the CLI checks it when the notification is posted, the renderer parses it
 * again at the click.
 */
import { parseBoardArgs, type BoardCommand } from './board-args'

/** The `board` commands a button may run: those that act, need no stdin and print little. */
export const BUTTON_ACTIONS: readonly BoardCommand['command'][] = [
  'create',
  'rename',
  'move',
  'start',
  'open',
  'close',
  'send',
  'terminal',
  'palette',
  'workflow'
]

export type BoardActionResult = { ok: true; command: BoardCommand } | { ok: false; error: string }

/**
 * `line` split into words as a POSIX shell would for plain words and quotes: whitespace
 * separates, `'…'` is literal, `"…"` takes `\"` and `\\`, a backslash outside quotes takes the
 * next character. No expansion of any kind. Null for an unclosed quote.
 */
export function splitWords(line: string): string[] | null {
  const words: string[] = []
  let word = ''
  let started = false
  let quote: "'" | '"' | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      else word += ch
    } else if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) word += line[++i]
      else word += ch
    } else if (ch === "'" || ch === '"') {
      quote = ch
      started = true
    } else if (ch === '\\' && i + 1 < line.length) {
      word += line[++i]
      started = true
    } else if (/\s/.test(ch)) {
      if (started || word) words.push(word)
      word = ''
      started = false
    } else {
      word += ch
    }
  }
  if (quote) return null
  if (started || word) words.push(word)
  return words
}

const usage = `a button's action is one of: board ${BUTTON_ACTIONS.join(', ')}`

/**
 * The command in a button's action line: an optional leading `board`, then one of
 * `BUTTON_ACTIONS` as `board` itself takes it. `create` also takes `--description <text>`, the
 * new card's description, since a button has no file or stdin to read one from.
 */
export function parseBoardAction(line: string): BoardActionResult {
  const words = splitWords(line.trim())
  if (!words) return { ok: false, error: 'board: the action has an unclosed quote' }
  const argv = words[0] === 'board' ? words.slice(1) : words
  if (argv.length === 0) return { ok: false, error: `board: ${usage}` }
  let description: string | undefined
  if (argv[0] === 'create') {
    const at = argv.indexOf('--description')
    if (at >= 0) {
      if (at + 1 >= argv.length) return { ok: false, error: 'board: --description needs its text' }
      description = argv[at + 1]
      argv.splice(at, 2)
    }
  }
  if (!(BUTTON_ACTIONS as readonly string[]).includes(argv[0])) {
    return { ok: false, error: `board: ${usage}` }
  }
  const args = parseBoardArgs(argv)
  if (args.kind !== 'command') {
    return { ok: false, error: `board: "${line.trim()}" is not a board command a button can run` }
  }
  const { command } = args
  // Only what acts: a palette or workflow listing, or a run's own report, does nothing for a button.
  if (
    (command.command === 'palette' && command.action !== 'run') ||
    (command.command === 'workflow' && command.action !== 'run')
  ) {
    return { ok: false, error: `board: ${usage}` }
  }
  if (command.command === 'create' && description !== undefined && description.trim()) {
    return { ok: true, command: { ...command, description } }
  }
  return { ok: true, command }
}
