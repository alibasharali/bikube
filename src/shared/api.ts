import type {
  AgentSetupConfigEdit,
  AgentSetupRead,
  AgentSetupSwitch,
  SettingsWriteResult
} from '../core/agent-setup-snapshot'
import type { TurnsRead } from '../core/agent-turns-types'
import type { ClaudeVersion } from '../core/claude-version'
import type { ClaudeRetention, ConversationPrepare } from '../core/claude-retention-types'
import type { ClaudeStatsRead } from '../core/claude-stats-types'
import type { AgentSummaryRead, ReplyRead, RunningSubagent } from '../core/agent-tab'
import type { AppThemeId } from '../core/app-themes'
import type { BoardCommand } from '../core/board-args'
import type { BoardReply } from '../core/board-protocol'
import type { GhosttyConfig } from '../core/ghostty-config'
import type { GlobalShortcutState } from '../core/global-shortcut'
import type { AgentChoice } from '../core/installed-agents'
import type { NamedEditor } from '../core/editor-candidates'
import type { KeptOutput } from '../core/kept-output'
import type {
  AuthorClockChange,
  CommentDraft,
  FilesDraft,
  MessageBoard,
  MessageDraft,
  PostResult
} from '../core/message-board'
import type { OpenResult } from '../core/open-result'
import type {
  EditorDraft,
  EditorFileRef,
  EditorReadResult,
  EditorStatResult,
  EditorWrite,
  EditorWriteResult
} from '../core/editor-files-types'
import type { FolderListing } from '../core/file-tree'
import type { FolderStatus } from '../core/git-status'
import type { PullRequestRead } from '../core/pr-status'
import type { AheadBehind, BranchList, GitResult, NewBranchResult, SyncResult } from '../core/git'
import type { CreateResult } from '../core/worktrees'
import type { ReopenRecord } from '../core/reopen-record'
import type { AgentsOverview } from '../core/agents-overview-types'
import type { MenuCommand } from '../core/app-menu'
import type { CommitDetail, GitGraph } from '../core/git-graph'
import type { WorkflowsFile } from '../core/workflows'
import type {
  ArchitectureRun,
  BranchChanges,
  ArchitectureSnapshot,
  ArchitectureStatus,
  ChangelogNarrative
} from '../core/architecture'
import type { NotificationsFile } from '../core/notifications'
import type { Settings } from '../core/settings'
import type { SyncStatus } from '../core/sync-status'
import type { UpdateState } from '../core/updates'
import type { Workspace, WorkspaceState } from '../core/workspace-store'

