import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  CircleHelp,
  Cloud,
  Database,
  ExternalLink,
  FileText,
  Globe,
  Layers,
  LoaderCircle,
  Maximize,
  Minus,
  Monitor,
  Network,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Sparkles,
  SquareTerminal,
  Waypoints,
  X,
  type LucideIcon
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { changesView, viewOfValue, viewOptions } from '../../core/agent-changes'
import type { AgentSummary } from '../../core/agent-summary'
import { agentTabSubject } from '../../core/agent-tab'
import {
  MAIN_DIAGRAM,
  buildChangelog,
  changelogKey,
  changesOnDiagram,
  isStale,
  type ArchitectureMap,
  type ArchitectureSnapshot,
  type Changelog,
  type ChangelogFile,
  type ChangelogNarrative,
  type ChangelogScope,
  type ComponentChange,
  type ComponentType,
  type Diagram,
  type DiagramComponent
} from '../../core/architecture'
import {
  changelogPayload,
  contentBox,
  FAR_ZOOM,
  fitTransform,
  routeMiddle,
  routePath,
  zoomAbout,
  type ViewTransform
} from '../../core/architecture-draw'
import { keymapAction } from '../../core/keymap'
import { SYSTEM_WORKFLOWS } from '../../core/system-workflows'
import { formatAgo } from '../../core/workflows'
import type { Workspace } from '../../core/workspace-store'
import { useAgentSummary } from './agent-summary-read'
import {
  openInArchify,
  runArchitectureWorkflow,
  useArchitecture,
  useArchitectureStatus,
  useNarrative
} from './architecture-data'
import { useCardRunState, useCardStatus } from './card-terminals'
import { registerCardViewActions } from './card-view-actions'
import { editorFiles } from './editor-files'
import { ICON, SMALL_ICON } from './icons'
import { findTerminal } from './orchestrator'
import { currentKeymap } from './settings'
import { useShellAgent } from './shell-agents'
import { useRedrawClock } from './status-times'
import Tooltip from './Tooltip'
import { dialogOpenIn, useViewWindow } from './view-window'
import { stopWorkflowRun, useActiveRuns, useWorkflows } from './workflows'

const TYPE_ICONS: Record<ComponentType, LucideIcon> = {
  frontend: Monitor,
  backend: Server,
  database: Database,
  cloud: Cloud,
  security: Shield,
  messagebus: Waypoints,
  external: Globe
}

const TYPE_LABELS: Record<ComponentType, string> = {
  frontend: 'Frontend',
  backend: 'Service',
  database: 'Data store',
  cloud: 'Cloud',
  security: 'Security',
  messagebus: 'Messaging',
  external: 'External'
}

const CHANGE_LABELS: Record<ComponentChange, string> = {
  added: 'New',
  modified: 'Changed',
  removed: 'Removed'
}

export interface ArchitectureChanges {
  cardId: string
  view: string
}

/**
 * A workspace's architecture diagram in the main area (the side panel beside it): Archify's
 * diagram of the project drawn in Bikube's own style from the layout Archify computed, with its
 * layers, a panel of details per component, and a changelog mode that puts what a card's agent
 * changed on it. Without a diagram it asks before anything is made: yes creates the workspace's
 * architecture workflow (a system workflow) and runs it.
 */
