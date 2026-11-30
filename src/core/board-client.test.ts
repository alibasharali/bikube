import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOARD_USAGE, type BoardCommand } from './board-args'
import { NOT_IN_A_CARD } from './board-commands'
import { NO_ANSWER, NOT_RUNNING, runBoard } from './board-client'
import type { BoardReply, BoardRequest } from './board-protocol'
import { startBoardServer, type BoardServer } from './board-server'

let dir: string
let socketPath: string
let server: BoardServer | undefined
let raw: Server | undefined
const rawSockets: Socket[] = []

/** A bare listener that runs `onConnection` instead of answering like main. */
async function listenRaw(onConnection: (socket: Socket) => void): Promise<void> {
  raw = createServer((socket) => {
    rawSockets.push(socket)
    onConnection(socket)
  })
  await new Promise<void>((done) => raw!.listen(socketPath, done))
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bikube-cli-'))
  socketPath = join(dir, 'board.sock')
})

afterEach(async () => {
  await server?.close()
  server = undefined
  rawSockets.splice(0).forEach((socket) => socket.destroy())
  await new Promise<void>((done) => (raw ? raw.close(() => done()) : done()))
  raw = undefined
  await rm(dir, { recursive: true, force: true })
})

async function serve(handler: (request: BoardRequest) => Promise<BoardReply>): Promise<void> {
  server = await startBoardServer(socketPath, handler)
}

/** Runs `board <argv>` with the given environment; returns its exit code and output. */
async function board(
  argv: string[],
  env: Record<string, string | undefined> = { BIKUBE_CARD_ID: 'c1', BIKUBE_SOCKET: socketPath },
  timeoutMs?: number
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = ''
  let stderr = ''
  const code = await runBoard(
    argv,
    env,
    { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) },
    timeoutMs
  )
  return { code, stdout, stderr }
}