/** IPC channel names shared by main and preload. */
export const IPC = {
  spawn: 'terminal:spawn',
  write: 'terminal:write',
  resize: 'terminal:resize',
  kill: 'terminal:kill',
  ack: 'terminal:ack',
  foreground: 'terminal:foreground',
  data: 'terminal:data',
  exit: 'terminal:exit',
  clipboardRead: 'clipboard:read',
  clipboardWrite: 'clipboard:write',
  clipboardHasImage: 'clipboard:hasImage',
  linkOpen: 'link:open',
  portsProbe: 'ports:probe',
  fsIsDirectory: 'fs:isDirectory',
  dialogPickDirectory: 'dialog:pickDirectory',
  stateLoad: 'state:load',
  stateSave: 'state:save',
  scrollbackRead: 'scrollback:read',
  scrollbackSave: 'scrollback:save',
  scrollbackDelete: 'scrollback:delete',
  scrollbackQuitSaved: 'scrollback:quitSaved',
  settingsLoad: 'settings:load',
  settingsSave: 'settings:save',
  settingsShells: 'settings:shells',
  settingsGhosttyConfig: 'settings:ghosttyConfig',
  boardRequest: 'board:request',
  boardAnswer: 'board:answer',
  boardCancel: 'board:cancel',
  syncStatus: 'sync:status',
  syncStatusChanged: 'sync:statusChanged',
  syncSetFolder: 'sync:setFolder',
  syncPickFolder: 'sync:pickFolder',
  syncBoard: 'sync:board',
  appSetBadge: 'app:setBadge',
  appFocus: 'app:focus',
  appRequestAttention: 'app:requestAttention',
  appHome: 'app:home',
  appReveal: 'app:reveal',
  appQuitting: 'app:quitting',
  appGlobalShow: 'app:globalShow',
  appMenu: 'app:menu',
  cardWindowFocus: 'cardWindow:focus',
  globalShortcutState: 'globalShortcut:state',
  globalShortcutSuspend: 'globalShortcut:suspend',
  worktreeInfo: 'worktree:info',
  worktreeCreate: 'worktree:create',
  worktreeDirty: 'worktree:dirty',
  worktreeRemove: 'worktree:remove',
  gitBranches: 'git:branches',
  gitSwitch: 'git:switch',
  gitTrack: 'git:track',
  gitCreate: 'git:create',
  gitAheadBehind: 'git:aheadBehind',
  gitFetch: 'git:fetch',
  gitPull: 'git:pull',
  gitPush: 'git:push',
  gitGraph: 'git:graph',
  gitCommit: 'git:commit',
  gitStash: 'git:stash',
  gitStashPop: 'git:stashPop',
  gitOpenPullRequest: 'git:openPullRequest',
  gitPullRequest: 'git:pullRequest',
  gitMerge: 'git:merge',
  filesList: 'files:list',
  filesStatus: 'files:status',
  filesChangedLines: 'files:changedLines',
  filesOpen: 'files:open',
  agentsInstalled: 'agents:installed',
  agentsOverview: 'agents:overview',
  editorsInstalled: 'editors:installed',
  agentSetupRead: 'agentSetup:read',
  agentSetupClaudeVersion: 'agentSetup:claudeVersion',
  agentSetupSwitch: 'agentSetup:switch',
  extrasApply: 'extras:apply',
  agentSetupConfig: 'agentSetup:config',
  agentSetupOpen: 'agentSetup:open',
  agentSetupReveal: 'agentSetup:reveal',
  agentSetupStats: 'agentSetup:stats',
  editorRead: 'editor:read',
  editorStat: 'editor:stat',
  editorWrite: 'editor:write',
  draftsSave: 'drafts:save',
  draftsDelete: 'drafts:delete',
  draftsList: 'drafts:list',
  draftsDirty: 'drafts:dirty',
  messagesList: 'messages:list',
  messagesPost: 'messages:post',
  messagesPostFiles: 'messages:postFiles',
  messagesRead: 'messages:read',
  messagesComment: 'messages:comment',
  messagesDeleteBoard: 'messages:deleteBoard',
  messagesDelete: 'messages:delete',
  messagesDeleteAuthor: 'messages:deleteAuthor',
  messagesClear: 'messages:clear',
  messagesSeen: 'messages:seen',
  messagesClock: 'messages:clock',
  messagesChanged: 'messages:changed',
  reopenRead: 'reopen:read',
  reopenSave: 'reopen:save',
  reopenDelete: 'reopen:delete',
  architectureInfo: 'architecture:info',
  architectureRead: 'architecture:read',
  architectureStatus: 'architecture:status',
  architecturePrepare: 'architecture:prepare',
  architecturePublish: 'architecture:publish',
  architectureSaveChangelog: 'architecture:saveChangelog',
  architectureReadChangelog: 'architecture:readChangelog',
  architectureOpenHtml: 'architecture:openHtml',
  architectureRemove: 'architecture:remove',
  architectureBranchChanges: 'architecture:branchChanges',
  architectureBranchLines: 'architecture:branchLines',
  architectureChanged: 'architecture:changed',
  workflowsRead: 'workflows:read',
  workflowsSave: 'workflows:save',
  workflowsTick: 'workflows:tick',
  notificationsRead: 'notifications:read',
  notificationsSave: 'notifications:save',
  agentTabSummary: 'agentTab:summary',
  agentTabSessionSummary: 'agentTab:sessionSummary',
  agentTabOpenOutput: 'agentTab:openOutput',
  agentTabRevealOutput: 'agentTab:revealOutput',
  agentTabReply: 'agentTab:reply',
  agentTabTurnEnded: 'agentTab:turnEnded',
  agentTabSessionReply: 'agentTab:sessionReply',
  agentTabTurns: 'agentTab:turns',
  agentTabFileEdits: 'agentTab:fileEdits',
  agentTabSubagents: 'agentTab:subagents',
  claudeRetentionRead: 'claudeRetention:read',
  claudeRetentionSet: 'claudeRetention:set',
  transcriptsBackup: 'transcripts:backup',
  transcriptsDelete: 'transcripts:delete',
  transcriptsPrepare: 'transcripts:prepare',
  updateState: 'update:state',
  updateStateChanged: 'update:stateChanged',
  updateShow: 'update:show',
  updateCheck: 'update:check',
  updateSkip: 'update:skip',
  updateInstall: 'update:install',
  updateOpenPage: 'update:openPage',
  updateRunning: 'update:running'
} as const

export interface TerminalExit {
  id: string
  exitCode: number
  signal?: number
}

/**
 * Outcome of `terminal:spawn`. A refusal (bad arguments, missing directory) or a failed spawn
 * resolves with a `reason` to show after "Couldn't start: ", e.g. `working directory not found`,
 * or `window reloaded` when the page that asked went away while main was checking.
 */
export type SpawnResult = { ok: true; id: string } | { ok: false; reason: string }

/** Terminal operations the renderer may use; main owns the PTYs (D6). */
export interface TerminalApi {
  /**
   * Starts the Shell setting's shell (the login shell by default) as a login shell in `cwd`,
   * which main checks is an absolute path to an existing
   * directory, for the card `cardId` (a non-empty string of at most 100 chars): the shell gets
   * the card's `board` variables (#9 D3). With the card's SSH `host` (#12 D5, D12) it instead
   * runs `ssh` to the host and `cwd` there, which main checks by #12 D2 and D3 (refusing with
   * `invalid host` or `invalid working directory`), with no `board` variables; `null` (or
   * omitted) is a local card.
   */
  spawn(
    cols: number,
    rows: number,
    cwd: string,
    cardId: string,
    host?: string | null,
    /** The card's workspace, whose extras its Claude Code gets. */
    workspaceId?: string
  ): Promise<SpawnResult>
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  kill(id: string): void
  /**
   * Acknowledges `chars` characters of session `id`'s output (JavaScript string length) that its
   * screen has parsed (#16 D1, D3); main pauses a session's PTY while too much is unacknowledged.
   */
  ack(id: string, chars: number): void
  /** Returns an unsubscribe function. */
  onData(listener: (id: string, data: string) => void): () => void
  onExit(listener: (exit: TerminalExit) => void): () => void
}

