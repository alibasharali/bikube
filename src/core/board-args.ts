/**
 * Argument parsing for the `board` command (#9 D1). Plain TS: the CLI entry passes the
 * arguments after `board` and prints or sends what comes back.
 */

import { isActivityValue, type ActivityValue } from './activity'
import type { ClaudeUsage } from './claude-usage-types'
import type { PostKind } from './message-board'
import type { ButtonMode, NotificationButton, NotificationTone } from './notifications'

/**
 * What SSH cards' `board` takes (#25): the card commands only, and `description` for their own
 * card (`.` or its id, #69 D5, D9).
 */
export const SSH_BOARD_USAGE = `usage: board move <card> <column>
       board status <card> <text>
       board activity <card> working|waiting|question|none
       board session <card> <session-id>
       board description .

  <card>       . for this card, or a card's id or title in this workspace
  <column>     a column title of this workspace (any case)
  <text>       the card's status text; "" clears it
  activity     working, waiting for you, or a question for you; none clears it
  session      the Claude Code session the card resumes (Bikube's Claude hooks set it)
  description  prints this card's task description (markdown); nothing when it has none
`

export const BOARD_USAGE = `usage: board workspaces [--json]
       board list [--json]
       board create [--agent <agent>] [--description-file <file>|-]
                    [--worktree [--branch <name>]] <column> <title>
       board rename <card> <title>
       board move <card> <column>
       board status <card> <text>
       board activity <card> working|waiting|question|none
       board session <card> <session-id>
       board description <card>
       board describe <card> <file>|-
       board pr <card> <url>
       board guide
       board start <card>
       board open <card>
       board close <card>
       board send <card> <text>|-
       board wait <card> [--timeout <s>]
       board reply <card>
       board turns <card> [--last <n>]
       board screen <card> [--lines <n>]
       board terminal [--show] <command>
       board shell list [--json]
       board shell create [--trigger] [--autostart] [--start] <name> [<command>]
       board palette list
       board palette run <label>
       board post [--kind plan|progress|done|warning] [--file <path>]... <text>|-
       board messages [--json] [--all] [--all-time] [--new]
       board notify [--tone info|success|warning|error]
                    [--button <label> <command>]... [--button-show <label> <command>]...
                    [--button-board <label> <board command>]... <title> [<message>|-]
       board workflow list [--json]
       board workflow show <workflow>
       board workflow run <workflow> [<payload>|-]
       board workflow create [--schedule <cron>] [--agent <agent>] [--catch-up]
                             [--disabled] <name> <prompt>|-
       board workflow enable|disable|delete <workflow>
       board workflow done|failed [<result>]

  workspaces   every workspace in sidebar order: id, name, local or ssh <host>, directory;
               * marks this card's
  list         a workspace's columns and cards, with each card's id and state
  create       a new card at the bottom of <column>, not started; prints its id and workspace
  --workspace <w>
               on list, create, rename, move, status, description and describe: the workspace
               (its id, or its name in any case) whose card and column titles to use; this
               card's workspace when left out, as for shell; on start, open, close, turns, screen and
               terminal: the workspace, the one shown when left out
  --agent <agent>
               claude, codex, gemini, opencode or pi; this card's agent when left out
               (the workspace's default when this card runs a custom command or a shell)
  --description-file <file>|-
               the new card's task description (- reads stdin)
  --worktree [--branch <name>]
               the new card gets its own git worktree on the new branch <name> (else one
               named from its title) when it is first opened; a local workspace in a git
               repository only
  <card>       . for this card, a card's id (in any workspace), or a card's title
  <column>     a column title of the workspace (any case); a move uses the card's own workspace
  <text>       the card's status text; "" clears it
  activity     working, waiting for you, or a question for you; none clears it
  session      the Claude Code session the card resumes (Bikube's Claude hooks set it)
  description  prints the card's task description (markdown); nothing when it has none
  describe     replaces it with the file's text (- reads stdin); an empty file removes it
  pr           links the card to a pull request: its URL shows as a chip on the card, which
               opens it; "" removes the link
  guide        prints the orchestrator's guide for this workspace
  start        starts a stopped card in the background
  open         shows a card at full size, starting it if needed
  close        closes a running card or terminal, as Close card does: its processes stop,
               a card is Stopped on the board and a terminal leaves the sidebar
  send         types the text (- reads stdin) into a running card, then Enter
  wait         waits until the card stops, waits for you or asks (default 600 s)
  reply        prints a Claude Code card's or terminal's last reply
  turns        prints a Claude Code card's or terminal's last turns (default 1, at most 20):
               each prompt, then everything the agent wrote and one line per tool it used
  screen       prints the last lines a running card or terminal shows, scrollback included
               (default 50, at most 2000): any agent, a shell or a dev server
  terminal     opens a new terminal running <command> (--show also shows it)
  shell        the workspace's saved shells, listed in the side panel's Shells tab and kept
               until the user deletes them
    list       every saved shell: id, name, type, state and command
    create     a new one, not started; prints its name and id. <command> is one line typed
               each time it starts, in the workspace's folder; without it, a plain shell.
               --trigger makes it run in the background and end with its command, showing done
               or failed (tests, a build). --autostart starts it whenever Bikube opens the
               workspace. --start also starts it now, in the background
  palette      lists the command palette's rows, or runs one by its label
  post         posts to this workspace's message board (- reads stdin) and prints its id;
               --kind progress when left out; --file for each file it is about (at most 50)
  messages     prints this workspace's message board, newest first: the other terminals'
               messages and the user's comments; --all adds your own, --all-time every
               message (not the newest 100), --new only what is new since you last read it
  notify       sends the user a notification, listed under the bell in Bikube's sidebar:
               a title and an optional message (- reads stdin); prints its id. Each button
               option adds a button (at most 5 in all), run when the user clicks it:
               --button runs <command> (one line) in the background, in a hidden terminal
               of this workspace that ends with it, the button showing done or failed;
               --button-show runs it in a new terminal shown to the user, which stays open
               (a dev server, something to watch); --button-board runs a board command in
               Bikube itself, with no terminal: create (with --description <text>), rename,
               move, start, open, close, send, terminal, palette run or workflow run, e.g.
               --button-board 'Open the card' 'open <card id>'
  workflow     this workspace's workflows: prompts an agent runs unattended, in a new session
               in a background terminal, started by a schedule, by the user or by this
               command. bikube workflow ... is the same command
    list       every workflow: id, name, schedule, state and last run
    show       one workflow's settings and prompt
    run        starts a run now, by the workflow's id or name; <payload> (- reads stdin) is
               text handed to that run's agent with the prompt: what to work on this time
    create     a new workflow, and prints its id. <prompt> (- reads stdin) is what the agent
               does each run. --schedule is a five-field cron expression in local time
               (minute hour day month weekday, e.g. '0 9 * * 1-5' weekdays at 09:00,
               '*/30 * * * *' every half hour); without it the workflow runs only on demand.
               --agent is claude (the default), codex, gemini, opencode or pi.
               --catch-up runs it once at launch when a scheduled run was missed while
               Bikube was closed. --disabled creates it with its schedule off. Running
               without permission prompts is the user's to set, in the Workflows tab
    enable, disable
               turn its schedule on or off; delete removes it, stopping its run
    done, failed
               from a workflow's run only: reports the run finished (or failed) with a
               one-line result, and ends the run
`

