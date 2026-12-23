import { answerBoardRequest, checkCreateWorktree } from '../../core/board-answer'
import type { BoardCommand } from '../../core/board-args'
import type { BoardReply } from '../../core/board-protocol'
import { findShellCard } from '../../core/workspace-shells'
import { boardPaletteItems, runBoardPalette } from './board-palette'
import { boardActivitySet, sendToCard, waitOnCard } from './board-send-wait'
import { terminalSession } from './terminal-sessions'
import { noteActivitySet } from './stale-working'
import { closeForBoard, openForBoard, startForBoard } from './board-starts'
import { continueAfterSetup } from './card-actions'
import { cardTerminals } from './card-terminals'
import { clearShellAgent, setShellSession, setShellUsage } from './shell-agents'
import type { MessageBoardAnswers } from '../../core/message-board-answer'
import { branchOf } from './branches'
import {
  systemRunOf,
  workflowRunOf,
  finishRunFromBoard,
  createWorkflow,
  deleteWorkflow,
  isWorkflowRunning,
  setWorkflowEnabled,
  runWorkflowNow,
  workspaceWorkflows
} from './workflows'
import { postNotification } from './notifications'
import { settingsStore } from './settings'
import { workspaceStore } from './store'
import { backupTranscript } from './transcript-backups'
import { setCardUsage } from './usage'

/**
 * What `board post`, `board messages` and `board files` read and do (#85 D4, D6, D14), through
 * main's store.
 */
const messageBoardAnswers: MessageBoardAnswers = {
  branch: branchOf,
  post: (workspaceId, draft) => window.bikube.messages.post(workspaceId, draft),
  postFiles: (workspaceId, draft) => window.bikube.messages.postFiles(workspaceId, draft),
  read: (workspaceId, terminalId) => window.bikube.messages.read(workspaceId, terminalId)
}

/** Whether `id` is one of the workspaces' shells (the Default one included), not a card. */
const isWorkspaceShell = (id: string): boolean =>
  workspaceStore.getState().workspaces.some((w) => findShellCard(w, id) !== undefined)

/**
 * Answers `board` requests from cards' shells (#9 D10): resolved and applied against the store,
 * so a move shows at once on the board and in the sidebar and is saved like any change; a
 * status shows on the card's status line, and an activity as its pill, until cleared or the card
 * stops (#9 D8, #31 D12). A setup's `ok` types the card's start line, its `failed` shows on the
 * card (#39 D4, D5). A usage is kept for the card's usage line, runtime only (#50 D7), and backs
 * up a local Claude Code card's transcript (#80 D9).
 * A create with `--worktree` asks main for the repository's branches first (#69 D10).
 * A workspace shell's own session and usage are kept for the Agent tab, runtime only, and
 * forgotten each time it stops (#75 D3a). From any local card or shell, the Orchestrator's
 * included (#81 D16): `board guide` prints the guide with Settings' Your orchestrator
 * instructions (#81 D13); `board start`, `open` and `terminal` start in the background and answer
 * once the start is over (#81 D17, D22); `board send` types into a card, `wait` waits on its
 * activity (one set since the last send) and `reply` asks main for its last reply (D19–D21);
 * `board palette` lists and runs the command palette's rows as the app shows them (D23).
 * `board post` and `board messages` post to and read the calling terminal's workspace's message
 * board in main's store (#85 D5, D7, D14).
 */
export function listenForBoardRequests(): () => void {
  cardTerminals().onEnded(clearShellAgent)
  return window.bikube.board.onRequest(async (cardId, request, onCancel) => {
    // Main says when the asking client left (an interrupted `board wait`, #81 D20).
    const gone = new AbortController()
    onCancel(() => gone.abort())
    return answerLocally(cardId, request, gone.signal)
  })
}

/**
 * Answers one `board` command as if terminal `cardId` had run it: a request from a card's shell,
 * or a notification button's Bikube action, run by the app itself for its workspace's
 * Orchestrator id.
 */
