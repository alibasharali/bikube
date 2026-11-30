import { describe, expect, it } from 'vitest'
import { MAX_BOARD_MESSAGES, type BoardMessage } from './message-board'
import {
  mergeSynced,
  parseMessagesFile,
  sameSynced,
  serializeMessagesFile,
  type SyncedBoard
} from './message-sync-file'

// The Sync folder's bikube-messages.json and its merge (#85 D15, AC17).

const HOUR = 3_600_000
const NOW = 1_000 * HOUR

let ids = 0
function message(over: Partial<BoardMessage> = {}): BoardMessage {
  const at = over.updatedAt ?? over.postedAt ?? NOW - HOUR
  return {
    id: `m${++ids}`,
    workspaceId: 'w1',
    kind: 'progress',
    text: 'text',
    author: { kind: 'card', id: 'a', title: 'A' },
    postedAt: at,
    updatedAt: at,
    ...over
  }
}

const board = (over: Partial<SyncedBoard> = {}): SyncedBoard => ({
  messages: [],
  tombstones: {},
  authors: {},
  ...over
})

describe('mergeSynced', () => {
  it('keeps the newer updatedAt of the same id, whichever side has it', () => {
    const old = message({ id: 'x', text: 'old', updatedAt: NOW - 2 * HOUR })
    const updated = { ...old, text: 'new', updatedAt: NOW - HOUR }
    expect(
      mergeSynced(board({ messages: [old] }), board({ messages: [updated] }), NOW).messages
    ).toEqual([updated])
    expect(
      mergeSynced(board({ messages: [updated] }), board({ messages: [old] }), NOW).messages
    ).toEqual([updated])
  })

  it('keeps both sides’ messages', () => {
    const a = message({ text: 'from A' })
    const b = message({ text: 'from B' })
    const merged = mergeSynced(board({ messages: [a] }), board({ messages: [b] }), NOW)
    expect(merged.messages.map((m) => m.text)).toEqual(['from A', 'from B'])
  })

  it('unions tombstones, removing a tombstoned message and its replies', () => {
    const parent = message({ id: 'p' })
    const reply = message({ id: 'r', replyTo: 'p', author: { kind: 'user', title: 'You' } })
    const other = message({ id: 'o' })
    const merged = mergeSynced(
      board({ messages: [parent, reply, other], tombstones: { t1: NOW - HOUR } }),
      board({ tombstones: { p: NOW - HOUR } }),
      NOW
    )
    expect(merged.messages.map((m) => m.id)).toEqual(['o'])
    expect(merged.tombstones).toEqual({ t1: NOW - HOUR, p: NOW - HOUR })
  })

  it('drops tombstones over 72 h old', () => {
    const merged = mergeSynced(
      board({ tombstones: { old: NOW - 73 * HOUR, kept: NOW - 71 * HOUR } }),
      board({ tombstones: { older: NOW - 100 * HOUR } }),
      NOW
    )
    expect(merged.tombstones).toEqual({ kept: NOW - 71 * HOUR })
  })

  it('takes the shorter test expiry for tombstones too', () => {
    const merged = mergeSynced(board({ tombstones: { t: NOW - 2000 } }), board(), NOW, 1000)
    expect(merged.tombstones).toEqual({})
  })

  it('keeps each author’s clock with the newer at', () => {
    const merged = mergeSynced(
      board({
        authors: { a: { doneAt: NOW - 2 * HOUR, at: NOW - 2 * HOUR }, b: { at: NOW - HOUR } }
      }),
      board({ authors: { a: { at: NOW - HOUR }, c: { goneAt: NOW - HOUR, at: NOW - HOUR } } }),
      NOW
    )
    expect(merged.authors).toEqual({
      a: { at: NOW - HOUR },
      b: { at: NOW - HOUR },
      c: { goneAt: NOW - HOUR, at: NOW - HOUR }
    })
  })

  it('keeps the earlier time when the newer clock was done since before the older changed (D12)', () => {
    // The newer clock was done at T-80h and later gone; the older one, last changed at T-70h, says
    // done since T-90h: no clear can have come between them, so the earlier start stands.
    const older = { doneAt: NOW - 90 * HOUR, at: NOW - 70 * HOUR }
    const newer = { doneAt: NOW - 80 * HOUR, goneAt: NOW - 10 * HOUR, at: NOW - 10 * HOUR }
    const m = message({ id: 'x' })
    for (const [x, y] of [
      [older, newer],
      [newer, older]
    ]) {
      const merged = mergeSynced(
        board({ messages: [m], authors: { a: x } }),
        board({ messages: [m], authors: { a: y } }),
        NOW
      )
      expect(merged.authors['a']).toEqual({ ...newer, doneAt: NOW - 90 * HOUR })
      expect(merged.messages).toEqual([])
    }
  })

  it('keeps the newer clock when it was done again after the older one changed (D12)', () => {
    // A: done at T1, moved out, done again at T3; B still has T1.
    const stale = { doneAt: NOW - 80 * HOUR, at: NOW - 80 * HOUR }
    const again = { doneAt: NOW - HOUR, at: NOW - HOUR }
    const m = message({ id: 'x' })
    for (const [x, y] of [
      [stale, again],
      [again, stale]
    ]) {
      const merged = mergeSynced(
        board({ messages: [m], authors: { a: x } }),
        board({ messages: [m], authors: { a: y } }),
        NOW
      )
      expect(merged.authors['a']).toEqual(again)
      expect(merged.messages).toEqual([m])
    }
  })

  it('never brings back a message whose author’s clock ran out', () => {
    const clock = { goneAt: NOW - 80 * HOUR, at: NOW - 80 * HOUR }
    const expired = message({ id: 'gone' })
    const merged = mergeSynced(board(), board({ messages: [expired], authors: { a: clock } }), NOW)
    expect(merged).toEqual(board())
  })

  it('keeps the newest 500 messages', () => {
    const many = Array.from({ length: MAX_BOARD_MESSAGES + 2 }, (_, i) =>
      message({ id: `n${String(i).padStart(4, '0')}`, updatedAt: NOW - HOUR + i })
    )
    const merged = mergeSynced(
      board({ messages: many.slice(0, 300) }),
      board({ messages: many.slice(300) }),
      NOW
    )
    expect(merged.messages).toHaveLength(MAX_BOARD_MESSAGES)
    expect(merged.messages.some((m) => m.id === 'n0000' || m.id === 'n0001')).toBe(false)
  })

  it('gives the same board whichever side is first', () => {
    const tie = message({ id: 't', text: 'one' })
    const other = { ...tie, text: 'two' }
    expect(
      sameSynced(
        mergeSynced(board({ messages: [tie] }), board({ messages: [other] }), NOW),
        mergeSynced(board({ messages: [other] }), board({ messages: [tie] }), NOW)
      )
    ).toBe(true)
  })
})

