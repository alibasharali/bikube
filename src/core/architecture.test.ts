import { describe, expect, it } from 'vitest'
import {
  buildChangelog,
  changelogKey,
  changesOnDiagram,
  componentForPath,
  drilldownId,
  folderKey,
  isStale,
  mergeArchitecture,
  parseArchitectureMap,
  parseNarrative,
  pathMatches,
  readDiagrams,
  type ArchitectureMap,
  type ChangelogFile,
  type Diagram
} from './architecture'

const source = {
  schema_version: 1,
  diagram_type: 'architecture',
  meta: { title: 'Shop', output: 'shop.html' },
  components: [
    { id: 'web', type: 'frontend', label: 'Web', sublabel: 'React', explanation: 'The site.' },
    {
      id: 'api',
      type: 'backend',
      label: 'API',
      drilldowns: [{ href: 'api.html', label: 'Inside the API' }]
    },
    { id: 'db', type: 'database', label: 'DB' }
  ],
  connections: [
    { id: 'calls', from: 'web', to: 'api', label: 'HTTPS' },
    { from: 'api', to: 'db', label: 'SQL', variant: 'dashed' }
  ],
  cards: [{ title: 'Edge', items: ['CDN in front'] }]
}

const layout = {
  ok: true,
  viewBox: [600, 200],
  components: [
    { id: 'web', type: 'frontend', label: 'Web', x: 10, y: 20, width: 120, height: 60 },
    { id: 'api', type: 'backend', label: 'API', x: 200, y: 20, width: 120, height: 60 },
    { id: 'db', type: 'database', label: 'DB', x: 400, y: 20, width: 120, height: 60 }
  ],
  boundaries: [
    {
      kind: 'region',
      label: 'Cloud',
      x: 180,
      y: 0,
      width: 360,
      height: 100,
      wraps: ['api', 'db', 'x']
    }
  ],
  connections: [
    {
      from: 'web',
      to: 'api',
      label: 'HTTPS',
      variant: 'default',
      points: [
        [130, 50],
        [200, 50]
      ],
      labelAt: [165, 40]
    },
    {
      from: 'api',
      to: 'db',
      label: 'SQL',
      variant: 'dashed',
      points: [
        [320, 50],
        [400, 50]
      ]
    },
    {
      from: 'api',
      to: 'gone',
      points: [
        [0, 0],
        [1, 1]
      ]
    }
  ]
}

const merged = (): Diagram => {
  const result = mergeArchitecture('main', source, layout)
  if (!result.ok) throw new Error(result.error)
  return result.value
}

describe('mergeArchitecture', () => {
  it("takes geometry from Archify's layout and words from the source", () => {
    const diagram = merged()
    expect(diagram).toMatchObject({ id: 'main', title: 'Shop', width: 600, height: 200 })
    expect(diagram.components[0]).toMatchObject({
      id: 'web',
      type: 'frontend',
      sublabel: 'React',
      explanation: 'The site.',
      x: 10,
      width: 120,
      drilldowns: []
    })
    expect(diagram.components[1].drilldowns).toEqual(['api'])
    expect(diagram.cards).toEqual([{ title: 'Edge', items: ['CDN in front'] }])
  })

  it('keeps connections between known components, with ids by id or order', () => {
    const { connections, boundaries } = merged()
    expect(connections.map((c) => [c.id, c.variant, c.label])).toEqual([
      ['calls', 'default', 'HTTPS'],
      ['api->db#1', 'dashed', 'SQL']
    ])
    expect(connections[0].labelAt).toEqual([165, 40])
    expect(boundaries[0].wraps).toEqual(['api', 'db'])
  })

  it('refuses what is no architecture diagram or has no layout', () => {
    expect(mergeArchitecture('main', { diagram_type: 'workflow' }, layout).ok).toBe(false)
    expect(mergeArchitecture('main', source, { ok: false }).ok).toBe(false)
    expect(mergeArchitecture('main', source, { ...layout, components: [] }).ok).toBe(false)
  })
})

