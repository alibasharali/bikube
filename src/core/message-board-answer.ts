/**
 * `board post` and `board messages` (#85 D4, D5, D7, D8) as the renderer answers them: it knows
 * the calling terminal, its workspace, title and branch; main's store keeps the boards (D14).
 * Plain TS: what reads main and git is passed in.
 */
import type { BoardCommand } from './board-args'
import { callingTerminal, type CallingKind } from './board-commands'
import { MESSAGE_BOARD_INSTRUCTION } from './claude-hooks'
import type { BoardReply } from './board-protocol'
import { boardFilePaths } from './changed-files'
import {
  checkPost,
  cleanFilePaths,
  formatMessages,
  selectMessages,
  type FilesDraft,
  type MessageAuthor,
  type MessageBoard,
  type MessageDraft,
  type PostResult
} from './message-board'
import { shellWorktreeCard } from './workspace-shells'
import type { Workspace } from './workspace-store'

/** What answering `post` and `messages` reads and does outside the store (D14). */
export interface MessageBoardAnswers {
  /** The branch checked out in `folder` (D4), read once if never read; undefined for none. */
  branch?: (folder: string) => Promise<string | undefined>
  /** Rolls the terminal's one `files` message over through main's store (D6). */
  postFiles?: (workspaceId: string, draft: FilesDraft) => Promise<PostResult>
  /** Adds the post to the workspace's board through main's store. */
  post?: (workspaceId: string, draft: MessageDraft) => Promise<PostResult>
  /**
   * The workspace's board as main's store has it, marking the terminal as having read it all;
   * `since` is its read mark before (D8).
   */
  read?: (
    workspaceId: string,
    terminalId: string
  ) => Promise<{ board: MessageBoard; since?: number }>
  /** How a time prints (`formatStamp` by default: local `YYYY-MM-DD HH:MM`). */
  stamp?: (ms: number) => string
}

export type MessageBoardCommand = Extract<BoardCommand, { command: 'post' | 'messages' | 'files' }>

export const isMessageBoardCommand = (command: BoardCommand): command is MessageBoardCommand =>
  command.command === 'post' || command.command === 'messages' || command.command === 'files'

/** `board files` names anything but the calling terminal (D6). */
export const FILES_ONLY_CALLER = 'board: files reports only . (the calling terminal)'

/** `board post` and `board messages` in a workspace whose board is off (#85 D21). */
export const MESSAGE_BOARD_OFF = 'board: the message board is off for this workspace'

/** Whether the workspace's message board is on (#85 D19): only while `messageBoard` is true. */
export const messageBoardOn = (workspace: Pick<Workspace, 'messageBoard'>): boolean =>
  workspace.messageBoard === true

const NOT_AVAILABLE: BoardReply = { ok: false, error: 'board: the message board is not available' }

/**
 * Where the author's branch comes from (D4): a worktree card's own branch, a named shell's
 * `runIn` worktree card's, else the branch checked out in the workspace folder.
 */
export function authorBranchSource(
  workspace: Workspace,
  terminalId: string
): { branch: string } | { folder: string } {
  const card = workspace.cards.find((c) => c.id === terminalId)
  if (card?.worktree) return { branch: card.worktree.branch }
  const shell = workspace.shells.find((s) => s.id === terminalId)
  const worktree = shell ? shellWorktreeCard(workspace, shell)?.worktree : undefined
  if (worktree) return { branch: worktree.branch }
  return { folder: workspace.directory }
}

/** The author a terminal posts as (D2): its title now, `Orchestrator` for the Orchestrator. */
function authorOf(workspace: Workspace, terminalId: string): MessageAuthor {
  const { card, kind } = callingTerminal(workspace, terminalId)
  const title = kind === 'orchestrator' ? 'Orchestrator' : card.title
  return { kind: kind satisfies CallingKind, id: terminalId, title }
}

/** The author's branch (D4): its own worktree's, else the one checked out where it runs. */
async function authorBranch(
  workspace: Workspace,
  terminalId: string,
  answers: MessageBoardAnswers
): Promise<string | undefined> {
  const source = authorBranchSource(workspace, terminalId)
  return 'branch' in source
    ? source.branch
    : await answers.branch?.(source.folder).catch(() => undefined)
}

/**
 * `board files` (D6): the session's changed files made relative to the calling terminal's folder
 * (its worktree's for a worktree card or a `runIn` shell), cleaned, and handed to main's store as
 * its one `files` message. Prints nothing.
 */
async function answerFiles(
  workspace: Workspace,
  terminalId: string,
  command: Extract<BoardCommand, { command: 'files' }>,
  answers: MessageBoardAnswers
): Promise<BoardReply> {
  if (command.card !== '.' && command.card !== terminalId) {
    return { ok: false, error: FILES_ONLY_CALLER }
  }
  const { card } = callingTerminal(workspace, terminalId)
  const files = cleanFilePaths(boardFilePaths(command.files, card.directory))
  if (!files || files.length === 0) return { ok: true }
  if (!answers.postFiles) return NOT_AVAILABLE
  const branch = await authorBranch(workspace, terminalId, answers)
  const posted = await answers.postFiles(workspace.id, {
    files,
    more: command.more,
    author: authorOf(workspace, terminalId),
    ...(branch !== undefined && { branch })
  })
  return posted.ok ? { ok: true } : posted
}

/**
 * A local terminal's `post`, `messages` or `files` in its own workspace `workspace` (no
 * `--workspace`, D5). `post` checks the post again, adds it with its author and branch and prints its id;
 * `messages` prints D7's selection for the caller (with `new`, only what is newer than its read
 * mark, D8) and marks it as having read the board. While the workspace's board is off (D21),
 * `post` and `messages` are refused, and `messages --new` and `files` (the hooks') do nothing;
 * the hidden `messages --guide` prints the board's instruction while it is on, nothing while off.
 */
export async function answerMessageBoard(
  workspace: Workspace,
  terminalId: string,
  command: MessageBoardCommand,
  answers: MessageBoardAnswers
): Promise<BoardReply> {
  const on = messageBoardOn(workspace)
  if (command.command === 'messages' && command.guide) {
    return { ok: true, output: on ? `${MESSAGE_BOARD_INSTRUCTION}\n` : '' }
  }
  if (!on) {
    if (command.command === 'files') return { ok: true }
    if (command.command === 'messages' && command.new) return { ok: true, output: '' }
    return { ok: false, error: MESSAGE_BOARD_OFF }
  }
  if (command.command === 'files') return answerFiles(workspace, terminalId, command, answers)
  if (command.command === 'post') {
    const checked = checkPost(command)
    if (!checked.ok) return checked
    if (!answers.post) return NOT_AVAILABLE
    const branch = await authorBranch(workspace, terminalId, answers)
    const posted = await answers.post(workspace.id, {
      kind: checked.kind,
      text: checked.text,
      files: checked.files,
      author: authorOf(workspace, terminalId),
      ...(branch !== undefined && { branch })
    })
    return posted.ok ? { ok: true, output: `${posted.message.id}\n` } : posted
  }
  if (!answers.read) return NOT_AVAILABLE
  const { board, since } = await answers.read(workspace.id, terminalId)
  const newOnly = command.new === true
  const selection = selectMessages(board, terminalId, {
    all: command.all,
    allTime: command.allTime,
    ...(newOnly && since !== undefined && { since })
  })
  const output = formatMessages(selection, {
    format: command.format,
    newOnly,
    ...(answers.stamp && { stamp: answers.stamp })
  })
  return { ok: true, output }
}
