import { Network } from 'lucide-react'
import { useMemo } from 'react'
import {
  valueOfView,
  viewOfValue,
  viewOptions,
  type ChangeView,
  type ChangesShown
} from '../../core/agent-changes'
import type { AgentSummary } from '../../core/agent-summary'
import { buildChangelog, type ChangelogFile } from '../../core/architecture'
import { useArchitecture } from './architecture-data'
import { showArchitecture } from './architecture-view'
import { SMALL_ICON } from './icons'

/** How many changed components the group names before `+N more`. */
const SHOWN_COMPONENTS = 5

/**
 * What changed: the view select and `<n> files · +a −r`, then, with an architecture diagram, the
 * components those files belong to, and View changelog, which opens the diagram in the main area
 * with the changes marked on it and listed beside it. The list of files itself is there, not
 * here: the side panel is too narrow to say what a change means.
 */
export function ChangesSummary({
  workspaceId,
  cardId,
  summary,
  view,
  onView,
  shown
}: {
  workspaceId: string
  /** The card or shell whose agent's changes these are. */
  cardId: string
  summary: AgentSummary
  view: ChangeView
  onView: (view: ChangeView) => void
  shown: ChangesShown
}): React.JSX.Element {
  const snapshot = useArchitecture(workspaceId)
  const changelog = useMemo(() => {
    if (!snapshot) return null
    const files: ChangelogFile[] = shown.groups.flatMap((group) =>
      group.files.map((file) => ({
        path: file.path,
        badge: file.badge,
        added: file.sized ? file.added : 0,
        removed: file.sized ? file.removed : 0
      }))
    )
    return buildChangelog(snapshot.map, files)
  }, [snapshot, shown])
  const labels = useMemo(() => {
    const of = new Map<string, string>()
    for (const d of snapshot?.diagrams ?? []) for (const c of d.components) of.set(c.id, c.label)
    return of
  }, [snapshot])
  const components = changelog?.components ?? []
  return (
    <div className="agent-changes">
      <div className="agent-changes-bar">
        <select
          className="settings-input agent-changes-view"
          data-testid="agent-changes-view"
          aria-label="Changes shown"
          value={valueOfView(view)}
          onChange={(e) => onView(viewOfValue(e.target.value))}
        >
          {viewOptions(summary).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {shown.empty === null && (
          <span className="agent-changes-heading" data-testid="agent-changes-heading">
            {changelog
              ? `${components.length} ${components.length === 1 ? 'part' : 'parts'} changed`
              : `${shown.count} ${shown.count === 1 ? 'file' : 'files'} changed`}
          </span>
        )}
      </div>
      {shown.empty !== null ? (
        <p className="agent-tab-empty" data-testid="agent-changes-empty">
          {shown.empty}
        </p>
      ) : (
        <>
          {components.length > 0 && (
            <ul className="agent-changes-components" data-testid="agent-changes-components">
              {components.slice(0, SHOWN_COMPONENTS).map((c) => (
                <li key={c.id} className="agent-changes-component" data-change={c.change}>
                  <span className="agent-changes-dot" aria-hidden="true" />
                  <span className="agent-changes-component-name">{labels.get(c.id) ?? c.id}</span>
                  <span className="agent-changes-component-change">
                    {c.change === 'added' ? 'New' : c.change === 'removed' ? 'Removed' : 'Changed'}
                  </span>
                </li>
              ))}
              {components.length > SHOWN_COMPONENTS && (
                <li className="agent-changes-rest">
                  +{components.length - SHOWN_COMPONENTS} more components
                </li>
              )}
              {changelog && changelog.unmapped.length > 0 && (
                <li className="agent-changes-rest">
                  {changelog.unmapped.length} {changelog.unmapped.length === 1 ? 'file' : 'files'}{' '}
                  outside the diagram
                </li>
              )}
            </ul>
          )}
          {snapshot === null && (
            <p className="agent-changes-hint">
              Map this project’s architecture to see these changes on it.
            </p>
          )}
          <button
            type="button"
            className="btn btn-small agent-changes-open"
            data-testid="agent-changes-open"
            onClick={() =>
              showArchitecture({ workspaceId, changes: { cardId, view: valueOfView(view) } })
            }
          >
            <Network {...SMALL_ICON} />
            <span>See what changed</span>
          </button>
        </>
      )}
    </div>
  )
}
