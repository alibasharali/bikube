/**
 * Geometry and text the architecture view draws with: a connection's route as an SVG path with
 * rounded corners, the transform that fits a diagram in its box, zooming about a point, and the
 * payload that asks the architecture workflow for a written changelog. Node- and DOM-free.
 */
import type { Changelog, ChangelogFile, Point } from './architecture'

/** `points` as an SVG path: straight runs joined by corners of at most `radius`. */
export function routePath(points: readonly Point[], radius = 8): string {
  if (points.length === 0) return ''
  const [first, ...rest] = points
  let path = `M${first[0]} ${first[1]}`
  for (let i = 0; i < rest.length; i++) {
    const [x, y] = rest[i]
    const next = rest[i + 1]
    if (!next) {
      path += ` L${x} ${y}`
      break
    }
    const [px, py] = i === 0 ? first : rest[i - 1]
    const before = Math.hypot(x - px, y - py)
    const after = Math.hypot(next[0] - x, next[1] - y)
    const r = Math.min(radius, before / 2, after / 2)
    if (r < 0.5) {
      path += ` L${x} ${y}`
      continue
    }
    const ax = x - ((x - px) / before) * r
    const ay = y - ((y - py) / before) * r
    const bx = x + ((next[0] - x) / after) * r
    const by = y + ((next[1] - y) / after) * r
    path += ` L${round(ax)} ${round(ay)} Q${x} ${y} ${round(bx)} ${round(by)}`
  }
  return path
}

const round = (n: number): number => Math.round(n * 100) / 100

/** Where a label sits when Archify gave no place: the middle of the route's longest run. */
export function routeMiddle(points: readonly Point[]): Point {
  let best: Point = points[0] ?? [0, 0]
  let longest = -1
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i]
    const [bx, by] = points[i + 1]
    const length = Math.hypot(bx - ax, by - ay)
    if (length > longest) {
      longest = length
      best = [(ax + bx) / 2, (ay + by) / 2]
    }
  }
  return best
}

export interface ViewTransform {
  x: number
  y: number
  k: number
}

export const MIN_ZOOM = 0.2
export const MAX_ZOOM = 3

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** The box around everything drawn (Archify's view box keeps wide margins around it). */
export function contentBox(boxes: readonly Box[], fallback: Box): Box {
  if (boxes.length === 0) return fallback
  const left = Math.min(...boxes.map((b) => b.x))
  const top = Math.min(...boxes.map((b) => b.y))
  const right = Math.max(...boxes.map((b) => b.x + b.width))
  const bottom = Math.max(...boxes.map((b) => b.y + b.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Below this zoom the diagram is drawn for distance: larger labels, no second lines. */
export const FAR_ZOOM = 0.72

/** The transform that centres `content` in a `boxW`×`boxH` box, never over 1.25×. */
export function fitTransform(
  content: Box,
  boxW: number,
  boxH: number,
  padding = 28
): ViewTransform {
  const { width, height } = content
  if (boxW <= 0 || boxH <= 0 || width <= 0 || height <= 0) return { x: 0, y: 0, k: 1 }
  const k = Math.max(
    MIN_ZOOM,
    Math.min(1.25, (boxW - padding * 2) / width, (boxH - padding * 2) / height)
  )
  return {
    x: (boxW - width * k) / 2 - content.x * k,
    y: (boxH - height * k) / 2 - content.y * k,
    k
  }
}

/** `transform` zoomed by `factor` about the box point (`px`, `py`), which stays where it is. */
export function zoomAbout(
  transform: ViewTransform,
  factor: number,
  px: number,
  py: number
): ViewTransform {
  const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, transform.k * factor))
  const ratio = k / transform.k
  return { x: px - (px - transform.x) * ratio, y: py - (py - transform.y) * ratio, k }
}

const MAX_PAYLOAD_FILES = 300

const fileLine = (file: ChangelogFile, component: string | null): string => {
  const name = file.from ? `${file.from} -> ${file.path}` : file.path
  const size =
    file.badge === 'New' || file.badge === 'Edited' ? ` +${file.added} -${file.removed}` : ''
  return `${file.badge} ${name}${size}${component ? ` [${component}]` : ' [no component]'}`
}

/**
 * What the architecture workflow's run is handed to write the changelog `key`: the scope in
 * words and each changed file with the component Bikube put it on.
 */
export function changelogPayload(
  key: string,
  scope: string,
  folder: string,
  changelog: Changelog
): string {
  const lines = [
    ...changelog.components.flatMap((c) => c.files.map((f) => fileLine(f, c.id))),
    ...changelog.unmapped.map((f) => fileLine(f, null))
  ]
  const shown = lines.slice(0, MAX_PAYLOAD_FILES)
  const more = lines.length - shown.length
  return [
    `changelog ${key}`,
    `Scope: ${scope}`,
    `Folder the paths are relative to: ${folder}`,
    `Changed files (${changelog.files}, +${changelog.added} -${changelog.removed}):`,
    ...shown,
    ...(more > 0 ? [`(+${more} more)`] : [])
  ].join('\n')
}
