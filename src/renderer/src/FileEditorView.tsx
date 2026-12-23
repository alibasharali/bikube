import { useEffect, useId, useRef, useState } from 'react'
import { WrapText, X } from 'lucide-react'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, StateField, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type DecorationSet
} from '@codemirror/view'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { changedLines } from '../../core/changed-lines'
import { formatSize, type EditorFileRef } from '../../core/editor-files-types'
import { isSaveKey, saveChangesQuestion, saveFailedLine } from '../../core/editor-sync'
import {
  activeTab,
  baseName,
  tabLabels,
  tabPath,
  workspaceTabs,
  type EditorTab
} from '../../core/editor-tabs'
import { keymapAction } from '../../core/keymap'
import { openInEditorLabel } from '../../core/open-in-editor'
import {
  isOpenNote,
  listedFileErrorLine,
  openErrorLine,
  type OpenResult
} from '../../core/open-result'
import type { Workspace } from '../../core/workspace-store'
import { registerCardViewActions } from './card-view-actions'
import { clearChangeMarks, useChangeMarks } from './change-marks'
import { editorLook, useEditorLookStyle } from './editor-look'
import {
  closeActiveTab,
  editorFiles,
  editorTextState,
  saveActiveTab,
  useCloseQuestion,
  useEditorStatus,
  useEditorTabs,
  useMarkdownMode,
  type CloseQuestion,
  type EditorDoc,
  type MarkdownMode
} from './editor-files'
import DirtyDot from './DirtyDot'
import FileIcon from './FileIcon'
import MarkdownPreview from './MarkdownPreview'
import Modal from './Modal'
import { homeDir } from './home'
import { ICON, SMALL_ICON } from './icons'
import { registerOpenInEditor } from './editor-view-actions'
import { currentKeymap, settingsStore, useSettings } from './settings'
import Tooltip from './Tooltip'
import { dialogOpenIn, useViewWindow } from './view-window'

/**
 * A workspace's file editor (#83 D2, D8, D9): its open files' tab strip, the active one's path and
 * Open in <editor>, then the file: text in CodeMirror with the terminal's look, a picture, or what
 * it is when it can't be shown (D7). Fills the main area in place of the board, as Agent setup
 * does; Back returns to the board with every tab kept, and the close button closes them all.
 * Main window only.
 */
