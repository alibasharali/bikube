import { useEffect, useMemo, useRef, useState } from 'react'
import { eventKey, matchesShortcut, parseShortcut } from '../../core/keymap'
import type { OpenTerminal } from '../../core/open-terminals'
import { initialPick, stepPick, switcherGroups, type SwitcherOrder } from '../../core/switcher'
import type { Workspace } from '../../core/workspace-store'
import { recentTerminals } from './recent-terminals'
import SessionSwitcher from './SessionSwitcher'
import { currentKeymap, settingsStore, useSettings } from './settings'

/** How long the switcher waits before showing, so a quick tap switches with no flash. */
const SHOW_DELAY_MS = 120

const MODIFIER_NAMES: Record<string, Record<'ctrl' | 'alt' | 'cmd', string>> = {
  darwin: { ctrl: '⌃', alt: '⌥', cmd: '⌘' },
  other: { ctrl: 'Ctrl', alt: 'Alt', cmd: 'Super' }
}

/**
 * The session switcher's keys and state (the main window only): its shortcut opens it with the
 * previous terminal picked; while the shortcut's modifiers are held, its key (Shift for back) and
 * the arrows move the pick, and releasing them opens it, as Enter and a click do; Esc, a click
 * outside or the window losing focus cancel. Returns the switcher to render, or null.
 */
export function useSessionSwitcher({
  workspaces,
  terminals,
  currentId,
  onOpen
}: {
  workspaces: readonly Workspace[]
  terminals: ReadonlyMap<string, OpenTerminal[]>
  /** The terminal in view in the main window, or null. */
  currentId: string | null
  onOpen: (workspaceId: string, cardId: string) => void
}): React.JSX.Element | null {
  const { switcherOrder } = useSettings()
  // The picked terminal's id while open, and whether it is drawn yet (SHOW_DELAY_MS).
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [drawn, setDrawn] = useState(false)
  const rows = useMemo(
    () => workspaces.flatMap((w) => terminals.get(w.id) ?? []),
    [workspaces, terminals]
  )
  const names = useMemo(() => new Map(workspaces.map((w) => [w.id, w.name])), [workspaces])
  const groups = useMemo(
    () => switcherGroups(rows, names, recentTerminals(), switcherOrder),
    // The recent order is read again each time it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, names, switcherOrder, open]
  )
  const shown = useMemo(() => groups.flatMap((g) => g.rows), [groups])
  const selected = Math.max(
    0,
    shown.findIndex((r) => r.cardId === pickedId)
  )

  // The key handlers read the latest values without being added again.
  const state = useRef({ open, shown, selected, currentId, onOpen })
  useEffect(() => {
    state.current = { open, shown, selected, currentId, onOpen }
  })

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => setDrawn(true), SHOW_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    const close = (): void => {
      setOpen(false)
      setDrawn(false)
      setPickedId(null)
    }
    const commit = (): void => {
      const { shown, selected, currentId, onOpen } = state.current
      const row = shown[selected]
      close()
      if (row && row.cardId !== currentId) onOpen(row.workspaceId, row.cardId)
    }
    const move = (step: number): void => {
      const { shown, selected } = state.current
      const next = shown[stepPick(selected, step, shown.length)]
      if (next) setPickedId(next.cardId)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const shortcut = currentKeymap().switcher
      if (!state.current.open) {
        if (!matchesShortcut(event, shortcut)) return
        // Another dialog owns the keyboard (Settings may be recording this very press).
        if (document.querySelector('[aria-modal="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        const recent = recentTerminals()
        const order = settingsStore.get().switcherOrder
        const all = workspaces.flatMap((w) => terminals.get(w.id) ?? [])
        const list = switcherGroups(all, names, recent, order).flatMap((g) => g.rows)
        const pick = list[initialPick(list, recent, state.current.currentId)]
        setPickedId(pick?.cardId ?? null)
        setOpen(true)
        return
      }
      const key = event.key
      // The shortcut's own key steps too, so a rebound shortcut (Ctrl+J) works as Tab does.
      const parsed = parseShortcut(shortcut)
      const own = parsed !== null && eventKey(event)?.toUpperCase() === parsed.key.toUpperCase()
      if (key === 'Tab' || own || key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        move(key === 'ArrowUp' || ((key === 'Tab' || own) && event.shiftKey) ? -1 : 1)
      } else if (key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) commit()
      }
    }
    // Releasing the last of the shortcut's modifiers opens the pick.
    const onKeyUp = (event: KeyboardEvent): void => {
      if (!state.current.open) return
      const shortcut = parseShortcut(currentKeymap().switcher)
      if (!shortcut) return
      const held =
        (shortcut.ctrl && event.ctrlKey) ||
        (shortcut.alt && event.altKey) ||
        (shortcut.cmd && event.metaKey)
      if (!held) commit()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', close)
    }
  }, [workspaces, terminals, names])

  if (!open || !drawn) return null
  const platform = window.bikube?.platform === 'darwin' ? 'darwin' : 'other'
  const parsed = parseShortcut(currentKeymap().switcher)
  const hold = parsed
    ? (['ctrl', 'alt', 'cmd'] as const)
        .filter((m) => parsed[m])
        .map((m) => MODIFIER_NAMES[platform][m])
        .join(' ')
    : ''
  return (
    <SessionSwitcher
      groups={groups}
      selected={selected}
      currentId={currentId}
      order={switcherOrder}
      workspaceNames={names}
      hints={{ hold, step: parsed?.key ?? 'Tab' }}
      onOrder={(order: SwitcherOrder) => settingsStore.update({ switcherOrder: order })}
      onSelect={(index) => setPickedId(shown[index]?.cardId ?? null)}
      onPick={(row) => {
        setOpen(false)
        setDrawn(false)
        setPickedId(null)
        if (row.cardId !== currentId) onOpen(row.workspaceId, row.cardId)
      }}
      onClose={() => {
        setOpen(false)
        setDrawn(false)
        setPickedId(null)
      }}
    />
  )
}
