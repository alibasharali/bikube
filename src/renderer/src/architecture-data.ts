import { useEffect, useSyncExternalStore } from 'react'
import type {
  ArchitectureSnapshot,
  ArchitectureStatus,
  ChangelogNarrative
} from '../../core/architecture'
import { workspaceStore } from './store'
import { onAnyWindowFocus } from './window-focus'
import { createSystemWorkflow, runWorkflowNow, systemWorkflow } from './workflows'

/**
 * Each workspace's architecture diagram as the page knows it: read from main when first asked for
 * and whenever main says it changed (a run published, a changelog was saved, it was removed), its
 * status (how far the code moved since) read on open, on focus and after a change. Runtime only.
 */

/** `undefined` until read; `null` when the workspace has none. */
const snapshots = new Map<string, ArchitectureSnapshot | null>()
const statuses = new Map<string, ArchitectureStatus>()
const narratives = new Map<string, ChangelogNarrative | null>()
const reading = new Set<string>()
const readingNarratives = new Set<string>()
const listeners = new Set<() => void>()
let started = false

const emit = (): void => {
  for (const listener of [...listeners]) listener()
}
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function readSnapshot(workspaceId: string): void {
  if (reading.has(workspaceId)) return
  reading.add(workspaceId)
  void window.bikube.architecture
    .read(workspaceId)
    .catch(() => null)
    .then((snapshot) => {
      reading.delete(workspaceId)
      snapshots.set(workspaceId, snapshot)
      emit()
    })
}

function readStatus(workspaceId: string): void {
  const workspace = workspaceStore.getState().workspaces.find((w) => w.id === workspaceId)
  if (!workspace || workspace.host !== undefined) return
  void window.bikube.architecture
    .status(workspaceId, workspace.directory, systemWorkflow(workspaceId, 'architecture')?.branch)
    .then((status) => {
      statuses.set(workspaceId, status)
      emit()
    })
    .catch(() => {})
}

function start(): void {
  if (started) return
  started = true
  window.bikube.architecture.onChanged((workspaceId) => {
    for (const key of [...narratives.keys()]) {
      if (key.startsWith(`${workspaceId}\n`)) narratives.delete(key)
    }
    readSnapshot(workspaceId)
    readStatus(workspaceId)
    emit()
  })
  onAnyWindowFocus(() => {
    for (const workspaceId of statuses.keys()) readStatus(workspaceId)
  })
  // A deleted workspace's diagram goes with it.
  let known = new Set(workspaceStore.getState().workspaces.map((w) => w.id))
  workspaceStore.subscribe(() => {
    const now = new Set(workspaceStore.getState().workspaces.map((w) => w.id))
    for (const id of known) {
      if (now.has(id)) continue
      snapshots.delete(id)
      statuses.delete(id)
      window.bikube.architecture.remove(id)
    }
    known = now
  })
}

/** The workspace's diagram: `undefined` while it is read, `null` for none. */
export function useArchitecture(workspaceId: string): ArchitectureSnapshot | null | undefined {
  useEffect(() => {
    start()
    if (!snapshots.has(workspaceId)) readSnapshot(workspaceId)
  }, [workspaceId])
  return useSyncExternalStore(subscribe, () => snapshots.get(workspaceId))
}

/** How far the code moved since the diagram; undefined until read. */
export function useArchitectureStatus(workspaceId: string): ArchitectureStatus | undefined {
  useEffect(() => {
    start()
    readStatus(workspaceId)
  }, [workspaceId])
  return useSyncExternalStore(subscribe, () => statuses.get(workspaceId))
}

/** The written changelog saved under `key`; undefined until read, null for none. */
export function useNarrative(
  workspaceId: string,
  key: string | null
): ChangelogNarrative | null | undefined {
  const id = key === null ? null : `${workspaceId}\n${key}`
  // After every render: main's change notice drops the entry, and the next render reads it again.
  useEffect(() => {
    start()
    if (id === null || key === null || narratives.has(id) || readingNarratives.has(id)) return
    readingNarratives.add(id)
    void window.bikube.architecture
      .readChangelog(workspaceId, key)
      .catch(() => null)
      .then((narrative) => {
        readingNarratives.delete(id)
        narratives.set(id, narrative)
        emit()
      })
  })
  return useSyncExternalStore(subscribe, () => (id === null ? null : narratives.get(id)))
}

/**
 * The user's yes to an architecture diagram: the workspace's system workflow is made (the only
 * way it ever is) and run now, with `payload` for a changelog. False when it couldn't start.
 */
export function runArchitectureWorkflow(workspaceId: string, payload = ''): boolean {
  const workflow = createSystemWorkflow(workspaceId, 'architecture')
  return workflow !== undefined && runWorkflowNow(workspaceId, workflow.id, payload)
}

/** Whether the workspace has its architecture workflow (the user asked for a diagram). */
export const hasArchitectureWorkflow = (workspaceId: string): boolean =>
  systemWorkflow(workspaceId, 'architecture') !== undefined

/** Opens Archify's own page of the diagram in the browser. */
export const openInArchify = (workspaceId: string): Promise<boolean> =>
  window.bikube.architecture.openHtml(workspaceId).catch(() => false)