function FileEditorView({
  workspace,
  onBack,
  onClose
}: {
  workspace: Workspace
  /** To the board, the tabs kept in the sidebar. */
  onBack: () => void
  /** Its close button: every tab closed, and the board. */
  onClose: () => void
}): React.JSX.Element | null {
  const view = useViewWindow()
  const { tabs, activeId } = workspaceTabs(useEditorTabs(), workspace.id)
  const active = tabs.find((t) => t.id === activeId) ?? null
  const labels = tabLabels(tabs)
  const home = homeDir()

  // The Back shortcut and the palette's Back row return to the board; Close pane closes the tab
  // in front, asking first when it is dirty; Find opens its search panel (D14). Mod+S saves it
  // (D12), before CodeMirror and the app's other handlers see the key.
  const actions = useRef({ onBack, workspaceId: workspace.id })
  useEffect(() => {
    actions.current = { onBack, workspaceId: workspace.id }
  })
  useEffect(() => {
    const run = (action: string): void => {
      if (action === 'back') actions.current.onBack()
      else if (action === 'closePane') closeActiveTab(actions.current.workspaceId)
      else if (action === 'find') findInActiveTab(actions.current.workspaceId)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isSaveKey(event, window.bikube.platform)) {
        if (dialogOpenIn(view)) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) void saveActiveTab(actions.current.workspaceId)
        return
      }
      const action = keymapAction(event, currentKeymap())
      if ((action !== 'back' && action !== 'closePane' && action !== 'find') || dialogOpenIn(view))
        return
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

  return (
    <section className="file-editor" data-testid="file-editor" aria-label="File editor">
      <div className="file-editor-strip">
        <div className="file-editor-tabs" role="tablist" aria-label="Open files">
          {tabs.map((tab, i) => (
            <div
              key={tab.id}
              className={tab.id === activeId ? 'file-editor-tab active' : 'file-editor-tab'}
              title={tabPath(tab.ref, workspace.directory, home)}
            >
              <button
                type="button"
                role="tab"
                className="file-editor-tab-select"
                data-testid="file-editor-tab"
                aria-selected={tab.id === activeId}
                onClick={() => editorFiles.select(workspace.id, tab.id)}
              >
                <FileIcon name={labels[i].name} kind="file" />
                <span className="file-editor-tab-name">{labels[i].name}</span>
                {labels[i].detail !== null && (
                  <span className="file-editor-tab-detail">{labels[i].detail}</span>
                )}
                <DirtyDot workspaceId={workspace.id} id={tab.id} testId="file-editor-tab-dirty" />
              </button>
              <button
                type="button"
                className="icon-btn file-editor-tab-close"
                data-testid="file-editor-tab-close"
                aria-label={`Close ${labels[i].name}`}
                title={`Close ${labels[i].name}`}
                onClick={() => editorFiles.askClose(workspace.id, [tab.id])}
              >
                <X {...SMALL_ICON} />
              </button>
            </div>
          ))}
        </div>
        <Tooltip
          label="Close editor"
          description="Closes every open file and goes back to the board"
          align="end"
        >
          <button
            type="button"
            className="icon-btn file-editor-close"
            data-testid="file-editor-close"
            aria-label="Close editor"
            onClick={onClose}
          >
            <X {...ICON} />
          </button>
        </Tooltip>
      </div>
      {active && <OpenFile key={active.id} workspace={workspace} tab={active} />}
      <SaveChangesQuestion workspaceId={workspace.id} />
    </section>
  )
}

/** The CodeMirror view showing now (one at a time: main window only), and its tab. */
let shownEditor: { workspaceId: string; id: string; view: EditorView } | null = null
/** A tab whose Find switched it from Preview to Edit: its search panel opens once it shows. */
let findPending: string | null = null

/**
 * Find in the editor (D14): the tab in front's search panel, which takes the keyboard; a Markdown
 * tab in Preview first switches to Edit. Nothing for a tab that holds no text.
 */
function findInActiveTab(workspaceId: string): void {
  const tab = activeTab(editorFiles.get(), workspaceId)
  if (!tab || editorFiles.doc(workspaceId, tab.id)?.read.kind !== 'text') return
  if (editorFiles.mode(workspaceId, tab.id) === 'preview') {
    findPending = tab.id
    editorFiles.setMode(workspaceId, tab.id, 'edit')
    return
  }
  if (shownEditor?.workspaceId === workspaceId && shownEditor.id === tab.id) {
    openSearchPanel(shownEditor.view)
  }
}

/** `Save changes to <name>?` before a dirty tab closes (D12), for this workspace's tabs. */
function SaveChangesQuestion({ workspaceId }: { workspaceId: string }): React.JSX.Element | null {
  const question = useCloseQuestion()
  if (!question || question.workspaceId !== workspaceId) return null
  return <SaveChangesDialog key={question.id} question={question} />
}

function SaveChangesDialog({ question }: { question: CloseQuestion }): React.JSX.Element {
  const answer = (choice: 'save' | 'discard' | 'cancel') => (): void =>
    void editorFiles.answerClose(choice)
  return (
    <Modal
      title="Unsaved changes"
      onClose={answer('cancel')}
      testId="save-changes-dialog"
      initialFocus='[data-testid="save-changes-save"]'
    >
      <p className="modal-message">{saveChangesQuestion(question.name)}</p>
      <div className="modal-actions">
        <button
          type="button"
          className="btn"
          data-testid="save-changes-cancel"
          onClick={answer('cancel')}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn"
          data-testid="save-changes-discard"
          onClick={answer('discard')}
        >
          Discard
        </button>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="save-changes-save"
          onClick={answer('save')}
        >
          Save
        </button>
      </div>
    </Modal>
  )
}

/** The active tab: its header line and its file. */
function OpenFile({ workspace, tab }: { workspace: Workspace; tab: EditorTab }): React.JSX.Element {
  const doc = editorFiles.doc(workspace.id, tab.id)
  const status = useEditorStatus(workspace.id, tab.id)
  const mode = useMarkdownMode(workspace.id, tab.id)
  const name = baseName(tab.id)
  const { editor, editorWrap } = useSettings()
  const [openError, setOpenError] = useState<{ text: string; note: boolean } | null>(null)
  const path = tabPath(tab.ref, workspace.directory, homeDir())
  const openExternal = (): void => {
    setOpenError(null)
    void openInExternalEditor(tab.ref).then((result) => {
      const text =
        tab.ref.kind === 'listed'
          ? listedFileErrorLine(tab.ref.path, result)
          : openErrorLine(tab.ref.path, result)
      setOpenError(text === null ? null : { text, note: isOpenNote(result) })
    })
  }
  // The palette's Open in <editor> row runs the header's button (D15).
  const openNow = useRef(openExternal)
  useEffect(() => {
    openNow.current = openExternal
  })
  useEffect(() => registerOpenInEditor(() => openNow.current()), [])
  return (
    <>
      <div className="file-editor-header">
        <span className="file-editor-path" data-testid="file-editor-path" title={path}>
          {path}
        </span>
        {mode !== null && doc?.read.kind === 'text' && (
          <MarkdownModeToggle
            mode={mode}
            onChange={(next) => editorFiles.setMode(workspace.id, tab.id, next)}
          />
        )}
        {doc?.read.kind === 'text' && (
          <Tooltip label="Wrap" description="Wraps long lines at the editor's width">
            <button
              type="button"
              className="icon-btn file-editor-wrap"
              data-testid="file-editor-wrap"
              aria-label="Wrap"
              aria-pressed={editorWrap}
              onClick={() => settingsStore.update({ editorWrap: !editorWrap })}
            >
              <WrapText {...ICON} />
            </button>
          </Tooltip>
        )}
        <button
          type="button"
          className="btn btn-small file-editor-open-external"
          data-testid="file-editor-open-external"
          onClick={openExternal}
        >
          {openInEditorLabel(editor)}
        </button>
      </div>
      {openError !== null && (
        <div
          className={openError.note ? 'files-error files-note' : 'files-error'}
          role={openError.note ? 'status' : 'alert'}
          data-testid="file-editor-open-error"
        >
          <span className="files-error-text">{openError.text}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => setOpenError(null)}
          >
            <X {...SMALL_ICON} />
          </button>
        </div>
      )}
      {status.saveError !== null && (
        <div className="files-error" role="alert" data-testid="file-editor-save-error">
          <span className="files-error-text">{saveFailedLine(name, status.saveError)}</span>
        </div>
      )}
      {status.notice === 'changed' && (
        <div className="file-editor-bar" role="status" data-testid="file-editor-bar">
          <span className="file-editor-bar-text">{name} changed on disk</span>
          <div className="file-editor-bar-actions">
            <button
              type="button"
              className="btn btn-small"
              data-testid="file-editor-reload"
              onClick={() => void editorFiles.reload(workspace.id, tab.id)}
            >
              Reload
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-testid="file-editor-keep-mine"
              onClick={() => void editorFiles.keepMine(workspace.id, tab.id)}
            >
              Keep mine
            </button>
          </div>
        </div>
      )}
      {status.notice === 'deleted' && status.dirty && (
        <div className="file-editor-bar" role="status" data-testid="file-editor-bar">
          <span className="file-editor-bar-text">Deleted on disk</span>
          <div className="file-editor-bar-actions">
            <button
              type="button"
              className="btn btn-small"
              data-testid="file-editor-bar-save"
              onClick={() => void editorFiles.save(workspace.id, tab.id)}
            >
              Save
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-testid="file-editor-bar-discard"
              onClick={() => editorFiles.close(workspace.id, tab.id)}
            >
              Discard
            </button>
          </div>
        </div>
      )}
      {status.notice === 'deleted' && !status.dirty && (
        <div className="file-editor-bar" role="status" data-testid="file-editor-bar">
          <span className="file-editor-bar-text">Deleted on disk</span>
          <div className="file-editor-bar-actions">
            <button
              type="button"
              className="btn btn-small"
              data-testid="file-editor-bar-close"
              onClick={() => editorFiles.askClose(workspace.id, [tab.id])}
            >
              Close
            </button>
          </div>
        </div>
      )}
      <div className="file-editor-body" role="tabpanel" aria-label={name}>
        {doc && <FileBody workspaceId={workspace.id} tab={tab} doc={doc} mode={mode} />}
      </div>
    </>
  )
}

