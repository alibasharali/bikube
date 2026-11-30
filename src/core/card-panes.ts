/**
 * Each card's extra panes and their layout (#11 D1–D3, D5): a plain login shell per extra pane,
 * started in the card's directory with the card's id and no startup line, on its own screen; in
 * an SSH card, its own `ssh` session to the card's host (#12 D8).
 * The main pane is the card's own terminal in `CardSessions`; this registry only knows it as
 * the leaf `MAIN_PANE`. Sessions go through the router shared with `CardSessions`, so early
 * output is never lost to a second listener. Plain TS, like `CardSessions`.
 */
import type { SpawnResult, TerminalApi, TerminalExit } from '../shared/api'
import { MAX_TYPEAHEAD_CHARS, type CardRef, type CardScreen } from './card-sessions'
import type { SessionRouter } from './session-router'
import type { ReopenLayout } from './reopen-record'
import {
  equalize,
  focusAdjacent,
  focusPane,
  initialLayout,
  MAIN_PANE,
  paneIds,
  removePane,
  resizeFocused,
  splitFocused,
  toggleZoom,
  type PaneLayout,
  type SplitDirection,
  type SplitTree
} from './split-tree'

interface Pane<S> {
  screen: S
  /** Null until the spawn reply arrives, and after the shell couldn't start. */
  sessionId: string | null
  /** Set once the pane is closed or its shell exited: a late spawn reply is killed. */
  removed: boolean
  /** A local card's pane, whose output the watcher reads (#49 D6). */
  watched: boolean
  /** The folder its shell started in, once it did (#84 D6). */
  directory?: string
}

/** Reads local extra panes' output (#49 D2, D5): each pane's opening, output and end. */
export interface PaneOutputWatcher {
  opened(cardId: string, paneId: string): void
  output(cardId: string, paneId: string, data: string): void
  ended(cardId: string, paneId: string): void
}

/** A layout as Reopen at launch recorded it (#84 D1.4): each extra pane with its directory. */
export type RecordedLayout = ReopenLayout

/** A card with no extra panes: the same object every time, for `useSyncExternalStore`. */
const SINGLE = initialLayout()

export class CardPanes<S extends CardScreen> {
  private readonly layouts = new Map<string, PaneLayout>()
  private readonly panes = new Map<string, Map<string, Pane<S>>>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private next = 0
  private outputWatcher: PaneOutputWatcher | null = null

  constructor(
    private readonly api: TerminalApi,
    private readonly router: SessionRouter,
    /** A new extra pane's screen: `paneId` is the pane it will show in. */
    private readonly createScreen: (cardId: string, paneId: string) => S,
    /** Whether the card's main shell is running: only then can it be split (D4). */
    private readonly isRunning: (cardId: string) => boolean,
    /**
     * Where a new pane's shell tries to start, from the pane focused when it was split (#45 D8);
     * a refused one falls back to the card's directory. The card's directory by default.
     */
    private readonly startDirectory: (card: CardRef, focusedPane: string) => string = (card) =>
      card.directory
  ) {}

  /** The card's panes and which is focused; just the main pane for a card with no extras. */
  layout(cardId: string): PaneLayout {
    return this.layouts.get(cardId) ?? SINGLE
  }

  /** Extra pane `paneId`'s session in main; undefined until it starts or once it is gone. */
  sessionId(cardId: string, paneId: string): string | undefined {
    return this.panes.get(cardId)?.get(paneId)?.sessionId ?? undefined
  }

  /**
   * The folder extra pane `paneId`'s shell started in (a restored pane's recorded one, else the
   * card's), kept by Reopen at launch while the pane reports none (#84 D6); undefined until it
   * started, and for the main pane or an unknown one.
   */
  startedIn(cardId: string, paneId: string): string | undefined {
    return this.panes.get(cardId)?.get(paneId)?.directory
  }

  /** Extra pane `paneId`'s screen; undefined for the main pane or an unknown one. */
  screen(cardId: string, paneId: string): S | undefined {
    return this.panes.get(cardId)?.get(paneId)?.screen
  }

  /**
   * Splits the card's focused pane (D2): a new extra pane gets the focus and starts its shell at
   * once. Returns its id, or undefined at 4 panes or while the card's main shell isn't running
   * (D4).
   */
  split(card: CardRef, direction: SplitDirection): string | undefined {
    if (!this.isRunning(card.id)) return undefined
    const id = `pane-${++this.next}`
    const before = this.layout(card.id)
    const after = splitFocused(before, direction, id)
    if (after === before) return undefined
    void this.openPane(card, id)(this.startDirectory(card, before.focused))
    this.setLayout(card.id, after)
    return id
  }

