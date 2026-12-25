/**
 * Claude Code's own list of the session's agents, under its input: `main`, then each subagent,
 * the one in view filled. It is read off the terminal's screen, and the view switched as the user
 * would, by a click on a row or the arrow keys and Enter, every step checked on the screen.
 * Plain TS with no DOM imports: the renderer runs it.
 */

/** The list as the screen shows it. Agents count from 0 in list order; `MAIN_VIEW` is `main`. */
export interface AgentList {
  /** The screen row (from 0) of each agent shown, by its place in the whole list. */
  rows: ReadonlyMap<number, number>
  mainRow: number
  /** How many agents there are, those scrolled out of the list included. */
  total: number
  /** The view on screen; null while its row is scrolled out of the list. */
  viewed: number | null
  /** The row the arrow keys are on; null while the input has the keyboard. */
  selected: number | null
  /** The viewed agent's description, on the input's top border; null for none. */
  title: string | null
}

export const MAIN_VIEW = -1

const ROW = /^\s*(❯\s*)?([⏺●◯○])\s+(\S.*)$/
const FILLED = /[⏺●]/
const BELOW = /^\s*↓\s*(\d+) more\s*$/
const ABOVE = /↑\s*(\d+) more\s*$/
const BORDER = /^\s*─{2,}/

/** The agent list at the bottom of the screen's `lines`, or null when none shows. */
export function readAgentList(lines: readonly string[]): AgentList | null {
  let mainRow = -1
  for (let i = lines.length - 1; i >= 0 && mainRow === -1; i--) {
    const match = ROW.exec(lines[i])
    if (match && /^main(?:\s|$)/.test(match[3])) mainRow = i
  }
  if (mainRow === -1) return null
  const above = Number(ABOVE.exec(lines[mainRow])?.[1] ?? 0)
  const rows = new Map<number, number>()
  let viewed: number | null = null
  let selected: number | null = null
  const read = (line: string, place: number): boolean => {
    const match = ROW.exec(line)
    if (!match) return false
    if (match[1]) selected = place
    if (FILLED.test(match[2])) viewed = place
    return true
  }
  read(lines[mainRow], MAIN_VIEW)
  let row = mainRow + 1
  for (; row < lines.length && read(lines[row], above + rows.size); row++) {
    rows.set(above + rows.size, row)
  }
  if (rows.size === 0) return null
  const below = Number(BELOW.exec(lines[row] ?? '')?.[1] ?? 0)
  if (below > 0) row++
  // The list is the last thing on the screen: text that only looks like it has more below it.
  if (lines.slice(row).some((line) => line.trim() !== '')) return null
  return {
    rows,
    mainRow,
    total: above + rows.size + below,
    viewed,
    selected,
    title: viewed === MAIN_VIEW ? null : borderTitle(lines, mainRow)
  }
}

/** The text on the input's top border, the second border above the list. */
function borderTitle(lines: readonly string[], mainRow: number): string | null {
  let borders = 0
  for (let i = mainRow - 1; i >= 0; i--) {
    if (!BORDER.test(lines[i]) || ++borders < 2) continue
    return lines[i].replace(/^[\s─]+/, '').replace(/[\s─]+$/, '') || null
  }
  return null
}

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Whether a border's title names the agent described so; a long one is cut with `…`. */
export function titleNames(title: string, description: string): boolean {
  const shown = plain(title)
  const whole = plain(description)
  if (shown.endsWith('…')) return whole.startsWith(shown.slice(0, -1).trimEnd())
  return shown === whole
}

/** The terminal the list is in. */
export interface AgentListTerminal {
  lines(): string[]
  /** The program takes mouse clicks (Claude Code's fullscreen mode). */
  mouse(): boolean
  type(data: string): void
  /** Waits that many ms; false once the terminal is gone. */
  wait(ms: number): Promise<boolean>
}

/** A subagent to show: its place among the running ones, and Claude's description of it. */
export interface AgentTarget {
  place: number
  description: string | null
}

const POLL_MS = 40
/** How long the list may take to show, after its terminal was opened. */
const LIST_MS = 3000
/** How long a click or a key may take to show on the screen. */
const STEP_MS = 1500
/** Down's presses that reach the list from the input: past a draft's lines. */
const MAX_FOCUS_KEYS = 12
const FOCUS_STEP_MS = 250
/** How many agents are tried when the expected place holds another one. */
const MAX_TRIES = 12

const UP = '\x1b[A'
const DOWN = '\x1b[B'
const click = (row: number): string => {
  // Column 8 is inside every row's name; both 1-based (SGR mouse).
  const at = `8;${row + 1}`
  return `\x1b[<0;${at}M\x1b[<0;${at}m`
}

