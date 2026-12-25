import { describe, expect, it } from 'vitest'
import {
  MAIN_VIEW,
  readAgentList,
  showAgent,
  titleNames,
  type AgentListTerminal
} from './claude-agent-list'

const LINE = '─'.repeat(60)

/** Claude Code 2.1's screen and keys, as recorded from the real one: five agents show at a time. */
class FakeClaude implements AgentListTerminal {
  viewed = MAIN_VIEW
  selected: number | null = null
  top = 0
  typed: string[] = []
  stopped = 0
  history = 0
  dialog = false
  constructor(
    readonly agents: string[],
    readonly takesMouse = true,
    public draftLines = 0
  ) {}
  mouse = (): boolean => this.takesMouse
  wait = async (): Promise<boolean> => true
  lines(): string[] {
    if (this.dialog) return ['Do you want to proceed?', '❯ Yes', '  No']
    const mark = (i: number): string =>
      `${this.selected === i ? '❯' : ' '} ${this.viewed === i ? '⏺' : '◯'}`
    const title = this.viewed === MAIN_VIEW ? LINE : `${LINE} ${this.agents[this.viewed]} ─`
    const below = this.agents.length - this.top - 5
    return [
      '⏺ main is a branch name in this reply',
      title,
      '❯ ',
      LINE,
      '  ⏵⏵ auto mode on',
      '',
      `${mark(MAIN_VIEW)} main${this.top > 0 ? `          ↑ ${this.top} more` : ''}`,
      ...this.agents
        .slice(this.top, this.top + 5)
        .map((_, i) => `${mark(this.top + i)} general-purpose  Working on it   21s · ↓ 35k tokens`),
      ...(below > 0 ? [`  ↓ ${below} more`] : [])
    ]
  }
  type(data: string): void {
    this.typed.push(data)
    const press = data.startsWith('\x1b[<') ? /^<0;8;(\d+)M/.exec(data.slice(2)) : null
    if (press) {
      const at = Number(press[1]) - 1 - 6
      this.viewed = at === 0 ? MAIN_VIEW : this.top + at - 1
      if (this.selected !== null) this.selected = this.viewed
    } else if (data === '\x1b[B') {
      if (this.selected === null) {
        if (this.draftLines > 0) this.draftLines--
        else this.selected = MAIN_VIEW
      } else this.selected = Math.min(this.agents.length - 1, this.selected + 1)
    } else if (data === '\x1b[A') {
      if (this.selected === null) this.history++
      else this.selected = this.selected === MAIN_VIEW ? null : this.selected - 1
    } else if (data === '\r') {
      if (this.selected !== null) this.viewed = this.selected
    }
    if (this.selected !== null && this.selected !== MAIN_VIEW) {
      this.top = Math.min(this.selected, Math.max(this.top, this.selected - 4))
    } else if (this.selected === MAIN_VIEW) this.top = 0
  }
}

const seven = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((n) => `${n} task`)

describe('readAgentList', () => {
  it('reads the rows, the view and the overflow', () => {
    const claude = new FakeClaude(seven)
    const list = readAgentList(claude.lines())
    expect(list).toMatchObject({ mainRow: 6, total: 7, viewed: MAIN_VIEW, selected: null })
    expect([...list!.rows]).toEqual([0, 1, 2, 3, 4].map((i) => [i, 7 + i]))
  })

  it('counts places from the rows scrolled above, and reads the viewed agent’s title', () => {
    const claude = new FakeClaude(seven)
    Object.assign(claude, { top: 2, viewed: 5, selected: 5 })
    const list = readAgentList(claude.lines())
    expect(list).toMatchObject({ total: 7, viewed: 5, selected: 5, title: 'F task' })
    expect(list!.rows.get(2)).toBe(7)
  })

  it('is null with no list, for text that looks like one, and for other glyphs’ lists', () => {
    expect(readAgentList(['❯ ', LINE])).toBeNull()
    expect(readAgentList(['  ⏺ main', '  ◯ a  b', 'then more of the reply'])).toBeNull()
    expect(readAgentList(['  ● main', '  ○ a  b', '', ''])?.total).toBe(1)
  })

  it('matches a cut title', () => {
    expect(titleNames('Three zone…', 'Three zone bosses')).toBe(true)
    expect(titleNames('Three zone', 'Three zone bosses')).toBe(false)
  })
})

describe('showAgent', () => {
  it('clicks a row that shows, and nothing more', async () => {
    const claude = new FakeClaude(seven)
    expect(await showAgent(claude, { place: 2, description: 'C task' })).toBe(true)
    expect(claude.viewed).toBe(2)
    expect(claude.typed).toEqual(['\x1b[<0;8;10M\x1b[<0;8;10m'])
  })

  it.each([true, false])(
    'steps to an agent scrolled out of the list, then leaves the input the keyboard (mouse %s)',
    async (mouse) => {
      const claude = new FakeClaude(seven, mouse, 2)
      expect(await showAgent(claude, { place: 6, description: 'G task' })).toBe(true)
      expect(claude).toMatchObject({ viewed: 6, selected: null, history: 0 })
      expect(await showAgent(claude, 'main')).toBe(true)
      expect(claude).toMatchObject({ viewed: MAIN_VIEW, selected: null, history: 0 })
    }
  )

  it('finds the agent by its description when the places are off', async () => {
    const claude = new FakeClaude(['Finished one', 'A task', 'B task'])
    expect(await showAgent(claude, { place: 0, description: 'A task' })).toBe(true)
    expect(claude.viewed).toBe(1)
  })

  it('goes back to main rather than show another agent', async () => {
    const claude = new FakeClaude(['A task', 'B task'])
    expect(await showAgent(claude, { place: 0, description: 'Gone' })).toBe(false)
    expect(claude.viewed).toBe(MAIN_VIEW)
  })

  it('leaves the keyboard in the list when the user had it there', async () => {
    const claude = new FakeClaude(seven)
    claude.selected = MAIN_VIEW
    await showAgent(claude, { place: 1, description: 'B task' })
    expect(claude).toMatchObject({ viewed: 1, selected: 1 })
  })

  it('types nothing while no list shows', async () => {
    const claude = new FakeClaude(seven)
    claude.dialog = true
    expect(await showAgent(claude, { place: 1, description: 'B task' })).toBe(false)
    expect(claude.typed).toEqual([])
  })
})