/** The terminal API with main's reads that `CardSessions` and `CardPanes` don't need. */
export interface TerminalReadApi extends TerminalApi {
  /** The name of the program in the session's foreground (node-pty's), or null when unknown. */
  foreground(id: string): Promise<string | null>
}

/** System clipboard text, owned by main; the renderer has no direct access. */
export interface ClipboardApi {
  read(): Promise<string>
  write(text: string): Promise<void>
  /** Whether it holds an image: Cmd+V then sends Claude Code its image paste key. */
  hasImage(): Promise<boolean>
}

/** A terminal link, opened in the default browser by main (http and https only). */
export interface LinkApi {
  open(url: string): void
}

/** Dev server ports, probed by main on the loopback interface (#49 D9). */
export interface PortsApi {
  /**
   * The ports among `ports` something accepts TCP connections on, at `127.0.0.1` or `::1`: only
   * integers from 1 to 65535 among the first 32 are probed.
   */
  probe(ports: number[]): Promise<number[]>
}

/** Filesystem checks, run by main. */
export interface FsApi {
  /** True only for an existing directory; false for files, missing paths and invalid arguments. */
  isDirectory(path: string): Promise<boolean>
}

/** Native dialogs, opened by main. */
export interface DialogApi {
  /** Opens the native folder picker; resolves to the chosen absolute path, or null when cancelled. */
  pickDirectory(): Promise<string | null>
}

/** The saved board, stored by main in `userData/bikube-state.json` (#8 D5, D6). */
export interface StateApi {
  /** Main's latest state: the last valid save, else the file's contents, else an empty board. */
  load(): Promise<WorkspaceState>
  /** Main validates `state`, ignores it when invalid, and writes it within 200 ms. */
  save(state: WorkspaceState): void
}

/**
 * Cards' kept output (#46 D4), stored by main in `<userData>/scrollback`, one file per card; the
 * renderer only names a card id.
 */
export interface ScrollbackApi {
  /** The card's save and when it was saved; null when it has none. */
  read(cardId: string): Promise<KeptOutput | null>
  /** Replaces the card's save; main ignores data longer than `MAX_KEPT_CHARS` (D3). */
  save(cardId: string, data: string): void
  /** Removes the card's save, if any (D7). */
  delete(cardId: string): void
  /**
   * Sent once every running card's quit save (D2) was sent: main stops the shells after it, or
   * after a bound.
   */
  quitSaved(): void
}

/**
 * Local Claude Code cards' transcript backups (#80 D8–D10), kept by main in
 * `<userData>/transcripts`, one folder per card: the renderer names a card id, its folder and
 * its session id, never a backup path.
 */
export interface TranscriptsApi {
  /**
   * Copies the session's transcript (and its folder) from Claude Code's projects for `folder`
   * when it changed since the last copy, removing the card's other sessions' copies. Sent in
   * order with `scrollback.quitSaved`, so a backup sent before it is made before the shells stop.
   */
  backup(cardId: string, folder: string, sessionId: string): void
  /** Removes the card's backups, if any. */
  delete(cardId: string): void
  /**
   * Before a resume (#80 D11): whether the session's transcript is in Claude Code's projects for
   * `folder`, put back there from the card's backup when it isn't, or missing.
   */
  prepare(cardId: string, folder: string, sessionId: string): Promise<ConversationPrepare>
}

/** App-wide settings, stored by main in `userData/bikube-settings.json` (#10 D6). */
export interface SettingsApi {
  /** Main's latest settings: the last valid save, else the file's (invalid fields defaulted), else the defaults. */
  load(): Promise<Settings>
  /**
   * Main validates `settings` (#10 D1), ignores them when any field is invalid, sets the native
   * theme and writes the file within 200 ms.
   */
  save(settings: Settings): void
  /** The login shell (`$SHELL`) and the shells in `/etc/shells` that exist, for the Shell setting. */
  shells(): Promise<ShellChoices>
  /**
   * Reads the user's Ghostty config and theme now, for the "Use Ghostty config" and "Use Ghostty
   * shortcuts" settings.
   */
  ghosttyConfig(): Promise<GhosttyConfig>
}

export interface ShellChoices {
  login: string
  shells: string[]
}

/**
 * `board` requests main forwards from a card's shell (#9 D10). The renderer resolves and applies
 * each one against its store and returns the reply the CLI prints; preload sends it back.
 */
export interface BoardApi {
  /**
   * `listener` answers one command run by the card `cardId`. `onCancel` registers what to run if
   * the command's client leaves before the answer (an interrupted `board wait`, #81 D20), so what
   * it waits on can be dropped. Returns an unsubscribe function.
   */
  onRequest(
    listener: (
      cardId: string,
      command: BoardCommand,
      onCancel: (cancel: () => void) => void
    ) => BoardReply | Promise<BoardReply>
  ): () => void
}

/** Outcome of setting the sync folder (#13 D10, D14). */
export type SyncFolderResult = { ok: true } | { ok: false; reason: 'not found' }

