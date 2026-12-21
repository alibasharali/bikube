/**
 * The `board` command's entry (#9 D4): the `board` wrapper runs this module with Bikube's own
 * executable as Node (`ELECTRON_RUN_AS_NODE=1`). Built next to main's bundle as `board-cli.js`;
 * it imports no Electron module.
 */
import { runStatusLine } from '../core/agent-limits'
import { runBoard } from '../core/board-client'

const args = process.argv.slice(2)

/** Everything on stdin, as text. */
const readInput = async (): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

// `board statusline`: Claude Code's status line command in a Bikube terminal. It talks to no
// socket: it keeps the limits in its input and prints the user's own status line.
if (args[0] === 'statusline') {
  void readInput()
    .then((input) => runStatusLine(input, process.env, (text) => process.stdout.write(text)))
    .catch(() => 0)
    .then((code) => {
      process.exitCode = code
    })
} else
  void runBoard(args, process.env, {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text)
  }).then((code) => {
    process.exitCode = code
  })