/** A changelog's key: letters, digits, `-` and `_`, at most 120. */
export const isChangelogKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value)

/** What `board create --agent` takes (#69 D8): Claude Code or a preset, never a plain shell. */
export const BOARD_AGENTS = ['claude', 'codex', 'gemini', 'opencode', 'pi'] as const
export type BoardAgent = (typeof BOARD_AGENTS)[number]

export const isBoardAgent = (value: unknown): value is BoardAgent =>
  typeof value === 'string' && (BOARD_AGENTS as readonly string[]).includes(value)

/**
 * `workspace`, on the commands that take it (#69 D6), is the `--workspace` given: an id or a
 * name, resolved by the board. Absent means the calling card's workspace.
 */
export type BoardCommand =
  | { command: 'workspaces'; format: ListFormat }
  | { command: 'list'; format: ListFormat; workspace?: string }
  | {
      command: 'create'
      column: string
      title: string
      workspace?: string
      /** `--agent` (#69 D8); absent: the calling card's agent, or the workspace's default. */
      agent?: BoardAgent
      /** From `--description-file` (#69 D8), read by the CLI; absent for none. */
      description?: string
      /** `--worktree` (#69 D10): its own worktree on first open; absent for none. */
      worktree?: true
      /**
       * `--branch` (only with `--worktree`): the worktree's new branch; absent for the one
       * `suggestBranch` names from the title, filled in by the board before it creates the card.
       */
      branch?: string
    }
  | { command: 'rename'; card: string; title: string; workspace?: string }
  | { command: 'move'; card: string; column: string; workspace?: string }
  | { command: 'status'; card: string; text: string; workspace?: string }
  | { command: 'activity'; card: string; activity: ActivityValue }
  | { command: 'session'; card: string; session: string }
  /** Prints the card's description (#69 D5). */
  | { command: 'description'; card: string; workspace?: string }
  /** Replaces the card's description with `description`, '' removing it (#69 D5). */
  | { command: 'describe'; card: string; description: string; workspace?: string }
  /** Links the card to a pull request by its URL; '' removes the link. */
  | { command: 'pr'; card: string; url: string; workspace?: string }
  /** Typed by a worktree card's setup line (#39 D3, D4); not in the usage text. */
  | { command: 'setup'; card: string; result: SetupResult }
  /** Sent by `board usage` after reading the transcript (#50 D5); not in the usage text. */
  | { command: 'usage'; card: string; usage: ClaudeUsage }
  /** The orchestrator's instructions for the calling terminal's workspace (#81 D13). */
  | { command: 'guide' }
  /** Starts a stopped card in the background (#81 D17). */
  | { command: 'start'; card: string; workspace?: string }
  /** Starts it if needed and shows it (#81 D17). */
  | { command: 'open'; card: string; workspace?: string }
  /** Closes a running card or terminal as Close card does: every pane's process stopped. */
  | { command: 'close'; card: string; workspace?: string }
  /** Types `text` into a running card's main pane, then Enter (#81 D19). */
  | { command: 'send'; card: string; text: string }
  /** Waits for the card to stop, wait or ask, `timeout` seconds at most (#81 D20). */
  | { command: 'wait'; card: string; timeout?: number }
  /** Prints a Claude Code card's last reply (#81 D21). */
  | { command: 'reply'; card: string }
  /** Prints a Claude Code card's or terminal's last `last` turns: prompt, response, tools. */
  | { command: 'turns'; card: string; last?: number; workspace?: string }
  /** Prints the last `lines` lines a running card or terminal shows, scrollback included. */
  | { command: 'screen'; card: string; lines?: number; workspace?: string }
  /** A new temporary terminal typing `line` (#81 D22), shown with `show`. */
  | { command: 'terminal'; line: string; workspace?: string; show?: true }
  /** Lists the workspace's saved shells, the ones in the Shells tab. */
  | { command: 'shell'; action: 'list'; format: ListFormat; workspace?: string }
  /** Adds a saved shell, checked by `checkShell`, started in the background with `start`. */
  | {
      command: 'shell'
      action: 'create'
      name: string
      /** Typed at each start; absent for a plain shell. */
      line?: string
      workspace?: string
      trigger?: true
      autostart?: true
      start?: true
    }
  /** Lists the palette's rows, or runs the one labelled `label` (#81 D23). */
  | { command: 'palette'; action: 'list' }
  | { command: 'palette'; action: 'run'; label: string }
  /** Posts to the calling terminal's workspace's message board (#85 D5), checked by `checkPost`. */
  | { command: 'post'; text: string; kind?: PostKind; files?: string[] }
  /**
   * Sent by `board files` after reading the transcript (#85 D6): the session's changed files, the
   * first 50 and how many more; not in the usage text.
   */
  | { command: 'files'; card: string; files: string[]; more: number }
  /** Posts a notification to the user from the calling terminal, checked by `checkNotification`. */
  | {
      command: 'notify'
      title: string
      body?: string
      tone?: NotificationTone
      buttons?: NotificationButton[]
    }
  /** Lists the calling terminal's workspace's workflows. */
  | { command: 'workflow'; action: 'list'; format: ListFormat }
  /** Prints one workflow (its id or name) with its prompt. */
  | { command: 'workflow'; action: 'show'; workflow: string }
  /** Starts a run of the workflow now, with an optional payload for that run. */
  | { command: 'workflow'; action: 'run'; workflow: string; payload?: string }
  /** A workflow's run reporting its end, with a one-line result ('' for none). */
  | { command: 'workflow'; action: 'done' | 'failed'; text: string }
  /** A new workflow in the calling terminal's workspace, checked by `checkWorkflow`. */
  | {
      command: 'workflow'
      action: 'create'
      name: string
      prompt: string
      /** A cron expression; absent for a workflow run only on demand. */
      schedule?: string
      agent?: BoardAgent
      catchUp?: true
      /** Created with its schedule off. */
      disabled?: true
    }
  /** Turns a workflow's schedule on or off, or removes it. */
  | { command: 'workflow'; action: 'enable' | 'disable' | 'delete'; workflow: string }
  /**
   * The architecture diagram's run (not in `board help`): `publish` checks the run's work folder's
   * diagram and makes it the workspace's; `changelog` saves its changelog file under `key`.
   */
  | { command: 'architecture'; action: 'publish' }
  | { command: 'architecture'; action: 'changelog'; key: string }
  /** Prints the calling terminal's workspace's message board (#85 D7, D8). */
  | {
      command: 'messages'
      format: ListFormat
      all?: true
      allTime?: true
      new?: true
      /** The hidden `--guide` (#85 D21): the message board's instruction while it is on. */
      guide?: true
    }