/**
 * The sync folder (#13 D13, D14), owned by main: its status, setting it, and the boards main hands
 * the renderer to apply. The folder itself is kept in `bikube-settings.json`, never through
 * `settings:save` (D10).
 */
export interface SyncApi {
  /** Main's current status; `off` when no folder is set. */
  status(): Promise<SyncStatus>
  /** `listener` gets every status change. Returns an unsubscribe function. */
  onStatus(listener: (status: SyncStatus) => void): () => void
  /**
   * Sets the sync folder and joins the boards (D9), or turns sync off with null. Main checks the
   * path is an absolute path to an existing directory, else resolves `not found` and keeps the
   * previous folder.
   */
  setFolder(path: string | null): Promise<SyncFolderResult>
  /** Opens the native folder picker and sets the chosen folder; cancelling changes nothing. */
  pickFolder(): Promise<SyncFolderResult>
  /**
   * `listener` gets every board main hands the renderer to apply (D7, D9): it replaces the whole
   * board, keeping the active workspace, and is saved through `state:save` as any change. Returns
   * an unsubscribe function.
   */
  onBoard(listener: (workspaces: Workspace[]) => void): () => void
}

/** A local folder's git repository, for offering a card its own worktree. */
export interface WorktreeInfo {
  /** The checked-out branch; null on a detached HEAD. */
  branch: string | null
  /** Every local branch, so a new card's branch name is free. */
  branches: string[]
}

/** Cards' own git worktrees, made and removed by main in `<userData>/worktrees`. */
export interface WorktreeApi {
  /** The repository `dir` is in, or null when it isn't in one (or git is missing). */
  info(dir: string): Promise<WorktreeInfo | null>
  /**
   * Makes a worktree on the new `branch` from the repository's HEAD, with its git-ignored files
   * copied in; the result gives the card's directory inside it.
   */
  create(dir: string, branch: string): Promise<CreateResult>
  /** Whether the worktree has uncommitted changes; null when it can't tell. */
  dirty(path: string): Promise<boolean | null>
  /** Removes the worktree (its branch stays); `force` even with uncommitted changes. */
  remove(
    repo: string,
    path: string,
    force: boolean
  ): Promise<{ ok: true } | { ok: false; reason: string }>
}

/**
 * The title bar's branch menu (#33), run by main in a local folder inside a git repository: never
 * prompts, never through a shell (D12, D15).
 */
export interface GitApi {
  /** The branches of the repository `dir` is in; null outside one. */
  branches(dir: string): Promise<BranchList | null>
  /** Switches to the local `branch`; git's message when it refuses (D4, D6). */
  switch(dir: string, branch: string): Promise<GitResult>
  /** Switches to `remote`'s `branch`: its local branch, else a new one tracking it (D5). */
  track(dir: string, remote: string, branch: string): Promise<GitResult>
  /**
   * Creates `name` at HEAD and switches to it (D7); an empty, invalid or taken name runs nothing
   * and comes back with `name` set.
   */
  create(dir: string, name: string): Promise<NewBranchResult>
  /** The current branch's `↑ahead ↓behind` against its upstream as of the last fetch; null without one (D10). */
  aheadBehind(dir: string): Promise<AheadBehind | null>
  /** `git fetch --all --prune`: `Fetched`, else git's message (D8). */
  fetch(dir: string): Promise<SyncResult>
  /** `git pull --ff-only`: `Pulled` or `Already up to date`, else git's refusal (D9). */
  pull(dir: string): Promise<SyncResult>
  /** Pushes the current branch, to `origin` as its upstream when it has none: `Pushed` (D9). */
  push(dir: string): Promise<SyncResult>
  /**
   * The Git view's graph of the repository `dir` is in: its newest `limit` commits over every
   * branch, remote branch and tag, the refs, the worktrees with their uncommitted work and the
   * stashes; null outside a repository.
   */
  graph(dir: string, limit?: number): Promise<GitGraph | null>
  /** One commit's message and changed files; null when `sha` is no commit there. */
  commit(dir: string, sha: string): Promise<CommitDetail | null>
  /** Stashes `dir`'s uncommitted work, untracked files included: `Stashed`, else git's reason. */
  stash(dir: string): Promise<SyncResult>
  /** Applies and drops the newest stash: `Popped`, else why not. */
  stashPop(dir: string): Promise<SyncResult>
  /**
   * Open pull request from a worktree card (#38 D3, D4): pushes the branch checked out in its
   * worktree `dir` like `push`, then main opens GitHub's page for a new pull request on it in the
   * browser: `Pushed · opened in the browser`, else git's message or `Not a GitHub remote: …`.
   */
  openPullRequest(dir: string): Promise<SyncResult>
  /**
   * The pull request of the branch checked out in the worktree `dir`, as the user's `gh` sees it
   * (#38 D7): the branch main read and its PR, null for none (any failure); null outside a
   * repository and on a detached HEAD. Never an error.
   */
  pullRequest(dir: string): Promise<PullRequestRead | null>
  /**
   * Merge into the workspace branch (#38 D11, D12): merges the branch checked out in the card's
   * worktree `dir` into the current branch of the workspace folder `repo`, refused unless they are
   * still `cardBranch` and `branch` (what the confirmation named): `Merged <card branch> into
   * <branch>` or `Already up to date`, else why nothing was merged.
   */
  merge(dir: string, repo: string, cardBranch: string, branch: string): Promise<SyncResult>
}

