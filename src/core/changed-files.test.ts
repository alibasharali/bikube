import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boardFilePaths, filesReport, sessionChangedPaths } from './changed-files'
import { readChangedFiles } from './transcript-changed-files'

// `board files . <transcript>` (#85 D6, AC7): the session's changed files read from fixture
// transcripts through the Agent tab's What changed parser.

const T0 = Date.parse('2026-11-30T10:00:00.000Z')
const at = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString()

const entry = (value: object): string => JSON.stringify(value)
const prompt = (text: string, seconds: number, sidechain = false): string =>
  entry({
    type: 'user',
    timestamp: at(seconds),
    isSidechain: sidechain,
    cwd: '/repo',
    message: { role: 'user', content: text }
  })
const tool = (
  id: string,
  name: string,
  input: object,
  seconds: number,
  sidechain = false
): string =>
  entry({
    type: 'assistant',
    timestamp: at(seconds),
    isSidechain: sidechain,
    cwd: '/repo',
    message: {
      model: 'claude-opus-4-8',
      role: 'assistant',
      content: [{ type: 'tool_use', id, name, input }]
    }
  })
const result = (id: string, seconds: number, sidechain = false): string =>
  entry({
    type: 'user',
    timestamp: at(seconds),
    isSidechain: sidechain,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }
  })

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bikube-changed-files-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const transcript = (lines: string[], name = 's.jsonl'): string => {
  const path = join(dir, name)
  writeFileSync(path, `${lines.join('\n')}\n`)
  return path
}

describe("a transcript's changed files (#85 D6, AC7)", () => {
  it('lists a Write and an Edit in the order first changed, then an appended Edit', async () => {
    const lines = [
      prompt('Go', 0),
      tool('w', 'Write', { file_path: '/repo/src/x.ts', content: 'x\n' }, 1),
      result('w', 2),
      tool('e', 'Edit', { file_path: '/repo/README.md', old_string: 'a', new_string: 'b' }, 3),
      result('e', 4),
      // Edited again: still listed where it was first changed.
      tool('e2', 'Edit', { file_path: '/repo/src/x.ts', old_string: 'x', new_string: 'y' }, 5),
      result('e2', 6)
    ]
    const path = transcript(lines)
    expect(await readChangedFiles(path)).toEqual(['/repo/src/x.ts', '/repo/README.md'])
    transcript([
      ...lines,
      prompt('More', 10),
      tool('e3', 'Edit', { file_path: '/repo/src/y.ts', old_string: 'a', new_string: 'b' }, 11),
      result('e3', 12)
    ])
    expect(await readChangedFiles(path)).toEqual([
      '/repo/src/x.ts',
      '/repo/README.md',
      '/repo/src/y.ts'
    ])
  })

  it("includes deleted and renamed files and a subagent's changes; none without changes", async () => {
    const path = transcript([
      prompt('Go', 0),
      tool('t', 'Task', { subagent_type: 'general', description: 'D', prompt: 'Do it' }, 1),
      tool('b', 'Bash', { command: 'rm old.ts && git mv a.ts b.ts', description: 'Tidy' }, 2),
      result('b', 3)
    ])
    mkdirSync(join(dir, 's', 'subagents'), { recursive: true })
    writeFileSync(
      join(dir, 's', 'subagents', 'agent-a1.jsonl'),
      [
        prompt('Do it', 4, true),
        tool('s1', 'Write', { file_path: '/repo/sub.ts', content: 'x' }, 5, true),
        result('s1', 6, true)
      ].join('\n') + '\n'
    )
    expect(await readChangedFiles(path)).toEqual([
      '/repo/old.ts',
      '/repo/a.ts',
      '/repo/b.ts',
      '/repo/sub.ts'
    ])
    expect(await readChangedFiles(transcript([prompt('Hi', 0)], 'empty.jsonl'))).toEqual([])
  })

  it("rejects a transcript that can't be read", async () => {
    await expect(readChangedFiles(join(dir, 'missing.jsonl'))).rejects.toThrow()
  })
})

describe('the files a report sends (#85 D6)', () => {
  it('keeps the order, each path once, renames both ways', () => {
    expect(
      sessionChangedPaths([
        { prompt: 1, kind: 'new', path: '/r/a', added: 1, removed: 0 },
        { prompt: 1, kind: 'rename', path: '/r/a', to: '/r/b', added: 0, removed: 0 },
        { prompt: 2, kind: 'delete', path: '/r/c', added: 0, removed: 0 },
        { prompt: 2, kind: 'edit', path: '/r/b', added: 1, removed: 1 }
      ])
    ).toEqual(['/r/a', '/r/b', '/r/c'])
  })

  it('sends the first 50 and counts the rest, leaving out paths over 1,024 characters', () => {
    const paths = Array.from({ length: 60 }, (_, i) => `/repo/f${i}.ts`)
    expect(filesReport('.', paths)).toEqual({
      command: 'files',
      card: '.',
      files: paths.slice(0, 50),
      more: 10
    })
    expect(filesReport('.', [`/${'x'.repeat(1024)}`, '/repo/a'])).toEqual({
      command: 'files',
      card: '.',
      files: ['/repo/a'],
      more: 0
    })
    expect(filesReport('.', [])).toBeNull()
  })

  it("makes paths relative to the terminal's folder, outside ones absolute, each once", () => {
    expect(
      boardFilePaths(
        ['/repo/src/x.ts', '/repo/README.md', '/elsewhere/y.ts', 'src/x.ts', 'z.ts'],
        '/repo/'
      )
    ).toEqual(['src/x.ts', 'README.md', '/elsewhere/y.ts', 'z.ts'])
    expect(boardFilePaths(['/repo'], '/repo')).toEqual(['/repo'])
  })
})