/**
 * Shows `target`'s conversation (`'main'`: the session's own) in Claude Code. Agents it lists that
 * the transcript has no row for shift the places, so the one shown is checked by its description,
 * and the others tried when it is another's. True once it shows; with no list on the screen (a
 * question or a dialog is up, say) nothing is typed. The keyboard is left in the input, where it
 * was: in the list, a letter typed next could stop an agent.
 */
export async function showAgent(
  terminal: AgentListTerminal,
  target: AgentTarget | 'main'
): Promise<boolean> {
  const first = await steadyList(terminal)
  if (!first) return false
  const wasInList = first.selected !== null
  const shown = await show(terminal, first, target)
  if (!wasInList) await leaveList(terminal)
  return shown
}

async function show(
  terminal: AgentListTerminal,
  first: AgentList,
  target: AgentTarget | 'main'
): Promise<boolean> {
  if (target === 'main') return showPlace(terminal, MAIN_VIEW)
  const { description } = target
  const isTarget = (list: AgentList | null, place: number): boolean => {
    if (!list || list.viewed === null || list.viewed === MAIN_VIEW) return false
    // No name on the border, or none known: the place is all there is to go by.
    if (list.title === null || description === null) return list.viewed === place
    return titleNames(list.title, description)
  }
  const expected = Math.min(target.place, first.total - 1)
  const places = [expected]
  for (let i = 0; i < first.total; i++) if (i !== expected) places.push(i)
  for (const place of places.slice(0, MAX_TRIES)) {
    if (!(await showPlace(terminal, place))) continue
    if (await until(terminal, FOCUS_STEP_MS, (list) => isTarget(list, place))) return true
  }
  // Never another agent's conversation in its place.
  await showPlace(terminal, MAIN_VIEW)
  return false
}

/** Shows the view at `place` of the list, by a click where it can, else by keyboard. */
async function showPlace(terminal: AgentListTerminal, place: number): Promise<boolean> {
  const shows = (list: AgentList | null): boolean => list?.viewed === place
  const list = readAgentList(terminal.lines())
  if (!list) return false
  if (shows(list)) return true
  const row = place === MAIN_VIEW ? list.mainRow : list.rows.get(place)
  if (row !== undefined && terminal.mouse()) {
    terminal.type(click(row))
    if (await until(terminal, STEP_MS, shows)) return true
  }
  if (!(await select(terminal, place))) return false
  terminal.type('\r')
  return until(terminal, STEP_MS, shows)
}

/** Moves the arrow keys' row to `place`, the list scrolling with it. */
async function select(terminal: AgentListTerminal, place: number): Promise<boolean> {
  for (let i = 0; i < MAX_FOCUS_KEYS; i++) {
    const list = readAgentList(terminal.lines())
    if (!list) return false
    if (list.selected !== null) break
    terminal.type(DOWN)
    if (await until(terminal, FOCUS_STEP_MS, (l) => l !== null && l.selected !== null)) break
  }
  for (;;) {
    const selected = readAgentList(terminal.lines())?.selected ?? null
    if (selected === null) return false
    if (selected === place) return true
    terminal.type(selected < place ? DOWN : UP)
    if (!(await until(terminal, STEP_MS, (l) => l !== null && l.selected !== selected)))
      return false
  }
}

/** Gives the keyboard back to the input: Up past `main`, a key only once the last one showed. */
async function leaveList(terminal: AgentListTerminal): Promise<void> {
  for (;;) {
    const selected = readAgentList(terminal.lines())?.selected ?? null
    if (selected === null) return
    terminal.type(UP)
    if (!(await until(terminal, STEP_MS, (l) => (l?.selected ?? null) !== selected))) return
  }
}

/** The list once two looks find it in the same place: opening its terminal may redraw it. */
async function steadyList(terminal: AgentListTerminal): Promise<AgentList | null> {
  let last: AgentList | null = null
  for (let waited = 0; waited < LIST_MS; waited += POLL_MS) {
    const list = readAgentList(terminal.lines())
    if (list && last && list.mainRow === last.mainRow && list.total === last.total) return list
    last = list
    if (!(await terminal.wait(POLL_MS))) return null
  }
  return null
}

async function until(
  terminal: AgentListTerminal,
  ms: number,
  done: (list: AgentList | null) => boolean
): Promise<boolean> {
  for (let waited = 0; ; waited += POLL_MS) {
    if (done(readAgentList(terminal.lines()))) return true
    if (waited >= ms || !(await terminal.wait(POLL_MS))) return false
  }
}