describe('readDiagrams', () => {
  it('drops drilldowns to diagrams that are not there and names each child its parent', () => {
    const child = {
      ...merged(),
      id: 'api',
      components: [{ ...merged().components[2], id: 'pool' }]
    }
    const both = readDiagrams([child, merged()])
    expect(both.map((d) => d.id)).toEqual(['main', 'api'])
    expect(both[1].parent).toBe('main')
    expect(readDiagrams([merged()])[0].components[1].drilldowns).toEqual([])
    expect(readDiagrams([{ id: 'x' }, 3, null])).toEqual([])
  })
})

describe('drilldownId', () => {
  it("reads Archify's child page or source name", () => {
    expect(drilldownId('api.html')).toBe('api')
    expect(drilldownId('api.architecture.json')).toBe('api')
    expect(drilldownId('api.html?theme=dark#x')).toBe('api')
    expect(drilldownId('../api.html')).toBeNull()
    expect(drilldownId('https://x/api.html')).toBeNull()
  })
})

const map: ArchitectureMap = {
  stack: [],
  components: {
    web: { paths: ['src/web/'], tech: [] },
    api: { paths: ['src/api/', 'supabase/functions/**'], tech: [] },
    auth: { paths: ['src/api/auth/', 'src/*/login.ts'], tech: [] },
    db: { paths: ['schema.sql'], tech: [] }
  }
}

describe('paths', () => {
  it('matches folders, files and wildcards within a name', () => {
    expect(pathMatches('src/api/', 'src/api/x/y.ts')).toBe(true)
    expect(pathMatches('src/api', 'src/api/x.ts')).toBe(true)
    expect(pathMatches('src/api', 'src/apix/x.ts')).toBe(false)
    expect(pathMatches('schema.sql', 'schema.sql')).toBe(true)
    expect(pathMatches('src/*/login.ts', 'src/web/login.ts')).toBe(true)
    expect(pathMatches('src/*/login.ts', 'src/a/b/login.ts')).toBe(false)
    expect(pathMatches('supabase/functions/**', 'supabase/functions/a/index.ts')).toBe(true)
  })

  it('puts a path on the component with the most specific match', () => {
    expect(componentForPath(map, 'src/api/routes.ts')).toBe('api')
    expect(componentForPath(map, 'src/api/auth/jwt.ts')).toBe('auth')
    expect(componentForPath(map, './src/web/login.ts')).toBe('auth')
    expect(componentForPath(map, 'README.md')).toBeNull()
    expect(componentForPath(map, 'src/api/auth/jwt.ts', new Set(['api']))).toBe('api')
  })
})

describe('parseArchitectureMap', () => {
  it('keeps known components and safe relative paths', () => {
    const parsed = parseArchitectureMap(
      {
        summary: ' A shop. ',
        stack: ['React', 7, 'Postgres'],
        components: {
          web: {
            paths: ['./src/web/', '/etc/passwd', '../up', 'a\\b'],
            tech: ['React'],
            runsOn: 'Vercel'
          },
          ghost: { paths: ['x/'] }
        }
      },
      new Set(['web'])
    )
    expect(parsed).toEqual({
      summary: 'A shop.',
      stack: ['React', 'Postgres'],
      components: { web: { paths: ['src/web/', 'a/b'], tech: ['React'], runsOn: 'Vercel' } }
    })
    expect(parseArchitectureMap(null, new Set())).toEqual({ stack: [], components: {} })
  })
})

const file = (
  path: string,
  badge: ChangelogFile['badge'],
  added = 0,
  removed = 0
): ChangelogFile => ({
  path,
  badge,
  added,
  removed
})