export interface AgentTabApi {
  /**
   * The Agent tab's conversation for a card in `folder` with Claude Code session `sessionId`
   * (#75 D3, D4): read by main from `<home>/.claude/projects` only; an `error` (nothing read) unless
   * `folder` is an absolute, existing directory and `sessionId` a UUID. `since` is the version of
   * the summary the asker holds: `unchanged` while the transcript has nothing new (D5).
   */
  summary(folder: string, sessionId: string, since?: number): Promise<AgentSummaryRead>
  /**
   * A workspace shell's conversation, named by its session id alone (#75 D3a, D4): main finds the
   * transcript in any one folder under `<home>/.claude/projects` (the newest if several); an
   * `error` (nothing read) unless `sessionId` is a UUID; `since` as for `summary`.
   */
  sessionSummary(sessionId: string, since?: number): Promise<AgentSummaryRead>
  /**
   * Opens a file output with the OS default app (#79 D2, D10): `path` as the summary gave it
   * (`~/…` or absolute); `refused` (nothing run) unless the last summary main sent for `sessionId`
   * listed it and it is still a regular file. Its line is `listedFileErrorLine`'s.
   */
  openOutput(sessionId: string, path: string): Promise<OpenResult>
  /** Shows a file output in the OS file manager (#79 D2, D10), as `openOutput` checks it; false when refused. */
  revealOutput(sessionId: string, path: string): Promise<boolean>
  /**
   * `board reply`'s text (#81 D21): the main agent's last assistant message in the session's
   * transcript for a card in `folder`, read by main as `summary` reads it, and checked the same way.
   */
  reply(folder: string, sessionId: string): Promise<ReplyRead>
  /**
   * Whether the session's last turn is over by its transcript (a turn's end or an interrupt), its
   * file found by session id alone; false when it isn't, there is none, or the id is no UUID.
   */
  turnEnded(sessionId: string): Promise<boolean>
  /** `board reply` for a terminal: the session's last reply, its transcript found by id alone. */
  sessionReply(sessionId: string): Promise<ReplyRead>
  /** `board turns`: the session's last `last` turns (1 to 20), formatted. */
  turns(sessionId: string, last: number): Promise<TurnsRead>
  /**
   * The texts the session's agents wrote into the file `path` (absolute), read from its
   * transcript (found by `folder`, or by the session alone for a shell's, `folder` null); empty
   * when refused or unreadable.
   */
  fileEdits(folder: string | null, sessionId: string, path: string): Promise<string[]>
  /** The subagents the session is running now, oldest first, its transcript found by id alone. */
  subagents(sessionId: string): Promise<RunningSubagent[]>
}

/** Claude Code's conversation retention in the user's `~/.claude/settings.json` (#80 D2–D5). */
export interface ClaudeRetentionApi {
  /** How `cleanupPeriodDays` reads now (D3): low with the days in effect, ok or unknown. */
  read(): Promise<ClaudeRetention>
  /**
   * Sets `cleanupPeriodDays` to 3650 (D4), main naming the file and the value; a failure's
   * `message` is the error line (`Couldn't save: settings.json is not valid JSON`).
   */
  set(): Promise<SettingsWriteResult>
}

/**
 * The file editor's file access (#83 D6, D7, D12, D13), main window's main frame only. Every call
 * names its file by an `EditorFileRef`, which main checks before anything is read or written:
 * a malformed one, one outside its folder, an unlisted one or one naming a folder is `refused`.
 */
export interface EditorApi {
  /**
   * Reads the file (D7): `text` (line endings as `\n`, BOM taken off, both noted) up to 5 MB,
   * `image` as a `data:` URL up to 20 MB, `binary`, `too-large` with its size, or `missing`.
   */
  read(ref: EditorFileRef): Promise<EditorReadResult>
  /** The file's size and mtime (D13), for a cheap check before any read; `missing` once it's gone. */
  stat(ref: EditorFileRef): Promise<EditorStatResult>
  /**
   * Saves (D12) only while the file still matches `write.base`, else `conflict` and nothing is
   * written; the line endings and BOM put back, through a `.tmp` beside it with its mode.
   */
  write(ref: EditorFileRef, write: EditorWrite): Promise<EditorWriteResult>
}

/**
 * Dirty editor tabs' drafts on this machine (#83 D11), in `<userData>/drafts`, main window's main
 * frame only. Saves and deletes are sent in order, so those sent as the app quits are on disk
 * before `scrollback.quitSaved`.
 */
export interface DraftsApi {
  /** Replaces the tab's draft (its workspace id and real path name it). */
  save(draft: EditorDraft): void
  /** Removes the tab's draft, if any. */
  delete(workspaceId: string, realPath: string): void
  /** Every draft kept (D11's restore at launch). */
  list(): Promise<EditorDraft[]>
  /** How many tabs are dirty now: while any is, a quit waits for the window's quit saves. */
  dirty(count: number): void
}

/**
 * Workspaces' message boards (#85 D14), kept by main in `<userData>/message-boards`; main window's
 * main frame only. Every change is pushed to `onChanged`.
 */
