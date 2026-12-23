/**
 * A workspace's architecture diagram: Archify's architecture source (what an agent wrote, with the
 * bundled Archify skill) merged with the layout Archify computed and checked for it
 * (`archify validate --layout-json`), so Bikube draws Archify's own placement and routes in its
 * own style. Beside it Bikube keeps the map: which folders and files each component is, its
 * technologies and where it runs, which the changelog uses to put a session's changed files on the
 * diagram. Node-free: main merges and checks, the renderer reads and draws.
 */

export const COMPONENT_TYPES = [
  'frontend',
  'backend',
  'database',
  'cloud',
  'security',
  'messagebus',
  'external'
] as const
export type ComponentType = (typeof COMPONENT_TYPES)[number]

export type ConnectionVariant = 'default' | 'emphasis' | 'security' | 'dashed'
export type BoundaryKind = 'region' | 'security-group'
export type Point = [number, number]

export interface SourceRef {
  path: string
  line?: number
  endLine?: number
  label?: string
}

export interface DiagramComponent {
  id: string
  type: ComponentType
  label: string
  sublabel?: string
  tag?: string
  explanation?: string
  x: number
  y: number
  width: number
  height: number
  sources: SourceRef[]
  /** The child diagrams it opens, by id, in order. */
  drilldowns: string[]
}

export interface DiagramBoundary {
  kind: BoundaryKind
  label: string
  x: number
  y: number
  width: number
  height: number
  wraps: string[]
}

export interface DiagramConnection {
  id: string
  from: string
  to: string
  label?: string
  variant: ConnectionVariant
  points: Point[]
  labelAt?: Point
}

export interface DiagramCard {
  title: string
  items: string[]
}

/** One diagram as Bikube draws it. */
export interface Diagram {
  /** `main` for the overview, else the child's file stem. */
  id: string
  title: string
  subtitle?: string
  width: number
  height: number
  components: DiagramComponent[]
  boundaries: DiagramBoundary[]
  connections: DiagramConnection[]
  cards: DiagramCard[]
  /** The diagram whose component opens this one; absent for the overview. */
  parent?: string
}

export const MAIN_DIAGRAM = 'main'
/** The overview's source file in a run's work folder; a child is `<id>.architecture.json`. */
export const MAIN_SOURCE_FILE = 'architecture.json'
export const MAP_FILE = 'map.json'
export const CHILD_SUFFIX = '.architecture.json'
export const MAX_DIAGRAMS = 12
export const MAX_COMPONENTS = 80
export const MAX_PATHS_PER_COMPONENT = 40
const MAX_TEXT = 1200

/** What Bikube knows about a component besides the diagram. */
export interface ComponentFacts {
  /** Folders (ending `/`) and files relative to the workspace folder; `*` matches within a name. */
  paths: string[]
  /** The technologies it is built with: `React`, `PostgreSQL`, `Supabase Edge Functions`. */
  tech: string[]
  /** Where it runs: `Vercel`, `Supabase (eu-west-1)`, `User's machine`. */
  runsOn?: string
}

export interface ArchitectureMap {
  /** One paragraph: what the project is, from the top. */
  summary?: string
  /** The project's main technologies, for the header. */
  stack: string[]
  components: Record<string, ComponentFacts>
}

export interface ArchitectureMeta {
  /** When the diagram was published, ms. */
  updatedAt: number
  /** The workspace's commit at publishing; null outside git. */
  commit: string | null
  branch: string | null
}

/** Everything the view shows, as main reads it. */
export interface ArchitectureSnapshot {
  meta: ArchitectureMeta
  diagrams: Diagram[]
  map: ArchitectureMap
  /** Whether Archify's own page was rendered too ("Open in Archify"). */
  hasHtml: boolean
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string }

/**
 * The workspace's folder name under `<userData>/architecture`: its id when that is a plain name,
 * else a hash of it, the same in main and the renderer.
 */
