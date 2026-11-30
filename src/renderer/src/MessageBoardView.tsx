import {
  CornerDownRight,
  GitBranch,
  MessagesSquare,
  Reply as ReplyIcon,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { keymapAction } from '../../core/keymap'
import {
  KIND_LABELS,
  unseenCount,
  type AuthorKind,
  type BoardMessage,
  type MessageThread
} from '../../core/message-board'
import {
  ALL_MESSAGES,
  authorOptions,
  boardGroups,
  clearBoardQuestion,
  commentTargets,
  deleteAuthorQuestion,
  EMPTY_BOARD_TEXT,
  KIND_FILTERS,
  MESSAGE_BOARD_EXPLANATION,
  MESSAGE_BOARD_OFF_SETTINGS_LINE,
  messageBoardOffHeading,
  messageCountLabel,
  messageFileTarget,
  messageFilesFolder,
  NO_MATCH_TEXT,
  type AuthorGroup,
  type KindFilter,
  type MessageFilter
} from '../../core/message-board-view'
import { formatAge } from '../../core/status-time'
import type { Workspace } from '../../core/workspace-store'
import { registerCardViewActions } from './card-view-actions'
import ConfirmDialog from './ConfirmDialog'
import { editorFiles } from './editor-files'
import { ICON, SMALL_ICON } from './icons'
import MenuButton from './MenuButton'
import MessageComposer from './MessageComposer'
import { useMessageBoard } from './message-boards'
import { findTerminal } from './orchestrator'
import { currentKeymap } from './settings'
import { useRedrawClock } from './status-times'
import { workspaceStore } from './store'
import Tooltip from './Tooltip'
import { dialogOpenIn, useViewWindow } from './view-window'

/** How a group's heading names its kind of author (D18); the user's group is titled `You`. */
const AUTHOR_KINDS: Record<AuthorKind, string | null> = {
  card: 'Card',
  shell: 'Shell',
  orchestrator: null,
  user: null
}

type Question = { kind: 'author'; group: AuthorGroup } | { kind: 'clear'; count: number }

/**
 * A workspace's Message board (#85 D16–D18): its header with the count, Clear board and the close
 * button, the Author and Kind filter, then the messages grouped by author, live as main pushes
 * each change. Showing it marks the board seen on this machine (`lastSeen`), and keeps doing so
 * while it shows. Back and the Back shortcut go back to the board, the view staying open in the
 * sidebar; Close pane and Close card close it, as its close button does (D17). While the
 * workspace's board is off it shows the off prompt in place of the filter, comment box and
 * messages, whose Turn on shows the board at once (D21).
 */
function MessageBoardView({
  workspace,
  onBack,
  onClose,
  onOpenTerminal
}: {
  workspace: Workspace
  /** To the board, the view staying open in the sidebar. */
  onBack: () => void
  /** Its close button: out of the sidebar too. */
  onClose: () => void
  /** Opens an author's card or shell as a sidebar click does. */
  onOpenTerminal: (cardId: string) => void
}): React.JSX.Element {
  const view = useViewWindow()
  const actions = useRef({ onBack, onClose })
  useEffect(() => {
    actions.current = { onBack, onClose }
  })
  useEffect(() => {
    const run = (action: string): void => {
      if (action === 'back') actions.current.onBack()
      else if (action === 'closePane' || action === 'closeCard') actions.current.onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = keymapAction(event, currentKeymap())
      if (action !== 'back' && action !== 'closePane' && action !== 'closeCard') return
      if (dialogOpenIn(view)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) run(action)
    }
    view.addEventListener('keydown', onKeyDown, true)
    const unregister = registerCardViewActions(run)
    return () => {
      view.removeEventListener('keydown', onKeyDown, true)
      unregister()
    }
  }, [view])

  const id = workspace.id
  const board = useMessageBoard(id)
  // Seen when it shows, and again whenever something new arrives while it shows (D16); never
  // while the board is off, whose prompt shows no message (D21).
  const on = workspace.messageBoard === true
  const unseen = unseenCount(board)
  useEffect(() => {
    if (on) window.bikube.messages.seen(id)
  }, [id, on])
  useEffect(() => {
    if (on && unseen > 0) window.bikube.messages.seen(id)
  }, [id, on, unseen])

  const [filter, setFilter] = useState<MessageFilter>(ALL_MESSAGES)
  const authors = authorOptions(board)
  // An author whose messages are all gone reads as All.
  const shownFilter: MessageFilter =
    filter.author !== null && !authors.some((a) => a.key === filter.author)
      ? { ...filter, author: null }
      : filter
  const groups = boardGroups(board, shownFilter)
  const total = board.messages.length
  const [question, setQuestion] = useState<Question | null>(null)
  const local = workspace.host === undefined

  return (
    <section className="message-board" data-testid="message-board" aria-label="Message board">
      <header className="agent-setup-header message-board-header">
        <span className="agent-setup-header-icon" aria-hidden="true">
          <MessagesSquare size={20} />
        </span>
        <div className="agent-setup-header-text">
          <h2 className="agent-setup-title message-board-title" data-testid="message-board-title">
            {workspace.name} › Message board
          </h2>
          <p className="agent-setup-subtitle" data-testid="message-board-count">
            {messageCountLabel(total)}
          </p>
        </div>
        {/* None while off: its kept messages aren't shown (D21). */}
        {on && (
          <button
            type="button"
            className="btn btn-small"
            data-testid="message-board-clear"
            disabled={total === 0}
            onClick={() => setQuestion({ kind: 'clear', count: total })}
          >
            Clear board
          </button>
        )}
        <Tooltip
          label="Close Message board"
          description="Takes it out of the sidebar; the toolbar opens it again"
          align="end"
        >
          <button
            type="button"
            className="icon-btn"
            data-testid="message-board-close"
            aria-label="Close Message board"
            onClick={onClose}
          >
            <X {...ICON} />
          </button>
        </Tooltip>
      </header>
      <div className="message-board-body">
        {!on ? (
          <OffPrompt workspace={workspace} />
        ) : (
          <>
            <div className="message-board-filter" role="group" aria-label="Filter messages">
              <label className="message-board-author">
                <span className="message-board-filter-label">Author</span>
                <select
                  className="settings-input message-board-author-select"
                  data-testid="message-board-author"
                  value={shownFilter.author ?? ALL_AUTHORS}
                  onChange={(e) =>
                    setFilter({
                      ...shownFilter,
                      author: e.target.value === ALL_AUTHORS ? null : e.target.value
                    })
                  }
                >
                  <option value={ALL_AUTHORS}>All</option>
                  {authors.map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.title}
                    </option>
                  ))}
                </select>
              </label>
              <div className="message-board-kinds" role="group" aria-label="Kind">
                {KIND_FILTERS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className="agent-setup-filter-chip"
                    aria-pressed={shownFilter.kind === kind}
                    data-testid={`message-board-kind-${kind}`}
                    onClick={() => setFilter({ ...shownFilter, kind })}
                  >
                    {kindLabel(kind)}
                  </button>
                ))}
              </div>
            </div>
            <CommentBox workspace={workspace} />
            {total === 0 ? (
              <p className="message-board-empty" data-testid="message-board-empty">
                {EMPTY_BOARD_TEXT}
              </p>
            ) : groups.length === 0 ? (
              <p className="message-board-empty" data-testid="message-board-empty">
                {NO_MATCH_TEXT}
              </p>
            ) : (
              groups.map((group) => (
                <AuthorGroupView
                  key={group.key}
                  group={group}
                  workspace={workspace}
                  local={local}
                  onOpen={
                    group.author.id !== undefined && findTerminal(workspace, group.author.id)
                      ? () => onOpenTerminal(group.author.id!)
                      : null
                  }
                  onDeleteAll={() => setQuestion({ kind: 'author', group })}
                />
              ))
            )}
          </>
        )}
      </div>
      {question?.kind === 'author' && (
        <ConfirmDialog
          title="Delete messages"
          message={deleteAuthorQuestion(question.group.total, question.group.author.title)}
          confirmLabel="Delete"
          onCancel={() => setQuestion(null)}
          onConfirm={() => {
            window.bikube.messages.deleteAuthor(id, question.group.key)
            setQuestion(null)
          }}
        />
      )}
      {question?.kind === 'clear' && (
        <ConfirmDialog
          title="Clear board"
          message={clearBoardQuestion(question.count, workspace.name)}
          confirmLabel="Clear board"
          onCancel={() => setQuestion(null)}
          onConfirm={() => {
            window.bikube.messages.clear(id)
            setQuestion(null)
          }}
        />
      )}
    </section>
  )
}