export interface MessagesApi {
  /** The boards of `workspaceIds` (an empty board for one with none). */
  list(workspaceIds: string[]): Promise<Record<string, MessageBoard>>
  /** Adds a terminal's checked post to the workspace's board (D5); resolves with the message. */
  post(workspaceId: string, draft: MessageDraft): Promise<PostResult>
  /**
   * A terminal's changed files (D6): its one `files` message added, or its files and `updatedAt`
   * replaced; resolves with the message as it now is.
   */
  postFiles(workspaceId: string, draft: FilesDraft): Promise<PostResult>
  /**
   * The workspace's board for `board messages` (D7), marking `terminalId` as having read it all;
   * `since` is its read mark before (D8).
   */
  read(workspaceId: string, terminalId: string): Promise<{ board: MessageBoard; since?: number }>
  /**
   * The view's comment or reply (D10), checked in main: 1 to 2,000 characters once cleaned, `to`
   * a card or named shell of the workspace, `replyTo` a message on its board; resolves with the
   * message, or the reason it wasn't posted.
   */
  comment(workspaceId: string, draft: CommentDraft): Promise<PostResult>
  /** Deletes the workspace's board and its file (D13: the workspace was deleted). */
  deleteBoard(workspaceId: string): void
  /** The view's Delete (D13): the message and its replies, each id kept as a tombstone. */
  deleteMessage(workspaceId: string, messageId: string): void
  /** Delete all on a group (D13): the author's messages, `authorKey` its id or '' for the user. */
  deleteAuthor(workspaceId: string, authorKey: string): void
  /** Clear board (D13): every message. */
  clear(workspaceId: string): void
  /** The view shows the board (D16): its `lastSeen` set to now. */
  seen(workspaceId: string): void
  /**
   * An author's clock changed as the renderer saw it (D11): a card done (in the last column or its
   * PR merged) or not any more, or a card or shell gone; main's store applies it and expires.
   */
  clock(workspaceId: string, authorId: string, change: AuthorClockChange): void
  /** Called with a workspace and its board after every change; returns an unsubscribe. */
  onChanged(listener: (workspaceId: string, board: MessageBoard) => void): () => void
}

/**
 * Reopen at launch's record on this machine (#84 D5), `<userData>/bikube-session.json`, main
 * window's main frame only. Saves and deletes are sent in order, so the one sent as the app quits
 * is on disk before `scrollback.quitSaved`.
 */
export interface ReopenApi {
  /** The record, checked entry by entry; null with none or a file that isn't one. */
  read(): Promise<ReopenRecord | null>
  /** Replaces the record (main drops one that isn't valid). */
  save(record: ReopenRecord): void
  /** Removes the record, if any. */
  delete(): void
}

/**
 * A file of this machine's in `<userData>` (the workflows, the notifications): only the
 * main window's main frame may read or save it. A save is checked and written at once.
 */
export interface LocalFileApi<T> {
  /** The file's value, anything malformed dropped; empty with none. */
  read(): Promise<T>
  /** Replaces the file (main checks it again). */
  save(value: T): void
}

/** Where the architecture diagrams and the bundled Archify are, for a run's start line. */
export interface ArchitectureInfo {
  /** `<userData>/architecture`; a workspace's folder in it is `folderKey(id)`. */
  root: string
  /** The bundled Archify plugin folder. */
  archify: string
}

/**
 * A workspace's architecture diagram: main window's main frame only. Main alone reads and writes
 * the files and runs Archify; a workspace's folder must be an absolute existing directory.
 */
export interface ArchitectureApi {
  info(): Promise<ArchitectureInfo>
  /** The diagram as shown; null for none. */
  read(workspaceId: string): Promise<ArchitectureSnapshot | null>
  /** How far the code moved since the diagram, against `branch` or what is checked out. */
  status(workspaceId: string, folder: string, branch?: string): Promise<ArchitectureStatus>
  /**
   * Before a run: empties its work folder, seeds it with the current sources, checks `branch`
   * out for it (none: the workspace folder as it is) and writes the run's Claude Code settings.
   */
  prepare(workspaceId: string, folder: string, branch?: string): Promise<ArchitecturePrepared>
  /** `board architecture publish`: checks the work folder's diagram and makes it the workspace's. */
  publish(
    workspaceId: string,
    folder: string
  ): Promise<{ ok: true; output: string } | { ok: false; error: string }>
  /** `board architecture changelog <key>`: saves the work folder's changelog. */
  saveChangelog(
    workspaceId: string,
    key: string
  ): Promise<{ ok: true; output: string } | { ok: false; error: string }>
  readChangelog(workspaceId: string, key: string): Promise<ChangelogNarrative | null>
  /**
   * What the branch checked out in `folder` changed against the default branch (`branch` when
   * the workflow names one); null outside git, on the default branch or a detached HEAD.
   */
  branchChanges(folder: string, branch?: string): Promise<BranchChanges | null>
  /** The lines of `path` (relative to `folder`) that differ from where the branch parted. */
  branchLines(folder: string, path: string, branch?: string): Promise<number[]>
  /** Opens Archify's own page of the diagram in the browser; false when there is none. */
  openHtml(workspaceId: string): Promise<boolean>
  /** Removes everything kept for the workspace. */
  remove(workspaceId: string): void
  /** Called with a workspace id whenever its diagram or a changelog changed. */
  onChanged(listener: (workspaceId: string) => void): () => void
}

