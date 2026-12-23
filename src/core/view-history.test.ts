import { describe, expect, it } from 'vitest'
import { closeView, noteViews, viewKey, type ViewHistory } from './view-history'

describe('view history', () => {
  it('keeps each workspace’s views most recent first, each once', () => {
    let history: ViewHistory = {}
    history = noteViews(history, { w: { kind: 'agentSetup' } })
    history = noteViews(history, { w: { kind: 'git' }, x: { kind: 'card', cardId: 'c' } })
    history = noteViews(history, {
      w: { kind: 'card', cardId: 'a' },
      x: { kind: 'card', cardId: 'c' }
    })
    history = noteViews(history, { w: { kind: 'agentSetup' } })
    expect(history.w!.map(viewKey)).toEqual(['agentSetup', 'card:a', 'git'])
    expect(history.x!.map(viewKey)).toEqual(['card:c'])
  })

  it('gives way to the view shown before, then the one before that, then the board', () => {
    let history = noteViews({}, { w: { kind: 'agentSetup' } })
    history = noteViews(history, { w: { kind: 'card', cardId: 'a' } })
    history = noteViews(history, { w: { kind: 'git' } })
    // The card stopped meanwhile: it is skipped.
    const first = closeView(history, 'w', 'git', (e) => e.kind !== 'card')
    expect(first.previous).toEqual({ kind: 'agentSetup' })
    const second = closeView(first.history, 'w', 'agentSetup', () => true)
    expect(second.previous).toBeNull()
    expect(closeView({}, 'other', 'git', () => true).previous).toBeNull()
  })
})
