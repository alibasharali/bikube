import { describe, expect, it } from 'vitest'
import { parseBoardAction, splitWords } from './board-action'
import { parseBoardArgs } from './board-args'
import { openTerminals } from './open-terminals'
import { shellCard } from './workspace-shells'
import { InMemoryWorkspaceStore } from './workspace-store'

describe('splitWords', () => {
  it('splits on whitespace and reads quotes and backslashes as a shell does', () => {
    expect(splitWords(`create  Todo 'Fix it' "say \\"hi\\"" a\\ b '' x'y'z`)).toEqual([
      'create',
      'Todo',
      'Fix it',
      'say "hi"',
      'a b',
      '',
      'xyz'
    ])
    expect(splitWords('  ')).toEqual([])
    expect(splitWords("open 'unclosed")).toBeNull()
  })

  it('expands nothing', () => {
    expect(splitWords('send c1 "$HOME `id` $(id)"')).toEqual(['send', 'c1', '$HOME `id` $(id)'])
  })
})

describe('parseBoardAction', () => {
  it('reads a board command, with or without the leading board', () => {
    expect(parseBoardAction('open c1')).toEqual({
      ok: true,
      command: { command: 'open', card: 'c1' }
    })
    expect(parseBoardAction("board move c1 'In Progress'")).toEqual({
      ok: true,
      command: { command: 'move', card: 'c1', column: 'In Progress' }
    })
    expect(parseBoardAction("palette run 'Open Settings'")).toMatchObject({
      ok: true,
      command: { command: 'palette', action: 'run', label: 'Open Settings' }
    })
    expect(parseBoardAction('workflow run Nightly')).toMatchObject({ ok: true })
  })

  it('gives create its description from --description', () => {
    expect(
      parseBoardAction(`create --agent claude --description 'Add a test.' Todo 'Test it'`)
    ).toEqual({
      ok: true,
      command: {
        command: 'create',
        column: 'Todo',
        title: 'Test it',
        agent: 'claude',
        description: 'Add a test.'
      }
    })
    expect(parseBoardAction('create Todo x --description').ok).toBe(false)
  })

  it.each([
    'list',
    'status . hi',
    'wait c1',
    'notify again',
    'palette list',
    'workflow done ok',
    'create --description-file - Todo x',
    'send c1 -',
    'open',
    '',
    "open 'c1"
  ])('refuses %j', (line) => {
    expect(parseBoardAction(line).ok).toBe(false)
  })
})

describe('board notify’s button options', () => {
  it('give each button its mode', () => {
    expect(
      parseBoardArgs([
        'notify',
        '--button',
        'Tests',
        'npm test',
        '--button-show',
        'Server',
        'npm run dev',
        '--button-board',
        'Open',
        'open c1',
        'Ready'
      ])
    ).toMatchObject({
      kind: 'notify',
      buttons: [
        { label: 'Tests', command: 'npm test' },
        { label: 'Server', command: 'npm run dev', mode: 'show' },
        { label: 'Open', command: 'open c1', mode: 'board' }
      ]
    })
  })
})

describe('a button’s background terminal', () => {
  it('ends with its command and stays out of the sidebar until opened', () => {
    const store = new InMemoryWorkspaceStore()
    const created = store.createWorkspace({ name: 'Proj', directory: '/tmp/proj' })
    if (!created.ok) throw new Error('no workspace')
    const id = created.value.id
    const added = store.createTemporaryShell(id, 'npm test', { background: true })
    expect(added.ok && added.value).toMatchObject({ temporary: true, background: true })
    const workspace = store.getState().workspaces[0]
    expect(shellCard(workspace, workspace.shells[0]).exitAfterStartup).toBe(true)
    const rows = (opened: boolean): number =>
      openTerminals(
        [workspace],
        () => true,
        () => undefined,
        () => opened
      ).filter((row) => row.kind === 'shell').length
    expect(rows(false)).toBe(0)
    expect(rows(true)).toBe(1)
    // A command `; exit` can't follow is refused; a shown terminal takes it.
    expect(store.createTemporaryShell(id, 'npm run dev &', { background: true }).ok).toBe(false)
    expect(store.createTemporaryShell(id, 'npm run dev &').ok).toBe(true)
  })
})