/** `board turns`' count: whole turns, 1 to 20. */
export const TURNS_LIMIT = 20
export const isTurnsCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= TURNS_LIMIT

/** `board screen`'s lines: the default, and whole lines 1 to 2000. */
export const SCREEN_DEFAULT_LINES = 50
export const SCREEN_MAX_LINES = 2000
export const isScreenLines = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= SCREEN_MAX_LINES

/** `board wait`'s timeout in seconds (#81 D20): the default, and the range it takes. */
export const WAIT_DEFAULT_SECONDS = 600
export const WAIT_MAX_SECONDS = 3600

/** Whether `value` is a timeout `board wait` takes: whole seconds, 1 to 3600. */
export const isWaitTimeout = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= WAIT_MAX_SECONDS

/** How `board list` prints: lines for a person, or JSON for a program. */
export type ListFormat = 'text' | 'json'

export const isListFormat = (value: unknown): value is ListFormat =>
  value === 'text' || value === 'json'

/** What a setup line reports (#39 D4). */
export type SetupResult = 'ok' | 'failed'

export const isSetupResult = (value: unknown): value is SetupResult =>
  value === 'ok' || value === 'failed'

export type BoardArgs =
  | { kind: 'help'; stdout: string; exitCode: 0 }
  | { kind: 'usage'; stderr: string; exitCode: 2 }
  | { kind: 'command'; command: BoardCommand }
  /** `board usage <card> <transcript>` (#50 D5): the client reads the transcript, then sends. */
  | { kind: 'transcript'; card: string; path: string }
  /** `board files <card> <transcript>` (#85 D6): the client reads the transcript, then sends. */
  | { kind: 'changedFiles'; card: string; path: string }
  /**
   * `board post` (#85 D5): the client reads stdin for `-` (`stdin`), checks the post, then sends
   * it; `postKind` is the `--kind` as typed.
   */
  | { kind: 'post'; postKind?: string; files: string[]; text?: string; stdin?: true }
  /**
   * `board workflow run <w> -` and `board workflow create <name> -`: the client reads stdin into
   * `field` of `command`, then sends it.
   */
  | {
      kind: 'workflowStdin'
      field: 'payload' | 'prompt'
      command: Extract<BoardCommand, { command: 'workflow'; action: 'run' | 'create' }>
    }
  /**
   * `board notify`: the client reads stdin for a `-` message (`stdin`), checks the notification,
   * then sends it; `tone` is the `--tone` as typed.
   */
  | {
      kind: 'notify'
      title: string
      body?: string
      stdin?: true
      tone?: string
      buttons: NotificationButton[]
    }
  /** `board send <card> -` (#81 D19): the client reads stdin, then sends its text. */
  | { kind: 'sendStdin'; card: string }
  /** `board describe <card> <file>|-` (#69 D5): the client reads the file, then sends. */
  | { kind: 'descriptionFile'; card: string; path: string; workspace?: string }
  /**
   * `board create --description-file <file>|-` (#69 D8): the client reads the file, then sends
   * `command` with its text as `description`.
   */
  | {
      kind: 'createWithDescription'
      path: string
      command: Extract<BoardCommand, { command: 'create' }>
    }