export function folderKey(workspaceId: string): string {
  if (/^[A-Za-z0-9_-]{1,80}$/.test(workspaceId)) return workspaceId
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < workspaceId.length; i++) {
    a = Math.imul(a ^ workspaceId.charCodeAt(i), 0x01000193) >>> 0
    b = Math.imul(b + workspaceId.charCodeAt(i), 0x85ebca6b) >>> 0
  }
  return `h-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isNum = (value: unknown): value is number => typeof value === 'number' && isFinite(value)
const text = (value: unknown, max = MAX_TEXT): string | undefined =>
  typeof value === 'string' && value.trim() ? cleanText(value).slice(0, max) : undefined

/** One line or paragraph as shown: control characters out, spaces collapsed. */
export function cleanText(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim()
  )
}

const isPoint = (value: unknown): value is Point =>
  Array.isArray(value) && value.length === 2 && isNum(value[0]) && isNum(value[1])

/** A drilldown's target: Archify's `<id>.html` or `<id>.architecture.json`, as the child's id. */
export function drilldownId(href: string): string | null {
  const name = href.split(/[?#]/)[0]
  const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,60})(?:\.architecture\.json|\.json|\.html)$/.exec(
    name
  )
  return match ? match[1] : null
}

function sourcesOf(raw: unknown): SourceRef[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((s) => {
    if (!isRecord(s) || typeof s.path !== 'string' || !s.path.trim()) return []
    return [
      {
        path: s.path.trim().slice(0, 240),
        ...(isNum(s.line) && { line: s.line }),
        ...(isNum(s.end_line) && { endLine: s.end_line }),
        ...(isNum(s.endLine) && { endLine: s.endLine }),
        ...(text(s.label, 48) && { label: text(s.label, 48) })
      }
    ]
  })
}

function drilldownsOf(component: Record<string, unknown>): string[] {
  const hrefs: string[] = []
  if (Array.isArray(component.drilldowns)) {
    for (const d of component.drilldowns) {
      if (typeof d === 'string') hrefs.push(d)
      else if (isRecord(d) && typeof d.href === 'string') hrefs.push(d.href)
    }
  } else if (typeof component.href === 'string') hrefs.push(component.href)
  return hrefs.map(drilldownId).filter((id): id is string => id !== null)
}

/**
 * The diagram `id` from an Archify architecture source and the layout Archify computed for it:
 * geometry from the layout, words, sources and drilldowns from the source, connections matched by
 * id or else by order. An error names what is wrong.
 */
export function mergeArchitecture(id: string, source: unknown, layout: unknown): Checked<Diagram> {
  if (!isRecord(source) || source.diagram_type !== 'architecture') {
    return { ok: false, error: `${id}: not an Archify architecture diagram` }
  }
  if (!isRecord(layout) || !Array.isArray(layout.components) || !Array.isArray(layout.viewBox)) {
    return { ok: false, error: `${id}: Archify gave no layout` }
  }
  const meta = isRecord(source.meta) ? source.meta : {}
  const sourceComponents = new Map<string, Record<string, unknown>>()
  for (const c of Array.isArray(source.components) ? source.components : []) {
    if (isRecord(c) && typeof c.id === 'string') sourceComponents.set(c.id, c)
  }
  const components: DiagramComponent[] = []
  for (const c of layout.components) {
    if (!isRecord(c) || typeof c.id !== 'string') continue
    if (![c.x, c.y, c.width, c.height].every(isNum)) continue
    const from = sourceComponents.get(c.id) ?? {}
    const type = (COMPONENT_TYPES as readonly string[]).includes(c.type as string)
      ? (c.type as ComponentType)
      : 'backend'
    components.push({
      id: c.id,
      type,
      label: text(c.label ?? from.label, 80) ?? c.id,
      ...(text(from.sublabel, 120) && { sublabel: text(from.sublabel, 120) }),
      ...(text(from.tag, 60) && { tag: text(from.tag, 60) }),
      ...(text(from.explanation) && { explanation: text(from.explanation) }),
      x: c.x as number,
      y: c.y as number,
      width: c.width as number,
      height: c.height as number,
      sources: sourcesOf(from.sources),
      drilldowns: drilldownsOf(from)
    })
  }
  if (components.length === 0) return { ok: false, error: `${id}: the diagram has no components` }
  if (components.length > MAX_COMPONENTS) {
    return { ok: false, error: `${id}: over ${MAX_COMPONENTS} components; split it into layers` }
  }
  const ids = new Set(components.map((c) => c.id))
  const boundaries: DiagramBoundary[] = (Array.isArray(layout.boundaries) ? layout.boundaries : [])
    .filter(isRecord)
    .filter((b) => [b.x, b.y, b.width, b.height].every(isNum))
    .map((b) => ({
      kind: b.kind === 'security-group' ? ('security-group' as const) : ('region' as const),
      label: text(b.label, 80) ?? '',
      x: b.x as number,
      y: b.y as number,
      width: b.width as number,
      height: b.height as number,
      wraps: (Array.isArray(b.wraps) ? b.wraps : []).filter(
        (w): w is string => typeof w === 'string' && ids.has(w)
      )
    }))
  const sourceConnections = (Array.isArray(source.connections) ? source.connections : []).filter(
    isRecord
  )
  const connections: DiagramConnection[] = []
  ;(Array.isArray(layout.connections) ? layout.connections : []).forEach((c, index) => {
    if (!isRecord(c) || typeof c.from !== 'string' || typeof c.to !== 'string') return
    if (!ids.has(c.from) || !ids.has(c.to)) return
    const points = Array.isArray(c.points) ? c.points.filter(isPoint) : []
    if (points.length < 2) return
    const own =
      (typeof c.id === 'string' && sourceConnections.find((s) => s.id === c.id)) ||
      sourceConnections[index]
    const variant = ['emphasis', 'security', 'dashed'].includes(c.variant as string)
      ? (c.variant as ConnectionVariant)
      : 'default'
    const label = text(c.label, 60)
    connections.push({
      id:
        typeof c.id === 'string'
          ? c.id
          : typeof own?.id === 'string'
            ? own.id
            : `${c.from}->${c.to}#${index}`,
      from: c.from,
      to: c.to,
      ...(label && { label }),
      variant,
      points,
      ...(isPoint(c.labelAt) && { labelAt: c.labelAt })
    })
  })
  const cards: DiagramCard[] = (Array.isArray(source.cards) ? source.cards : [])
    .filter(isRecord)
    .map((c) => ({
      title: text(c.title, 60) ?? '',
      items: (Array.isArray(c.items) ? c.items : [])
        .map((i) => text(i, 200))
        .filter((i): i is string => i !== undefined)
    }))
    .filter((c) => c.title && c.items.length > 0)
  const [width, height] = layout.viewBox as unknown[]
  if (!isNum(width) || !isNum(height) || width <= 0 || height <= 0) {
    return { ok: false, error: `${id}: Archify gave no size` }
  }
  return {
    ok: true,
    value: {
      id,
      title: text(meta.title, 120) ?? 'Architecture',
      ...(text(meta.subtitle, 200) && { subtitle: text(meta.subtitle, 200) }),
      width,
      height,
      components,
      boundaries,
      connections,
      cards
    }
  }
}

