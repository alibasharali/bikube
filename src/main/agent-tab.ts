import { app, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { ListedOutputs, openListedOutput, revealListedOutput } from '../core/agent-output-open'
import { readFileEdits } from '../core/agent-edits'
import { readLastReply, readSessionReply } from '../core/agent-reply'
import { readTurns, type TurnsRead } from '../core/agent-turns'
import { readTurnEnded } from '../core/agent-turn'
import type { AgentSummaryRead, ReplyRead, RunningSubagent } from '../core/agent-tab'
import {
  TranscriptTailer,
  readAgentSummary,
  readRunningSubagents,
  readSessionSummary
} from '../core/agent-transcript'
import type { OpenResult } from '../core/open-result'
import { IPC } from '../shared/api'
import { userHome } from './home'

const fromMainFrame = (event: IpcMainInvokeEvent, channel: string): void => {
  if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
    throw new Error(`${channel} rejected: untrusted sender`)
  }
}

/**
 * Where the development build counts the summary requests main receives, by session id, for the
 * smoke tests (#75 AC14).
 */
const TEST_HOOK = '__bikubeAgentTabRequests'

/**
 * The Agent tab's request (#75 D3, D4, D5): main frame only; the folder and session id are checked
 * by `readAgentSummary`, which reads nothing but the session's transcript under the user's home
 * (`BIKUBE_HOME_DIR`, else the OS home), tailed by one `TranscriptTailer` for the app's run. A
 * workspace shell's request names the session alone, its transcript found by `readSessionSummary`
 * in any one project folder (D3a). File outputs not on disk are left out of each summary, and
 * `agentTab:openOutput` and `agentTab:revealOutput` act only on a file the session's last summary
 * listed that is still a regular file (#79 D9, D10).
 */
export function registerAgentTab(): void {
  const tailer = new TranscriptTailer()
  const listed = new ListedOutputs()
  const counts: Record<string, number> = {}
  if (!app.isPackaged) Object.assign(globalThis, { [TEST_HOOK]: counts })
  const count = (sessionId: unknown): void => {
    if (!app.isPackaged && typeof sessionId === 'string') {
      counts[sessionId] = (counts[sessionId] ?? 0) + 1
    }
  }
  ipcMain.handle(
    IPC.agentTabSummary,
    (event, folder: unknown, sessionId: unknown, since: unknown): Promise<AgentSummaryRead> => {
      fromMainFrame(event, IPC.agentTabSummary)
      count(sessionId)
      return readAgentSummary({ folder, sessionId, since }, { home: userHome(), tailer, listed })
    }
  )
  ipcMain.handle(
    IPC.agentTabSessionSummary,
    (event, sessionId: unknown, since: unknown): Promise<AgentSummaryRead> => {
      fromMainFrame(event, IPC.agentTabSessionSummary)
      count(sessionId)
      return readSessionSummary({ sessionId, since }, { home: userHome(), tailer, listed })
    }
  )
  // The sidebar's subagent rows: main only reads the session's transcripts.
  const found = new Map<string, string>()
  ipcMain.handle(IPC.agentTabSubagents, (event, sessionId: unknown): Promise<RunningSubagent[]> => {
    fromMainFrame(event, IPC.agentTabSubagents)
    return readRunningSubagents(sessionId, { home: userHome(), tailer, found })
  })
  // `board reply` (#81 D21): the renderer names the card's folder and session, main only reads.
  ipcMain.handle(
    IPC.agentTabReply,
    (event, folder: unknown, sessionId: unknown): Promise<ReplyRead> => {
      fromMainFrame(event, IPC.agentTabReply)
      return readLastReply({ folder, sessionId }, { home: userHome() })
    }
  )
  // `board reply` and `board turns` for any terminal by its session id: main only reads.
  ipcMain.handle(IPC.agentTabSessionReply, (event, sessionId: unknown): Promise<ReplyRead> => {
    fromMainFrame(event, IPC.agentTabSessionReply)
    return readSessionReply(sessionId, { home: userHome() })
  })
  // What a session's agents wrote into one file, for the editor's change marks: main only reads
  // that session's transcript.
  ipcMain.handle(
    IPC.agentTabFileEdits,
    (event, folder: unknown, sessionId: unknown, path: unknown): Promise<string[]> => {
      fromMainFrame(event, IPC.agentTabFileEdits)
      return readFileEdits({ folder, sessionId, path }, userHome()).catch(() => [])
    }
  )
  ipcMain.handle(
    IPC.agentTabTurns,
    (event, sessionId: unknown, last: unknown): Promise<TurnsRead> => {
      fromMainFrame(event, IPC.agentTabTurns)
      return readTurns({ sessionId, last }, { home: userHome() })
    }
  )
  // A `working` card whose turn may be over (an interrupt runs no Stop hook): main only reads.
  ipcMain.handle(IPC.agentTabTurnEnded, (event, sessionId: unknown): Promise<boolean> => {
    fromMainFrame(event, IPC.agentTabTurnEnded)
    return readTurnEnded(sessionId, { home: userHome() })
  })
  ipcMain.handle(
    IPC.agentTabOpenOutput,
    (event, sessionId: unknown, path: unknown): Promise<OpenResult> => {
      fromMainFrame(event, IPC.agentTabOpenOutput)
      return openListedOutput(sessionId, path, { listed, openPath: (p) => shell.openPath(p) })
    }
  )
  ipcMain.handle(
    IPC.agentTabRevealOutput,
    (event, sessionId: unknown, path: unknown): Promise<boolean> => {
      fromMainFrame(event, IPC.agentTabRevealOutput)
      return revealListedOutput(sessionId, path, {
        listed,
        reveal: (p) => shell.showItemInFolder(p)
      })
    }
  )
}
