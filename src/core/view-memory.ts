/**
 * Each workspace's view for this run of the app (#31 D19): the card open at full size in it, its
 * Agent setup page (#68 D3), its file editor (#83 D2), its Message board (#85 D17), or none for
 * its board. Which workspaces
 * have Agent setup open (listed in the sidebar until closed) is App's `openSetups`, and which
 * files are open is `src/renderer/src/editor-files.ts`, apart from what each shows. Runtime only:
 * never saved or synced, so after a restart every workspace shows its board.
 */
export type WorkspaceViewEntry =
  | { kind: 'card'; cardId: string }
  | { kind: 'agentSetup' }
  | { kind: 'files' }
  | { kind: 'messages' }
  /**
   * The architecture diagram; with `changes`, its changelog of what the agent of card or shell
   * `cardId` changed in `view` (`last`, `session` or a prompt's number, as the Agent tab's select).
   */
  | { kind: 'architecture'; changes?: ArchitectureChangesOf }
  /** The Git view: the repository's commit graph. */
  | { kind: 'git' }

/**
 * Whose changes the architecture view's changelog shows: a card's or shell's agent (`view` as the
 * Agent tab's select), or the checked-out branch against the default branch.
 */
export type ArchitectureChangesOf = { cardId: string; view: string } | { branch: true }

export type ViewMemory = Readonly<Record<string, WorkspaceViewEntry>>

/** Every workspace on its board. */
export const NO_VIEWS: ViewMemory = Object.freeze({})

/** The card remembered open in `workspaceId`, or null for its board or Agent setup. */
export function openedCard(views: ViewMemory, workspaceId: string): string | null {
  if (!Object.hasOwn(views, workspaceId)) return null
  const view = views[workspaceId]
  return view.kind === 'card' ? view.cardId : null
}

/** Whether `workspaceId`'s view is its Agent setup page (#68 D3). */
export function showsAgentSetup(views: ViewMemory, workspaceId: string): boolean {
  return Object.hasOwn(views, workspaceId) && views[workspaceId].kind === 'agentSetup'
}

/** Whether `workspaceId`'s view is its file editor (#83 D2). */
export function showsFiles(views: ViewMemory, workspaceId: string): boolean {
  return Object.hasOwn(views, workspaceId) && views[workspaceId].kind === 'files'
}

/** Whether `workspaceId`'s view is its Message board (#85 D17). */
export function showsMessages(views: ViewMemory, workspaceId: string): boolean {
  return Object.hasOwn(views, workspaceId) && views[workspaceId].kind === 'messages'
}

/** Whether `workspaceId`'s view is its Git view. */
export function showsGit(views: ViewMemory, workspaceId: string): boolean {
  return Object.hasOwn(views, workspaceId) && views[workspaceId].kind === 'git'
}

/** Opening the Git view replaces the workspace's view, as Agent setup does. */
export function rememberGit(views: ViewMemory, workspaceId: string): ViewMemory {
  return { ...views, [workspaceId]: { kind: 'git' } }
}

/** Whether `workspaceId`'s view is its architecture diagram. */
export function showsArchitecture(views: ViewMemory, workspaceId: string): boolean {
  return Object.hasOwn(views, workspaceId) && views[workspaceId].kind === 'architecture'
}

/** The changelog the workspace's architecture view shows; null for the plain diagram or no view. */
export function architectureChanges(
  views: ViewMemory,
  workspaceId: string
): ArchitectureChangesOf | null {
  if (!Object.hasOwn(views, workspaceId)) return null
  const view = views[workspaceId]
  return view.kind === 'architecture' ? (view.changes ?? null) : null
}

/** Opening the architecture diagram (or a changelog on it) replaces the workspace's view. */
export function rememberArchitecture(
  views: ViewMemory,
  workspaceId: string,
  changes?: ArchitectureChangesOf
): ViewMemory {
  return { ...views, [workspaceId]: { kind: 'architecture', ...(changes && { changes }) } }
}

/** Opening a card on a board replaces that workspace's remembered card or Agent setup. */
export function rememberCard(views: ViewMemory, workspaceId: string, cardId: string): ViewMemory {
  return { ...views, [workspaceId]: { kind: 'card', cardId } }
}

/** Opening Agent setup replaces that workspace's remembered card, as opening a card would (D2). */
export function rememberAgentSetup(views: ViewMemory, workspaceId: string): ViewMemory {
  return { ...views, [workspaceId]: { kind: 'agentSetup' } }
}

/** Opening a file shows the file editor in place of the card or Agent setup (#83 D2). */
export function rememberFiles(views: ViewMemory, workspaceId: string): ViewMemory {
  return { ...views, [workspaceId]: { kind: 'files' } }
}

/** Opening the Message board replaces the workspace's view, as Agent setup does (#85 D17). */
export function rememberMessages(views: ViewMemory, workspaceId: string): ViewMemory {
  return { ...views, [workspaceId]: { kind: 'messages' } }
}

/** The workspace goes back to its board: Back, or its open card stopped. */
export function forgetView(views: ViewMemory, workspaceId: string): ViewMemory {
  if (!Object.hasOwn(views, workspaceId)) return views
  const next = { ...views }
  delete next[workspaceId]
  return next
}

/**
 * The cards in `cardIds` went to their own windows (#53 D6): each workspace that had one of them
 * open goes to its board and forgets it.
 */
export function forgetCards(views: ViewMemory, cardIds: readonly string[]): ViewMemory {
  let next = views
  for (const workspaceId of Object.keys(views)) {
    const cardId = openedCard(views, workspaceId)
    if (cardId !== null && cardIds.includes(cardId)) next = forgetView(next, workspaceId)
  }
  return next
}

/**
 * Selecting `targetId` while `activeId` is active (sidebar or Mod+digit): another workspace keeps
 * its view; the active one goes to its board and forgets its card or Agent setup.
 */
export function selectWorkspace(
  views: ViewMemory,
  activeId: string | null,
  targetId: string
): ViewMemory {
  return targetId === activeId ? forgetView(views, targetId) : views
}

/**
 * The views once `workspaceId` becomes active, however that happened: its remembered card is
 * kept only while it is still one of `cardIds` (null when the workspace is gone) and running, so
 * a workspace never comes back to a Stopped or missing card. Agent setup, the file editor and the
 * Message board are kept while the workspace exists.
 */
export function enterWorkspace(
  views: ViewMemory,
  workspaceId: string,
  cardIds: readonly string[] | null,
  isRunning: (cardId: string) => boolean
): ViewMemory {
  if (!Object.hasOwn(views, workspaceId)) return views
  const kind = views[workspaceId].kind
  if (
    kind === 'agentSetup' ||
    kind === 'files' ||
    kind === 'messages' ||
    kind === 'architecture' ||
    kind === 'git'
  ) {
    return cardIds === null ? forgetView(views, workspaceId) : views
  }
  const cardId = openedCard(views, workspaceId)
  if (cardId !== null && cardIds?.includes(cardId) && isRunning(cardId)) return views
  return forgetView(views, workspaceId)
}
