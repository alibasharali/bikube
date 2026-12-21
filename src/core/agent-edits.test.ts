import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileEdits } from './agent-edits'
import { changedLines } from './changed-lines'
import { subagentsFolder, transcriptPath } from './agent-transcript'

const ID = '11111111-2222-4333-8444-555555555555'
const use = (name: string, input: object, cwd = '/repo'): string =>
  `${JSON.stringify({ type: 'assistant', cwd, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name, input }] } })}\n`

describe('readFileEdits', () => {
  let home: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'bikube-edits-'))
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it("collects what the session's agents wrote into the file, subagents' too", async () => {
    const transcript = transcriptPath(home, '/repo', ID)
    mkdirSync(subagentsFolder(transcript), { recursive: true })
    writeFileSync(
      transcript,
      [
        use('Edit', { file_path: '/repo/src/a.ts', old_string: 'x', new_string: 'const y = 2' }),
        use('Edit', { file_path: '/repo/src/other.ts', old_string: 'x', new_string: 'nope' }),
        use('MultiEdit', {
          file_path: 'src/a.ts',
          edits: [
            { old_string: 'p', new_string: 'first' },
            { old_string: 'q', new_string: '  ' }
          ]
        }),
        'not json\n',
        use('Bash', { command: 'echo "tool_use" src/a.ts' })
      ].join('')
    )
    writeFileSync(
      join(subagentsFolder(transcript), 'agent-1.jsonl'),
      use('Write', { file_path: '/repo/src/a.ts', content: 'whole file\n' })
    )
    expect(
      await readFileEdits({ folder: '/repo', sessionId: ID, path: '/repo/src/a.ts' }, home)
    ).toEqual(['const y = 2', 'first', 'whole file\n'])
    // A shell's session is found by its id alone.
    expect(
      await readFileEdits({ folder: null, sessionId: ID, path: '/repo/src/a.ts' }, home)
    ).toHaveLength(3)
  })

  it('refuses what is no session, no absolute path or has no transcript', async () => {
    expect(
      await readFileEdits({ folder: '/repo', sessionId: '../x', path: '/repo/a' }, home)
    ).toEqual([])
    expect(await readFileEdits({ folder: '/repo', sessionId: ID, path: 'a.ts' }, home)).toEqual([])
    expect(await readFileEdits({ folder: '/repo', sessionId: ID, path: '/repo/a' }, home)).toEqual(
      []
    )
  })
})

describe('changedLines', () => {
  const doc = [
    'import a',
    '',
    'const x = 1',
    'const y = 2',
    '',
    'function f() {',
    '  return x',
    '}',
    ''
  ].join('\n')

  it('marks the lines each text covers, blank lines left out', () => {
    expect(changedLines(doc, ['const y = 2'])).toEqual([4])
    expect(changedLines(doc, ['const y = 2\n\nfunction f() {\n  return x\n}'])).toEqual([
      4, 6, 7, 8
    ])
    expect(changedLines(doc, ['return x', 'gone since', ''])).toEqual([7])
  })

  it('marks every place a text stands, and nothing for a whole new file', () => {
    expect(changedLines('a\nb\na\n', ['a'])).toEqual([1, 3])
    expect(changedLines(doc, [doc])).toEqual([])
    expect(changedLines('a\r\nx\r\n', ['x'])).toEqual([2])
  })
})
