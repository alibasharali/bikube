/**
 * The sidebar tree's terminals: every running card and shell, in every workspace. Plain TS with
 * no DOM imports: the renderer runs it.
 */
import { statusLabel, type Activity } from './activity'
import { orchestratorCard, orchestratorId } from './orchestrator'
import type { StartupCommand } from './startup-command'
import { shellCards } from './workspace-shells'
import { cardsInColumn, type Workspace } from './workspace-store'

export interface OpenTerminal {
  kind: 'card' | 'shell' | 'orchestrator'
  workspaceId: string
  cardId: string
  /** The card's title or shell's name. */
  title: string
  /** What it runs, for its logo and colour: a card's startup command's kind, `shell` for shells. */
  tool: StartupCommand['kind']
  activity?: Activity
  /** Reopened at launch and not started yet (#84 D3): listed, but nothing runs. */
  pending?: true
}

/** A pending terminal's status word and tooltip (#84 D3). */
export const NOT_STARTED = 'Not started'

/** A row's status as the sidebar names it: `Not started` while pending, else its activity's. */
export function terminalStatusLabel(row: Pick<OpenTerminal, 'activity' | 'pending'>): string {
  return row.pending ? NOT_STARTED : statusLabel(row.activity)
}

/**
 * The running cards and shells, by workspace in sidebar order: each workspace's Orchestrator first
 * (#81 D5, its tool `orchestratorStartup`: the agent it runs, or a function of its id giving it),
 * its cards in column
 * order, then its shells in strip order. A trigger is left out until it has been opened
 * (`opened`). A terminal reopened at launch and not started yet (`isPending`, #84 D3) is listed
 * in its place as `pending`, with no activity.
 */
export function openTerminals(
  workspaces: readonly Workspace[],
  isRunning: (cardId: string) => boolean,
  activity: (cardId: string) => Activity | undefined,
  opened: (shellId: string) => boolean = () => true,
  orchestratorStartup?: StartupCommand | ((orchestratorId: string) => StartupCommand),
  isPending: (cardId: string) => boolean = () => false
): OpenTerminal[] {
  const listed = (cardId: string): boolean => isRunning(cardId) || isPending(cardId)
  const agentOf = (workspace: Workspace): StartupCommand | undefined =>
    typeof orchestratorStartup === 'function'
      ? orchestratorStartup(orchestratorId(workspace.id))
      : orchestratorStartup
  const row = (
    kind: OpenTerminal['kind'],
    workspace: Workspace,
    cardId: string,
    title: string,
    tool: OpenTerminal['tool']
  ): OpenTerminal => {
    if (!isRunning(cardId)) {
      return { kind, workspaceId: workspace.id, cardId, title, tool, pending: true }
    }
    const set = activity(cardId)
    return { kind, workspaceId: workspace.id, cardId, title, tool, ...(set && { activity: set }) }
  }
  return workspaces.flatMap((w) => [
    ...[orchestratorCard(w, agentOf(w))]
      .filter((o) => o !== undefined && listed(o.id))
      .map((o) => row('orchestrator', w, o!.id, o!.title, o!.startup.kind)),
    ...w.columns.flatMap((column) =>
      cardsInColumn(w, column.id)
        .filter((c) => listed(c.id))
        .map((c) => row('card', w, c.id, c.title, c.startup.kind))
    ),
    ...shellCards(w)
      .filter((s) => listed(s.id))
      .filter((s) => {
        // A trigger, a scheduled event's run and a button's background command stay out until opened.
        const shell = w.shells.find((named) => named.id === s.id)
        const hidden =
          shell?.type === 'trigger' || shell?.event !== undefined || shell?.background === true
        return !hidden || opened(s.id)
      })
      .map((s) => row('shell', w, s.id, s.title, 'shell'))
  ])
}
