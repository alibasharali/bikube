import { reopenPromptLine, type ReopenPromptCounts } from '../../core/reopen-prompt'
import Modal from './Modal'
import { answerReopenPrompt } from './reopen-prompt'

/**
 * The one-time question at a launch after a quit (#84 D8): Reopen (focused, so Enter picks it),
 * Not now (Esc) or Don't ask again.
 */
function ReopenPrompt({ counts }: { counts: ReopenPromptCounts }): React.JSX.Element {
  return (
    <Modal
      title="Reopen what was open when Bikube quit?"
      onClose={() => answerReopenPrompt('notNow')}
      testId="reopen-prompt"
      initialFocus='[data-testid="reopen-prompt-reopen"]'
    >
      <p className="modal-message" data-testid="reopen-prompt-counts">
        {reopenPromptLine(counts)}
      </p>
      <p className="field-hint">You can change this later in Settings &gt; General.</p>
      <div className="modal-actions">
        <button
          type="button"
          className="btn"
          data-testid="reopen-prompt-never"
          onClick={() => answerReopenPrompt('never')}
        >
          Don&apos;t ask again
        </button>
        <button
          type="button"
          className="btn"
          data-testid="reopen-prompt-not-now"
          onClick={() => answerReopenPrompt('notNow')}
        >
          Not now
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="reopen-prompt-reopen"
          onClick={() => answerReopenPrompt('reopen')}
        >
          Reopen
        </button>
      </div>
    </Modal>
  )
}

export default ReopenPrompt
