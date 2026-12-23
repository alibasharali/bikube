import { describe, expect, it } from 'vitest'
import { buildChangelog } from './architecture'
import {
  changelogPayload,
  contentBox,
  fitTransform,
  routeMiddle,
  routePath,
  zoomAbout,
  type Box
} from './architecture-draw'

describe('routePath', () => {
  it('draws straight runs and rounds each corner', () => {
    expect(
      routePath([
        [0, 0],
        [100, 0]
      ])
    ).toBe('M0 0 L100 0')
    expect(
      routePath(
        [
          [0, 0],
          [100, 0],
          [100, 50]
        ],
        8
      )
    ).toBe('M0 0 L92 0 Q100 0 100 8 L100 50')
    // A corner never takes more than half of a short run.
    expect(
      routePath(
        [
          [0, 0],
          [6, 0],
          [6, 50]
        ],
        8
      )
    ).toBe('M0 0 L3 0 Q6 0 6 3 L6 50')
    expect(routePath([])).toBe('')
  })

  it('finds the middle of the longest run for a label', () => {
    expect(
      routeMiddle([
        [0, 0],
        [10, 0],
        [10, 100]
      ])
    ).toEqual([10, 50])
  })
})

describe('fitTransform and zoomAbout', () => {
  it('centres the diagram in its box, never over 1.25×', () => {
    const box = (width: number, height: number, x = 0, y = 0): Box => ({ x, y, width, height })
    expect(fitTransform(box(1000, 500), 600, 400, 50)).toEqual({ x: 50, y: 75, k: 0.5 })
    expect(fitTransform(box(1000, 500, 100, 40), 600, 400, 50)).toEqual({ x: 0, y: 55, k: 0.5 })
    expect(fitTransform(box(100, 100), 1000, 1000).k).toBe(1.25)
    expect(fitTransform(box(100, 100), 0, 0)).toEqual({ x: 0, y: 0, k: 1 })
    expect(contentBox([box(10, 10, 40, 50), box(100, 20, 200, 10)], box(999, 999))).toEqual({
      x: 40,
      y: 10,
      width: 260,
      height: 50
    })
    expect(contentBox([], box(5, 5))).toEqual(box(5, 5))
  })

  it('zooms about a point, within its limits', () => {
    const zoomed = zoomAbout({ x: 0, y: 0, k: 1 }, 2, 100, 100)
    expect(zoomed).toEqual({ x: -100, y: -100, k: 2 })
    expect(zoomAbout(zoomed, 100, 0, 0).k).toBe(3)
    expect(zoomAbout(zoomed, 0.001, 0, 0).k).toBe(0.2)
  })
})

describe('changelogPayload', () => {
  it('names the key, the scope and each file with its component', () => {
    const changelog = buildChangelog(
      { stack: [], components: { api: { paths: ['src/api/'], tech: [] } } },
      [
        { path: 'src/api/a.ts', badge: 'Edited', added: 3, removed: 1 },
        { path: 'b.ts', from: 'a.ts', badge: 'Renamed', added: 0, removed: 0 }
      ]
    )
    expect(changelogPayload('s-p2', 'prompt #2 of "Card"', '/repo', changelog).split('\n')).toEqual(
      [
        'changelog s-p2',
        'Scope: prompt #2 of "Card"',
        'Folder the paths are relative to: /repo',
        'Changed files (2, +3 -1):',
        'Edited src/api/a.ts +3 -1 [api]',
        'Renamed a.ts -> b.ts [no component]'
      ]
    )
  })
})
