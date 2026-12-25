import { isMenuCommand } from '../core/app-menu'
import { contextBridge, ipcRenderer } from 'electron'
import {
  APP_THEME_ATTR,
  APP_THEME_MARK,
  appThemeStylesheet,
  parseAppThemeArg,
  type AppThemeId
} from '../core/app-themes'
import type { BoardCommand } from '../core/board-args'
import { LONG_COMMAND_MS, parseLongCommandMs } from '../core/long-commands'
import { NATIVE_TITLES_ARG, NO_VIEW_PROMPT_ARG } from '../core/view-prompt'
import { NO_REOPEN_PROMPT_ARG } from '../core/reopen-prompt'
import { parseHostName } from '../core/shell-marks'
import { NO_ANSWER, type BoardReply } from '../core/board-protocol'
import type { MessageBoard } from '../core/message-board'
import type { SyncStatus } from '../core/sync-status'
import type { UpdateState } from '../core/updates'
import type { Workspace } from '../core/workspace-store'
import { IPC, type BikubeApi, type TerminalExit } from '../shared/api'

const launchAppTheme = parseAppThemeArg(process.argv)

/**
 * Puts the launch App theme's `<style data-app-theme>` in the page's head as soon as the parser
 * creates it (#64 D7). The preload runs before any of the page's scripts, and a mutation
 * observer's callback runs at the end of the parser task that inserted the head, before anything
 * can paint; the page's module bundle may only run after a first paint. The renderer's
 * `app-theme.ts` then takes this element over.
 */
function insertLaunchAppTheme(id: AppThemeId): void {
  const insert = (): boolean => {
    const head = document.head
    if (!head) return false
    if (!head.querySelector(`style[${APP_THEME_ATTR}]`)) {
      const style = document.createElement('style')
      style.setAttribute(APP_THEME_ATTR, id)
      style.textContent = appThemeStylesheet(id)
      head.appendChild(style)
      performance.mark(APP_THEME_MARK)
    }
    return true
  }
  if (insert()) return
  const observer = new MutationObserver(() => {
    if (insert()) observer.disconnect()
  })
  observer.observe(document, { childList: true, subtree: true })
}

insertLaunchAppTheme(launchAppTheme)