/**
 * The off prompt (#85 D21): what the board is and Turn on, which sets the workspace's
 * `messageBoard`; its messages, kept while off, show again.
 */
function OffPrompt({ workspace }: { workspace: Workspace }): React.JSX.Element {
  return (
    <div className="message-board-off" data-testid="message-board-off">
      <h3 className="message-board-off-heading" data-testid="message-board-off-heading">
        {messageBoardOffHeading(workspace.name)}
      </h3>
      <p className="message-board-off-text">{MESSAGE_BOARD_EXPLANATION}</p>
      <button
        type="button"
        className="btn btn-primary"
        data-testid="message-board-turn-on"
        onClick={() => workspaceStore.updateWorkspace(workspace.id, { messageBoard: true })}
      >
        Turn on
      </button>
      <p className="message-board-off-note">{MESSAGE_BOARD_OFF_SETTINGS_LINE}</p>
    </div>
  )
}

/** The `To` select's value for Everyone: no card's or shell's id is empty. */
const EVERYONE = ''

/**
 * Posts the view's comment or reply through main (D10), resolving with null once posted, else the
 * reason it wasn't.
 */
async function postComment(
  workspaceId: string,
  text: string,
  options: { to?: string; replyTo?: string }
): Promise<string | null> {
  const posted = await window.bikube.messages.comment(workspaceId, { text, ...options })
  return posted.ok ? null : posted.error
}

