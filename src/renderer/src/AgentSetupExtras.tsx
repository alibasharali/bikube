import { matchesQuery } from '../../core/agent-setup-rows'
import { EXTRAS, withExtra } from '../../core/extras'
import { Switch, type SectionViewProps } from './AgentSetupSections'
import { workspaceStore } from './store'

/** Extras: the hooks and skills Bikube ships, each with its switch for this workspace. */
export function ExtrasSection({ workspace, query }: SectionViewProps): React.JSX.Element {
  const rows = EXTRAS.filter(({ name, description, kind }) =>
    matchesQuery(query, [name, description, kind])
  )
  if (rows.length === 0) {
    return (
      <p className="agent-setup-empty" data-testid="agent-setup-no-match">
        No extras match the search.
      </p>
    )
  }
  return (
    <>
      <ul className="agent-setup-rows" data-testid="agent-setup-extras">
        {rows.map((extra) => (
          <li key={extra.id} className="agent-setup-row" data-testid="agent-setup-row">
            <div className="agent-setup-row-main">
              <span className="agent-setup-row-name" data-testid="agent-setup-row-name">
                {extra.name}
              </span>
              <span className="agent-setup-row-chips">
                <span className="agent-setup-chip">{extra.kind === 'hook' ? 'Hook' : 'Skill'}</span>
              </span>
              <span className="agent-setup-control-slot agent-setup-control-slot-switch">
                <Switch
                  label={`Use ${extra.name} in ${workspace.name}`}
                  checked={workspace.extras?.includes(extra.id) === true}
                  testId={`agent-setup-extra-${extra.id}`}
                  onChange={(on) =>
                    workspaceStore.updateWorkspace(workspace.id, {
                      extras: withExtra(workspace.extras, extra.id, on)
                    })
                  }
                />
              </span>
            </div>
            <p className="agent-setup-row-description">{extra.description}</p>
          </li>
        ))}
      </ul>
      <p className="agent-setup-row-meta">
        Switching a hook applies to running Claude Code sessions too, a skill from the next session.
      </p>
    </>
  )
}
