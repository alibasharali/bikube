import { describe, expect, it } from 'vitest'
import { reopenPromptLine, showReopenPrompt } from './reopen-prompt'

const off = { reopenAtLaunch: false, reopenAsked: false }

describe('showReopenPrompt', () => {
  it('asks while the setting is off, never asked, and the plan reopens something', () => {
    expect(showReopenPrompt(off, { terminals: 1, files: 0 }, false)).toBe(true)
    expect(showReopenPrompt(off, { terminals: 0, files: 2 }, false)).toBe(true)
  })

  it('never asks with nothing to reopen (so never over the view prompt, which has no workspace)', () => {
    expect(showReopenPrompt(off, { terminals: 0, files: 0 }, false)).toBe(false)
  })

  it('never asks while the setting is on or once asked', () => {
    const counts = { terminals: 1, files: 1 }
    expect(showReopenPrompt({ reopenAtLaunch: true, reopenAsked: false }, counts, false)).toBe(
      false
    )
    expect(showReopenPrompt({ reopenAtLaunch: true, reopenAsked: true }, counts, false)).toBe(false)
    expect(showReopenPrompt({ reopenAtLaunch: false, reopenAsked: true }, counts, false)).toBe(
      false
    )
  })

  it('never asks when skipped', () => {
    expect(showReopenPrompt(off, { terminals: 1, files: 1 }, true)).toBe(false)
  })
})

describe('reopenPromptLine', () => {
  it('names each non-zero part, singular for 1', () => {
    expect(reopenPromptLine({ terminals: 1, files: 1 })).toBe('1 terminal and 1 file')
    expect(reopenPromptLine({ terminals: 3, files: 2 })).toBe('3 terminals and 2 files')
    expect(reopenPromptLine({ terminals: 2, files: 0 })).toBe('2 terminals')
    expect(reopenPromptLine({ terminals: 0, files: 1 })).toBe('1 file')
  })
})