/**
 * The diagrams as saved, each checked again on read: anything malformed is dropped, a diagram
 * keeps only the drilldowns to diagrams that are there, and each child knows its parent.
 */
export function readDiagrams(raw: unknown): Diagram[] {
  if (!Array.isArray(raw)) return []
  const diagrams = raw.filter(isDiagram).slice(0, MAX_DIAGRAMS)
  const ids = new Set(diagrams.map((d) => d.id))
  const parents = new Map<string, string>()
  for (const diagram of diagrams) {
    for (const component of diagram.components) {
      component.drilldowns = component.drilldowns.filter((d) => ids.has(d) && d !== diagram.id)
      for (const child of component.drilldowns) {
        if (!parents.has(child) && child !== MAIN_DIAGRAM) parents.set(child, diagram.id)
      }
    }
  }
  return diagrams
    .map((d) => {
      const parent = parents.get(d.id)
      const next: Diagram = { ...d }
      if (parent) next.parent = parent
      else delete next.parent
      return next
    })
    .sort((a, b) => Number(b.id === MAIN_DIAGRAM) - Number(a.id === MAIN_DIAGRAM))
}

function isDiagram(value: unknown): value is Diagram {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') {
    return false
  }
  if (!isNum(value.width) || !isNum(value.height)) return false
  if (!Array.isArray(value.components) || !Array.isArray(value.connections)) return false
  if (!Array.isArray(value.boundaries) || !Array.isArray(value.cards)) return false
  const box = (v: Record<string, unknown>): boolean => [v.x, v.y, v.width, v.height].every(isNum)
  return (
    value.components.every(
      (c) =>
        isRecord(c) &&
        typeof c.id === 'string' &&
        typeof c.label === 'string' &&
        (COMPONENT_TYPES as readonly string[]).includes(c.type as string) &&
        box(c) &&
        Array.isArray(c.sources) &&
        Array.isArray(c.drilldowns)
    ) &&
    value.connections.every(
      (c) =>
        isRecord(c) &&
        typeof c.from === 'string' &&
        typeof c.to === 'string' &&
        Array.isArray(c.points) &&
        c.points.every(isPoint)
    ) &&
    value.boundaries.every((b) => isRecord(b) && box(b) && Array.isArray(b.wraps))
  )
}