/**
 * The comment box (D10, D18): a comment to the whole board, or with `To` to one card or named
 * shell of the workspace. A `To` whose card or shell is gone reads as Everyone.
 */
function CommentBox({ workspace }: { workspace: Workspace }): React.JSX.Element {
  const targets = commentTargets(workspace)
  const [to, setTo] = useState(EVERYONE)
  const shownTo = targets.some((t) => t.id === to) ? to : EVERYONE
  return (
    <MessageComposer
      testId="message-comment"
      label="Comment"
      placeholder="Write a comment for this workspace's agents"
      rows={3}
      onPost={(text) =>
        postComment(workspace.id, text, shownTo === EVERYONE ? {} : { to: shownTo })
      }
    >
      <label className="message-board-author">
        <span className="message-board-filter-label">To</span>
        <select
          className="settings-input message-board-author-select"
          data-testid="message-comment-to"
          value={shownTo}
          onChange={(e) => setTo(e.target.value)}
        >
          <option value={EVERYONE}>Everyone</option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
    </MessageComposer>
  )
}

/** The Author select's value for All: no author's key is a lone NUL. */
const ALL_AUTHORS = '\0all'

const kindLabel = (kind: KindFilter): string => (kind === 'all' ? 'All' : KIND_LABELS[kind])

/**
 * One author's group (D18): its heading (title, kind of author, branch and its ⋯ menu with Open
 * while its card or shell is still there, and Delete all), then its messages newest first.
 */
