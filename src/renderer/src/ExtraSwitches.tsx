import { useId } from 'react'
import { EXTRAS, withExtra } from '../../core/extras'

/** The extras Bikube ships as switches, in the workspace dialog: what is on, and each change. */
function ExtraSwitches({
  on,
  onChange
}: {
  on: readonly string[]
  onChange: (ids: string[]) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <fieldset className="field extra-switches" data-testid="workspace-extras">
      <legend>Extras for Claude Code</legend>
      {EXTRAS.map((extra) => (
        <div key={extra.id} className="extra-switch">
          <div>
            <label htmlFor={`${id}-${extra.id}`}>{extra.name}</label>{' '}
            <span className="agent-setup-chip">{extra.kind === 'hook' ? 'Hook' : 'Skill'}</span>
            <p className="field-hint" id={`${id}-${extra.id}-hint`}>
              {extra.description}
            </p>
          </div>
          <span className="switch">
            <input
              id={`${id}-${extra.id}`}
              type="checkbox"
              role="switch"
              data-testid={`workspace-extra-${extra.id}`}
              checked={on.includes(extra.id)}
              aria-describedby={`${id}-${extra.id}-hint`}
              onChange={(e) => onChange(withExtra(on, extra.id, e.target.checked))}
            />
            <span className="switch-track" aria-hidden="true" />
          </span>
        </div>
      ))}
    </fieldset>
  )
}

export default ExtraSwitches
