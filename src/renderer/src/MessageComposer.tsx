import { useId, useState } from 'react'
import { dialogEnterAction } from '../../core/dialog-keys'
import { commentCounter, commentLength } from '../../core/message-board-view'

/**
 * The Message board's text box for a comment or a reply (#85 D10, D18): plain text, a counter
 * past 1,800 characters, Post (off while empty or over 2,000) and Mod+Enter posting; Esc runs
 * `onCancel` when it has one. `onPost` resolves with null once posted, which empties the box, or
 * the reason it wasn't, shown under it.
 */
function MessageComposer({
  testId,
  label,
  placeholder,
  rows,
  autoFocus,
  onPost,
  onCancel,
  children
}: {
  /** The textarea's; the others are `<testId>-post`, `-cancel`, `-count` and `-error`. */
  testId: string
  label: string
  placeholder: string
  rows: number
  autoFocus?: boolean
  onPost: (text: string) => Promise<string | null>
  onCancel?: () => void
  /** Controls between the box and Post, such as the `To` select. */
  children?: React.ReactNode
}): React.JSX.Element {
  const id = useId()
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const counter = commentCounter(text)
  const postable = !busy && commentLength(text) > 0 && !counter?.over

  const post = async (): Promise<void> => {
    if (!postable) return
    setBusy(true)
    const refused = await onPost(text).catch(() => 'not posted')
    setBusy(false)
    setError(refused)
    if (refused === null) setText('')
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Escape' && onCancel) {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
      return
    }
    const action = dialogEnterAction(
      {
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        isComposing: e.nativeEvent.isComposing,
        target: 'textarea'
      },
      window.bikube.platform
    )
    if (!action) return
    e.preventDefault()
    e.stopPropagation()
    void post()
  }

  const describedBy =
    [error ? `${id}-error` : '', counter ? `${id}-count` : ''].filter(Boolean).join(' ') ||
    undefined
  return (
    <div className="message-compose" data-testid={`${testId}-box`}>
      <textarea
        className="message-compose-input"
        data-testid={testId}
        aria-label={label}
        placeholder={placeholder}
        rows={rows}
        autoFocus={autoFocus}
        value={text}
        aria-invalid={counter?.over ? true : undefined}
        aria-describedby={describedBy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="message-compose-actions">
        {counter && (
          <span
            className={counter.over ? 'field-error' : 'field-hint'}
            id={`${id}-count`}
            data-testid={`${testId}-count`}
          >
            {counter.label}
          </span>
        )}
        {children}
        <span className="message-gap" />
        {onCancel && (
          <button
            type="button"
            className="btn btn-small"
            data-testid={`${testId}-cancel`}
            onClick={onCancel}
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          className="btn btn-small btn-primary"
          data-testid={`${testId}-post`}
          disabled={!postable}
          onClick={() => void post()}
        >
          Post
        </button>
      </div>
      {error && (
        <p className="field-error" id={`${id}-error`} role="alert" data-testid={`${testId}-error`}>
          {`Couldn't post: ${error}`}
        </p>
      )}
    </div>
  )
}

export default MessageComposer