function ArchitectureView({
  workspace,
  changes,
  onChanges,
  onBack,
  onClose,
  onOpenTerminal
}: {
  workspace: Workspace
  /** The changelog shown on the diagram; null for the plain diagram. */
  changes: ArchitectureChanges | null
  onChanges: (changes: ArchitectureChanges | null) => void
  onBack: () => void
  onClose: () => void
  /** Opens a terminal of the workspace (the run's) as a sidebar click does. */
  onOpenTerminal: (cardId: string) => void
}): React.JSX.Element {
  const view = useViewWindow()
  const actions = useRef({ onBack, onClose })
  useEffect(() => {
    actions.current = { onBack, onClose }
  })
  useEffect(() => {
    const run = (action: string): void => {
      if (action === 'back') actions.current.onBack()
      else if (action === 'closePane' || action === 'closeCard') actions.current.onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = keymapAction(event, currentKeymap())
      if (action !== 'back' && action !== 'closePane' && action !== 'closeCard') return
      if (dialogOpenIn(view)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) run(action)
    }
    view.addEventListener('keydown', onKeyDown, true)
    const unregister = registerCardViewActions(run)
    return () => {
      view.removeEventListener('keydown', onKeyDown, true)
      unregister()
    }
  }, [view])

  const id = workspace.id
  const local = workspace.host === undefined
  const snapshot = useArchitecture(id)
  const status = useArchitectureStatus(id)
  const workflow = useWorkflows(id).find((w) => w.system === 'architecture')
  const run = useActiveRuns().get(workflow?.id ?? '')
  const lastRun = workflow?.runs[0]
  const now = useRedrawClock()

  const title = `${workspace.name} › Architecture${changes ? ' › Changelog' : ''}`
  let subtitle = 'A map of this project: its parts, how they talk and where they run'
  if (snapshot) {
    const components = snapshot.diagrams.reduce((n, d) => n + d.components.length, 0)
    const layers = snapshot.diagrams.length - 1
    subtitle = [
      `Updated ${formatAgo(snapshot.meta.updatedAt, now)}`,
      `${components} components`,
      ...(layers > 0 ? [`${layers} ${layers === 1 ? 'layer' : 'layers'}`] : []),
      ...(snapshot.meta.branch ? [snapshot.meta.branch] : [])
    ].join(' · ')
  }
  const stale = snapshot && status ? isStale(status, now) : false

  return (
    <section className="arch" data-testid="architecture" aria-label="Architecture diagram">
      <header className="agent-setup-header arch-header">
        <span className="agent-setup-header-icon" aria-hidden="true">
          <Network size={20} />
        </span>
        <div className="agent-setup-header-text">
          <h2 className="agent-setup-title arch-title" data-testid="architecture-title">
            {title}
          </h2>
          <p className="agent-setup-subtitle" data-testid="architecture-subtitle">
            {subtitle}
          </p>
        </div>
        {snapshot && !run && status && (
          <span
            className={stale ? 'arch-fresh arch-fresh-stale' : 'arch-fresh'}
            data-testid="architecture-fresh"
            title={
              status.behind !== null
                ? `${status.behind} ${status.behind === 1 ? 'commit' : 'commits'} and ${status.changedFiles} changed ${status.changedFiles === 1 ? 'file' : 'files'} since the diagram was drawn`
                : undefined
            }
          >
            {stale
              ? status.changedFiles
                ? `${status.changedFiles} ${status.changedFiles === 1 ? 'file' : 'files'} changed since`
                : 'May be out of date'
              : 'Up to date'}
          </span>
        )}
        {run && (
          <RunPill
            shellId={run.shellId}
            label={run.payload ? 'Writing changelog…' : snapshot ? 'Updating…' : 'Drawing…'}
            onOpenTerminal={onOpenTerminal}
          />
        )}
        {snapshot && local && (
          <Tooltip
            label="Update diagram"
            description="Runs the Architecture diagram workflow now: Claude Code reads the project and redraws what changed"
            align="end"
          >
            <button
              type="button"
              className="btn btn-small arch-header-btn"
              data-testid="architecture-update"
              disabled={run !== undefined}
              onClick={() => runArchitectureWorkflow(id)}
            >
              <RefreshCw {...SMALL_ICON} />
              <span>Update</span>
            </button>
          </Tooltip>
        )}
        {snapshot?.hasHtml && (
          <Tooltip
            label="Open in Archify"
            description="Archify's own interactive page of this diagram, in your browser: exports, share cards and stories"
            align="end"
          >
            <button
              type="button"
              className="icon-btn"
              data-testid="architecture-archify"
              aria-label="Open in Archify"
              onClick={() => void openInArchify(id)}
            >
              <ExternalLink {...ICON} />
            </button>
          </Tooltip>
        )}
        <Tooltip label="Close" description="Back to the board" align="end">
          <button
            type="button"
            className="icon-btn"
            data-testid="architecture-close"
            aria-label="Close architecture diagram"
            onClick={onClose}
          >
            <X {...ICON} />
          </button>
        </Tooltip>
      </header>
      {!local ? (
        <Empty
          title="Not available over SSH"
          text="The architecture diagram is drawn from a local folder. Open the project in a local workspace to map it."
        />
      ) : snapshot === undefined ? (
        <div className="arch-empty" />
      ) : snapshot === null ? (
        run ? (
          <RunProgress
            shellId={run.shellId}
            startedAt={run.startedAt}
            workflowId={run.workflowId}
            onOpenTerminal={onOpenTerminal}
          />
        ) : (
          <FirstRun
            workspace={workspace}
            failed={
              // A run that reported done without publishing made no diagram either.
              lastRun
                ? lastRun.outcome !== 'done' && lastRun.summary
                  ? lastRun.summary
                  : 'it ended without publishing a diagram.'
                : null
            }
            hasWorkflow={workflow !== undefined}
          />
        )
      ) : (
        <DiagramArea
          key={id}
          workspace={workspace}
          snapshot={snapshot}
          changes={changes}
          onChanges={onChanges}
          running={run !== undefined}
        />
      )}
    </section>
  )
}

/** The run in the header: going, or stopped on a question, when it opens the run's terminal. */
function RunPill({
  shellId,
  label,
  onOpenTerminal
}: {
  shellId: string
  label: string
  onOpenTerminal: (cardId: string) => void
}): React.JSX.Element {
  const asking = useCardStatus(shellId).activity === 'question'
  if (!asking) {
    return (
      <span className="arch-fresh arch-fresh-running" data-testid="architecture-running">
        <LoaderCircle {...SMALL_ICON} className="spin" />
        {label}
      </span>
    )
  }
  return (
    <button
      type="button"
      className="arch-fresh arch-fresh-stale arch-fresh-asking"
      data-testid="architecture-asking"
      title="Claude Code asks a permission or a question: answer it in its terminal"
      onClick={() => onOpenTerminal(shellId)}
    >
      <CircleHelp {...SMALL_ICON} />
      Needs your answer
    </button>
  )
}

function Empty({ title, text }: { title: string; text: string }): React.JSX.Element {
  return (
    <div className="arch-empty" data-testid="architecture-empty">
      <div className="arch-empty-card">
        <h3 className="arch-empty-title">{title}</h3>
        <p className="arch-empty-text">{text}</p>
      </div>
    </div>
  )
}

/** The question before anything is made: yes creates the system workflow and runs it. */
function FirstRun({
  workspace,
  failed,
  hasWorkflow
}: {
  workspace: Workspace
  failed: string | null
  hasWorkflow: boolean
}): React.JSX.Element {
  const def = SYSTEM_WORKFLOWS.architecture
  return (
    <div className="arch-empty" data-testid="architecture-first-run">
      <div className="arch-empty-card">
        <span className="arch-empty-art" aria-hidden="true">
          <Network size={28} />
        </span>
        <h3 className="arch-empty-title">Map {workspace.name}’s architecture?</h3>
        <p className="arch-empty-text">
          Claude Code reads the project and draws its parts, how they talk and where they run, with
          Archify. It changes nothing in the project, and it usually takes a few minutes.
        </p>
        <ul className="arch-empty-points">
          <li>
            <Layers {...SMALL_ICON} />
            Layers from the whole system down to the modules inside each part
          </li>
          <li>
            <Sparkles {...SMALL_ICON} />A changelog view that shows what an agent changed, on the
            diagram
          </li>
          <li>
            <RefreshCw {...SMALL_ICON} />
            {hasWorkflow
              ? 'Kept current by the Architecture diagram workflow in the Workflows tab'
              : `Adds the system workflow “${def.name}” to this workspace, which keeps it current (daily, only when the code changed). You can turn it off or remove it in the Workflows tab.`}
          </li>
        </ul>
        {failed && (
          <p className="arch-empty-error" role="alert" data-testid="architecture-failed">
            The last run didn’t finish: {failed}
          </p>
        )}
        <button
          type="button"
          className="btn btn-primary"
          data-testid="architecture-create"
          onClick={() => runArchitectureWorkflow(workspace.id)}
        >
          {failed ? 'Try again' : 'Map the architecture'}
        </button>
      </div>
    </div>
  )
}