describe('buildChangelog', () => {
  it('puts files on components, most changed first, the rest unmapped', () => {
    const changelog = buildChangelog(map, [
      file('src/web/a.tsx', 'New', 10),
      file('src/web/b.tsx', 'New', 5),
      file('src/api/x.ts', 'Edited', 40, 2),
      file('schema.sql', 'Deleted'),
      file('README.md', 'Edited', 1, 1),
      file('/outside/x.ts', 'Edited', 3)
    ])
    expect(changelog.components.map((c) => [c.id, c.change, c.added, c.removed])).toEqual([
      ['api', 'modified', 40, 2],
      ['web', 'added', 15, 0],
      ['db', 'removed', 0, 0]
    ])
    expect(changelog.unmapped.map((f) => f.path)).toEqual(['README.md', '/outside/x.ts'])
    expect(changelog).toMatchObject({ files: 6, added: 59, removed: 3 })
  })

  it('lights a component whose layer holds a changed one', () => {
    const main = readDiagrams([
      merged(),
      {
        ...merged(),
        id: 'api',
        components: [{ ...merged().components[2], id: 'auth' }],
        connections: []
      }
    ])
    const changelog = buildChangelog(map, [file('src/api/auth/jwt.ts', 'New', 3)])
    expect([...changesOnDiagram(main[0], main, changelog)]).toEqual([['api', 'added']])
    expect([...changesOnDiagram(main[1], main, changelog)]).toEqual([['auth', 'added']])
  })
})

describe('changelog narrative', () => {
  it('needs a title and a summary, and cleans the rest', () => {
    expect(parseNarrative({ title: 'x' }, 1).ok).toBe(false)
    const parsed = parseNarrative(
      {
        title: 'Adds login',
        summary: 'Users can sign in.',
        changes: [
          {
            kind: 'feature',
            title: 'Sign-in',
            what: 'Users can sign in.',
            components: ['auth', 7]
          },
          { kind: 'nonsense', title: 'Tidying', what: 'No effect.' },
          { kind: 'fix', title: 'No words' }
        ],
        components: [{ id: 'auth', change: 'added', what: 'New.' }, { id: 'x' }, 4],
        risks: ['Tokens', 3]
      },
      42
    )
    expect(parsed).toEqual({
      ok: true,
      value: {
        title: 'Adds login',
        summary: 'Users can sign in.',
        changes: [
          { kind: 'feature', title: 'Sign-in', what: 'Users can sign in.', components: ['auth'] },
          { kind: 'internal', title: 'Tidying', what: 'No effect.', components: [] }
        ],
        components: [{ id: 'auth', what: 'New.', change: 'added' }],
        highlights: [],
        risks: ['Tokens'],
        followUps: [],
        writtenAt: 42
      }
    })
  })

  it('keys a changelog by session and scope', () => {
    const id = '0123abcd-0000-4000-8000-000000000000'
    expect(changelogKey(id, { kind: 'session' })).toBe(`${id}-all`)
    expect(changelogKey(id, { kind: 'prompt', number: 3 })).toBe(`${id}-p3`)
  })
})

describe('folderKey and isStale', () => {
  it('uses a plain id as the folder, else a stable hash', () => {
    expect(folderKey('abc-123')).toBe('abc-123')
    expect(folderKey('a/b')).toMatch(/^h-[0-9a-f]{16}$/)
    expect(folderKey('a/b')).toBe(folderKey('a/b'))
    expect(folderKey('a/b')).not.toBe(folderKey('a/c'))
  })

  it('is stale without a diagram, with changed files, or a week on outside git', () => {
    const day = 24 * 60 * 60 * 1000
    expect(isStale({ exists: false, updatedAt: null, behind: null, changedFiles: null }, 0)).toBe(
      true
    )
    expect(isStale({ exists: true, updatedAt: 0, behind: 0, changedFiles: 0 }, 30 * day)).toBe(
      false
    )
    expect(isStale({ exists: true, updatedAt: 0, behind: 2, changedFiles: 5 }, 1)).toBe(true)
    expect(isStale({ exists: true, updatedAt: 0, behind: null, changedFiles: null }, day)).toBe(
      false
    )
    expect(isStale({ exists: true, updatedAt: 0, behind: null, changedFiles: null }, 8 * day)).toBe(
      true
    )
  })
})