const cleanPath = (path: string): string =>
  path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/{2,}/g, '/')

/** The map an agent wrote, checked: unknown components and bad paths dropped. */
export function parseArchitectureMap(
  raw: unknown,
  componentIds: ReadonlySet<string>
): ArchitectureMap {
  const map: ArchitectureMap = { stack: [], components: {} }
  if (!isRecord(raw)) return map
  const summary = text(raw.summary, 2000)
  if (summary) map.summary = summary
  if (Array.isArray(raw.stack)) {
    map.stack = raw.stack
      .map((s) => text(s, 40))
      .filter((s): s is string => s !== undefined)
      .slice(0, 16)
  }
  const components = isRecord(raw.components) ? raw.components : {}
  for (const [id, facts] of Object.entries(components)) {
    if (!componentIds.has(id) || !isRecord(facts)) continue
    const paths = (Array.isArray(facts.paths) ? facts.paths : [])
      .filter((p): p is string => typeof p === 'string')
      .map(cleanPath)
      .filter((p) => p && !p.startsWith('/') && !p.split('/').includes('..'))
      .slice(0, MAX_PATHS_PER_COMPONENT)
    const tech = (Array.isArray(facts.tech) ? facts.tech : [])
      .map((t) => text(t, 40))
      .filter((t): t is string => t !== undefined)
      .slice(0, 8)
    const runsOn = text(facts.runsOn, 80)
    map.components[id] = { paths, tech, ...(runsOn && { runsOn }) }
  }
  return map
}

export function readMeta(raw: unknown): ArchitectureMeta | null {
  if (!isRecord(raw) || !isNum(raw.updatedAt)) return null
  return {
    updatedAt: raw.updatedAt,
    commit:
      typeof raw.commit === 'string' && /^[0-9a-f]{7,64}$/.test(raw.commit) ? raw.commit : null,
    branch: typeof raw.branch === 'string' ? raw.branch.slice(0, 200) : null
  }
}