  /**
   * Brings back a running card's recorded layout (#84 D1.4): the tree with its ratios, the focused
   * pane and zoom, each extra pane under a new id and shown at once, its shell started in its
   * recorded directory (else the card's, as a refused one falls back) one at a time, each spawn
   * settled before the next (D3). Nothing while the main shell isn't running or the card is
   * already split. Resolves once every pane's start settled.
   */
  async restore(card: CardRef, saved: RecordedLayout): Promise<void> {
    if (!this.isRunning(card.id) || paneIds(this.layout(card.id).tree).length > 1) return
    const ids = new Map<string, string>([[MAIN_PANE, MAIN_PANE]])
    for (const paneId of paneIds(saved.tree)) {
      if (paneId !== MAIN_PANE) ids.set(paneId, `pane-${++this.next}`)
    }
    if (ids.size < 2) return
    const rename = (tree: SplitTree): SplitTree =>
      tree.kind === 'leaf'
        ? { kind: 'leaf', id: ids.get(tree.id) ?? tree.id }
        : { ...tree, first: rename(tree.first), second: rename(tree.second) }
    const starts: [(directory: string) => Promise<void>, string][] = []
    for (const [old, id] of ids) {
      if (id === MAIN_PANE) continue
      // An SSH card's panes start in its own folder: a recorded one is never sent over ssh.
      const directory =
        card.host === undefined && Object.hasOwn(saved.panes, old)
          ? saved.panes[old].directory
          : undefined
      starts.push([this.openPane(card, id), directory ?? card.directory])
    }
    const layout: PaneLayout = {
      tree: rename(saved.tree),
      focused: ids.get(saved.focused) ?? MAIN_PANE
    }
    if (saved.zoomed) layout.zoomed = true
    this.setLayout(card.id, layout)
    for (const [start, directory] of starts) await start(directory)
  }

  /**
   * Adds extra pane `id`'s screen to the card; the function it returns starts its shell in a
   * directory (the card's when that one is refused) and settles once that start did.
   */
  private openPane(card: CardRef, id: string): (directory: string) => Promise<void> {
    const screen = this.createScreen(card.id, id)
    const pane: Pane<S> = { screen, sessionId: null, removed: false, watched: false }
    let cardPanes = this.panes.get(card.id)
    if (!cardPanes) this.panes.set(card.id, (cardPanes = new Map()))
    cardPanes.set(id, pane)
    // Typed while a local shell is starting: written once its session arrives, null after that
    // (#25 D10). An SSH card's pane keeps none: early input could answer ssh's own prompts.
    let typeahead: string[] | null = card.host === undefined ? [] : null
    let typeaheadChars = 0
    screen.onInput((data) => {
      if (pane.sessionId) return this.api.write(pane.sessionId, data)
      if (!typeahead || typeaheadChars + data.length > MAX_TYPEAHEAD_CHARS) return
      typeahead.push(data)
      typeaheadChars += data.length
    })
    screen.onResize(({ cols, rows }) => {
      if (pane.sessionId) this.api.resize(pane.sessionId, cols, rows)
    })
    const { cols, rows } = screen
    const watcher = card.host === undefined ? this.outputWatcher : null
    pane.watched = watcher !== null
    watcher?.opened(card.id, id)
    let settled = (): void => {}
    // An SSH card's pane connects to the card's host too (#12 D8).
    const spawn = (directory: string): void =>
      this.router.spawn(
        cols,
        rows,
        directory,
        card.id,
        (result) => settle(directory, result),
        card.host ?? null
      )
    const settle = (directory: string, result: SpawnResult): void => {
      // A directory the focused shell reported may be gone: the card's own is tried instead.
      if (!result.ok && !pane.removed && directory !== card.directory) {
        return spawn(card.directory)
      }
      settled()
      const typed = typeahead
      typeahead = null
      if (pane.removed) return result.ok ? this.api.kill(result.id) : undefined
      if (!result.ok) {
        // Read-only, and it stays until closed (D5, #5 D8).
        screen.write(`Couldn't start: ${result.reason}\r\n`)
        return screen.setReadOnly()
      }
      pane.sessionId = result.id
      pane.directory = directory
      const exited = ({ exitCode }: TerminalExit): void => {
        // An SSH pane whose ssh failed keeps its screen, read-only, until closed (#12 D8).
        if (card.host === undefined || exitCode !== 255) return this.remove(card.id, id)
        pane.sessionId = null
        screen.write('\r\nSSH failed\r\n')
        screen.setReadOnly()
      }
      const early = this.router.adopt(result.id, {
        // Acknowledged once the screen has parsed it (#16 D4).
        output: (data, parsed) => {
          watcher?.output(card.id, id, data)
          screen.write(data, parsed)
        },
        exited
      })
      // The view may have fitted the screen while the shell was starting.
      if (screen.cols !== cols || screen.rows !== rows) {
        this.api.resize(result.id, screen.cols, screen.rows)
      }
      if (!early.exit) typed?.forEach((data) => this.api.write(result.id, data))
      early.data.forEach((data) => {
        watcher?.output(card.id, id, data)
        screen.write(data, this.router.ackWhenParsed(result.id, data))
      })
      // A shell that exits by itself takes its pane with it (D5).
      if (early.exit) exited(early.exit)
    }
    return (directory) =>
      new Promise<void>((resolve) => {
        // Closed (or its card stopped) before its turn: nothing starts.
        if (pane.removed) return resolve()
        settled = resolve
        spawn(directory)
      })
  }