const MODE_LABELS: Record<MarkdownMode, string> = { preview: 'Preview', edit: 'Edit' }

/** A Markdown tab's Preview / Edit (D9, D10): a segmented pair in the header line. */
function MarkdownModeToggle({
  mode,
  onChange
}: {
  mode: MarkdownMode
  onChange: (mode: MarkdownMode) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <div className="segmented file-editor-mode" role="radiogroup" aria-label="Markdown view">
      {(['preview', 'edit'] as const).map((m) => (
        <label key={m} className="radio" data-testid={`file-editor-mode-${m}`}>
          <input
            type="radio"
            name={`${id}-mode`}
            value={m}
            checked={mode === m}
            onChange={() => onChange(m)}
          />
          {MODE_LABELS[m]}
        </label>
      ))}
    </div>
  )
}

/** Today's external editor (#55 D13, #68 D27) for the tab's file: Settings > Editor. */
function openInExternalEditor(ref: EditorFileRef): Promise<OpenResult> {
  return ref.kind === 'listed'
    ? window.bikube.agentSetup.openFile(ref.folder, ref.path)
    : window.bikube.files.open(ref.folder, ref.path)
}

/** What the tab shows (D7). */
function FileBody({
  workspaceId,
  tab,
  doc,
  mode
}: {
  workspaceId: string
  tab: EditorTab
  doc: EditorDoc
  /** A Markdown tab's Preview or Edit (D10), null for another file. */
  mode: MarkdownMode | null
}): React.JSX.Element {
  const { read } = doc
  if (read.kind === 'text') {
    return mode === 'preview' ? (
      <MarkdownPreview workspaceId={workspaceId} tab={tab} />
    ) : (
      <CodeEditor workspaceId={workspaceId} tab={tab} doc={doc} />
    )
  }
  if (read.kind === 'image') {
    return (
      <div className="file-editor-picture">
        <img
          src={read.dataUrl}
          alt={baseName(tab.id)}
          data-testid="file-editor-image"
          className="file-editor-image"
        />
      </div>
    )
  }
  const message =
    read.kind === 'binary'
      ? 'Binary file'
      : read.kind === 'too-large'
        ? `Too large to open here (${formatSize(read.size)})`
        : 'File not found'
  return (
    <p className="file-editor-message" data-testid="file-editor-message">
      {message}
    </p>
  )
}