/** The commands `--workspace` selects a workspace for (#69 D6, #81 D17, D22). */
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

interface Options {
  workspace?: string
  agent?: string
  descriptionFile?: string
  branch?: string
  timeout?: string
  last?: string
  lines?: string
  json?: true
  worktree?: true
  show?: true
  trigger?: true
  autostart?: true
  start?: true
  kind?: string
  schedule?: string
  catchUp?: true
  disabled?: true
  tone?: string
  buttons?: NotificationButton[]
  files?: string[]
  all?: true
  allTime?: true
  new?: true
  guide?: true
}

/**
 * Splits `args` (after the command name) into the options the command takes and its operands:
 * each option at most once, anywhere, until `--`; null for a missing value, a repeated option or
 * an option the command doesn't take. Anything else starting with `--` is an operand.
 */
function splitOptions(
  name: string,
  args: readonly string[]
): { options: Options; operands: string[] } | null {
  const valued: Record<string, keyof Options> = {}
  if (TAKES_WORKSPACE.has(name)) valued['--workspace'] = 'workspace'
  if (name === 'workflow') {
    valued['--agent'] = 'agent'
    valued['--schedule'] = 'schedule'
  }
  if (name === 'create') {
    valued['--agent'] = 'agent'
    valued['--description-file'] = 'descriptionFile'
    valued['--branch'] = 'branch'
  }
  if (name === 'wait') valued['--timeout'] = 'timeout'
  if (name === 'turns') valued['--last'] = 'last'
  if (name === 'screen') valued['--lines'] = 'lines'
  if (name === 'post') valued['--kind'] = 'kind'
  if (name === 'notify') valued['--tone'] = 'tone'
  const takesJson =
    name === 'list' ||
    name === 'workspaces' ||
    name === 'messages' ||
    name === 'workflow' ||
    name === 'shell'
  // `board messages`' flags (#85 D7, D8).
  // `--guide` is hidden: the SessionStart hook's (#85 D21), not in the usage text.
  const flags: Record<string, 'all' | 'allTime' | 'new' | 'guide'> =
    name === 'messages'
      ? { '--all': 'all', '--all-time': 'allTime', '--new': 'new', '--guide': 'guide' }
      : {}
  const options: Options = {}
  const operands: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--') {
      operands.push(...args.slice(i + 1))
      break
    }
    const key = valued[arg]
    if (key) {
      if (options[key] !== undefined || i + 1 >= args.length) return null
      ;(options as Record<string, string>)[key] = args[++i]
      continue
    }
    // `board post --file`, any number of times (#85 D5; more than 50 is the CLI's error).
    if (name === 'post' && arg === '--file') {
      if (i + 1 >= args.length) return null
      options.files = [...(options.files ?? []), args[++i]]
      continue
    }
    // `board notify --button <label> <command>`, any number of times (more than 5 is the CLI's error).
    if (name === 'notify' && arg in BUTTON_OPTIONS) {
      if (i + 2 >= args.length) return null
      const mode = BUTTON_OPTIONS[arg]
      options.buttons = [
        ...(options.buttons ?? []),
        { label: args[i + 1], command: args[i + 2], ...(mode && { mode }) }
      ]
      i += 2
      continue
    }
    const flag = flags[arg]
    if (flag) {
      if (options[flag]) return null
      options[flag] = true
      continue
    }
    if (takesJson && arg === '--json') {
      if (options.json) return null
      options.json = true
      continue
    }
    if (name === 'create' && arg === '--worktree') {
      if (options.worktree) return null
      options.worktree = true
      continue
    }
    if (name === 'workflow' && arg in WORKFLOW_FLAGS) {
      const key = WORKFLOW_FLAGS[arg]
      if (options[key]) return null
      options[key] = true
      continue
    }
    if (name === 'terminal' && arg === '--show') {
      if (options.show) return null
      options.show = true
      continue
    }
    if (name === 'shell' && arg in SHELL_FLAGS) {
      const key = SHELL_FLAGS[arg]
      if (options[key]) return null
      options[key] = true
      continue
    }
    // An option of another command, or one `board` doesn't know: a wrong shape.
    if (KNOWN_OPTIONS.has(arg)) return null
    operands.push(arg)
  }
  return { options, operands }
}