/** Whether `path` (relative, `/` separated) is the map's `pattern`: a folder prefix or a file. */
export function pathMatches(pattern: string, path: string): boolean {
  if (pattern === '.' || pattern === './' || pattern === '') return true
  if (pattern.endsWith('/**')) pattern = pattern.slice(0, -2)
  if (pattern.endsWith('/')) return path.startsWith(pattern)
  if (pattern.includes('*')) {
    const re = new RegExp(
      `^${pattern
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*')}(/.*)?$`
    )
    return re.test(path)
  }
  return path === pattern || path.startsWith(`${pattern}/`)
}

/** How specific a pattern is: longer wins, a wildcard loses to a literal of the same length. */
const specificity = (pattern: string): number =>
  pattern.replace(/\*/g, '').length * 2 + (pattern.includes('*') ? 0 : 1)

/**
 * The component `path` belongs to: the one whose most specific pattern matches it, the earlier
 * component on a tie; null for none. Only components of `diagram` count, when given.
 */
export function componentForPath(
  map: ArchitectureMap,
  path: string,
  among?: ReadonlySet<string>
): string | null {
  const clean = cleanPath(path)
  let best: { id: string; score: number } | null = null
  for (const [id, facts] of Object.entries(map.components)) {
    if (among && !among.has(id)) continue
    for (const pattern of facts.paths) {
      if (!pathMatches(pattern, clean)) continue
      const score = specificity(pattern)
      if (!best || score > best.score) best = { id, score }
    }
  }
  return best?.id ?? null
}

/**
 * Which diagram a component's changes show on: the deepest diagram holding a component whose
 * paths match, so a change inside `src/renderer` lights the renderer layer's component, and the
 * overview lights its parent.
 */
export function diagramIdsOf(diagrams: readonly Diagram[]): Map<string, string> {
  const of = new Map<string, string>()
  for (const diagram of diagrams) {
    for (const component of diagram.components) {
      if (!of.has(component.id)) of.set(component.id, diagram.id)
    }
  }
  return of
}

export type FileBadge = 'New' | 'Edited' | 'Deleted' | 'Renamed'

export interface ChangelogFile {
  path: string
  from?: string
  badge: FileBadge
  added: number
  removed: number
}

/** How a component changed: everything new in it, something removed, or edited. */
export type ComponentChange = 'added' | 'modified' | 'removed'

export interface ComponentChangelog {
  id: string
  change: ComponentChange
  files: ChangelogFile[]
  added: number
  removed: number
}

export interface Changelog {
  /** The changed components, most lines changed first. */
  components: ComponentChangelog[]
  /** Files no component's paths cover. */
  unmapped: ChangelogFile[]
  files: number
  added: number
  removed: number
}

/** A component's change from its files: all new is added, all deleted removed, else modified. */
function changeOf(files: readonly ChangelogFile[]): ComponentChange {
  if (files.every((f) => f.badge === 'New')) return 'added'
  if (files.every((f) => f.badge === 'Deleted')) return 'removed'
  return 'modified'
}

/**
 * The changed files put on the components: each file (relative to the workspace's folder; an
 * absolute path is outside it and unmapped) on the component whose paths match it, in any diagram.
 */
export function buildChangelog(map: ArchitectureMap, files: readonly ChangelogFile[]): Changelog {
  const byComponent = new Map<string, ChangelogFile[]>()
  const unmapped: ChangelogFile[] = []
  let added = 0
  let removed = 0
  for (const file of files) {
    added += file.added
    removed += file.removed
    const id = file.path.startsWith('/') ? null : componentForPath(map, file.path)
    if (id === null) unmapped.push(file)
    else byComponent.set(id, [...(byComponent.get(id) ?? []), file])
  }
  const components = [...byComponent.entries()]
    .map(([id, list]) => ({
      id,
      change: changeOf(list),
      files: [...list].sort((a, b) => b.added + b.removed - (a.added + a.removed)),
      added: list.reduce((n, f) => n + f.added, 0),
      removed: list.reduce((n, f) => n + f.removed, 0)
    }))
    .sort((a, b) => b.added + b.removed - (a.added + a.removed) || b.files.length - a.files.length)
  return { components, unmapped, files: files.length, added, removed }
}