/** What `architecture.prepare` answers: the run and its settings file, or why it can't start. */
export type ArchitecturePrepared =
  { ok: true; run: ArchitectureRun; settings: string } | { ok: false; error: string }

export interface AgentSetupApi {
  /**
   * Everything the Agent setup page shows for the workspace folder `folder` (#68 D8, D28): read by
   * main from the folder and the user's home; `not-directory` unless `folder` is an absolute,
   * existing directory. One read at a time per folder: a request during one shares its answer.
   */
  read(folder: string): Promise<AgentSetupRead>
  /**
   * Claude Code's version and path (#68 D13), read through the user's login shell as the installed
   * agents are; null when the check failed. Asked for on the page's open and Refresh only (D26).
   */
  claudeVersion(): Promise<ClaudeVersion | null>
  /**
   * Turns a plugin or a project MCP server on or off for the workspace folder `folder` (#68 D15,
   * D16, D23): written to `<folder>/.claude/settings.local.json` only, re-read just before. Main
   * refuses (`refused`) a folder that isn't an absolute existing directory, a plugin key
   * `installed_plugins.json` doesn't list and a server name `.mcp.json` doesn't list (D28); a
   * settings.local.json that isn't valid JSON is left as it is (`invalid-json`).
   */
  setSwitch(folder: string, change: AgentSetupSwitch): Promise<SettingsWriteResult>
  /**
   * Changes a Config setting in place for the workspace folder `folder` (#68 D22, D23): sets it to
   * a boolean or a finite number, or (Reset) removes it, in `<folder>/.claude/settings.local.json`
   * only. Main refuses (`refused`) a key whose effective value, read again, isn't of the new
   * value's kind, a remove of a key settings.local.json doesn't set, and the keys other sections
   * show (D28).
   */
  editConfig(folder: string, edit: AgentSetupConfigEdit): Promise<SettingsWriteResult>
  /**
   * Opens `path` with Settings > Editor, the file's own folder as the project folder (#68 D27), as
   * the Files tab opens a file. Main refuses (`refused`, nothing run) a path its last read of
   * `folder` didn't list (D28), Bikube's own Claude Code settings among them.
   */
  openFile(folder: string, path: string): Promise<OpenResult>
  /**
   * Shows `path` in the OS file manager (#68 D27); false, nothing shown, for a path main's last
   * read of `folder` didn't list (D28).
   */
  reveal(folder: string, path: string): Promise<boolean>
  /**
   * Stats (#68 D14) from the Claude Code transcripts of the workspace folder `folder` and the
   * worktree folders `extra`, over the last 30 days. Main refuses (`ok: false`) unless `folder` is
   * an absolute existing directory and `extra` at most 100 absolute paths (D28); an extra folder
   * that no longer exists is left out. Asked for when Stats is first shown and on Refresh only.
   */
  stats(folder: string, extra: string[]): Promise<ClaudeStatsRead>
}

export interface ExtrasApi {
  /**
   * Gives each workspace's Claude Code its extras, by workspace id: every workspace is named, others'
   * are removed. Answers with why it couldn't, or null.
   */
  apply(workspaces: Record<string, string[]>): Promise<string | null>
}

export interface AgentsApi {
  /**
   * The agents whose CLI the user's login shell finds (`claude`, `codex`, `gemini`, `opencode`, `pi`),
   * so the startup selects can show the others disabled; null when the check failed.
   */
  installed(): Promise<AgentChoice[] | null>
  /**
   * The Agents panel's read of each agent's account, plan, limits and use on this machine (no
   * credential is read); `fresh` reads again instead of answering from the last half minute's.
   */
  overview(fresh?: boolean): Promise<AgentsOverview>
}

export interface EditorsApi {
  /**
   * Which of Settings > Editor's VS Code, Cursor and Zed are found (#70 D2: on the login shell's
   * PATH or at their installers' paths), so its select can show the others disabled; null when
   * the check failed.
   */
  installed(): Promise<NamedEditor[] | null>
}

/**
 * The side panel's Files tab (#55 D16), read by main inside the shown folder (an absolute,
 * existing folder): anything that resolves outside it is refused with `ok: false`.
 */
export interface FilesApi {
  /**
   * The entries of the folder `path` (relative, `/`-separated, `''` for the shown folder itself)
   * inside `folder`: folders first, the first 2,000, ignored ones marked (D7, D8, D9).
   */
  list(folder: string, path: string): Promise<FolderListing>
  /**
   * What git sees as changed inside `folder` (D10): one letter per path (relative to `folder`),
   * renames with their old path; `not-repository` outside a work tree.
   */
  status(folder: string): Promise<FolderStatus>
  /** The lines (1-based) of `path` (relative to `folder`) that differ from HEAD; empty for none. */
  changedLines(folder: string, path: string): Promise<number[]>
  /**
   * Opens the file `path` (relative to `folder`) with the editor setting (D13, D14): `refused`
   * when it isn't a file inside `folder`, `no-command` for an empty custom command, `failed` with
   * the reason when the editor couldn't be started.
   */
  open(folder: string, path: string): Promise<OpenResult>
}