/** The language support for a file's name, loaded lazily (D1); null for plain text. */
function languageFor(name: string): LanguageDescription | null {
  return LanguageDescription.matchFilename(languages, name)
}

/** Every text tab's language: empty until its support has loaded. */
const language = new Compartment()

/** Soft wrap, the header's Wrap (D8): Settings' `editorWrap`. */
const wrapping = new Compartment()

const wrapExtension = (on: boolean): Extension => (on ? EditorView.lineWrapping : [])

/** Read-only while a clean tab's file is deleted on disk (D13). */
const readOnly = new Compartment()

const readOnlyExtension = (on: boolean): Extension =>
  on ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []

/** Whether `state` still has no language support. */
function needsLanguage(state: EditorState): boolean {
  const current = language.get(state)
  return Array.isArray(current) && current.length === 0
}

/** The lines an agent changed (from the changelog), marked; none until a file is opened there. */
const changeMarks = new Compartment()

const changedLine = Decoration.line({ class: 'cm-changed-line' })

/** Marks `lines` (1-based), following them as the text above them is edited. */
function changedLinesExtension(lines: readonly number[]): Extension {
  if (lines.length === 0) return []
  return StateField.define<DecorationSet>({
    create: (state) =>
      Decoration.set(
        lines
          .filter((line) => line >= 1 && line <= state.doc.lines)
          .map((line) => changedLine.range(state.doc.line(line).from))
      ),
    update: (marks, transaction) => marks.map(transaction.changes),
    provide: (field) => EditorView.decorations.from(field)
  })
}

/**
 * A text tab's CodeMirror view: the state kept by the tab, so its edits and undo history survive
 * tab and view switches; its language loaded lazily while it shows, until it has one.
 */
