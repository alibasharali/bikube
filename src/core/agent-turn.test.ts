import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readTurnEnded, turnEntry } from './agent-turn'

const ID = '26c52c32-1d74-4034-ad2e-8c784c5c67a4'
const line = (entry: object): string => JSON.stringify(entry)
const prompt = (text: string): string => line({ type: 'user', message: { content: text } })
const assistant = line({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } })
const toolResult = line({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] }
})
const interrupt = line({
  type: 'user',
  message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] }
})
const stopSummary = line({ type: 'system', subtype: 'stop_hook_summary' })
const turnDuration = line({ type: 'system', subtype: 'turn_duration' })

describe('turnEntry', () => {
  it('reads a turn end, an interrupt and an interrupted tool use as ended', () => {
    expect(turnEntry(turnDuration)).toBe('ended')
    expect(turnEntry(stopSummary)).toBe('ended')
    expect(turnEntry(interrupt)).toBe('ended')
    expect(
      turnEntry(
        line({
          type: 'user',
          message: {
            content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }]
          }
        })
      )
    ).toBe('ended')
  })

  it('reads a prompt, a tool result and an assistant message as active', () => {
    expect(turnEntry(prompt('go on'))).toBe('active')
    expect(turnEntry(toolResult)).toBe('active')
    expect(turnEntry(assistant)).toBe('active')
  })

  it('says nothing for bookkeeping, slash commands, meta and subagent entries or bad lines', () => {
    expect(turnEntry(line({ type: 'file-history-snapshot' }))).toBeNull()
    expect(turnEntry(line({ type: 'api-request' }))).toBeNull()
    expect(turnEntry(line({ type: 'system', subtype: 'away_summary' }))).toBeNull()
    expect(turnEntry(prompt('<command-name>/model</command-name>'))).toBeNull()
    expect(turnEntry(prompt('<local-command-stdout>x</local-command-stdout>'))).toBeNull()
    expect(turnEntry(line({ type: 'user', isMeta: true, message: { content: 'x' } }))).toBeNull()
    expect(turnEntry(line({ type: 'assistant', isSidechain: true, message: {} }))).toBeNull()
    expect(turnEntry('{not json')).toBeNull()
  })
})

describe('readTurnEnded', () => {
  let home = ''
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  const write = (lines: string[]): void => {
    home = mkdtempSync(join(tmpdir(), 'bikube-turn-'))
    const folder = join(home, '.claude', 'projects', '-Users-a-proj')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${ID}.jsonl`), lines.join('\n') + '\n')
  }

  it('is ended after the Stop hook, past bookkeeping entries', async () => {
    write([prompt('hi'), assistant, stopSummary, turnDuration, line({ type: 'mode' })])
    expect(await readTurnEnded(ID, { home })).toBe(true)
  })

  it('is ended after an interrupt that ran no Stop hook', async () => {
    write([prompt('hi'), assistant, toolResult, line({ type: 'api-request' }), interrupt])
    expect(await readTurnEnded(ID, { home })).toBe(true)
  })

  it('is not ended mid-turn, nor after a new prompt following an ended turn', async () => {
    write([prompt('hi'), assistant, toolResult])
    expect(await readTurnEnded(ID, { home })).toBe(false)
    rmSync(home, { recursive: true, force: true })
    write([prompt('hi'), assistant, turnDuration, prompt('next')])
    expect(await readTurnEnded(ID, { home })).toBe(false)
  })

  it('is not ended with no transcript or a session id that is no UUID', async () => {
    write([turnDuration])
    expect(await readTurnEnded('11111111-1111-1111-1111-111111111111', { home })).toBe(false)
    expect(await readTurnEnded('../x', { home })).toBe(false)
  })
})