describe('runBoard', () => {
  it('sends the command for the calling card and exits 0 silently on success (#9 D9)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    expect(await board(['move', '.', 'done'])).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(handler).toHaveBeenCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'move',
      card: '.',
      column: 'done'
    })
  })

  it("sends the Orchestrator's requests as any card's, with no secret of its own (#81 D16)", async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const env = {
      BIKUBE_CARD_ID: 'orchestrator:w1',
      BIKUBE_SOCKET: socketPath,
      BIKUBE_ORCHESTRATOR_TOKEN: 'ab'.repeat(32)
    }
    expect(await board(['guide'], env)).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(handler).toHaveBeenCalledWith({ v: 1, cardId: 'orchestrator:w1', command: 'guide' })
  })

  it("prints a reply's output to stdout (list, create)", async () => {
    const handler = vi.fn(async () => ({ ok: true, output: 'c-new\n' }) as BoardReply)
    await serve(handler)
    expect(await board(['create', 'Backlog', 'Fix login'])).toEqual({
      code: 0,
      stdout: 'c-new\n',
      stderr: ''
    })
    expect(handler).toHaveBeenCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'create',
      column: 'Backlog',
      title: 'Fix login'
    })
  })

  it("prints a refusal's reason to stderr and exits 1 (#9 D9)", async () => {
    await serve(async () => ({ ok: false, error: 'board: no card "ghost" in this workspace' }))
    expect(await board(['move', 'ghost', 'Done'])).toEqual({
      code: 1,
      stdout: '',
      stderr: 'board: no card "ghost" in this workspace\n'
    })
  })

  it('prints usage to stdout for help and exits 0, to stderr for a wrong shape and exits 2 (#9 D1)', async () => {
    expect(await board([], {})).toEqual({ code: 0, stdout: BOARD_USAGE, stderr: '' })
    expect(await board(['frob'], {})).toEqual({ code: 2, stdout: '', stderr: BOARD_USAGE })
  })

  it('reads the transcript and sends its usage for the card (#50 D5)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const transcript = join(dir, 't.jsonl')
    await writeFile(
      transcript,
      `${JSON.stringify({
        type: 'assistant',
        message: {
          model: 'gpt-x',
          usage: { input_tokens: 1000, output_tokens: 1000 }
        }
      })}\n`
    )
    expect(await board(['usage', '.', transcript])).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(handler).toHaveBeenCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'usage',
      card: '.',
      usage: {
        input: 1000,
        output: 1000,
        cacheWrite: 0,
        cacheRead: 0,
        tokens: 2000,
        context: 1000,
        model: 'gpt-x'
      }
    })
  })

  it("prints can't read for an unreadable transcript, exits 1 and sends nothing (#50 D5)", async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    expect(await board(['usage', '.', '/nope.jsonl'])).toEqual({
      code: 1,
      stdout: '',
      stderr: "board: can't read /nope.jsonl\n"
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it('checks for a card before reading a transcript, so outside one it reads nothing (#50 D5)', async () => {
    expect(await board(['usage', '.', '/nope.jsonl'], {})).toEqual({
      code: 1,
      stdout: '',
      stderr: `${NOT_IN_A_CARD}\n`
    })
    expect(await board(['usage', '.', '/nope.jsonl'], { BIKUBE_CARD_ID: 'c1' })).toEqual({
      code: 1,
      stdout: '',
      stderr: `${NOT_RUNNING}\n`
    })
  })

  it('refuses without a card id (#9 D3, AC8)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    expect(await board(['move', '.', 'Done'], { BIKUBE_SOCKET: socketPath })).toEqual({
      code: 1,
      stdout: '',
      stderr: `${NOT_IN_A_CARD}\n`
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it('reports Bikube not running when nothing listens on the socket (#9 D9, AC8)', async () => {
    expect(await board(['move', '.', 'Done'])).toMatchObject({
      code: 1,
      stderr: `${NOT_RUNNING}\n`
    })
    expect(await board(['move', '.', 'Done'], { BIKUBE_CARD_ID: 'c1' })).toMatchObject({
      code: 1,
      stderr: `${NOT_RUNNING}\n`
    })
  })

  it('gives up with no answer when the app does not reply in time (#9 D9)', async () => {
    await listenRaw(() => {})
    expect(await board(['move', '.', 'Done'], undefined, 100)).toMatchObject({
      code: 1,
      stderr: `${NO_ANSWER}\n`
    })
  })

  it('reports no answer when the app closes without a valid reply', async () => {
    await listenRaw((socket) => socket.end('garbage\n'))
    expect(await board(['move', '.', 'Done'])).toMatchObject({ code: 1, stderr: `${NO_ANSWER}\n` })
  })
})

describe('runBoard: description and describe (#69 D5)', () => {
  /** Runs `board <argv>` in card c1 with `stdin` as its standard input. */
  async function boardIn(
    argv: string[],
    stdin: Uint8Array = new Uint8Array()
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    let stdout = ''
    let stderr = ''
    const code = await runBoard(
      argv,
      { BIKUBE_CARD_ID: 'c1', BIKUBE_SOCKET: socketPath },
      { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) },
      undefined,
      async () => stdin
    )
    return { code, stdout, stderr }
  }
  const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

  it("prints the card's description (AC4)", async () => {
    const handler = vi.fn(async () => ({ ok: true, output: 'Hello 69\n' }) as BoardReply)
    await serve(handler)
    expect(await boardIn(['description', '.'])).toEqual({
      code: 0,
      stdout: 'Hello 69\n',
      stderr: ''
    })
    expect(handler).toHaveBeenCalledWith({ v: 1, cardId: 'c1', command: 'description', card: '.' })
  })

  it("sends a file's text, and stdin's for -, trimmed (AC4)", async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const file = join(dir, 'task.md')
    await writeFile(file, '# Goal\nFix it\n\n')
    expect(await boardIn(['describe', 'api', file])).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(handler).toHaveBeenLastCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'describe',
      card: 'api',
      description: '# Goal\nFix it'
    })
    expect(await boardIn(['describe', '.', '-'], utf8('New text'))).toEqual({
      code: 0,
      stdout: '',
      stderr: ''
    })
    expect(handler).toHaveBeenLastCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'describe',
      card: '.',
      description: 'New text'
    })
  })

  it('sends an empty file as no description (D5)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    expect(await boardIn(['describe', '.', '-'], utf8(' \n'))).toMatchObject({ code: 0 })
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ description: '' }))
  })

  it('refuses a file over 100,000 characters, unreadable or not UTF-8, sending nothing (AC4)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const long = join(dir, 'long.md')
    await writeFile(long, 'a'.repeat(100_001))
    expect(await boardIn(['describe', '.', long])).toEqual({
      code: 1,
      stdout: '',
      stderr: 'board: Description is longer than 100,000 characters\n'
    })
    expect(await boardIn(['describe', '.', join(dir, 'nope.md')])).toEqual({
      code: 1,
      stdout: '',
      stderr: `board: can't read ${join(dir, 'nope.md')}\n`
    })
    expect(await boardIn(['describe', '.', '-'], new Uint8Array([0x61, 0xff, 0xfe]))).toEqual({
      code: 1,
      stdout: '',
      stderr: 'board: stdin is not UTF-8 text\n'
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it("reads create's --description-file, - for stdin, and sends it with the card (#69 D8, AC6)", async () => {
    const handler = vi.fn(async () => ({ ok: true, output: 'c-new Beta\n' }) as BoardReply)
    await serve(handler)
    const argv = ['create', '--workspace', 'beta', '--description-file', '-', 'Todo', 'Port X']
    expect(await boardIn(argv, utf8('# Port\nDo X'))).toEqual({
      code: 0,
      stdout: 'c-new Beta\n',
      stderr: ''
    })
    expect(handler).toHaveBeenLastCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'create',
      column: 'Todo',
      title: 'Port X',
      workspace: 'beta',
      description: '# Port\nDo X'
    })
    const long = join(dir, 'long.md')
    await writeFile(long, 'a'.repeat(100_001))
    handler.mockClear()
    expect(await boardIn(['create', '--description-file', long, 'Todo', 'x'])).toEqual({
      code: 1,
      stdout: '',
      stderr: 'board: Description is longer than 100,000 characters\n'
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it('sends a create with an empty description file as one without (#69 D1)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    await boardIn(['create', '--description-file', '-', 'Todo', 'x'], utf8('  \n'))
    expect(handler).toHaveBeenLastCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'create',
      column: 'Todo',
      title: 'x'
    })
  })

  it('sends a describe with its --workspace (#69 D6)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    await boardIn(['describe', '--workspace', 'b', 'x', '-'], utf8('t'))
    expect(handler).toHaveBeenLastCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'describe',
      card: 'x',
      description: 't',
      workspace: 'b'
    })
  })

  it('sends a 100,000-character multi-byte description whole (AC14)', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const text = '🎉é'.repeat(50_000)
    const file = join(dir, 'big.md')
    await writeFile(file, text)
    expect(await boardIn(['describe', '.', file])).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ description: text }))
  })
})

