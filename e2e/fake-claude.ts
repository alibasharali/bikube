import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** The Claude settings file a local card's `claude` gets in the built app (#31 D14). */
export const LOCAL_CLAUDE_SETTINGS = resolve(
  __dirname,
  '..',
  'resources',
  'bin',
  'claude-settings.json'
)

/** What a local Claude Code card's `claude` receives before its session flags (#31 D14). */
export const SETTINGS_ARGS = `--settings ${LOCAL_CLAUDE_SETTINGS}`

/**
 * A regular expression's source for what an SSH card's `claude` receives before its session flags:
 * the copy in the session's private directory (#31 D14).
 */
export const REMOTE_SETTINGS_ARGS = String.raw`--settings /\S*/bikube\.[A-Za-z0-9]{8}/claude-settings\.json`

const sessionIdLine = (id: string): string =>
  `claude --settings "$BIKUBE_CLAUDE_SETTINGS" --plugin-dir "$BIKUBE_EXTRAS" --session-id ${id}`
const resumeIdLine = (id: string): string =>
  `claude --settings "$BIKUBE_CLAUDE_SETTINGS" --plugin-dir "$BIKUBE_EXTRAS" --resume ${id}`

/**
 * The line a Claude Code card types until it has a conversation: the session id fresh, resumed
 * when it already exists (#31 D14).
 */
export const claudeFirstLine = (id: string): string => `${sessionIdLine(id)} || ${resumeIdLine(id)}`

/** The line a Claude Code card types once its hooks reported a conversation (#5 D5, #31 D14). */
export const claudeResumeLine = (id: string): string =>
  `${resumeIdLine(id)} || ${sessionIdLine(id)}`

// The fake `claude` of #5's smoke tests: it logs its arguments to $BIKUBE_CLAUDE_LOG, prints
// them, and waits on stdin. With FAKE_CLAUDE_RESUME_FAILS=1 a `--resume` run fails at once.
// A line on stdin is a message sent: like Claude Code, it writes the conversation's transcript
// (one line, at `$HOME/.claude/projects/<encoded cwd>/<id>.jsonl`, unless the test wrote one) and,
// like Bikube's real hook, reports its session with `board session`, so the card resumes it next
// time (#80 D13). With FAKE_CLAUDE_HOOK_LOG set it first runs its `--settings` file's SessionStart
// hook, as Claude Code does at a fresh start, and writes what the hook printed there (#81 AC6);
// and, once it read a line, its UserPromptSubmit hook, writing what that printed (what is new on
// the message board, #85 AC5) to `$FAKE_CLAUDE_HOOK_LOG.prompt`.
// With FAKE_CLAUDE_INPUT_LOG set it appends the line it read there (#81 AC10's `board send`).
// The workspace's extras (`--plugin-dir`, a path of the test's own) are left out of what it logs.
const FAKE_CLAUDE = `#!/bin/bash
args="$*"
args=\${args/ --plugin-dir "$BIKUBE_EXTRAS"/}
echo "$args" >> "$BIKUBE_CLAUDE_LOG"
echo "fake-claude $args"
if [ -n "$FAKE_CLAUDE_HOOK_LOG" ]; then
  settings= prev=
  for a in "$@"; do [ "$prev" = --settings ] && settings=$a; prev=$a; done
  hook=$(ELECTRON_RUN_AS_NODE=1 "$BIKUBE_EXECUTABLE" -e 'process.stdout.write(require(process.argv[1]).hooks.SessionStart[0].hooks[0].command)' "$settings")
  printf '%s' '{"session_id":"s","hook_event_name":"SessionStart","source":"startup"}' | sh -c "$hook" > "$FAKE_CLAUDE_HOOK_LOG.tmp"
  mv "$FAKE_CLAUDE_HOOK_LOG.tmp" "$FAKE_CLAUDE_HOOK_LOG"
fi
case " $* " in *" --resume "*) [ "$FAKE_CLAUDE_RESUME_FAILS" = "1" ] && exit 1 ;; esac
id=
while [ $# -gt 0 ]; do
  case "$1" in --session-id|--resume) id=$2 ;; esac
  shift
done
read -r line
if [ -n "$FAKE_CLAUDE_HOOK_LOG" ]; then
  hook=$(ELECTRON_RUN_AS_NODE=1 "$BIKUBE_EXECUTABLE" -e 'process.stdout.write(require(process.argv[1]).hooks.UserPromptSubmit[0].hooks[0].command)' "$settings")
  printf '{"session_id":"%s","hook_event_name":"UserPromptSubmit","prompt":"fake"}' "\${id:-s}" | sh -c "$hook" > "$FAKE_CLAUDE_HOOK_LOG.prompt.tmp"
  mv "$FAKE_CLAUDE_HOOK_LOG.prompt.tmp" "$FAKE_CLAUDE_HOOK_LOG.prompt"
fi
[ -n "$FAKE_CLAUDE_INPUT_LOG" ] && printf '%s\\n' "$line" >> "$FAKE_CLAUDE_INPUT_LOG"
if [ -n "$id" ]; then
  dir="$HOME/.claude/projects/$(printf '%s' "$PWD" | sed 's/[^A-Za-z0-9]/-/g')"
  mkdir -p "$dir"
  [ -e "$dir/$id.jsonl" ] || printf '%s\\n' '{"type":"summary","summary":"fake claude"}' > "$dir/$id.jsonl"
  "$BIKUBE_BIN/board" session . "$id" >/dev/null 2>&1
fi
exit 0
`

export interface FakeClaudeHome {
  /** The HOME directory; its .bash_profile and .profile put the fake `claude` first on PATH. */
  home: string
  /** The fake claude's log file. */
  log: string
  /** The environment to launch Electron with: bash as the login shell, this HOME and log. */
  env: Record<string, string>
}

/** Makes `<root>/home` with a fake `claude` on its login PATH, logging to `<root>/claude.log`. */
export function fakeClaudeHome(root: string): FakeClaudeHome {
  const home = join(root, 'home')
  const log = join(root, 'claude.log')
  mkdirSync(join(home, 'bin'), { recursive: true })
  writeFileSync(join(home, 'bin', 'claude'), FAKE_CLAUDE)
  chmodSync(join(home, 'bin', 'claude'), 0o755)
  writeFileSync(join(home, '.bash_profile'), 'export PATH="$HOME/bin:$PATH"\n')
  // And for `/bin/sh -l`, which Bikube's checks use for a shell it doesn't know (a test's wrapper).
  writeFileSync(join(home, '.profile'), 'export PATH="$HOME/bin:$PATH"\n')
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
  return { home, log, env: { ...env, SHELL: '/bin/bash', HOME: home, BIKUBE_CLAUDE_LOG: log } }
}

/** The fake claude's log, one line per run. */
export function claudeLogLines(log: string): string[] {
  return existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
    : []
}