const KNOWN_OPTIONS = new Set([
  '--workspace',
  '--agent',
  '--description-file',
  '--json',
  '--worktree',
  '--branch',
  '--timeout',
  '--last',
  '--lines',
  '--show',
  '--trigger',
  '--autostart',
  '--start',
  '--kind',
  '--file',
  '--all',
  '--all-time',
  '--new',
  '--guide',
  '--tone',
  '--button',
  '--button-show',
  '--button-board',
  '--schedule',
  '--catch-up',
  '--disabled'
])

/** `board workflow create`'s flags. */
const WORKFLOW_FLAGS: Record<string, 'catchUp' | 'disabled'> = {
  '--catch-up': 'catchUp',
  '--disabled': 'disabled'
}

/** `board shell create`'s flags. */
const SHELL_FLAGS: Record<string, 'trigger' | 'autostart' | 'start'> = {
  '--trigger': 'trigger',
  '--autostart': 'autostart',
  '--start': 'start'
}

/** `board notify`'s button options and how each one's button runs. */
const BUTTON_OPTIONS: Record<string, ButtonMode | undefined> = {
  '--button': undefined,
  '--button-show': 'show',
  '--button-board': 'board'
}

const USAGE: BoardArgs = { kind: 'usage', stderr: BOARD_USAGE, exitCode: 2 }