describe('runBoard: send and per-command timeouts (#81 D19, D20)', () => {
  async function run(
    argv: string[],
    stdin: Uint8Array = new Uint8Array(),
    timeoutMs?: (command: BoardCommand) => number
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    let stdout = ''
    let stderr = ''
    const code = await runBoard(
      argv,
      { BIKUBE_CARD_ID: 'c1', BIKUBE_SOCKET: socketPath },
      { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) },
      timeoutMs,
      async () => stdin
    )
    return { code, stdout, stderr }
  }
  const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

  it("sends stdin's text for -, its control characters but newline and tab removed", async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    expect(await run(['send', 'Review', '-'], utf8('fix\tit\r\n\x1b[1mnow'))).toEqual({
      code: 0,
      stdout: '',
      stderr: ''
    })
    expect(handler).toHaveBeenCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'send',
      card: 'Review',
      text: 'fix\tit\n[1mnow'
    })
  })

  it("trims stdin's trailing new lines, never an argument's", async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    await run(['send', 'Review', '-'], utf8('go on\n\nnow \r\n\n'))
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'go on\n\nnow ' }))
    await run(['send', 'Review', 'go on\n'])
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'go on\n' }))
  })

  it('sends 100,000 multi-byte characters whole, and refuses more, sending nothing', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const text = '🎉é'.repeat(50_000)
    expect(await run(['send', 'Review', '-'], utf8(text))).toMatchObject({ code: 0 })
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ text }))
    handler.mockClear()
    expect(await run(['send', 'Review', '-'], utf8(`${text}x`))).toEqual({
      code: 1,
      stdout: '',
      stderr: 'board: the text is longer than 100,000 characters\n'
    })
    expect(await run(['send', 'Review', '-'], new Uint8Array([0xff]))).toEqual({
      code: 1,
      stdout: '',
      stderr: 'board: stdin is not UTF-8 text\n'
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it("waits for each command's reply as long as its timeout says", async () => {
    await serve(
      () =>
        new Promise((resolve) => setTimeout(() => resolve({ ok: true, output: 'waiting\n' }), 200))
    )
    const seen: string[] = []
    const timeouts = (command: BoardCommand): number => {
      seen.push(command.command)
      return command.command === 'wait' ? 2000 : 50
    }
    expect(await run(['wait', 'Review'], undefined, timeouts)).toEqual({
      code: 0,
      stdout: 'waiting\n',
      stderr: ''
    })
    expect(await run(['move', '.', 'Done'], undefined, timeouts)).toMatchObject({
      code: 1,
      stderr: `${NO_ANSWER}\n`
    })
    expect(seen).toEqual(['wait', 'move'])
  })
})