/** The first run going: what its agent says it is doing, how long, its terminal and Stop. */
function RunProgress({
  shellId,
  startedAt,
  workflowId,
  onOpenTerminal
}: {
  shellId: string
  startedAt: number
  workflowId: string
  onOpenTerminal: (cardId: string) => void
}): React.JSX.Element {
  const status = useCardStatus(shellId)
  const [now, setNow] = useState(startedAt)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000))
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  // Its agent stopped to ask (a permission, a question): nothing moves until it is answered.
  const asking = status.activity === 'question'
  return (
    <div className="arch-empty" data-testid="architecture-progress" data-asking={asking}>
      <div className={asking ? 'arch-empty-card arch-empty-card-asking' : 'arch-empty-card'}>
        <span
          className={`arch-empty-art ${asking ? 'arch-empty-art-asking' : 'arch-empty-art-running'}`}
          aria-hidden="true"
        >
          {asking ? <CircleHelp size={28} /> : <LoaderCircle size={28} className="spin" />}
        </span>
        <h3 className="arch-empty-title">
          {asking ? 'Waiting for your answer' : 'Drawing the architecture…'}
        </h3>
        <p className="arch-empty-text" data-testid="architecture-progress-status" role="status">
          {asking
            ? 'Claude Code asks a permission or a question and does nothing until you answer it in its terminal.'
            : status.agentStatus || 'Claude Code is reading the project.'}
        </p>
        <p className="arch-empty-elapsed">{elapsed}</p>
        <div className="arch-empty-actions">
          <button
            type="button"
            className={asking ? 'btn btn-small btn-primary' : 'btn btn-small'}
            data-testid="architecture-open-terminal"
            disabled={!shellId}
            onClick={() => onOpenTerminal(shellId)}
          >
            <SquareTerminal {...SMALL_ICON} />
            <span>{asking ? 'Answer in its terminal' : 'Open its terminal'}</span>
          </button>
          <button
            type="button"
            className="btn btn-small"
            data-testid="architecture-stop"
            onClick={() => stopWorkflowRun(workflowId)}
          >
            Stop
          </button>
        </div>
      </div>
    </div>
  )
}

/** The changed files of a card's agent for one view, as the changelog takes them. */
function changedFiles(summary: AgentSummary, folder: string, view: string): ChangelogFile[] {
  return changesView(summary, folder, viewOfValue(view)).groups.flatMap((group) =>
    group.files.map((file) => ({
      path: file.path,
      ...(file.from !== undefined && { from: file.from }),
      badge: file.badge,
      added: file.sized ? file.added : 0,
      removed: file.sized ? file.removed : 0
    }))
  )
}

interface ChangelogData {
  changelog: Changelog
  key: string | null
  /** The scope in words, for the header and the workflow's payload. */
  scope: string
  options: { value: string; label: string }[]
  folder: string
  cardTitle: string
  /** Why there is nothing to show; null when there is a changelog. */
  empty: string | null
}

