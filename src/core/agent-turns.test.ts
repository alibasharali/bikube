import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readSessionReply } from './agent-reply'
import { formatTurns, isPromptLine, readTurns } from './agent-turns'

const ID = '26c52c32-1d74-4034-ad2e-8c784c5c67a4'
const line = (entry: object): string => JSON.stringify(entry)
const prompt = (text: string): string =>
  line({ type: 'user', timestamp: '2026-12-07T10:00:00Z', message: { content: text } })
const say = (text: string): string =>
  line({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const tool = (id: string, name: string, input: object): string =>
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, isError = false): string =>
  line({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error: isError }]
    }
  })
const end = line({ type: 'system', subtype: 'turn_duration' })
const interrupt = line({
  type: 'user',
  message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] }
})

describe('formatTurns', () => {
  it('prints the prompt, the text and tool lines in order, a failed tool marked', () => {
    const text = formatTurns([
      prompt('Fix the login bug'),
      say('Looking at it.'),
      tool('t1', 'Bash', { command: 'npm test\n  --silent' }),
      result('t1', true),
      tool('t2', 'Edit', { file_path: 'src/login.ts' }),
      result('t2'),
      line({
        type: 'assistant',
        isSidechain: true,
        message: { content: [{ type: 'text', text: 'sub' }] }
      }),
      say('Fixed.'),
      end
    ])
    expect(text).toMatch(
      /^── Prompt · \d{4}-\d\d-\d\d \d\d:\d\d ──\nFix the login bug\n\n── Response ──\n/
    )
    expect(text).toContain(
      'Looking at it.\n\n→ Bash: npm test --silent (failed)\n→ Edit: src/login.ts\n\nFixed.\n'
    )
    expect(text).not.toContain('sub')
    expect(text).not.toContain('still working')
  })

  it('marks an interrupted turn and one still going', () => {
    expect(formatTurns([prompt('a'), say('x'), interrupt])).toContain('(interrupted)')
    expect(formatTurns([prompt('a')])).toContain('(no response yet)\n(still working)')
  })
})

describe('isPromptLine', () => {
  it('is a typed prompt only, not a tool result, interrupt or command output', () => {
    expect(isPromptLine(prompt('hi'))).toBe(true)
    expect(isPromptLine(result('t1'))).toBe(false)
    expect(isPromptLine(interrupt)).toBe(false)
    expect(isPromptLine(prompt('<command-name>/model</command-name>'))).toBe(false)
  })
})

describe('readTurns and readSessionReply', () => {
  let home = ''
  afterEach(() => rmSync(home, { recursive: true, force: true }))
  const write = (lines: string[]): void => {
    home = mkdtempSync(join(tmpdir(), 'bikube-turns-'))
    const folder = join(home, '.claude', 'projects', '-a')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${ID}.jsonl`), lines.join('\n') + '\n')
  }

  it('reads the last n turns by session id alone, in order', async () => {
    write([prompt('one'), say('first'), end, prompt('two'), say('second'), end])
    const last = await readTurns({ sessionId: ID, last: 1 }, { home })
    expect(last.state === 'turns' && last.text).toContain('two')
    expect(last.state === 'turns' && last.text).not.toContain('one')
    const both = await readTurns({ sessionId: ID, last: 2 }, { home, chunk: 16 })
    expect(both.state === 'turns' && both.text.indexOf('one') < both.text.indexOf('two')).toBe(true)
    expect(await readSessionReply(ID, { home })).toEqual({ state: 'reply', text: 'second' })
  })

  it('refuses a bad id or count; none without a transcript or prompt', async () => {
    write([say('no prompt')])
    expect(await readTurns({ sessionId: ID, last: 1 }, { home })).toEqual({ state: 'none' })
    expect(await readTurns({ sessionId: 'x', last: 1 }, { home })).toMatchObject({ state: 'error' })
    expect(await readTurns({ sessionId: ID, last: 0 }, { home })).toMatchObject({ state: 'error' })
    const other = '11111111-1111-1111-1111-111111111111'
    expect(await readTurns({ sessionId: other, last: 1 }, { home })).toEqual({ state: 'none' })
    expect(await readSessionReply(other, { home })).toEqual({ state: 'none' })
  })
})
