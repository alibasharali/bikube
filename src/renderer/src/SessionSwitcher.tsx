import { useEffect, useRef, useState } from 'react'
import { terminalStatusLabel, type OpenTerminal } from '../../core/open-terminals'
import { formatAge } from '../../core/status-time'
import type { SwitcherGroup, SwitcherOrder } from '../../core/switcher'
import { ToolIcon } from './AgentLogo'
import { useCardStatus } from './card-terminals'
import Modal from './Modal'
import { lastShownAt } from './recent-terminals'
import { StatusMark } from './WorkspaceTerminals'

interface SessionSwitcherProps {
  groups: readonly SwitcherGroup[]
  /** The picked row's index in the rows as shown. */
  selected: number
  /** The terminal in view, marked. */
  currentId: string | null
  order: SwitcherOrder
  /** The workspace names by id, for Recent order's rows. */
  workspaceNames: ReadonlyMap<string, string>
  /** The shortcut's hold key and the step key, for the hints line. */
  hints: { hold: string; step: string }
  onOrder: (order: SwitcherOrder) => void
  onSelect: (index: number) => void
  onPick: (row: OpenTerminal) => void
  onClose: () => void
}

const ORDERS: [SwitcherOrder, string][] = [
  ['workspace', 'Workspaces'],
  ['recent', 'Recent']
]

/**
 * The session switcher: every open terminal, grouped by workspace or most recently shown first,
 * the picked one opened when the held modifier is released (the keys are App's), or on a click.
 */
function SessionSwitcher({
  groups,
  selected,
  currentId,
  order,
  workspaceNames,
  hints,
  onOrder,
  onSelect,
  onPick,
  onClose
}: SessionSwitcherProps): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, order])
  // The ages as of opening: the switcher is open for moments.
  const [now] = useState(() => Date.now())
  let index = 0
  return (
    <Modal
      title="Switch session"
      hideTitle
      onClose={onClose}
      testId="session-switcher"
      initialFocus="[data-testid=session-switcher-list]"
      closeOnOutsideClick
      className="modal-switcher"
      backdropClassName="modal-backdrop-top"
    >
      <div className="switcher-header">
        <span className="switcher-title">Switch session</span>
        <div className="switcher-order" role="group" aria-label="Order">
          {ORDERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="switcher-order-option"
              data-testid={`switcher-order-${value}`}
              aria-pressed={order === value}
              // Keeps the list focused, so the keys stay the switcher's.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onOrder(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={listRef}
        className="switcher-list"
        role="listbox"
        tabIndex={0}
        aria-label="Open sessions"
        data-testid="session-switcher-list"
      >
        {groups.length === 0 && (
          <p className="switcher-empty" data-testid="switcher-empty">
            No open sessions.
          </p>
        )}
        {groups.map((group) => (
          <div
            key={group.workspaceId || 'recent'}
            role="group"
            aria-label={group.name ?? 'Recent'}
            className="switcher-group"
            data-testid="switcher-group"
          >
            {group.name !== null && (
              <div className="switcher-group-title" aria-hidden="true">
                <span className="switcher-group-name" data-testid="switcher-group-name">
                  {group.name}
                </span>
                <span className="switcher-group-count">{group.rows.length}</span>
              </div>
            )}
            {group.rows.map((row) => {
              const at = index++
              return (
                <SwitcherRow
                  key={row.cardId}
                  row={row}
                  selected={at === selected}
                  current={row.cardId === currentId}
                  workspaceName={
                    group.name === null ? (workspaceNames.get(row.workspaceId) ?? '') : undefined
                  }
                  age={ageText(lastShownAt(row.cardId), now)}
                  onHover={() => {
                    if (at !== selected) onSelect(at)
                  }}
                  onPick={() => onPick(row)}
                />
              )
            })}
          </div>
        ))}
      </div>
      <div className="switcher-hints" aria-hidden="true">
        <span>
          <kbd>{hints.hold}</kbd> held, <kbd>{hints.step}</kbd> next
        </span>
        <span>
          <kbd>Shift</kbd> <kbd>{hints.step}</kbd> previous
        </span>
        <span>Release to open</span>
        <span>
          <kbd>Esc</kbd> cancel
        </span>
      </div>
    </Modal>
  )
}

/** How long ago a row was last shown: `now`, `4m`, `2h`; `–` when never in this run. */
function ageText(shown: number | undefined, now: number): string {
  return shown === undefined ? '–' : formatAge(now - shown)
}

function SwitcherRow({
  row,
  selected,
  current,
  workspaceName,
  age,
  onHover,
  onPick
}: {
  row: OpenTerminal
  selected: boolean
  current: boolean
  workspaceName: string | undefined
  age: string
  onHover: () => void
  onPick: () => void
}): React.JSX.Element {
  const { agentStatus } = useCardStatus(row.cardId)
  const detail = agentStatus || terminalStatusLabel(row)
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-current={current ? 'true' : undefined}
      className="switcher-row"
      data-testid="switcher-row"
      data-card-id={row.cardId}
      data-kind={row.tool}
      onMouseDown={(e) => e.preventDefault()}
      onMouseMove={onHover}
      onClick={onPick}
    >
      <span className="switcher-row-icon">
        <ToolIcon tool={row.tool} />
      </span>
      <span className="switcher-row-text">
        <span className="switcher-row-title" data-testid="switcher-row-title">
          {row.title}
          {current && <span className="switcher-row-current">Current</span>}
        </span>
        <span className="switcher-row-detail" title={detail}>
          {detail}
        </span>
      </span>
      {workspaceName !== undefined && (
        <span className="switcher-row-workspace" data-testid="switcher-row-workspace">
          {workspaceName}
        </span>
      )}
      <span className="switcher-row-age" title="Last shown">
        {age}
      </span>
      <StatusMark activity={row.activity} pending={row.pending} />
    </div>
  )
}

export default SessionSwitcher