const api: BikubeApi = {
  platform: process.platform,
  // Main passes a shortened threshold only in the development build (#45 D7).
  longCommandMs: parseLongCommandMs(process.argv) ?? LONG_COMMAND_MS,
  // Main passes it only in the development build, for the smoke tests.
  noViewPrompt: process.argv.includes(NO_VIEW_PROMPT_ARG),
  nativeTitles: process.argv.includes(NATIVE_TITLES_ARG),
  noReopenPrompt: process.argv.includes(NO_REOPEN_PROMPT_ARG),
  hostName: parseHostName(process.argv),
  appTheme: launchAppTheme,
  clipboard: {
    read: () => ipcRenderer.invoke(IPC.clipboardRead),
    write: (text) => ipcRenderer.invoke(IPC.clipboardWrite, text),
    hasImage: () => ipcRenderer.invoke(IPC.clipboardHasImage)
  },
  link: {
    open: (url) => ipcRenderer.send(IPC.linkOpen, url)
  },
  ports: {
    probe: (ports) => ipcRenderer.invoke(IPC.portsProbe, ports)
  },
  fs: {
    isDirectory: (path) => ipcRenderer.invoke(IPC.fsIsDirectory, path)
  },
  dialog: {
    pickDirectory: () => ipcRenderer.invoke(IPC.dialogPickDirectory)
  },
  state: {
    load: () => ipcRenderer.invoke(IPC.stateLoad),
    save: (state) => ipcRenderer.send(IPC.stateSave, state)
  },
  scrollback: {
    read: (cardId) => ipcRenderer.invoke(IPC.scrollbackRead, cardId),
    save: (cardId, data) => ipcRenderer.send(IPC.scrollbackSave, cardId, data),
    delete: (cardId) => ipcRenderer.send(IPC.scrollbackDelete, cardId),
    quitSaved: () => ipcRenderer.send(IPC.scrollbackQuitSaved)
  },
  transcripts: {
    backup: (cardId, folder, sessionId) =>
      ipcRenderer.send(IPC.transcriptsBackup, cardId, folder, sessionId),
    delete: (cardId) => ipcRenderer.send(IPC.transcriptsDelete, cardId),
    prepare: (cardId, folder, sessionId) =>
      ipcRenderer.invoke(IPC.transcriptsPrepare, cardId, folder, sessionId)
  },
  settings: {
    load: () => ipcRenderer.invoke(IPC.settingsLoad),
    save: (settings) => ipcRenderer.send(IPC.settingsSave, settings),
    shells: () => ipcRenderer.invoke(IPC.settingsShells),
    ghosttyConfig: () => ipcRenderer.invoke(IPC.settingsGhosttyConfig)
  },
  sync: {
    status: () => ipcRenderer.invoke(IPC.syncStatus),
    onStatus: (listener) => {
      const handler = (_: unknown, status: SyncStatus): void => listener(status)
      ipcRenderer.on(IPC.syncStatusChanged, handler)
      return () => ipcRenderer.removeListener(IPC.syncStatusChanged, handler)
    },
    setFolder: (path) => ipcRenderer.invoke(IPC.syncSetFolder, path),
    pickFolder: () => ipcRenderer.invoke(IPC.syncPickFolder),
    onBoard: (listener) => {
      const handler = (_: unknown, workspaces: Workspace[]): void => listener(workspaces)
      ipcRenderer.on(IPC.syncBoard, handler)
      return () => ipcRenderer.removeListener(IPC.syncBoard, handler)
    }
  },
  worktree: {
    info: (dir) => ipcRenderer.invoke(IPC.worktreeInfo, dir),
    create: (dir, branch) => ipcRenderer.invoke(IPC.worktreeCreate, dir, branch),
    dirty: (path) => ipcRenderer.invoke(IPC.worktreeDirty, path),
    remove: (repo, path, force) => ipcRenderer.invoke(IPC.worktreeRemove, repo, path, force)
  },
  git: {
    branches: (dir) => ipcRenderer.invoke(IPC.gitBranches, dir),
    switch: (dir, branch) => ipcRenderer.invoke(IPC.gitSwitch, dir, branch),
    track: (dir, remote, branch) => ipcRenderer.invoke(IPC.gitTrack, dir, remote, branch),
    create: (dir, name) => ipcRenderer.invoke(IPC.gitCreate, dir, name),
    aheadBehind: (dir) => ipcRenderer.invoke(IPC.gitAheadBehind, dir),
    fetch: (dir) => ipcRenderer.invoke(IPC.gitFetch, dir),
    pull: (dir) => ipcRenderer.invoke(IPC.gitPull, dir),
    push: (dir) => ipcRenderer.invoke(IPC.gitPush, dir),
    graph: (dir, limit) => ipcRenderer.invoke(IPC.gitGraph, dir, limit),
    commit: (dir, sha) => ipcRenderer.invoke(IPC.gitCommit, dir, sha),
    stash: (dir) => ipcRenderer.invoke(IPC.gitStash, dir),
    stashPop: (dir) => ipcRenderer.invoke(IPC.gitStashPop, dir),
    openPullRequest: (dir) => ipcRenderer.invoke(IPC.gitOpenPullRequest, dir),
    pullRequest: (dir) => ipcRenderer.invoke(IPC.gitPullRequest, dir),
    merge: (dir, repo, cardBranch, branch) =>
      ipcRenderer.invoke(IPC.gitMerge, dir, repo, cardBranch, branch)
  },
  files: {
    list: (folder, path) => ipcRenderer.invoke(IPC.filesList, folder, path),
    status: (folder) => ipcRenderer.invoke(IPC.filesStatus, folder),
    changedLines: (folder, path) => ipcRenderer.invoke(IPC.filesChangedLines, folder, path),
    open: (folder, path) => ipcRenderer.invoke(IPC.filesOpen, folder, path)
  },
  agents: {
    installed: () => ipcRenderer.invoke(IPC.agentsInstalled),
    overview: (fresh) => ipcRenderer.invoke(IPC.agentsOverview, fresh === true)
  },
  editors: {
    installed: () => ipcRenderer.invoke(IPC.editorsInstalled)
  },
  extras: {
    apply: (workspaces) => ipcRenderer.invoke(IPC.extrasApply, workspaces)
  },
  agentSetup: {
    read: (folder) => ipcRenderer.invoke(IPC.agentSetupRead, folder),
    claudeVersion: () => ipcRenderer.invoke(IPC.agentSetupClaudeVersion),
    setSwitch: (folder, change) => ipcRenderer.invoke(IPC.agentSetupSwitch, folder, change),
    editConfig: (folder, edit) => ipcRenderer.invoke(IPC.agentSetupConfig, folder, edit),
    openFile: (folder, path) => ipcRenderer.invoke(IPC.agentSetupOpen, folder, path),
    reveal: (folder, path) => ipcRenderer.invoke(IPC.agentSetupReveal, folder, path),
    stats: (folder, extra) => ipcRenderer.invoke(IPC.agentSetupStats, folder, extra)
  },
  editor: {
    read: (ref) => ipcRenderer.invoke(IPC.editorRead, ref),
    stat: (ref) => ipcRenderer.invoke(IPC.editorStat, ref),
    write: (ref, write) => ipcRenderer.invoke(IPC.editorWrite, ref, write)
  },
  drafts: {
    save: (draft) => ipcRenderer.send(IPC.draftsSave, draft),
    delete: (workspaceId, realPath) => ipcRenderer.send(IPC.draftsDelete, workspaceId, realPath),
    list: () => ipcRenderer.invoke(IPC.draftsList),
    dirty: (count) => ipcRenderer.send(IPC.draftsDirty, count)
  },
  messages: {
    list: (workspaceIds) => ipcRenderer.invoke(IPC.messagesList, workspaceIds),
    post: (workspaceId, draft) => ipcRenderer.invoke(IPC.messagesPost, workspaceId, draft),
    postFiles: (workspaceId, draft) =>
      ipcRenderer.invoke(IPC.messagesPostFiles, workspaceId, draft),
    read: (workspaceId, terminalId) =>
      ipcRenderer.invoke(IPC.messagesRead, workspaceId, terminalId),
    comment: (workspaceId, draft) => ipcRenderer.invoke(IPC.messagesComment, workspaceId, draft),
    deleteBoard: (workspaceId) => ipcRenderer.send(IPC.messagesDeleteBoard, workspaceId),
    deleteMessage: (workspaceId, messageId) =>
      ipcRenderer.send(IPC.messagesDelete, workspaceId, messageId),
    deleteAuthor: (workspaceId, authorKey) =>
      ipcRenderer.send(IPC.messagesDeleteAuthor, workspaceId, authorKey),
    clear: (workspaceId) => ipcRenderer.send(IPC.messagesClear, workspaceId),
    seen: (workspaceId) => ipcRenderer.send(IPC.messagesSeen, workspaceId),
    clock: (workspaceId, authorId, change) =>
      ipcRenderer.send(IPC.messagesClock, workspaceId, authorId, change),
    onChanged: (listener) => {
      const handler = (_: unknown, workspaceId: string, board: MessageBoard): void =>
        listener(workspaceId, board)
      ipcRenderer.on(IPC.messagesChanged, handler)
      return () => ipcRenderer.removeListener(IPC.messagesChanged, handler)
    }
  },
  reopen: {
    read: () => ipcRenderer.invoke(IPC.reopenRead),
    save: (record) => ipcRenderer.send(IPC.reopenSave, record),
    delete: () => ipcRenderer.send(IPC.reopenDelete)
  },
  workflows: {
    read: () => ipcRenderer.invoke(IPC.workflowsRead),
    save: (value) => ipcRenderer.send(IPC.workflowsSave, value),
    onTick: (listener) => {
      const handler = (): void => listener()
      ipcRenderer.on(IPC.workflowsTick, handler)
      return () => ipcRenderer.removeListener(IPC.workflowsTick, handler)
    }
  },
  architecture: {
    info: () => ipcRenderer.invoke(IPC.architectureInfo),
    read: (workspaceId) => ipcRenderer.invoke(IPC.architectureRead, workspaceId),
    status: (workspaceId, folder, branch) =>
      ipcRenderer.invoke(IPC.architectureStatus, workspaceId, folder, branch),
    prepare: (workspaceId, folder, branch) =>
      ipcRenderer.invoke(IPC.architecturePrepare, workspaceId, folder, branch),
    publish: (workspaceId, folder) =>
      ipcRenderer.invoke(IPC.architecturePublish, workspaceId, folder),
    saveChangelog: (workspaceId, key) =>
      ipcRenderer.invoke(IPC.architectureSaveChangelog, workspaceId, key),
    readChangelog: (workspaceId, key) =>
      ipcRenderer.invoke(IPC.architectureReadChangelog, workspaceId, key),
    branchChanges: (folder, branch) =>
      ipcRenderer.invoke(IPC.architectureBranchChanges, folder, branch),
    branchLines: (folder, path, branch) =>
      ipcRenderer.invoke(IPC.architectureBranchLines, folder, path, branch),
    openHtml: (workspaceId) => ipcRenderer.invoke(IPC.architectureOpenHtml, workspaceId),
    remove: (workspaceId) => ipcRenderer.send(IPC.architectureRemove, workspaceId),
    onChanged: (listener) => {
      const handler = (_event: unknown, workspaceId: string): void => listener(workspaceId)
      ipcRenderer.on(IPC.architectureChanged, handler)
      return () => ipcRenderer.removeListener(IPC.architectureChanged, handler)
    }
  },
  notifications: {
    read: () => ipcRenderer.invoke(IPC.notificationsRead),
    save: (value) => ipcRenderer.send(IPC.notificationsSave, value)
  },
  claudeRetention: {
    read: () => ipcRenderer.invoke(IPC.claudeRetentionRead),
    set: () => ipcRenderer.invoke(IPC.claudeRetentionSet)
  },
  agentTab: {
    summary: (folder, sessionId, since) =>
      ipcRenderer.invoke(IPC.agentTabSummary, folder, sessionId, since),
    sessionSummary: (sessionId, since) =>
      ipcRenderer.invoke(IPC.agentTabSessionSummary, sessionId, since),
    openOutput: (sessionId, path) => ipcRenderer.invoke(IPC.agentTabOpenOutput, sessionId, path),
    revealOutput: (sessionId, path) =>
      ipcRenderer.invoke(IPC.agentTabRevealOutput, sessionId, path),
    reply: (folder, sessionId) => ipcRenderer.invoke(IPC.agentTabReply, folder, sessionId),
    turnEnded: (sessionId) => ipcRenderer.invoke(IPC.agentTabTurnEnded, sessionId),
    sessionReply: (sessionId) => ipcRenderer.invoke(IPC.agentTabSessionReply, sessionId),
    turns: (sessionId, last) => ipcRenderer.invoke(IPC.agentTabTurns, sessionId, last),
    fileEdits: (folder, sessionId, path) =>
      ipcRenderer.invoke(IPC.agentTabFileEdits, folder, sessionId, path),
    subagents: (sessionId) => ipcRenderer.invoke(IPC.agentTabSubagents, sessionId)
  },
  update: {
    state: () => ipcRenderer.invoke(IPC.updateState),
    onState: (listener) => {
      const handler = (_: unknown, state: UpdateState): void => listener(state)
      ipcRenderer.on(IPC.updateStateChanged, handler)
      return () => ipcRenderer.removeListener(IPC.updateStateChanged, handler)
    },
    onShow: (listener) => {
      const handler = (): void => listener()
      ipcRenderer.on(IPC.updateShow, handler)
      return () => ipcRenderer.removeListener(IPC.updateShow, handler)
    },
    check: () => ipcRenderer.send(IPC.updateCheck),
    skip: () => ipcRenderer.send(IPC.updateSkip),
    install: () => ipcRenderer.send(IPC.updateInstall),
    openPage: () => ipcRenderer.send(IPC.updateOpenPage),
    running: () => ipcRenderer.invoke(IPC.updateRunning)
  },
  app: {
    setBadge: (count) => ipcRenderer.send(IPC.appSetBadge, count),
    focus: () => ipcRenderer.send(IPC.appFocus),
    requestAttention: () => ipcRenderer.send(IPC.appRequestAttention),
    home: () => ipcRenderer.invoke(IPC.appHome),
    reveal: (path) => ipcRenderer.send(IPC.appReveal, path),
    onQuitting: (listener) => {
      const handler = (): void => listener()
      ipcRenderer.on(IPC.appQuitting, handler)
      return () => ipcRenderer.removeListener(IPC.appQuitting, handler)
    },
    onGlobalShow: (listener) => {
      const handler = (): void => listener()
      ipcRenderer.on(IPC.appGlobalShow, handler)
      return () => ipcRenderer.removeListener(IPC.appGlobalShow, handler)
    },
    onMenu: (listener) => {
      const handler = (_event: unknown, command: unknown): void => {
        if (isMenuCommand(command)) listener(command)
      }
      ipcRenderer.on(IPC.appMenu, handler)
      return () => ipcRenderer.removeListener(IPC.appMenu, handler)
    }
  },
  cardWindow: {
    focus: (cardId) => ipcRenderer.send(IPC.cardWindowFocus, cardId)
  },
  globalShortcut: {
    state: () => ipcRenderer.invoke(IPC.globalShortcutState),
    suspend: (suspended) => ipcRenderer.send(IPC.globalShortcutSuspend, suspended)
  },
  terminal: {
    spawn: (cols, rows, cwd, cardId, host = null, workspaceId) =>
      ipcRenderer.invoke(IPC.spawn, cols, rows, cwd, cardId, host, workspaceId),
    write: (id, data) => ipcRenderer.send(IPC.write, id, data),
    resize: (id, cols, rows) => ipcRenderer.send(IPC.resize, id, cols, rows),
    kill: (id) => ipcRenderer.send(IPC.kill, id),
    ack: (id, chars) => ipcRenderer.send(IPC.ack, id, chars),
    foreground: (id) => ipcRenderer.invoke(IPC.foreground, id),
    onData: (listener) => {
      const handler = (_: unknown, id: string, data: string): void => listener(id, data)
      ipcRenderer.on(IPC.data, handler)
      return () => ipcRenderer.removeListener(IPC.data, handler)
    },
    onExit: (listener) => {
      const handler = (_: unknown, exit: TerminalExit): void => listener(exit)
      ipcRenderer.on(IPC.exit, handler)
      return () => ipcRenderer.removeListener(IPC.exit, handler)
    }
  },
  board: {
    onRequest: (listener) => {
      // Each outstanding request: whether main said its client left (#81 D20), and what the
      // listener asked to run then (registered at any time before its answer).
      const outstanding = new Map<string, { cancelled: boolean; cancel?: () => void }>()
      const handler = (
        _: unknown,
        requestId: string,
        cardId: string,
        command: BoardCommand
      ): void => {
        const request: { cancelled: boolean; cancel?: () => void } = { cancelled: false }
        outstanding.set(requestId, request)
        const answer = (reply: BoardReply): void => {
          outstanding.delete(requestId)
          if (!request.cancelled) ipcRenderer.send(IPC.boardAnswer, requestId, reply)
        }
        const onCancel = (cancel: () => void): void => {
          if (request.cancelled) cancel()
          else request.cancel = cancel
        }
        Promise.resolve()
          .then(() => listener(cardId, command, onCancel))
          .then(answer, () => answer({ ok: false, error: NO_ANSWER }))
      }
      const cancel = (_: unknown, requestId: unknown): void => {
        const request = typeof requestId === 'string' ? outstanding.get(requestId) : undefined
        if (!request || request.cancelled) return
        request.cancelled = true
        request.cancel?.()
      }
      ipcRenderer.on(IPC.boardRequest, handler)
      ipcRenderer.on(IPC.boardCancel, cancel)
      return () => {
        ipcRenderer.removeListener(IPC.boardRequest, handler)
        ipcRenderer.removeListener(IPC.boardCancel, cancel)
        outstanding.clear()
      }
    }
  }
}

contextBridge.exposeInMainWorld('bikube', api)

/** The part of the Navigation API used below; TypeScript's DOM lib doesn't have it yet. */
declare const navigation: {
  addEventListener(
    type: 'navigate',
    listener: (event: Event & { readonly destination: { readonly url: string } }) => void
  ): void
}

// The navigation lock in main never sees a page going to `about:blank`: no `will-navigate` fires
// for it (#20). Cancelled here, in the isolated world the page's own scripts can't reach.
navigation.addEventListener('navigate', (event) => {
  if (event.cancelable && new URL(event.destination.url).protocol === 'about:')
    event.preventDefault()
})
