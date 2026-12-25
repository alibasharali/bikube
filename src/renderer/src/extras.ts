import { postNotification } from './notifications'
import { workspaceStore } from './store'

/**
 * Sends main every workspace's extras at launch and on each change (a switch, a new, deleted or
 * synced workspace), before any terminal of a new one starts. A failure is told in a notification:
 * a guard shown as on may not be.
 */
export function startExtras(): void {
  let sent = ''
  const send = (): void => {
    const { workspaces } = workspaceStore.getState()
    const byId = Object.fromEntries(workspaces.map((w) => [w.id, w.extras ?? []]))
    const text = JSON.stringify(byId)
    if (text === sent) return
    sent = text
    const failed = (reason: string): void => {
      const workspace = workspaces.find((w) => w.extras)
      if (!workspace) return
      postNotification({
        title: "Extras couldn't be applied",
        body: `Hooks and skills switched on for a workspace may not be running: ${reason}`,
        tone: 'error',
        workspaceId: workspace.id,
        workspace: workspace.name
      })
    }
    window.bikube.extras.apply(byId).then(
      (reason) => {
        if (reason !== null) failed(reason)
      },
      (error: unknown) => failed(String(error))
    )
  }
  send()
  workspaceStore.subscribe(send)
}