/**
 * The components a changelog lights on `diagram`: a component changed itself, or holds (through
 * its drilldowns) a changed component of a deeper diagram, which shows as its own change.
 */
export function changesOnDiagram(
  diagram: Diagram,
  diagrams: readonly Diagram[],
  changelog: Changelog
): Map<string, ComponentChange> {
  const changed = new Map(changelog.components.map((c) => [c.id, c.change]))
  const byId = new Map(diagrams.map((d) => [d.id, d]))
  const shown = new Map<string, ComponentChange>()
  const inside = (diagramId: string, seen: Set<string>): ComponentChange[] => {
    if (seen.has(diagramId)) return []
    seen.add(diagramId)
    const child = byId.get(diagramId)
    if (!child) return []
    return child.components.flatMap((c) => [
      ...(changed.has(c.id) ? [changed.get(c.id) as ComponentChange] : []),
      ...c.drilldowns.flatMap((d) => inside(d, seen))
    ])
  }
  for (const component of diagram.components) {
    const own = changed.get(component.id)
    const deeper = component.drilldowns.flatMap((d) => inside(d, new Set([diagram.id])))
    const all = [...(own ? [own] : []), ...deeper]
    if (all.length === 0) continue
    shown.set(
      component.id,
      all.every((c) => c === 'added')
        ? 'added'
        : all.every((c) => c === 'removed')
          ? 'removed'
          : 'modified'
    )
  }
  return shown
}

/** What a changelog's scope is: one prompt or the whole session of a card's agent. */
export type ChangelogScope = { kind: 'prompt'; number: number } | { kind: 'session' }

/** The key a written changelog is saved under: the session and the scope. */
export function changelogKey(sessionId: string, scope: ChangelogScope): string {
  const session = sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
  return `${session}-${scope.kind === 'session' ? 'all' : `p${scope.number}`}`
}

/**
 * What kind of change one is, for a reader who never opens the code: something new, a change
 * in how the product behaves or decides, in how it looks, in how its parts are arranged or talk,
 * in its data, a fix, something taken away, or work with no effect a user or the design sees.
 */
export const CHANGE_KINDS = [
  'feature',
  'behavior',
  'interface',
  'architecture',
  'data',
  'fix',
  'removal',
  'internal'
] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]

/** One thing that changed, in words: no file names, identifiers or line counts. */
export interface NarrativeChange {
  kind: ChangeKind
  /** A few words: what is different now. */
  title: string
  /** What it means: 1 to 3 sentences. */
  what: string
  /** The components it touches, by id. */
  components: string[]
}

/** The agent's written changelog: the words beside the marked diagram. */
export interface ChangelogNarrative {
  title: string
  summary: string
  /** What changed, most important first. */
  changes: NarrativeChange[]
  components: { id: string; change?: ComponentChange; what: string }[]
  highlights: string[]
  risks: string[]
  followUps: string[]
  /** When it was saved, ms. */
  writtenAt: number
}

const lines = (raw: unknown, max: number): string[] =>
  (Array.isArray(raw) ? raw : [])
    .map((l) => text(l, 400))
    .filter((l): l is string => l !== undefined)
    .slice(0, max)