function AuthorGroupView({
  group,
  workspace,
  local,
  onOpen,
  onDeleteAll
}: {
  group: AuthorGroup
  workspace: Workspace
  local: boolean
  onOpen: (() => void) | null
  onDeleteAll: () => void
}): React.JSX.Element {
  const { author } = group
  const kind = AUTHOR_KINDS[author.kind]
  return (
    <section
      className="message-group"
      data-testid="message-group"
      data-author={author.title}
      aria-label={author.title}
    >
      <header className="message-group-header">
        {onOpen ? (
          <button
            type="button"
            className="message-group-title message-group-open"
            data-testid="message-group-title"
            title={`Open ${author.title}`}
            onClick={onOpen}
          >
            {author.title}
          </button>
        ) : (
          <h3 className="message-group-title" data-testid="message-group-title">
            {author.title}
          </h3>
        )}
        {kind && <span className="message-group-kind">{kind}</span>}
        {group.branch !== undefined && (
          <span className="message-group-branch" data-testid="message-group-branch">
            <GitBranch {...SMALL_ICON} />
            <span className="message-group-branch-name">{group.branch}</span>
          </span>
        )}
        <span className="message-group-gap" />
        <MenuButton
          label={`${author.title} menu`}
          menuLabel={author.title}
          testId="message-group-menu"
          fixed
        >
          {(run) => (
            <>
              {onOpen && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-testid="message-group-open"
                  onClick={run(onOpen)}
                >
                  Open
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="menu-item menu-item-danger"
                data-testid="message-group-delete-all"
                onClick={run(onDeleteAll)}
              >
                Delete all
              </button>
            </>
          )}
        </MenuButton>
      </header>
      <ol className="message-list">
        {group.messages.map((message) => (
          <MessageItem key={message.id} message={message} workspace={workspace} local={local} />
        ))}
      </ol>
    </section>
  )
}

/** When `message` was last updated, as #79's ages read (`now`, `4m`), the full date its tooltip. */
function Age({ at, testId }: { at: number; testId: string }): React.JSX.Element {
  const clock = useRedrawClock()
  return (
    <time
      className="message-time"
      data-testid={testId}
      dateTime={new Date(at).toISOString()}
      title={new Date(at).toLocaleString()}
    >
      {formatAge(Math.max(0, clock - at))}
    </time>
  )
}

/**
 * One message (D18): its kind pill and time, Delete, its text as plain text keeping its line
 * breaks, its files (a button opening one in the file editor when inside the workspace folder),
 * and its replies.
 */
function MessageItem({
  message,
  workspace,
  local
}: {
  message: MessageThread
  workspace: Workspace
  local: boolean
}): React.JSX.Element {
  const [replying, setReplying] = useState(false)
  return (
    <li className="message" data-testid="message" data-kind={message.kind}>
      <div className="message-meta">
        <span className={`message-kind message-kind-${message.kind}`} data-testid="message-kind">
          {KIND_LABELS[message.kind]}
        </span>
        <Age at={message.updatedAt} testId="message-time" />
        <span className="message-gap" />
        <Tooltip label="Reply" description="A reply its author reads on its next board messages">
          <button
            type="button"
            className="icon-btn"
            data-testid="message-reply-button"
            aria-label="Reply"
            aria-expanded={replying}
            onClick={() => setReplying(true)}
          >
            <ReplyIcon {...SMALL_ICON} />
          </button>
        </Tooltip>
        <Tooltip label="Delete message" description="Removes it and its replies" align="end">
          <button
            type="button"
            className="icon-btn message-delete"
            data-testid="message-delete"
            aria-label="Delete message"
            onClick={() => window.bikube.messages.deleteMessage(workspace.id, message.id)}
          >
            <Trash2 {...SMALL_ICON} />
          </button>
        </Tooltip>
      </div>
      {message.text && (
        <p className="message-text" data-testid="message-text">
          {message.text}
        </p>
      )}
      {message.files && <MessageFiles message={message} workspace={workspace} local={local} />}
      {message.replies.length > 0 && (
        <ul className="message-replies">
          {message.replies.map((reply) => (
            <Reply key={reply.id} reply={reply} />
          ))}
        </ul>
      )}
      {replying && (
        <div className="message-reply-compose">
          <MessageComposer
            testId="message-reply-input"
            label={`Reply to ${message.author.title}`}
            placeholder="Write a reply"
            rows={2}
            autoFocus
            onPost={async (text) => {
              const refused = await postComment(workspace.id, text, { replyTo: message.id })
              if (refused === null) setReplying(false)
              return refused
            }}
            onCancel={() => setReplying(false)}
          />
        </div>
      )}
    </li>
  )
}

function MessageFiles({
  message,
  workspace,
  local
}: {
  message: BoardMessage
  workspace: Workspace
  local: boolean
}): React.JSX.Element {
  // Relative to where its author runs now (a worktree's own copy), as `board files` made them.
  const folder = messageFilesFolder(workspace, message.author)
  return (
    <ul className="message-files" aria-label="Files">
      {(message.files ?? []).map((path) => {
        // The file editor reads this machine's files: none for an SSH workspace.
        const target = local ? messageFileTarget(folder, path) : null
        return (
          <li key={path}>
            {target !== null ? (
              <button
                type="button"
                className="message-file message-file-open"
                data-testid="message-file"
                title={`Open ${target}`}
                onClick={() =>
                  void editorFiles.open(workspace.id, {
                    kind: 'folder',
                    folder,
                    path: target
                  })
                }
              >
                {path}
              </button>
            ) : (
              <span className="message-file" data-testid="message-file">
                {path}
              </span>
            )}
          </li>
        )
      })}
      {message.filesMore ? (
        <li className="message-files-more" data-testid="message-files-more">
          +{message.filesMore} more
        </li>
      ) : null}
    </ul>
  )
}

/** A user's reply under its message (D10), oldest first. */
function Reply({ reply }: { reply: BoardMessage }): React.JSX.Element {
  return (
    <li className="message-reply" data-testid="message-reply">
      <div className="message-meta">
        <CornerDownRight {...SMALL_ICON} className="message-reply-icon" />
        <span className="message-reply-author">{reply.author.title}</span>
        <Age at={reply.postedAt} testId="message-reply-time" />
      </div>
      <p className="message-text">{reply.text}</p>
    </li>
  )
}

export default MessageBoardView
