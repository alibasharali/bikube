/**
 * The `board` command's client side (#9 D1, D6, D9): parse the arguments, send one request line
 * to main's socket, print the outcome. Plain Node; the CLI entry wires it to the process.
 */
import { createConnection } from 'node:net'
import { parseBoardArgs, type BoardCommand } from './board-args'
import { NOT_IN_A_CARD } from './board-commands'
import { readClaudeUsage } from './claude-usage'
import { filesReport } from './changed-files'
import { readChangedFiles } from './transcript-changed-files'
import { checkSendText } from './board-send'
import { checkPost } from './message-board'
import { checkNotification, isNotificationTone } from './notifications'
import { readDescriptionFile, readProcessStdin, readTextFile, STDIN_PATH } from './description-file'
import {
  ANSWER_TIMEOUT_MS,
  answerTimeoutMs,
  NO_ANSWER,
  parseReplyLine,
  serializeRequest,
  type BoardReply
} from './board-protocol'

export { ANSWER_TIMEOUT_MS, NO_ANSWER }
export const NOT_RUNNING = 'board: Bikube is not running'

export interface BoardOutput {
  stdout(text: string): void
  stderr(text: string): void
}

/**
 * Sends one request line to the socket at `path` and resolves with main's reply: never rejects.
 * No listener is `NOT_RUNNING`; a missing, invalid or late reply is `NO_ANSWER`.
 */
export function sendBoardRequest(
  path: string,
  line: string,
  timeoutMs = ANSWER_TIMEOUT_MS
): Promise<BoardReply> {
  return new Promise((resolve) => {
    let connected = false
    let received = ''
    let settled = false
    const socket = createConnection(path)
    const finish = (reply: BoardReply): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(reply)
    }
    const timer = setTimeout(() => finish({ ok: false, error: NO_ANSWER }), timeoutMs)
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      connected = true
      socket.write(line)
    })
    socket.on('data', (chunk: string) => {
      received += chunk
      const newline = received.indexOf('\n')
      if (newline < 0) return
      finish(parseReplyLine(received.slice(0, newline)) ?? { ok: false, error: NO_ANSWER })
    })
    socket.on('error', () => finish({ ok: false, error: connected ? NO_ANSWER : NOT_RUNNING }))
    socket.on('close', () => finish({ ok: false, error: NO_ANSWER }))
  })
}

/**
 * Runs `board <argv>` with `env`'s `BIKUBE_CARD_ID` and `BIKUBE_SOCKET`; resolves with the exit code.
 * `board usage` reads its transcript first (#50 D5): one that can't be read sends nothing; so
 * does `board files`, sending the session's changed files, nothing for none (#85 D6).
 * `board describe` and `board create --description-file` read their file, `readStdin` for `-`,
 * first (#69 D5, D8): one refused sends nothing. `board send` cleans its text (`-` read from
 * stdin) and refuses one over 100,000 characters before sending (#81 D19). `board post` reads
 * stdin for `-` and refuses a bad post with `checkPost`'s reason before sending (#85 D5). The reply is waited
 * for as long as the command needs (`answerTimeoutMs`: a `wait`'s timeout plus 5 s, #81 D20).
 */