export function parseNarrative(raw: unknown, writtenAt: number): Checked<ChangelogNarrative> {
  if (!isRecord(raw)) return { ok: false, error: 'the changelog is not a JSON object' }
  const title = text(raw.title, 120)
  const summary = text(raw.summary, 2000)
  if (!title || !summary) return { ok: false, error: 'the changelog needs a title and a summary' }
  const components = (Array.isArray(raw.components) ? raw.components : [])
    .filter(isRecord)
    .flatMap((c) => {
      const what = text(c.what, 600)
      if (typeof c.id !== 'string' || !what) return []
      const change = ['added', 'modified', 'removed'].includes(c.change as string)
        ? (c.change as ComponentChange)
        : undefined
      return [{ id: c.id, what, ...(change && { change }) }]
    })
    .slice(0, MAX_COMPONENTS)
  const changes = (Array.isArray(raw.changes) ? raw.changes : [])
    .filter(isRecord)
    .flatMap((c): NarrativeChange[] => {
      const itemTitle = text(c.title, 120)
      const what = text(c.what, 800)
      if (!itemTitle || !what) return []
      return [
        {
          kind: (CHANGE_KINDS as readonly string[]).includes(c.kind as string)
            ? (c.kind as ChangeKind)
            : 'internal',
          title: itemTitle,
          what,
          components: (Array.isArray(c.components) ? c.components : [])
            .filter((id): id is string => typeof id === 'string' && id.length <= 80)
            .slice(0, 12)
        }
      ]
    })
    .slice(0, 30)
  return {
    ok: true,
    value: {
      title,
      summary,
      changes,
      components,
      highlights: lines(raw.highlights, 12),
      risks: lines(raw.risks, 12),
      followUps: lines(raw.followUps, 12),
      writtenAt
    }
  }
}

/** A saved narrative read back; null when it isn't one. */
export function readNarrative(raw: unknown): ChangelogNarrative | null {
  if (!isRecord(raw) || !isNum(raw.writtenAt)) return null
  const parsed = parseNarrative(raw, raw.writtenAt)
  return parsed.ok ? parsed.value : null
}

/** What a run of the architecture workflow starts from, as main prepared it. */
export interface ArchitectureRun {
  /** The run's work folder, holding the current diagram's sources when there is one. */
  work: string
  /** Where the run reads the project: Bikube's own checkout of the default branch, or the workspace folder outside git. */
  project: string
  /** What is drawn now: the default branch (null outside git) at this commit. */
  target: { branch: string | null; commit: string | null }
  /** The diagram there is: when and from which commit it was drawn; null for none. */
  base: { updatedAt: number; commit: string | null; branch: string | null } | null
  /** Commits and files between the diagram's commit and the target; null when unknown. */
  behind: number | null
  changedFiles: number | null
}

/** A branch name as the architecture workflow takes one: a plain ref, never an option. */
export const isBranchName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  // eslint-disable-next-line no-control-regex
  !/^[-.]|[\u0000-\u0020~^:?*[\\]|\.\.|@\{|\/$|\.lock$/.test(value)

/** How current the diagram is against the workspace's repository. */
export interface ArchitectureStatus {
  exists: boolean
  updatedAt: number | null
  /** Commits on HEAD since the diagram's commit; null when unknown (no git, or none recorded). */
  behind: number | null
  /** Files changed on the default branch since the diagram's commit; null when unknown. */
  changedFiles: number | null
  /** The branch the diagram is drawn from; absent outside git. */
  defaultBranch?: string
  /** The branch the workspace folder has checked out; absent outside git or detached. */
  currentBranch?: string
}

/** What the checked-out branch changed against the default branch, as git has it. */
export interface BranchChanges {
  /** The checked-out branch. */
  branch: string
  /** The default branch it is compared with. */
  base: string
  /** Where the two parted. */
  mergeBase: string
  /** The branch's tip. */
  head: string
  /** Commits on the branch since they parted. */
  commits: number
  /** Every file different from where they parted, uncommitted and new files included. */
  files: ChangelogFile[]
}

/** The key a branch's written changelog is saved under: the branch and its tip. */
export function branchChangelogKey(branch: string, head: string): string {
  const name = branch.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 80)
  return `b-${name}-${head.slice(0, 10)}`
}

/** Whether the diagram should be brought up to date: none yet, or the code moved since. */
export function isStale(status: ArchitectureStatus, now: number): boolean {
  if (!status.exists) return true
  if (status.changedFiles !== null) return status.changedFiles > 0
  // Outside git: a week old.
  return status.updatedAt === null || now - status.updatedAt > 7 * 24 * 60 * 60 * 1000
}