describe('the file', () => {
  it('round-trips, leaving empty boards and read marks out', () => {
    const m = message()
    const text = serializeMessagesFile({
      w1: board({ messages: [m], tombstones: { t: NOW } }),
      w2: board()
    })
    expect(JSON.parse(text)).toEqual({
      version: 1,
      workspaces: { w1: { messages: [m], tombstones: { t: NOW }, authors: {} } }
    })
    expect(parseMessagesFile(text)).toEqual({
      ok: true,
      boards: { w1: board({ messages: [m], tombstones: { t: NOW } }) }
    })
  })

  it('gives equal text for equal boards in any order', () => {
    const a = message({ id: 'a' })
    const b = message({ id: 'b' })
    expect(serializeMessagesFile({ w: board({ messages: [b, a] }) })).toBe(
      serializeMessagesFile({ w: board({ messages: [a, b] }) })
    )
  })

  it('reads anything but version 1 with workspaces as unreadable', () => {
    expect(parseMessagesFile('{').ok).toBe(false)
    expect(parseMessagesFile('{"version":2,"workspaces":{}}').ok).toBe(false)
    expect(parseMessagesFile('{"version":1}').ok).toBe(false)
    expect(parseMessagesFile('[]').ok).toBe(false)
  })

  it('drops a malformed workspace or message, and a message of another workspace', () => {
    const m = message()
    const text = JSON.stringify({
      version: 1,
      workspaces: {
        w1: { messages: [m, { id: 1 }, message({ workspaceId: 'w2' })] },
        w2: 'no',
        w3: { messages: 'no' }
      }
    })
    expect(parseMessagesFile(text)).toEqual({ ok: true, boards: { w1: board({ messages: [m] }) } })
  })
})