/** What `board <argv...>` asks for: usage (help or a wrong shape) or one command. */
export function parseBoardArgs(argv: readonly string[]): BoardArgs {
  if (argv.length === 0 || (argv.length === 1 && (argv[0] === 'help' || argv[0] === '--help'))) {
    return { kind: 'help', stdout: BOARD_USAGE, exitCode: 0 }
  }
  const [name, ...rest] = argv
  const split = splitOptions(name, rest)
  if (!split) return USAGE
  const { options, operands } = split
  const format: ListFormat = options.json ? 'json' : 'text'
  const where = options.workspace !== undefined ? { workspace: options.workspace } : {}
  if (name === 'workspaces' && operands.length === 0) {
    return { kind: 'command', command: { command: 'workspaces', format } }
  }
  if (name === 'list' && operands.length === 0) {
    return { kind: 'command', command: { command: 'list', format, ...where } }
  }
  if (name === 'messages' && operands.length === 0) {
    const command: BoardCommand = {
      command: 'messages',
      format,
      ...(options.all && { all: true as const }),
      ...(options.allTime && { allTime: true as const }),
      ...(options.new && { new: true as const }),
      ...(options.guide && { guide: true as const })
    }
    return { kind: 'command', command }
  }
  if (name === 'post' && operands.length === 1) {
    const kind = options.kind !== undefined ? { postKind: options.kind } : {}
    const files = options.files ?? []
    return operands[0] === '-'
      ? { kind: 'post', ...kind, files, stdin: true }
      : { kind: 'post', ...kind, files, text: operands[0] }
  }
  if (name === 'notify' && (operands.length === 1 || operands.length === 2)) {
    const [title, body] = operands
    return {
      kind: 'notify',
      title,
      ...(body === '-' ? { stdin: true as const } : body !== undefined && { body }),
      ...(options.tone !== undefined && { tone: options.tone }),
      buttons: options.buttons ?? []
    }
  }
  if (name === 'workflow') return parseWorkflowArgs(operands, options, format)
  if (name === 'shell') return parseShellArgs(operands, options, format)
  if (name === 'architecture') {
    if (operands.length === 1 && operands[0] === 'publish') {
      return { kind: 'command', command: { command: 'architecture', action: 'publish' } }
    }
    if (operands.length === 2 && operands[0] === 'changelog' && isChangelogKey(operands[1])) {
      return {
        kind: 'command',
        command: { command: 'architecture', action: 'changelog', key: operands[1] }
      }
    }
    return USAGE
  }
  if (name === 'description' && operands.length === 1) {
    return { kind: 'command', command: { command: 'description', card: operands[0], ...where } }
  }
  if (name === 'send' && operands.length === 2 && operands[1] === '-') {
    return { kind: 'sendStdin', card: operands[0] }
  }
  const orchestrator = parseOrchestratorCommand(name, operands, options)
  if (orchestrator !== undefined) {
    return orchestrator ? { kind: 'command', command: orchestrator } : USAGE
  }
  if (operands.length !== 2) return USAGE
  const [card, value] = operands
  if (name === 'create') {
    if (options.agent !== undefined && !isBoardAgent(options.agent)) return USAGE
    // A branch names the worktree's: without --worktree there is none (#69 D10).
    if (options.branch !== undefined && !options.worktree) return USAGE
    const command: Extract<BoardCommand, { command: 'create' }> = {
      command: 'create',
      column: card,
      title: value,
      ...where,
      ...(options.agent !== undefined && { agent: options.agent as BoardAgent }),
      ...(options.worktree && { worktree: true as const }),
      ...(options.branch !== undefined && { branch: options.branch })
    }
    if (options.descriptionFile !== undefined) {
      return { kind: 'createWithDescription', path: options.descriptionFile, command }
    }
    return { kind: 'command', command }
  }
  if (name === 'rename')
    return { kind: 'command', command: { command: 'rename', card, title: value, ...where } }
  if (name === 'move')
    return { kind: 'command', command: { command: 'move', card, column: value, ...where } }
  if (name === 'status')
    return { kind: 'command', command: { command: 'status', card, text: value, ...where } }
  if (name === 'activity' && isActivityValue(value))
    return { kind: 'command', command: { command: 'activity', card, activity: value } }
  if (name === 'session' && isSessionId(value))
    return { kind: 'command', command: { command: 'session', card, session: value } }
  if (name === 'setup' && isSetupResult(value))
    return { kind: 'command', command: { command: 'setup', card, result: value } }
  if (name === 'usage') return { kind: 'transcript', card, path: value }
  if (name === 'files') return { kind: 'changedFiles', card, path: value }
  if (name === 'describe') return { kind: 'descriptionFile', card, path: value, ...where }
  if (name === 'pr')
    return { kind: 'command', command: { command: 'pr', card, url: value, ...where } }
  return USAGE
}

