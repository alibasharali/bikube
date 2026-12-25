/**
 * The Claude settings file Bikube gives every Claude Code card (#31 D14, D15, D16): hooks that set
 * the calling card's activity with `board activity`, and a session start hook that tells Claude
 * to keep a one-line `board status`. The same text ships as `resources/bin/claude-settings.json`
 * and `resources/bin/claude-instruction.txt` (the local instruction; a test keeps them equal) and
 * is written beside the remote `board` in SSH cards, with the instruction SSH's `board` matches
 * (`SSH_CLAUDE_INSTRUCTION`).
 * Plain TS.
 */
import type { Activity } from './activity'

/** The settings file's name in Bikube's bin directory and in an SSH session's directory. */
export const CLAUDE_SETTINGS_FILE = 'claude-settings.json'

/** The instruction's file, beside the settings file: kept apart so it needs no JSON escaping. */
export const CLAUDE_INSTRUCTION_FILE = 'claude-instruction.txt'

/**
 * D16. No backslash, so the SSH copy stays fish-safe. The command is to be run as given: a card's
 * `$SHELL` may be fish while Claude's tool runs another shell, so anything added to it (`|| true`,
 * `; or true`, redirections) can break it, and a failure needs no handling.
 */
export const CLAUDE_INSTRUCTION =
  'You are running inside a Bikube card, a kanban board card that shows your status. ' +
  `At the end of every turn, run exactly: "$BIKUBE_BIN/board" status . '<one line>' — one short ` +
  'line, at most 80 characters, saying what you did or what you are waiting for, for example: ' +
  'Tests green, PR ready for review. Run that command alone, as written: add nothing before or ' +
  "after it (no redirection, no || true, no ; or true). Do it silently: don't mention it to the " +
  'user. If it fails, ignore it and move on.'

/** Every card may have a task description, which its `board` prints (#69 D14). */
const DESCRIPTION_INSTRUCTION =
  'This card may have a task description from the user: read it with ' +
  '"$BIKUBE_BIN/board" description . when you need the task.'

/** SSH cards' instruction: their `board` reads their own card's description (#69 D9, D14). */
export const SSH_CLAUDE_INSTRUCTION = `${CLAUDE_INSTRUCTION} ${DESCRIPTION_INSTRUCTION}`

/**
 * The local terminals' message board (#85 D9): read it before starting and before each task, post
 * a plan, progress, done and warnings. SSH cards' `board` has no message board. Printed by the
 * hidden `board messages --guide` only while the workspace's board is on (D21), never shipped in
 * `claude-instruction.txt`.
 */
export const MESSAGE_BOARD_INSTRUCTION =
  'This workspace has a message board where its cards share what they plan, do and changed. ' +
  'Before starting work, run "$BIKUBE_BIN/board" messages to see what other cards in this ' +
  'workspace plan and which files they changed. Before you start, post your plan with ' +
  `"$BIKUBE_BIN/board" post --kind plan '<plan>' (add --file <path> for each file you expect to ` +
  'change, relative to the repository root); post with --kind progress on notable progress, ' +
  '--kind done when finished, and --kind warning for anything others must know (a shared file ' +
  'changed, a migration). Before each new task and before editing a file another card listed, ' +
  `run "$BIKUBE_BIN/board" messages again. Avoid duplicating another card's work, and tell the ` +
  'user about overlaps.'

/**
 * The local cards' instruction: their `board` also reads the board and creates cards, and ports
 * work to another workspace (#69 D14). The message board's comes from `board messages --guide`
 * (#85 D21).
 */