function CodeEditor({
  workspaceId,
  tab,
  doc
}: {
  workspaceId: string
  tab: EditorTab
  doc: EditorDoc
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const live = useRef<EditorView | null>(null)
  const style = useEditorLookStyle()
  const { dirty, notice } = useEditorStatus(workspaceId, tab.id)
  const { editorWrap } = useSettings()
  const wrapNow = useRef(editorWrap)
  useEffect(() => {
    wrapNow.current = editorWrap
  })
  const locked = notice === 'deleted' && !dirty
  const lockedNow = useRef(locked)
  useEffect(() => {
    lockedNow.current = locked
  })
  useEffect(() => {
    if (doc.read.kind !== 'text' || !host.current) return
    const state =
      doc.state ??
      // Lines split at `\n` only: a lone `\r` stays a character (D7).
      editorTextState(doc.text ?? doc.read.text, [
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        // Find's panel at the editor's top, themed with the app's tokens (D14).
        search({ top: true }),
        language.of([]),
        wrapping.of(wrapExtension(wrapNow.current)),
        readOnly.of(readOnlyExtension(lockedNow.current)),
        changeMarks.of([]),
        editorLook
      ])
    // Every edit reaches the store: the tab's dirty dot, and its text for a save (D12).
    const editor = new EditorView({
      state,
      parent: host.current,
      dispatchTransactions: (transactions, view) => {
        view.update(transactions)
        if (transactions.some((t) => t.docChanged)) {
          editorFiles.edited(workspaceId, tab.id, view.state)
        }
      }
    })
    live.current = editor
    // A kept state may have been wrapped otherwise when it last showed.
    editor.dispatch({ effects: wrapping.reconfigure(wrapExtension(wrapNow.current)) })
    const shown = { workspaceId, id: tab.id, view: editor }
    shownEditor = shown
    if (findPending === tab.id) {
      findPending = null
      openSearchPanel(editor)
    }
    const detach = editorFiles.attach(workspaceId, tab.id, editor)
    let showing = true
    if (needsLanguage(state)) {
      void languageFor(baseName(tab.id))
        ?.load()
        .then((support) => {
          if (showing && needsLanguage(editor.state))
            editor.dispatch({ effects: language.reconfigure(support) })
        })
        .catch(() => undefined)
    }
    return () => {
      showing = false
      if (shownEditor === shown) shownEditor = null
      detach()
      live.current = null
      editorFiles.keepState(workspaceId, tab.id, editor.state)
      editor.destroy()
    }
  }, [workspaceId, tab.id, doc])
  useEffect(() => {
    live.current?.dispatch({ effects: readOnly.reconfigure(readOnlyExtension(locked)) })
  }, [locked, doc])
  useEffect(() => {
    live.current?.dispatch({ effects: wrapping.reconfigure(wrapExtension(editorWrap)) })
  }, [editorWrap, doc])
  // Opened from the changelog: the lines the agent's edits stand on are marked, the first in view.
  const marks = useChangeMarks(workspaceId, tab.id)
  const [marked, setMarked] = useState(0)
  useEffect(() => {
    const editor = live.current
    if (!editor) return
    const lines = marks
      ? (marks.lines ?? changedLines(editor.state.doc.toString(), marks.texts))
      : []
    const first = lines[0]
    editor.dispatch({
      effects: [
        changeMarks.reconfigure(changedLinesExtension(lines)),
        ...(first !== undefined && first <= editor.state.doc.lines
          ? [EditorView.scrollIntoView(editor.state.doc.line(first).from, { y: 'center' })]
          : [])
      ]
    })
    setMarked(lines.length)
  }, [marks, doc])
  return (
    <div className="file-editor-code-wrap">
      <div
        ref={host}
        className="file-editor-code"
        data-testid="file-editor-code"
        style={style as React.CSSProperties}
      />
      {marks && (
        <div className="file-editor-marks" data-testid="file-editor-marks" role="status">
          <span>
            {marked === 0
              ? 'These changes are no longer in this file as written'
              : `${marked} changed ${marked === 1 ? 'line' : 'lines'} highlighted`}
          </span>
          <button
            type="button"
            className="file-editor-marks-clear"
            onClick={() => clearChangeMarks(workspaceId, tab.id)}
          >
            Clear
          </button>
        </div>
      )}
    </div>
  )
}

export default FileEditorView