/** What the agent of `changes.cardId` changed, on the map; with the reason when there is none. */
function useChangelog(
  workspace: Workspace,
  map: ArchitectureMap,
  changes: ArchitectureChanges | null
): ChangelogData | null {
  const card = changes ? findTerminal(workspace, changes.cardId) : undefined
  const cardId = card?.id ?? ''
  const shellReport = useShellAgent(card?.id)
  const running = useCardRunState(cardId).kind === 'running'
  const subject = agentTabSubject(changes ? workspace : undefined, card, {
    running,
    sessionId: shellReport?.sessionId
  })
  const folder = subject.kind === 'conversation' ? subject.folder : null
  const sessionId = subject.kind === 'conversation' ? subject.sessionId : null
  const shell = subject.kind === 'conversation' && subject.shell === true
  const read = useAgentSummary(folder, sessionId, shell)
  const summary = read && read.state !== 'none' ? read.summary : undefined
  return useMemo(() => {
    if (!changes) return null
    const base = {
      changelog: buildChangelog(map, []),
      key: null,
      scope: '',
      options: [],
      folder: folder ?? workspace.directory,
      cardTitle: card?.title ?? 'Card'
    }
    if (!card) return { ...base, empty: 'This card is no longer on the board.' }
    if (subject.kind === 'message') return { ...base, empty: subject.text }
    if (read === undefined) return { ...base, empty: 'Reading the conversation…' }
    if (!summary) return { ...base, empty: 'No conversation yet.' }
    const view = viewOfValue(changes.view)
    const prompts = summary.prompts ?? []
    const prompt =
      view.kind === 'session'
        ? undefined
        : view.kind === 'last'
          ? prompts[prompts.length - 1]
          : prompts.find((p) => p.number === view.number)
    const scope: ChangelogScope =
      view.kind === 'session' || !prompt
        ? { kind: 'session' }
        : { kind: 'prompt', number: prompt.number }
    const files = changedFiles(summary, folder ?? workspace.directory, changes.view)
    const changelog = buildChangelog(map, files)
    const words =
      view.kind === 'session'
        ? `the whole session of "${card.title}"`
        : `prompt #${prompt?.number ?? '?'} of "${card.title}"${prompt ? `: ${prompt.text.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`
    return {
      ...base,
      changelog,
      key: sessionId ? changelogKey(sessionId, scope) : null,
      scope: words,
      options: viewOptions(summary),
      empty:
        files.length === 0
          ? view.kind === 'session'
            ? 'No file changes in this session.'
            : 'No file changes in this prompt.'
          : null
    }
  }, [changes, card, subject, read, summary, map, folder, sessionId, workspace.directory])
}

function DiagramArea({
  workspace,
  snapshot,
  changes,
  onChanges,
  running
}: {
  workspace: Workspace
  snapshot: ArchitectureSnapshot
  changes: ArchitectureChanges | null
  onChanges: (changes: ArchitectureChanges | null) => void
  running: boolean
}): React.JSX.Element {
  const { diagrams, map } = snapshot
  const [diagramId, setDiagramId] = useState(MAIN_DIAGRAM)
  const diagram = diagrams.find((d) => d.id === diagramId) ?? diagrams[0]
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = diagram.components.find((c) => c.id === selectedId) ?? null
  const data = useChangelog(workspace, map, changes)
  const narrative = useNarrative(workspace.id, data?.key ?? null)
  const marked = useMemo(
    () => (data ? changesOnDiagram(diagram, diagrams, data.changelog) : null),
    [data, diagram, diagrams]
  )
  // Each changed component's number, in the changelog's order, wherever it shows.
  const numbers = useMemo(() => {
    const of = new Map<string, number>()
    data?.changelog.components.forEach((c, index) => of.set(c.id, index + 1))
    return of
  }, [data])
  const trail = useMemo(() => {
    const path: Diagram[] = []
    let at: Diagram | undefined = diagram
    while (at && !path.includes(at)) {
      path.unshift(at)
      const parent: string | undefined = at.parent
      at = parent ? diagrams.find((d) => d.id === parent) : undefined
    }
    return path
  }, [diagram, diagrams])
  const openDiagram = useCallback((next: string) => {
    setDiagramId(next)
    setSelectedId(null)
  }, [])
  const openFile = useCallback(
    (path: string, folder = workspace.directory) => {
      void editorFiles.open(workspace.id, { kind: 'folder', folder, path })
    },
    [workspace.id, workspace.directory]
  )
  // A changed component picked in the list shows on the diagram that holds it.
  const reveal = useCallback(
    (componentId: string) => {
      const home = diagrams.find((d) => d.components.some((c) => c.id === componentId))
      if (home && home.id !== diagram.id) setDiagramId(home.id)
      setSelectedId(componentId)
    },
    [diagrams, diagram.id]
  )

  return (
    <>
      {changes && data && (
        <ChangelogBar
          workspace={workspace}
          changes={changes}
          data={data}
          narrative={narrative}
          running={running}
          onChanges={onChanges}
        />
      )}
      <div className="arch-body">
        <div className="arch-stage-wrap">
          {trail.length > 1 && (
            <nav className="arch-trail" aria-label="Layers" data-testid="architecture-trail">
              {trail.map((d, index) => (
                <span key={d.id} className="arch-trail-item">
                  {index > 0 && <ChevronRight {...SMALL_ICON} />}
                  {index === trail.length - 1 ? (
                    <span className="arch-trail-current">{d.title}</span>
                  ) : (
                    <button
                      type="button"
                      className="arch-trail-link"
                      onClick={() => openDiagram(d.id)}
                    >
                      {d.title}
                    </button>
                  )}
                </span>
              ))}
            </nav>
          )}
          <Canvas
            key={diagram.id}
            diagram={diagram}
            selectedId={selected?.id ?? null}
            onSelect={setSelectedId}
            onDrill={openDiagram}
            marked={marked}
            numbers={numbers}
          />
        </div>
        <aside className="arch-panel" data-testid="architecture-panel">
          {changes && data ? (
            <ChangelogPanel
              data={data}
              narrative={narrative ?? null}
              diagrams={diagrams}
              selectedId={selectedId}
              onReveal={reveal}
              onOpenFile={(path) => openFile(path, data.folder)}
            />
          ) : selected ? (
            <ComponentPanel
              component={selected}
              diagram={diagram}
              diagrams={diagrams}
              map={map}
              onSelect={setSelectedId}
              onDrill={openDiagram}
              onOpenFile={openFile}
              onClose={() => setSelectedId(null)}
            />
          ) : (
            <OverviewPanel snapshot={snapshot} diagram={diagram} onDrill={openDiagram} />
          )}
        </aside>
      </div>
    </>
  )
}

/** The changelog's strip: whose changes, which scope, the totals and the written summary. */
function ChangelogBar({
  workspace,
  changes,
  data,
  narrative,
  running,
  onChanges
}: {
  workspace: Workspace
  changes: ArchitectureChanges
  data: ChangelogData
  narrative: ChangelogNarrative | null | undefined
  running: boolean
  onChanges: (changes: ArchitectureChanges | null) => void
}): React.JSX.Element {
  const { changelog, key } = data
  const write = (): void => {
    if (!key) return
    runArchitectureWorkflow(workspace.id, changelogPayload(key, data.scope, data.folder, changelog))
  }
  return (
    <div className="arch-changebar" data-testid="architecture-changebar">
      <button
        type="button"
        className="btn btn-small arch-changebar-back"
        data-testid="architecture-changes-exit"
        onClick={() => onChanges(null)}
      >
        <ArrowLeft {...SMALL_ICON} />
        <span>Diagram</span>
      </button>
      <span className="arch-changebar-card" title={data.cardTitle}>
        {data.cardTitle}
      </span>
      {data.options.length > 0 && (
        <select
          className="arch-changebar-select"
          data-testid="architecture-changes-view"
          aria-label="Which changes"
          value={changes.view}
          onChange={(event) => onChanges({ cardId: changes.cardId, view: event.target.value })}
        >
          {data.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
      {!data.empty && (
        <span className="arch-changebar-stats" data-testid="architecture-changes-stats">
          {changelog.components.length}{' '}
          {changelog.components.length === 1 ? 'component' : 'components'} · {changelog.files}{' '}
          {changelog.files === 1 ? 'file' : 'files'} ·{' '}
          <span className="arch-plus">+{changelog.added}</span>{' '}
          <span className="arch-minus">−{changelog.removed}</span>
        </span>
      )}
      <span className="arch-changebar-gap" />
      {!data.empty && key && (
        <Tooltip
          label={narrative ? 'Rewrite the summary' : 'Write a summary'}
          description="Runs the Architecture diagram workflow: Claude Code reads these changes and explains each one"
          align="end"
        >
          <button
            type="button"
            className="btn btn-small btn-primary"
            data-testid="architecture-changes-write"
            disabled={running}
            onClick={write}
          >
            {running ? (
              <LoaderCircle {...SMALL_ICON} className="spin" />
            ) : (
              <Sparkles {...SMALL_ICON} />
            )}
            <span>{running ? 'Working…' : narrative ? 'Rewrite summary' : 'Write summary'}</span>
          </button>
        </Tooltip>
      )}
    </div>
  )
}

/** The diagram drawn: pan by dragging or scrolling, zoom with the pinch, Mod+scroll or buttons. */
function Canvas({
  diagram,
  selectedId,
  onSelect,
  onDrill,
  marked,
  numbers
}: {
  diagram: Diagram
  selectedId: string | null
  onSelect: (id: string | null) => void
  onDrill: (diagramId: string) => void
  /** Changelog mode: the components that changed here and how; null for the plain diagram. */
  marked: Map<string, ComponentChange> | null
  numbers: Map<string, number>
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [transform, setTransform] = useState<ViewTransform | null>(null)
  const fitted = useRef(true)
  const content = useMemo(
    () =>
      contentBox([...diagram.components, ...diagram.boundaries], {
        x: 0,
        y: 0,
        width: diagram.width,
        height: diagram.height
      }),
    [diagram]
  )
  const fit = useCallback(() => {
    const el = box.current
    if (!el) return
    fitted.current = true
    setTransform(fitTransform(content, el.clientWidth, el.clientHeight))
  }, [content])
  useLayoutEffect(() => {
    fit()
    const el = box.current
    if (!el) return
    // Stays fitted through resizes until the user moves it.
    const observer = new ResizeObserver(() => {
      if (fitted.current) fit()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [fit])
  const zoom = useCallback((factor: number, px?: number, py?: number) => {
    const el = box.current
    if (!el) return
    fitted.current = false
    setTransform(
      (t) => t && zoomAbout(t, factor, px ?? el.clientWidth / 2, py ?? el.clientHeight / 2)
    )
  }, [])
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      fitted.current = false
      const rect = el.getBoundingClientRect()
      if (event.ctrlKey || event.metaKey) {
        zoom(Math.exp(-event.deltaY * 0.01), event.clientX - rect.left, event.clientY - rect.top)
      } else {
        setTransform((t) => t && { ...t, x: t.x - event.deltaX, y: t.y - event.deltaY })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoom])
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  const onPointerDown = (event: React.PointerEvent): void => {
    if (event.button !== 0 || (event.target as Element).closest('.arch-node, .arch-zoom')) return
    drag.current = { x: event.clientX, y: event.clientY, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: React.PointerEvent): void => {
    const at = drag.current
    if (!at) return
    const dx = event.clientX - at.x
    const dy = event.clientY - at.y
    if (!at.moved && Math.hypot(dx, dy) < 3) return
    drag.current = { x: event.clientX, y: event.clientY, moved: true }
    setDragging(true)
    fitted.current = false
    setTransform((t) => t && { ...t, x: t.x + dx, y: t.y + dy })
  }
  const onPointerUp = (): void => {
    // A click on the empty canvas (no drag) clears the selection.
    if (drag.current && !drag.current.moved) onSelect(null)
    drag.current = null
    setDragging(false)
  }

  // What the selection touches: its connections and the components at their other ends.
  const near = useMemo(() => {
    if (!selectedId) return null
    const ids = new Set([selectedId])
    for (const c of diagram.connections) {
      if (c.from === selectedId) ids.add(c.to)
      if (c.to === selectedId) ids.add(c.from)
    }
    return ids
  }, [selectedId, diagram.connections])

  const dimNode = (id: string): boolean =>
    marked ? !marked.has(id) && id !== selectedId : near ? !near.has(id) : false
  const edgeState = (from: string, to: string): 'on' | 'dim' | '' => {
    if (selectedId) return from === selectedId || to === selectedId ? 'on' : 'dim'
    if (marked) return marked.has(from) && marked.has(to) ? 'on' : 'dim'
    return ''
  }

  return (
    <div
      ref={box}
      className={dragging ? 'arch-canvas arch-canvas-dragging' : 'arch-canvas'}
      data-testid="architecture-canvas"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {transform && (
        <div
          className={transform.k < FAR_ZOOM ? 'arch-stage arch-stage-far' : 'arch-stage'}
          style={{
            width: diagram.width,
            height: diagram.height,
            transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.k})`
          }}
        >
          {diagram.boundaries.map((b, index) => (
            <div
              key={index}
              className={`arch-boundary arch-boundary-${b.kind}`}
              style={{ left: b.x, top: b.y, width: b.width, height: b.height }}
            >
              <span className="arch-boundary-label">{b.label}</span>
            </div>
          ))}
          <svg
            className="arch-edges"
            width={diagram.width}
            height={diagram.height}
            viewBox={`0 0 ${diagram.width} ${diagram.height}`}
            aria-hidden="true"
          >
            <defs>
              {(['default', 'emphasis', 'security', 'on'] as const).map((kind) => (
                <marker
                  key={kind}
                  id={`arch-arrow-${kind}`}
                  className={`arch-arrow arch-arrow-${kind}`}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M1 1.5 L8.5 5 L1 8.5 Z" />
                </marker>
              ))}
            </defs>
            {diagram.connections.map((c) => {
              const state = edgeState(c.from, c.to)
              const arrow = state === 'on' ? 'on' : c.variant === 'dashed' ? 'default' : c.variant
              return (
                <path
                  key={c.id}
                  className={`arch-edge arch-edge-${c.variant}${state ? ` arch-edge-${state}` : ''}`}
                  d={routePath(c.points)}
                  markerEnd={`url(#arch-arrow-${arrow})`}
                />
              )
            })}
          </svg>
          {diagram.connections.map((c) => {
            if (!c.label) return null
            const [x, y] = c.labelAt ?? routeMiddle(c.points)
            const state = edgeState(c.from, c.to)
            return (
              <span
                key={c.id}
                className={`arch-edge-label${state ? ` arch-edge-label-${state}` : ''}`}
                style={{ left: x, top: y }}
              >
                {c.label}
              </span>
            )
          })}
          {diagram.components.map((component) => (
            <Node
              key={component.id}
              component={component}
              selected={component.id === selectedId}
              dim={dimNode(component.id)}
              change={marked?.get(component.id)}
              number={marked?.has(component.id) ? numbers.get(component.id) : undefined}
              onSelect={() => onSelect(component.id)}
              onDrill={onDrill}
            />
          ))}
        </div>
      )}
      <div className="arch-zoom" role="group" aria-label="Zoom">
        <button
          type="button"
          className="icon-btn"
          aria-label="Zoom out"
          onClick={() => zoom(1 / 1.25)}
        >
          <Minus {...SMALL_ICON} />
        </button>
        <span className="arch-zoom-value" data-testid="architecture-zoom">
          {Math.round((transform?.k ?? 1) * 100)}%
        </span>
        <button type="button" className="icon-btn" aria-label="Zoom in" onClick={() => zoom(1.25)}>
          <Plus {...SMALL_ICON} />
        </button>
        <button type="button" className="icon-btn" aria-label="Fit to view" onClick={fit}>
          <Maximize {...SMALL_ICON} />
        </button>
      </div>
    </div>
  )
}