/**
 * `board workflow <action> ...` (`bikube workflow ...` is the same): the action first, or after
 * the workflow it names (`workflow <workflow> run`). Only `create` takes options, only `list`
 * `--json`.
 */
function parseWorkflowArgs(
  operands: readonly string[],
  options: Options,
  format: ListFormat
): BoardArgs {
  const ACTIONS = ['list', 'show', 'run', 'create', 'enable', 'disable', 'delete', 'done', 'failed']
  let [action, ...rest] = operands
  // `workflow <workflow> run [<payload>]`, as well as `workflow run <workflow> [<payload>]`.
  if (!ACTIONS.includes(action) && ACTIONS.includes(rest[0])) {
    ;[action, rest] = [rest[0], [operands[0], ...rest.slice(1)]]
  }
  const creating = action === 'create'
  const createOnly =
    options.agent !== undefined ||
    options.schedule !== undefined ||
    options.catchUp ||
    options.disabled
  if ((createOnly && !creating) || (options.json && action !== 'list')) return USAGE
  const command = 'workflow' as const
  switch (action) {
    case 'list':
      return rest.length === 0 ? { kind: 'command', command: { command, action, format } } : USAGE
    case 'show':
    case 'enable':
    case 'disable':
    case 'delete':
      return rest.length === 1
        ? { kind: 'command', command: { command, action, workflow: rest[0] } }
        : USAGE
    case 'done':
    case 'failed':
      return rest.length <= 1
        ? { kind: 'command', command: { command, action, text: rest[0] ?? '' } }
        : USAGE
    case 'run': {
      if (rest.length < 1 || rest.length > 2) return USAGE
      const [workflow, payload] = rest
      const run = { command, action, workflow }
      if (payload === '-') return { kind: 'workflowStdin', field: 'payload', command: run }
      return { kind: 'command', command: payload ? { ...run, payload } : run }
    }
    case 'create': {
      if (rest.length !== 2) return USAGE
      if (options.agent !== undefined && !isBoardAgent(options.agent)) return USAGE
      const [name, prompt] = rest
      const create = {
        command,
        action,
        name,
        prompt,
        ...(options.schedule !== undefined && { schedule: options.schedule }),
        ...(options.agent !== undefined && { agent: options.agent as BoardAgent }),
        ...(options.catchUp && { catchUp: true as const }),
        ...(options.disabled && { disabled: true as const })
      }
      return prompt === '-'
        ? { kind: 'workflowStdin', field: 'prompt', command: create }
        : { kind: 'command', command: create }
    }
    default:
      return USAGE
  }
}

