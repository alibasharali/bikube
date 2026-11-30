import { onQuitSave } from './card-terminals'
import { editorFiles } from './editor-files'
import { workspaceStore } from './store'

/**
 * Dirty editor tabs' drafts (#83 D11): every pending draft is sent as the app starts quitting,
 * before main is told the quit saves were sent; at launch each kept draft of a workspace that
 * still exists reopens its tab dirty (the board still in front), the others' are deleted, and the
 * files are checked against the drafts' bases (D13). Call once the board has loaded.
 */
/** Settles once the launch's drafts are back as tabs (or failed to come back). */
let restored: Promise<void> = Promise.resolve()

/** The launch's drafts restored: Reopen at launch places its tabs after them (#84 D1.5). */
export function draftsRestored(): Promise<void> {
  return restored
}

export function startEditorDrafts(): void {
  onQuitSave(() => editorFiles.flushDrafts())
  restored = window.bikube.drafts
    .list()
    .then((drafts) =>
      editorFiles.restore(
        drafts,
        workspaceStore.getState().workspaces.map((w) => w.id)
      )
    )
    .catch((err: unknown) => console.error('drafts not restored:', err))
}