function Node({
  component,
  selected,
  dim,
  change,
  number,
  onSelect,
  onDrill
}: {
  component: DiagramComponent
  selected: boolean
  dim: boolean
  change: ComponentChange | undefined
  number: number | undefined
  onSelect: () => void
  onDrill: (diagramId: string) => void
}): React.JSX.Element {
  const Icon = TYPE_ICONS[component.type]
  const inside = component.drilldowns[0]
  const classes = [
    'arch-node',
    `arch-type-${component.type}`,
    selected && 'arch-node-selected',
    dim && 'arch-node-dim',
    change && `arch-node-${change}`
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div
      className={classes}
      style={{
        left: component.x,
        top: component.y,
        width: component.width,
        height: component.height
      }}
    >
      <button
        type="button"
        className="arch-node-main"
        data-testid="architecture-node"
        data-component={component.id}
        data-change={change}
        aria-pressed={selected}
        title={component.sublabel ? `${component.label} · ${component.sublabel}` : component.label}
        onClick={onSelect}
        onDoubleClick={() => inside && onDrill(inside)}
      >
        <span className="arch-node-icon" aria-hidden="true">
          <Icon size={15} />
        </span>
        <span className="arch-node-text">
          <span className="arch-node-label">{component.label}</span>
          {component.sublabel && <span className="arch-node-sub">{component.sublabel}</span>}
        </span>
      </button>
      {inside && (
        <button
          type="button"
          className="arch-node-drill"
          data-testid="architecture-drill"
          aria-label={`Open ${component.label}’s layer`}
          title="Open its layer"
          onClick={() => onDrill(inside)}
        >
          <Layers size={11} aria-hidden="true" />
        </button>
      )}
      {change && (
        <span className="arch-node-marker" data-testid="architecture-marker">
          {number ?? '•'}
          <span className="visually-hidden"> {CHANGE_LABELS[change]}</span>
        </span>
      )}
    </div>
  )
}

