import { app, ipcMain } from 'electron'
import { spawn } from 'node:child_process'
import { readAgentsOverview } from '../core/agents-overview'
import type { AgentsOverview } from '../core/agents-overview-types'
import { localDateOf } from '../core/claude-stats'
import { editorShell } from '../core/editor'
import { readInstalledAgents, type AgentChoice } from '../core/installed-agents'
import { IPC } from '../shared/api'
import { userHome } from './home'

/**
 * Which agent CLIs are installed (`agents:installed`), read through the login shell the Shell
 * setting `shellSetting()` names (else `$SHELL`), as the editor and `gh` run. Requests come from
 * the main frame only; one check runs at a time, a request during it sharing its answer.
 */
export function registerAgents(shellSetting: () => string): void {
  let running: Promise<AgentChoice[] | null> | null = null
  ipcMain.handle(IPC.agentsInstalled, (event): Promise<AgentChoice[] | null> => {
    if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
      throw new Error(`${IPC.agentsInstalled} rejected: untrusted sender`)
    }
    running ??= readInstalledAgents({
      spawn,
      shell: editorShell(shellSetting(), process.env),
      env: process.env
    }).finally(() => {
      running = null
    })
    return running
  })
  // The Agents panel: read from what the agents keep on this machine, one read at a time, the
  // last answer kept half a minute (the token totals scan a week of transcripts).
  let overview: { at: number; value: AgentsOverview } | null = null
  let reading: Promise<AgentsOverview> | null = null
  ipcMain.handle(IPC.agentsOverview, (event, fresh: unknown): Promise<AgentsOverview> => {
    if (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) {
      throw new Error(`${IPC.agentsOverview} rejected: untrusted sender`)
    }
    const now = Date.now()
    if (fresh !== true && overview && now - overview.at < OVERVIEW_KEPT_MS) {
      return Promise.resolve(overview.value)
    }
    reading ??= readAgentsOverview({
      home: userHome(),
      userData: app.getPath('userData'),
      now,
      localDate: localDateOf
    })
      .then((value) => {
        overview = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        reading = null
      })
    return reading
  })
}

const OVERVIEW_KEPT_MS = 30_000