export async function runBoard(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  out: BoardOutput,
  timeoutMs: number | ((command: BoardCommand) => number) = answerTimeoutMs,
  readStdin: () => Promise<Uint8Array> = readProcessStdin
): Promise<number> {
  const args = parseBoardArgs(argv)
  if (args.kind === 'help') {
    out.stdout(args.stdout)
    return args.exitCode
  }
  if (args.kind === 'usage') {
    out.stderr(args.stderr)
    return args.exitCode
  }
  const cardId = env.BIKUBE_CARD_ID
  const socketPath = env.BIKUBE_SOCKET
  // Checked before a transcript is read: outside a card, `board usage` reads nothing.
  if (!cardId || !socketPath) {
    out.stderr(`${cardId ? NOT_RUNNING : NOT_IN_A_CARD}\n`)
    return 1
  }
  let command: BoardCommand
  if (args.kind === 'transcript') {
    try {
      command = { command: 'usage', card: args.card, usage: await readClaudeUsage(args.path) }
    } catch {
      out.stderr(`board: can't read ${args.path}\n`)
      return 1
    }
  } else if (args.kind === 'changedFiles') {
    // The session's changed files (#85 D6): none sends nothing.
    let paths: string[]
    try {
      paths = await readChangedFiles(args.path)
    } catch {
      out.stderr(`board: can't read ${args.path}\n`)
      return 1
    }
    const report = filesReport(args.card, paths)
    if (!report) return 0
    command = report
  } else if (args.kind === 'descriptionFile' || args.kind === 'createWithDescription') {
    const read = await readDescriptionFile(args.path, readStdin)
    if (!read.ok) {
      out.stderr(`${read.error}\n`)
      return 1
    }
    if (args.kind === 'createWithDescription') {
      // An empty file is no description (#69 D1): the card is created without one.
      command = read.description ? { ...args.command, description: read.description } : args.command
    } else {
      command = {
        command: 'describe',
        card: args.card,
        description: read.description,
        ...(args.workspace !== undefined && { workspace: args.workspace })
      }
    }
  } else if (args.kind === 'post') {
    // `-` reads stdin (#85 D5); the post is checked here, so a bad one sends nothing.
    let text = args.text ?? ''
    if (args.stdin) {
      const read = await readTextFile(STDIN_PATH, readStdin)
      if (!read.ok) {
        out.stderr(`${read.error}\n`)
        return 1
      }
      text = read.text
    }
    const checked = checkPost({ kind: args.postKind, text, files: args.files })
    if (!checked.ok) {
      out.stderr(`${checked.error}\n`)
      return 1
    }
    command = {
      command: 'post',
      text: checked.text,
      kind: checked.kind,
      ...(checked.files.length > 0 && { files: checked.files })
    }
  } else if (args.kind === 'notify') {
    // `-` reads the message from stdin; the notification is checked here, so a bad one sends nothing.
    let body = args.body ?? ''
    if (args.stdin) {
      const read = await readTextFile(STDIN_PATH, readStdin)
      if (!read.ok) {
        out.stderr(`${read.error}\n`)
        return 1
      }
      body = read.text
    }
    if (args.tone !== undefined && !isNotificationTone(args.tone)) {
      out.stderr('board: --tone is info, success, warning or error\n')
      return 1
    }
    const checked = checkNotification({
      title: args.title,
      body,
      buttons: args.buttons,
      ...(args.tone !== undefined && { tone: args.tone })
    })
    if (!checked.ok) {
      out.stderr(`${checked.error}\n`)
      return 1
    }
    command = {
      command: 'notify',
      title: checked.value.title,
      ...(checked.value.body && { body: checked.value.body }),
      ...(args.tone !== undefined && { tone: checked.value.tone }),
      ...(checked.value.buttons.length > 0 && { buttons: checked.value.buttons })
    }
  } else if (args.kind === 'workflowStdin') {
    // `-` reads a run's payload or a new workflow's prompt from stdin.
    const read = await readTextFile(STDIN_PATH, readStdin)
    if (!read.ok) {
      out.stderr(`${read.error}\n`)
      return 1
    }
    command = { ...args.command, [args.field]: read.text.replace(/\s+$/, '') } as BoardCommand
  } else if (args.kind === 'sendStdin') {
    const read = await readTextFile(STDIN_PATH, readStdin)
    if (!read.ok) {
      out.stderr(`${read.error}\n`)
      return 1
    }
    // A pipe's or heredoc's last new line would type an Enter of its own inside the paste: stdin's
    // trailing new lines are trimmed, as `board describe -` trims (#69 D5); an argument's never.
    command = { command: 'send', card: args.card, text: read.text.replace(/[\r\n]+$/, '') }
  } else {
    command = args.command
  }
  if (command.command === 'send') {
    const checked = checkSendText(command.text)
    if (!checked.ok) {
      out.stderr(`${checked.error}\n`)
      return 1
    }
    command = { ...command, text: checked.text }
  }
  const limit = typeof timeoutMs === 'number' ? timeoutMs : timeoutMs(command)
  const reply = await sendBoardRequest(socketPath, serializeRequest(cardId, command), limit)
  if (reply.ok) {
    if (reply.output !== undefined) out.stdout(reply.output)
    return 0
  }
  out.stderr(`${reply.error}\n`)
  return 1
}