/** The app's place on the desktop, for notifications. */
export interface AppApi {
  /** The Dock (or launcher) badge: how many cards wait for the user; 0 clears it. */
  setBadge(count: number): void
  /** Brings this window forward, e.g. when a notification is clicked. */
  focus(): void
  /** While the window isn't focused: a Dock bounce on macOS, a flashing taskbar entry elsewhere. */
  requestAttention(): void
  /** The user's home folder, for showing paths with `~`. */
  home(): Promise<string>
  /** Opens a local folder in Finder or the file manager; anything but an existing folder is ignored. */
  reveal(path: string): void
  /**
   * `listener` is called when the app starts quitting, before main stops the shells, so their
   * stops can be told apart from a card stopping while the app runs (#42 D4). Returns an
   * unsubscribe function.
   */
  onQuitting(listener: () => void): () => void
  /**
   * `listener` is called when the global shortcut brought the window forward and Open the next
   * waiting card is on (#51 D4). Returns an unsubscribe function.
   */
  onGlobalShow(listener: () => void): () => void
  /** `listener` is called with the command of an application menu item (macOS) that was picked. */
  onMenu(listener: (command: MenuCommand) => void): () => void
}

/** The card windows the page opens itself (#53 D2), as main keeps them by card id (D3). */
export interface CardWindowApi {
  /** Brings card (or shell) `cardId`'s window forward; nothing when it has none. */
  focus(cardId: string): void
}

/** The global shortcut registered by main (#51 D8); its text is saved with the settings. */
export interface GlobalShortcutApi {
  /** Whether the saved global shortcut is registered with the OS, or was refused. */
  state(): Promise<GlobalShortcutState>
  /**
   * Unregisters it while a shortcut field records (true), and registers it again (false) (D6);
   * main also registers it again when the window loses focus.
   */
  suspend(suspended: boolean): void
}

/** App updates from GitHub Releases, run by main (`src/main/updates.ts`). */
export interface UpdateApi {
  /** What the updater is doing, and the version running. */
  state(): Promise<{ state: UpdateState; current: string }>
  /** `listener` gets every change. Returns an unsubscribe function. */
  onState(listener: (state: UpdateState) => void): () => void
  /** `listener` is called when the app menu's Check for Updates… asks to show the popup. */
  onShow(listener: () => void): () => void
  /** A check the user asked for. */
  check(): void
  /** Skips the available version: no download, no install at quit, no button until a newer one. */
  skip(): void
  /**
   * Installs the downloaded update: Bikube quits, the app is swapped and opened again. Opens the
   * release page instead where Bikube can't replace itself (or the download failed); starts the
   * download of a skipped version.
   */
  install(): void
  /** Opens the release's page (its notes) in the browser. */
  openPage(): void
  /** How many terminals are running, for the install confirmation. */
  running(): Promise<number>
}

/** The typed surface the preload script exposes to the renderer as `window.bikube`. Grows with each feature. */
export interface BikubeApi {
  platform: NodeJS.Platform
  /**
   * How long a command must run for its notification, in ms (#45 D7): `LONG_COMMAND_MS`, or a
   * shorter one only the development build takes from `BIKUBE_LONG_COMMAND_MS`, for the tests.
   */
  longCommandMs: number
  /** The first launch's view prompt never shows: the smoke tests' development build only. */
  noViewPrompt: boolean
  /** Smoke tests only: every `title` stays a native tooltip, with no hover hints. */
  nativeTitles: boolean
  /** Reopen at launch's one-time prompt (#84 D8) never shows: the smoke tests' development build only. */
  noReopenPrompt: boolean
  /** This machine's host name (`os.hostname()`), for OSC 7's host (#45 D8); empty if unknown. */
  hostName: string
  /**
   * The App theme when the window was created (#64 D7), so the page applies it before its first
   * paint; the settings hold the current one.
   */
  appTheme: AppThemeId
  terminal: TerminalReadApi
  clipboard: ClipboardApi
  link: LinkApi
  ports: PortsApi
  fs: FsApi
  dialog: DialogApi
  state: StateApi
  scrollback: ScrollbackApi
  transcripts: TranscriptsApi
  settings: SettingsApi
  board: BoardApi
  sync: SyncApi
  app: AppApi
  cardWindow: CardWindowApi
  globalShortcut: GlobalShortcutApi
  worktree: WorktreeApi
  git: GitApi
  files: FilesApi
  agents: AgentsApi
  editors: EditorsApi
  agentSetup: AgentSetupApi
  extras: ExtrasApi
  editor: EditorApi
  drafts: DraftsApi
  messages: MessagesApi
  reopen: ReopenApi
  workflows: LocalFileApi<WorkflowsFile> & {
    /**
     * Main's clock for the schedule, every 10 s: a hidden window's own timers are throttled to
     * once a minute, messages from main are not. Returns an unsubscribe function.
     */
    onTick(listener: () => void): () => void
  }
  notifications: LocalFileApi<NotificationsFile>
  architecture: ArchitectureApi
  agentTab: AgentTabApi
  claudeRetention: ClaudeRetentionApi
  update: UpdateApi
}