export const LOCAL_CLAUDE_INSTRUCTION =
  `${SSH_CLAUDE_INSTRUCTION} ` +
  'When the user asks you to read this board or add cards to it (for example from their task ' +
  `tracker), use "$BIKUBE_BIN/board" list --json and "$BIKUBE_BIN/board" create <column> <title>. ` +
  'When the user asks you to port work to another workspace, run "$BIKUBE_BIN/board" workspaces, ' +
  'then write a task description from what the user asks for and pipe it to ' +
  '"$BIKUBE_BIN/board" create --workspace <workspace> --description-file - <column> <title> ' +
  '(add --worktree when the user asks for its own worktree). ' +
  "When you open a pull request for this card's work, link it to the card with " +
  '"$BIKUBE_BIN/board" pr . <url>, so it shows on the card and the user can open it. ' +
  'To tell the user something they should see or act on later (work ready to test, a failure, ' +
  'a decision to make), send a notification, listed under the bell in the sidebar: ' +
  `"$BIKUBE_BIN/board" notify '<title>' '<message>', adding a button for each next step the ` +
  `user may want to run with one click: --button '<label>' '<command>' runs a shell command in ` +
  `the background, --button-show '<label>' '<command>' runs it in a new terminal shown to the ` +
  `user (a dev server), and --button-board '<label>' '<board command>' runs a board command in ` +
  `Bikube itself, for example --button-board 'Create the card' "create Todo 'Fix the flaky test'" ` +
  'or open, close or move with a card id. ' +
  'When the user asks for a shell in the Shells tab, or for a command kept there to run again (a ' +
  `dev server, the tests), run "$BIKUBE_BIN/board" shell create '<name>' '<command>', adding ` +
  '--trigger for a command that ends and --start to also start it now; ' +
  '"$BIKUBE_BIN/board" shell list shows the ones there. ' +
  'When the user asks for something to happen on a schedule or unattended (every morning, ' +
  'every hour), make a Bikube workflow: bikube workflow create --schedule ' +
  `'<minute hour day month weekday>' '<name>' '<prompt for the agent of each run>' (for example ` +
  `--schedule '0 9 * * 1-5' for weekdays at 09:00; no --schedule for one run only on demand). ` +
  `bikube workflow list shows them, and bikube workflow run '<name>' '<payload>' starts a run ` +
  'now, with optional text for that run. board help lists every option. ' +
  `"$BIKUBE_BIN/board" help lists every command.`

/** Every hook: a silent `board` call that never fails (D15). */
const TIMEOUT = 5

/** Sets the calling card's activity, output discarded, exit 0 whatever happens. */
const activity = (value: Activity | '$a'): string =>
  `"$BIKUBE_BIN/board" activity . ${value} >/dev/null 2>&1; exit 0`

/**
 * `PreToolUse` fires for every tool: `question` for `AskUserQuestion` (Claude asking the user),
 * else `working`. A matcher can't say "every tool but one" without two hooks racing, so the one
 * command reads the tool's name from its JSON input in plain sh. Inside the input every string's
 * `"` is escaped, so only the real `tool_name` key can match. `board` runs in the background with
 * every stream detached, so Claude never waits for it before a tool (round 4 Q5).
 */
const PRE_TOOL_USE =
  `a=working; case $(cat) in *'"tool_name":"AskUserQuestion"'*|*'"tool_name": "AskUserQuestion"'*) ` +
  `a=question;; esac; "$BIKUBE_BIN/board" activity . $a </dev/null >/dev/null 2>&1 & exit 0`

/**
 * Reports the session in the hook's input to Bikube (`board session`), which the card resumes from
 * then on. The id is cut out of the JSON with parameter expansion: no backslash, no tool.
 */
const REPORT_SESSION =
  'i=${s#*\'"session_id":"\'}; [ "$i" = "$s" ] && i=${s#*\'"session_id": "\'}; i=${i%%\'"\'*}; ' +
  '"$BIKUBE_BIN/board" session . "$i" >/dev/null 2>&1'

/**
 * Reports the conversation's usage (#50 D6): cuts `transcript_path` out of the hook's input (in `s`)
 * like `REPORT_SESSION`, and runs `board usage` on it in the background with every stream
 * detached, so Claude never waits for the transcript to be read. Nothing runs without a path.
 * With `missing`, a transcript that doesn't exist yet is reported as `/dev/null`: zero usage, which
 * clears the card (after `/clear` Claude Code writes the new file only with its first entry).
 */
const reportUsage = (missing = ''): string =>
  't=${s#*\'"transcript_path":"\'}; [ "$t" = "$s" ] && t=${s#*\'"transcript_path": "\'}; ' +
  `[ "$t" = "$s" ] || { t=\${t%%'"'*}; ${missing}"$BIKUBE_BIN/board" usage . "$t" </dev/null >/dev/null 2>&1 & }`