function PanelSection({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="arch-section">
      <h4 className="arch-section-title">{title}</h4>
      {children}
    </section>
  )
}

/** Nothing selected: what the project is, its stack, its layers and Archify's cards. */
function OverviewPanel({
  snapshot,
  diagram,
  onDrill
}: {
  snapshot: ArchitectureSnapshot
  diagram: Diagram
  onDrill: (diagramId: string) => void
}): React.JSX.Element {
  const { map, diagrams } = snapshot
  const layers = diagrams.filter((d) => d.id !== diagram.id && d.parent === diagram.id)
  const types = [...new Set(diagram.components.map((c) => c.type))]
  return (
    <div className="arch-panel-scroll">
      <div className="arch-panel-head">
        <h3 className="arch-panel-title">{diagram.title}</h3>
        {diagram.subtitle && <p className="arch-panel-sub">{diagram.subtitle}</p>}
      </div>
      {diagram.id === MAIN_DIAGRAM && map.summary && (
        <p className="arch-summary" data-testid="architecture-summary">
          {map.summary}
        </p>
      )}
      {diagram.id === MAIN_DIAGRAM && map.stack.length > 0 && (
        <PanelSection title="Stack">
          <div className="arch-chips">
            {map.stack.map((tech) => (
              <span key={tech} className="arch-chip">
                {tech}
              </span>
            ))}
          </div>
        </PanelSection>
      )}
      {layers.length > 0 && (
        <PanelSection title="Layers">
          <ul className="arch-list">
            {layers.map((layer) => (
              <li key={layer.id}>
                <button type="button" className="arch-row" onClick={() => onDrill(layer.id)}>
                  <Layers {...SMALL_ICON} />
                  <span className="arch-row-text">{layer.title}</span>
                  <span className="arch-row-meta">{layer.components.length}</span>
                </button>
              </li>
            ))}
          </ul>
        </PanelSection>
      )}
      {diagram.cards.map((card) => (
        <PanelSection key={card.title} title={card.title}>
          <ul className="arch-notes">
            {card.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </PanelSection>
      ))}
      <PanelSection title="Legend">
        <ul className="arch-legend">
          {types.map((type) => {
            const Icon = TYPE_ICONS[type]
            return (
              <li key={type} className={`arch-type-${type}`}>
                <span className="arch-node-icon" aria-hidden="true">
                  <Icon size={13} />
                </span>
                {TYPE_LABELS[type]}
              </li>
            )
          })}
        </ul>
        <p className="arch-hint">
          Select a component for its code, technologies and connections. Drag to move, pinch or hold{' '}
          {navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} and scroll to zoom.
        </p>
      </PanelSection>
    </div>
  )
}

/** One component: what it is, what it is built with, where it runs, its code and connections. */
function ComponentPanel({
  component,
  diagram,
  diagrams,
  map,
  onSelect,
  onDrill,
  onOpenFile,
  onClose
}: {
  component: DiagramComponent
  diagram: Diagram
  diagrams: readonly Diagram[]
  map: ArchitectureMap
  onSelect: (id: string) => void
  onDrill: (diagramId: string) => void
  onOpenFile: (path: string) => void
  onClose: () => void
}): React.JSX.Element {
  const Icon = TYPE_ICONS[component.type]
  const facts = map.components[component.id]
  const label = (id: string): string => diagram.components.find((c) => c.id === id)?.label ?? id
  const out = diagram.connections.filter((c) => c.from === component.id)
  const into = diagram.connections.filter((c) => c.to === component.id)
  return (
    <div className="arch-panel-scroll" data-testid="architecture-component">
      <div className={`arch-panel-head arch-panel-head-component arch-type-${component.type}`}>
        <span className="arch-node-icon arch-node-icon-large" aria-hidden="true">
          <Icon size={18} />
        </span>
        <div className="arch-panel-head-text">
          <h3 className="arch-panel-title">{component.label}</h3>
          <p className="arch-panel-sub">
            {TYPE_LABELS[component.type]}
            {component.sublabel ? ` · ${component.sublabel}` : ''}
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Back to the overview"
          onClick={onClose}
        >
          <X {...SMALL_ICON} />
        </button>
      </div>
      {component.tag && <span className="arch-chip arch-chip-tag">{component.tag}</span>}
      {component.explanation && <p className="arch-summary">{component.explanation}</p>}
      {component.drilldowns.length > 0 && (
        <div className="arch-drills">
          {component.drilldowns.map((id) => (
            <button key={id} type="button" className="btn btn-small" onClick={() => onDrill(id)}>
              <Layers {...SMALL_ICON} />
              <span>Open {diagrams.find((d) => d.id === id)?.title ?? 'its layer'}</span>
            </button>
          ))}
        </div>
      )}
      {facts && facts.tech.length > 0 && (
        <PanelSection title="Built with">
          <div className="arch-chips">
            {facts.tech.map((tech) => (
              <span key={tech} className="arch-chip">
                {tech}
              </span>
            ))}
          </div>
        </PanelSection>
      )}
      {facts?.runsOn && (
        <PanelSection title="Runs on">
          <p className="arch-fact">{facts.runsOn}</p>
        </PanelSection>
      )}
      {(out.length > 0 || into.length > 0) && (
        <PanelSection title="Connections">
          <ul className="arch-list">
            {out.map((c) => (
              <li key={c.id}>
                <button type="button" className="arch-row" onClick={() => onSelect(c.to)}>
                  <ArrowRight {...SMALL_ICON} />
                  <span className="arch-row-text">{label(c.to)}</span>
                  {c.label && <span className="arch-row-meta">{c.label}</span>}
                </button>
              </li>
            ))}
            {into.map((c) => (
              <li key={c.id}>
                <button type="button" className="arch-row" onClick={() => onSelect(c.from)}>
                  <ArrowLeft {...SMALL_ICON} />
                  <span className="arch-row-text">{label(c.from)}</span>
                  {c.label && <span className="arch-row-meta">{c.label}</span>}
                </button>
              </li>
            ))}
          </ul>
        </PanelSection>
      )}
      {facts && facts.paths.length > 0 && (
        <PanelSection title="Code">
          <ul className="arch-list">
            {facts.paths.map((path) =>
              path.endsWith('/') || path.includes('*') ? (
                <li key={path} className="arch-path">
                  {path}
                </li>
              ) : (
                <li key={path}>
                  <button
                    type="button"
                    className="arch-row arch-row-file"
                    onClick={() => onOpenFile(path)}
                  >
                    <FileText {...SMALL_ICON} />
                    <span className="arch-row-text arch-mono">{path}</span>
                  </button>
                </li>
              )
            )}
          </ul>
        </PanelSection>
      )}
    </div>
  )
}

/** The changelog beside the diagram: the summary, then each changed component with its files. */
function ChangelogPanel({
  data,
  narrative,
  diagrams,
  selectedId,
  onReveal,
  onOpenFile
}: {
  data: ChangelogData
  narrative: ChangelogNarrative | null
  diagrams: readonly Diagram[]
  selectedId: string | null
  onReveal: (componentId: string) => void
  onOpenFile: (path: string) => void
}): React.JSX.Element {
  const { changelog } = data
  const components = useMemo(() => {
    const of = new Map<string, DiagramComponent>()
    for (const d of diagrams) for (const c of d.components) if (!of.has(c.id)) of.set(c.id, c)
    return of
  }, [diagrams])
  const words = new Map(narrative?.components.map((c) => [c.id, c.what]))
  const list = useRef<HTMLDivElement>(null)
  const now = useRedrawClock()
  // The component picked on the diagram comes into view in the list.
  useEffect(() => {
    if (!selectedId) return
    list.current
      ?.querySelector(`[data-entry="${CSS.escape(selectedId)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedId])
  if (data.empty) {
    return (
      <div className="arch-panel-scroll">
        <p className="arch-panel-empty" data-testid="architecture-changes-empty">
          {data.empty}
        </p>
      </div>
    )
  }
  return (
    <div className="arch-panel-scroll" ref={list} data-testid="architecture-changelog">
      {narrative ? (
        <div className="arch-narrative" data-testid="architecture-narrative">
          <h3 className="arch-panel-title">{narrative.title}</h3>
          <p className="arch-summary">{narrative.summary}</p>
          <p className="arch-narrative-meta">
            Written {formatAgo(narrative.writtenAt, now)} by the Architecture diagram workflow
          </p>
        </div>
      ) : (
        <div className="arch-narrative arch-narrative-none">
          <h3 className="arch-panel-title">What changed</h3>
          <p className="arch-panel-sub">
            The files this agent changed, on the parts of the architecture they belong to. Write a
            summary to have each change explained.
          </p>
        </div>
      )}
      <ol className="arch-entries">
        {changelog.components.map((entry, index) => {
          const component = components.get(entry.id)
          const Icon = component ? TYPE_ICONS[component.type] : Server
          return (
            <li
              key={entry.id}
              data-entry={entry.id}
              data-testid="architecture-entry"
              className={`arch-entry arch-entry-${entry.change}${selectedId === entry.id ? ' arch-entry-selected' : ''}`}
            >
              <button type="button" className="arch-entry-head" onClick={() => onReveal(entry.id)}>
                <span className="arch-entry-number">{index + 1}</span>
                <span
                  className={`arch-node-icon arch-type-${component?.type ?? 'backend'}`}
                  aria-hidden="true"
                >
                  <Icon size={13} />
                </span>
                <span className="arch-entry-name">{component?.label ?? entry.id}</span>
                <span className={`arch-badge arch-badge-${entry.change}`}>
                  {CHANGE_LABELS[entry.change]}
                </span>
                <span className="arch-entry-size">
                  <span className="arch-plus">+{entry.added}</span>{' '}
                  <span className="arch-minus">−{entry.removed}</span>
                </span>
              </button>
              {words.get(entry.id) && <p className="arch-entry-what">{words.get(entry.id)}</p>}
              <FileList files={entry.files} onOpenFile={onOpenFile} />
            </li>
          )
        })}
      </ol>
      {changelog.unmapped.length > 0 && (
        <PanelSection title={`Outside the diagram · ${changelog.unmapped.length}`}>
          <FileList files={changelog.unmapped} onOpenFile={onOpenFile} />
        </PanelSection>
      )}
      {narrative && narrative.highlights.length > 0 && (
        <PanelSection title="Highlights">
          <ul className="arch-notes">
            {narrative.highlights.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </PanelSection>
      )}
      {narrative && narrative.risks.length > 0 && (
        <PanelSection title="Worth a closer look">
          <ul className="arch-notes arch-notes-risk">
            {narrative.risks.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </PanelSection>
      )}
      {narrative && narrative.followUps.length > 0 && (
        <PanelSection title="Follow-ups">
          <ul className="arch-notes">
            {narrative.followUps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </PanelSection>
      )}
    </div>
  )
}

const SHOWN_FILES = 6

function FileList({
  files,
  onOpenFile
}: {
  files: readonly ChangelogFile[]
  onOpenFile: (path: string) => void
}): React.JSX.Element {
  const [all, setAll] = useState(false)
  const shown = all ? files : files.slice(0, SHOWN_FILES)
  const largest = Math.max(1, ...files.map((f) => f.added + f.removed))
  return (
    <ul className="arch-files">
      {shown.map((file) => {
        const openable = file.badge !== 'Deleted' && !file.path.startsWith('/')
        const name = file.path.slice(file.path.lastIndexOf('/') + 1)
        const dir = file.path.slice(0, file.path.length - name.length)
        const body = (
          <>
            <span className={`arch-file-badge arch-file-${file.badge.toLowerCase()}`}>
              {file.badge[0]}
              <span className="visually-hidden">{file.badge.slice(1)}</span>
            </span>
            <span
              className="arch-file-path"
              title={file.from ? `${file.from} → ${file.path}` : file.path}
            >
              <span className="arch-file-dir">{dir}</span>
              {name}
            </span>
            {(file.badge === 'New' || file.badge === 'Edited') && (
              <span className="arch-file-size">
                <span
                  className="arch-file-bar"
                  style={{
                    width: `${Math.max(4, ((file.added + file.removed) / largest) * 36)}px`
                  }}
                  aria-hidden="true"
                >
                  <span
                    style={{
                      width: `${(file.added / Math.max(1, file.added + file.removed)) * 100}%`
                    }}
                  />
                </span>
                <span className="arch-plus">+{file.added}</span>
                <span className="arch-minus">−{file.removed}</span>
              </span>
            )}
          </>
        )
        return (
          <li key={file.path} data-testid="architecture-file">
            {openable ? (
              <button type="button" className="arch-file" onClick={() => onOpenFile(file.path)}>
                {body}
              </button>
            ) : (
              <span className="arch-file">{body}</span>
            )}
          </li>
        )
      })}
      {files.length > SHOWN_FILES && (
        <li>
          <button type="button" className="arch-more" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all (${files.length - SHOWN_FILES} more)`}
          </button>
        </li>
      )}
    </ul>
  )
}

export default ArchitectureView
