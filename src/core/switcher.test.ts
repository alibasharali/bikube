import { describe, expect, it } from 'vitest'
import type { OpenTerminal } from './open-terminals'
import {
  MAX_RECENT,
  initialPick,
  noteShown,
  previousInWorkspace,
  stepPick,
  switcherGroups
} from './switcher'

const row = (workspaceId: string, cardId: string): OpenTerminal => ({
  kind: 'card',
  workspaceId,
  cardId,
  title: cardId,
  tool: 'claude'
})
const ROWS = [row('w1', 'a'), row('w1', 'b'), row('w2', 'c'), row('w2', 'd')]
const NAMES = new Map([
  ['w1', 'One'],
  ['w2', 'Two']
])
const ids = (rows: readonly OpenTerminal[]): string[] => rows.map((r) => r.cardId)

describe('noteShown', () => {
  it('moves the id to the front, once, capped', () => {
    expect(noteShown(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b'])
    expect(noteShown([], 'a')).toEqual(['a'])
    const many = Array.from({ length: MAX_RECENT }, (_, i) => `x${i}`)
    expect(noteShown(many, 'new')).toHaveLength(MAX_RECENT)
  })
})

describe('switcherGroups', () => {
  it('groups by workspace in sidebar order, named', () => {
    const groups = switcherGroups(ROWS, NAMES, ['d', 'a'], 'workspace')
    expect(groups.map((g) => g.name)).toEqual(['One', 'Two'])
    expect(groups.map((g) => ids(g.rows))).toEqual([
      ['a', 'b'],
      ['c', 'd']
    ])
  })

  it('in Recent order lists the most recently shown first, then the rest in sidebar order', () => {
    const groups = switcherGroups(ROWS, NAMES, ['d', 'gone', 'a'], 'recent')
    expect(groups).toHaveLength(1)
    expect(groups[0].name).toBeNull()
    expect(ids(groups[0].rows)).toEqual(['d', 'a', 'b', 'c'])
  })

  it('has no groups with no rows', () => {
    expect(switcherGroups([], NAMES, [], 'workspace')).toEqual([])
  })
})

describe('initialPick', () => {
  it('picks the most recently shown terminal that is not the one in view', () => {
    expect(initialPick(ROWS, ['c', 'b', 'a'], 'c')).toBe(1)
    // From the board, the last one shown.
    expect(initialPick(ROWS, ['c', 'b'], null)).toBe(2)
  })

  it('falls back to the first other row, or 0', () => {
    expect(initialPick(ROWS, ['gone'], 'a')).toBe(1)
    expect(initialPick([row('w1', 'a')], ['a'], 'a')).toBe(0)
    expect(initialPick([], [], null)).toBe(0)
  })
})

describe('stepPick', () => {
  it('wraps both ways', () => {
    expect(stepPick(3, 1, 4)).toBe(0)
    expect(stepPick(0, -1, 4)).toBe(3)
    expect(stepPick(0, 1, 0)).toBe(0)
  })
})

describe('previousInWorkspace', () => {
  it('gives the most recently shown other open terminal of the same workspace', () => {
    expect(previousInWorkspace(['b', 'c', 'a'], 'b', ROWS, 'w1')).toBe('a')
  })

  it('skips closed terminals and other workspaces; null for the board', () => {
    expect(previousInWorkspace(['b', 'x', 'c'], 'b', ROWS, 'w1')).toBeNull()
  })
})
