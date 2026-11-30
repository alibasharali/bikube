/**
 * `board post` and `board messages` (#85 D4, D5, D7, D8) as the renderer answers them: it knows
 * the calling terminal, its workspace, title and branch; main's store keeps the boards (D14).
 * Plain TS: what reads main and git is passed in.
 */
import type { BoardCommand } from './board-args'
import { callingTerminal, type CallingKind } from './board-commands'
import type { BoardReply } from './board-protocol'
import {
  checkPost,
  formatMessages,
  selectMessages,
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

export type MessageBoardCommand = Extract<BoardCommand, { command: 'post' | 'messages' }>

export const isMessageBoardCommand = (command: BoardCommand): command is MessageBoardCommand =>
  command.command === 'post' || command.command === 'messages'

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

/**
 * A local terminal's `post` or `messages` in its own workspace `workspace` (no `--workspace`,
 * D5). `post` checks the post again, adds it with its author and branch and prints its id;
 * `messages` prints D7's selection for the caller (with `new`, only what is newer than its read
 * mark, D8) and marks it as having read the board.
 */
export async function answerMessageBoard(
  workspace: Workspace,
  terminalId: string,
  command: MessageBoardCommand,
  answers: MessageBoardAnswers
): Promise<BoardReply> {
  if (command.command === 'post') {
    const checked = checkPost(command)
    if (!checked.ok) return checked
    if (!answers.post) return NOT_AVAILABLE
    const source = authorBranchSource(workspace, terminalId)
    const branch =
      'branch' in source
        ? source.branch
        : await answers.branch?.(source.folder).catch(() => undefined)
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