  /** Focuses one of the card's panes (D3). */
  focus(cardId: string, paneId: string): void {
    this.setLayout(cardId, focusPane(this.layout(cardId), paneId))
  }

  /** Zooms the card's focused pane, or ends its zoom (#48 D1); one pane never zooms. */
  toggleZoom(cardId: string): void {
    this.setLayout(cardId, toggleZoom(this.layout(cardId)))
  }

  /** Focuses the pane after (1) or before (-1) the focused one, wrapping. */
  focusAdjacent(cardId: string, step: 1 | -1): void {
    this.setLayout(cardId, focusAdjacent(this.layout(cardId), step))
  }

  /** Gives the card's panes equal sizes. */
  equalize(cardId: string): void {
    this.setLayout(cardId, equalize(this.layout(cardId)))
  }

  /** Moves the divider nearest the focused pane towards `direction`. */
  resize(cardId: string, direction: 'left' | 'right' | 'up' | 'down'): void {
    this.setLayout(cardId, resizeFocused(this.layout(cardId), direction))
  }

  /**
   * Closes extra pane `paneId` (D5): kills its shell, at once or as soon as its session arrives,
   * and removes the pane. The main pane has no close.
   */
  close(cardId: string, paneId: string): void {
    const pane = this.panes.get(cardId)?.get(paneId)
    if (!pane) return
    if (pane.sessionId) {
      this.router.release(pane.sessionId)
      this.api.kill(pane.sessionId)
    }
    this.remove(cardId, paneId)
  }

  /**
   * Ends the card's extra panes (D6), when its main pane's shell stops or the card is deleted:
   * kills every extra pane's shell (one still starting once its session arrives), discards the
   * panes and resets the layout to the main pane alone.
   */
  dispose(cardId: string): void {
    for (const paneId of [...(this.panes.get(cardId)?.keys() ?? [])]) this.close(cardId, paneId)
    this.panes.delete(cardId)
    if (!this.layouts.delete(cardId)) return
    this.listeners.get(cardId)?.forEach((l) => l())
  }

  /** Gives `watcher` every local card's extra pane output (#49 D2, D6); one watcher. */
  watchOutput(watcher: PaneOutputWatcher): void {
    this.outputWatcher = watcher
  }

  /** Called when the card's layout changes. Returns an unsubscribe function. */
  subscribe(cardId: string, listener: () => void): () => void {
    let set = this.listeners.get(cardId)
    if (!set) this.listeners.set(cardId, (set = new Set()))
    set.add(listener)
    return () => set.delete(listener)
  }

  private setLayout(cardId: string, layout: PaneLayout): void {
    if (layout === this.layout(cardId)) return
    this.layouts.set(cardId, layout)
    this.listeners.get(cardId)?.forEach((l) => l())
  }

  private remove(cardId: string, paneId: string): void {
    const pane = this.panes.get(cardId)?.get(paneId)
    if (!pane) return
    pane.removed = true
    this.panes.get(cardId)?.delete(paneId)
    pane.screen.dispose()
    if (pane.watched) this.outputWatcher?.ended(cardId, paneId)
    this.setLayout(cardId, removePane(this.layout(cardId), paneId))
  }
}