export async function answerLocally(
  cardId: string,
  request: BoardCommand,
  gone: AbortSignal = new AbortController().signal,
  /** A notification button's action the user clicked: a card it creates asks before starting. */
  userAction = false
): Promise<BoardReply> {
  {
    const checked = await checkCreateWorktree(
      workspaceStore.getState(),
      cardId,
      request,
      window.bikube.worktree.info
    )
    if (!checked.ok) return checked
    const command = checked.command
    return answerBoardRequest(
      workspaceStore,
      cardId,
      command,
      (id) => cardTerminals().runState(id)?.kind === 'running',
      (id, text) => cardTerminals().setAgentStatus(id, text),
      (id, activity) => {
        cardTerminals().setActivity(id, activity)
        // Any set, the same value too, is newer than the card's last `board send` (#81 D20).
        boardActivitySet(id)
        // ...and restarts the stuck-spinner check's wait (a new prompt after an interrupt).
        noteActivitySet(id, activity)
      },
      (card, result) => {
        if (result === 'failed') {
          cardTerminals().setupFailed(card.id)
          return
        }
        const workspace = workspaceStore
          .getState()
          .workspaces.find((w) => w.cards.some((c) => c.id === card.id))
        if (workspace) continueAfterSetup(workspace.id, card)
      },
      (id, usage) => {
        if (isWorkspaceShell(id)) setShellUsage(id, usage)
        else {
          setCardUsage(id, usage)
          backupTranscript(id)
        }
      },
      (id) => {
        const running = cardTerminals().runState(id)?.kind === 'running'
        const status = cardTerminals().status(id)
        return { running, activity: status?.activity, status: status?.agentStatus }
      },
      setShellSession,
      {
        // Read at each `board guide`, so an edit reaches every orchestrator (#81 D14).
        instructions: () => settingsStore.get().orchestratorInstructions,
        // `board start`, `open` and `terminal` (#81 D17, D22).
        start: startForBoard,
        open: openForBoard,
        close: closeForBoard,
        // `board send`, `wait` and `reply` (#81 D19–D21); main reads the transcript.
        send: sendToCard,
        wait: (id, seconds) => waitOnCard(id, seconds, gone),
        reply: (folder, sessionId) => window.bikube.agentTab.reply(folder, sessionId),
        // `board reply`, `turns` and `screen` for any terminal, a shell or the Orchestrator too.
        sessionOf: terminalSession,
        sessionReply: (sessionId) => window.bikube.agentTab.sessionReply(sessionId),
        turns: (sessionId, last) => window.bikube.agentTab.turns(sessionId, last),
        screen: (id, lines) => cardTerminals().screen(id)?.recentText(lines) ?? null,
        // `board palette` (#81 D23): the palette's rows for the view the app shows, run as picked.
        palette: boardPaletteItems,
        runPalette: runBoardPalette,
        // A workflow's run reads its own guide.
        workflowRun: workflowRunOf,
        ...(userAction && { userAction: true as const })
      },
      // `board post` and `board messages` through main's store (#85 D5, D7, D14).
      messageBoardAnswers,
      // `board notify` and `board workflow` (`bikube workflow`): the app's notifications and workflows.
      {
        notify: postNotification,
        workflows: workspaceWorkflows,
        running: isWorkflowRunning,
        run: runWorkflowNow,
        finish: finishRunFromBoard,
        create: createWorkflow,
        setEnabled: setWorkflowEnabled,
        remove: deleteWorkflow,
        systemRun: systemRunOf,
        // `board architecture`: main checks the run's work folder and publishes or saves.
        architecture: (workspace, _terminalId, request) =>
          (request.action === 'publish'
            ? window.bikube.architecture.publish(workspace.id, workspace.directory)
            : window.bikube.architecture.saveChangelog(workspace.id, request.key)
          ).catch(() => ({ ok: false as const, error: 'board: no answer from Bikube' }))
      }
    )
  }
}