describe('runBoard: post (#85 D5, AC2)', () => {
  async function run(
    argv: string[],
    stdin: Uint8Array = new Uint8Array()
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    let stdout = ''
    let stderr = ''
    const code = await runBoard(
      argv,
      { BIKUBE_CARD_ID: 'c1', BIKUBE_SOCKET: socketPath },
      { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) },
      undefined,
      async () => stdin
    )
    return { code, stdout, stderr }
  }

  it('sends the checked post and prints its id', async () => {
    const handler = vi.fn(async () => ({ ok: true, output: 'id-1\n' }) as BoardReply)
    await serve(handler)
    expect(
      await run(['post', '--kind', 'plan', '--file', 'a', '--file', 'a', ' Add login '])
    ).toEqual({
      code: 0,
      stdout: 'id-1\n',
      stderr: ''
    })
    expect(handler).toHaveBeenCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'post',
      text: 'Add login',
      kind: 'plan',
      files: ['a']
    })
    await run(['post', '-'], new TextEncoder().encode('from stdin\n'))
    expect(handler).toHaveBeenLastCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'post',
      text: 'from stdin',
      kind: 'progress'
    })
  })

  it('refuses a bad post with exit 1, sending nothing', async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const files = Array.from({ length: 51 }, (_, i) => ['--file', `f${i}`]).flat()
    for (const [argv, error] of [
      [['post', ''], 'board: post needs a text'],
      [['post', 'x'.repeat(2001)], 'board: text is over 2,000 characters'],
      [['post', '--kind', 'big', 'x'], 'board: unknown kind "big"'],
      [['post', ...files, 'x'], 'board: at most 50 files']
    ] as [string[], string][]) {
      expect(await run(argv)).toEqual({ code: 1, stdout: '', stderr: `${error}\n` })
    }
    expect(handler).not.toHaveBeenCalled()
  })
})

describe('runBoard: files (#85 D6, AC7)', () => {
  const edit = (id: string, path: string): string =>
    [
      JSON.stringify({
        type: 'assistant',
        isSidechain: false,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id,
              name: 'Edit',
              input: { file_path: path, old_string: 'a', new_string: 'b' }
            }
          ]
        }
      }),
      JSON.stringify({
        type: 'user',
        isSidechain: false,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }]
        }
      })
    ].join('\n')

  it("reads the transcript's changed files and sends the first 50 and the count of the rest", async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const transcript = join(dir, 't.jsonl')
    const paths = Array.from({ length: 60 }, (_, i) => `/repo/f${i}.ts`)
    await writeFile(transcript, `${paths.map((p, i) => edit(`e${i}`, p)).join('\n')}\n`)
    expect(await board(['files', '.', transcript])).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(handler).toHaveBeenCalledWith({
      v: 1,
      cardId: 'c1',
      command: 'files',
      card: '.',
      files: paths.slice(0, 50),
      more: 10
    })
  })

  it("sends nothing for a session with no changes, and can't read a missing transcript", async () => {
    const handler = vi.fn(async () => ({ ok: true }) as BoardReply)
    await serve(handler)
    const transcript = join(dir, 't.jsonl')
    await writeFile(transcript, '{"type":"summary"}\n')
    expect(await board(['files', '.', transcript])).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(await board(['files', '.', '/nope.jsonl'])).toEqual({
      code: 1,
      stdout: '',
      stderr: "board: can't read /nope.jsonl\n"
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it('is not in board help', () => {
    expect(BOARD_USAGE).not.toMatch(/board files/)
  })
})