/** `board shell list|create`: `list` takes `--json`, `create` its flags and an optional command. */
function parseShellArgs(
  operands: readonly string[],
  options: Options,
  format: ListFormat
): BoardArgs {
  const [action, name, line] = operands
  const { trigger, autostart, start, json } = options
  const command = 'shell' as const
  const where = options.workspace !== undefined ? { workspace: options.workspace } : {}
  if (action === 'list' && operands.length === 1 && !trigger && !autostart && !start) {
    return { kind: 'command', command: { command, action, format, ...where } }
  }
  if (action !== 'create' || operands.length < 2 || operands.length > 3 || json) return USAGE
  return {
    kind: 'command',
    command: {
      command,
      action,
      name,
      ...(line !== undefined && { line }),
      ...where,
      ...(trigger && { trigger }),
      ...(autostart && { autostart }),
      ...(start && { start })
    }
  }
}

/**
 * The command `name` that drives the board and the app, with its operands (#81 D13, D17–D23): undefined when
 * `name` is none of them, null for a wrong shape.
 */
function parseOrchestratorCommand(
  name: string,
  operands: readonly string[],
  options: Options
): BoardCommand | null | undefined {
  const where = options.workspace !== undefined ? { workspace: options.workspace } : {}
  const one = operands.length === 1 ? operands[0] : undefined
  switch (name) {
    case 'guide':
      return operands.length === 0 ? { command: 'guide' } : null
    case 'start':
    case 'open':
    case 'close':
      return one === undefined ? null : { command: name, card: one, ...where }
    case 'reply':
      return one === undefined ? null : { command: 'reply', card: one }
    case 'turns': {
      if (one === undefined) return null
      if (options.last === undefined) return { command: 'turns', card: one, ...where }
      const last = /^[0-9]+$/.test(options.last) ? Number(options.last) : NaN
      return isTurnsCount(last) ? { command: 'turns', card: one, last, ...where } : null
    }
    case 'screen': {
      if (one === undefined) return null
      if (options.lines === undefined) return { command: 'screen', card: one, ...where }
      const lines = /^[0-9]+$/.test(options.lines) ? Number(options.lines) : NaN
      return isScreenLines(lines) ? { command: 'screen', card: one, lines, ...where } : null
    }
    case 'send':
      return operands.length === 2
        ? { command: 'send', card: operands[0], text: operands[1] }
        : null
    case 'wait': {
      if (one === undefined) return null
      if (options.timeout === undefined) return { command: 'wait', card: one }
      const timeout = /^[0-9]+$/.test(options.timeout) ? Number(options.timeout) : NaN
      return isWaitTimeout(timeout) ? { command: 'wait', card: one, timeout } : null
    }
    case 'terminal':
      return one === undefined
        ? null
        : { command: 'terminal', line: one, ...where, ...(options.show && { show: true as const }) }
    case 'palette':
      if (operands[0] === 'list' && operands.length === 1) {
        return { command: 'palette', action: 'list' }
      }
      if (operands[0] === 'run' && operands.length === 2) {
        return { command: 'palette', action: 'run', label: operands[1] }
      }
      return null
    default:
      return undefined
  }
}

/** A Claude Code session id: a UUID, any case. */
export function isSessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
}