/**
 * Reports the usage (every source: startup, resume, clear, compact; #50 D6) and prints the instruction,
 * which Claude adds to its context, unless the card was started with `BIKUBE_CLAUDE_STATUS=0` (the
 * Claude Code status updates setting off). In the Orchestrator (`BIKUBE_ORCHESTRATOR` set, #81 D15)
 * and in a workflow's run (`BIKUBE_WORKFLOW` set) it prints `board guide`'s output instead; elsewhere the instruction is followed by
 * `board messages --guide`, the message board's instruction while the workspace's board is on and
 * nothing while off (#85 D21; an SSH card's `board` refuses it unseen). A `/resume` reports the
 * resumed session, so the card resumes it next time.
 */
const SESSION_START =
  `s=$(cat); ${reportUsage('[ -e "$t" ] || t=/dev/null; ')}; case $s in *'"source":"resume"'*|*'"source": "resume"'*) ${REPORT_SESSION};; esac; ` +
  `[ "$BIKUBE_CLAUDE_STATUS" = 0 ] || if [ -n "$BIKUBE_ORCHESTRATOR$BIKUBE_WORKFLOW" ]; then "$BIKUBE_BIN/board" guide </dev/null 2>/dev/null; ` +
  `else cat "$BIKUBE_BIN/${CLAUDE_INSTRUCTION_FILE}" 2>/dev/null; "$BIKUBE_BIN/board" messages --guide </dev/null 2>/dev/null; fi; ` +
  'exit 0'

/**
 * Reports the session's changed files to the message board (#85 D6): after `reportUsage` (which
 * cut `t` out of the input), `board files` on the transcript in the background with every stream
 * detached, so Claude never waits and nothing shows (an SSH card's `board` refuses it unseen).
 */
const REPORT_FILES =
  '[ "$t" = "$s" ] || "$BIKUBE_BIN/board" files . "$t" </dev/null >/dev/null 2>&1 &'

/**
 * Claude's turn ended: the usage so far and the session's changed files are reported, and the card
 * waits for the user.
 */
const STOP = `s=$(cat); ${reportUsage()}; ${REPORT_FILES} ${activity('waiting')}`

/**
 * A message sent: the card has a conversation to resume (reported), and Claude is working. What is
 * new on the workspace's message board since the terminal last read it is printed, which Claude
 * adds to its context (#85 D8); errors (an SSH card's `board` has no `messages`) are dropped.
 */
const USER_PROMPT_SUBMIT =
  `s=$(cat); ${REPORT_SESSION}; "$BIKUBE_BIN/board" activity . working >/dev/null 2>&1; ` +
  '"$BIKUBE_BIN/board" messages --new </dev/null 2>/dev/null; exit 0'

const group = (command: string, matcher?: string): object => ({
  ...(matcher === undefined ? {} : { matcher }),
  hooks: [{ type: 'command', command, timeout: TIMEOUT }]
})

/** The hooks every Claude Code session in a Bikube terminal gets. */
const hooks = (): object => ({
  SessionStart: [group(SESSION_START)],
  UserPromptSubmit: [group(USER_PROMPT_SUBMIT)],
  PreToolUse: [group(PRE_TOOL_USE, '*')],
  // A permission prompt or an input request, not the idle reminder.
  Notification: [group(activity('question'), 'permission_prompt|elicitation_dialog')],
  Stop: [group(STOP)]
})

/** The settings file's text for an SSH card: only hooks (D15). */
export function claudeSettings(): string {
  return `${JSON.stringify({ hooks: hooks() }, null, 2)}\n`
}

/**
 * The status line of a local session: `board statusline` keeps the usage limits Claude Code
 * hands a status line (the Agents panel shows them) and prints the user's own status line, so
 * theirs shows as before. Local only: an SSH card's `board` has no such command.
 */
export const STATUS_LINE = '"$BIKUBE_BIN/board" statusline'

/** The local settings file's text (`resources/bin/claude-settings.json`): hooks and the status line. */
export function localClaudeSettings(): string {
  const settings = { hooks: hooks(), statusLine: { type: 'command', command: STATUS_LINE } }
  return `${JSON.stringify(settings, null, 2)}\n`
}
