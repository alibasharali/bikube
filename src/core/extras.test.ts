import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSetupSnapshot } from './agent-setup-snapshot'
import { EXTRAS, readExtras, withExtra, withExtras } from './extras'
import { ExtrasStore, parseExtras } from './extras-store'
import { validateWorkspaceState } from './saved-state'
import { startLine } from './startup-command'
import { InMemoryWorkspaceStore } from './workspace-store'

const shipped = resolve('resources/extras')
let root: string
let store: ExtrasStore
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bikube-extras-'))
  store = new ExtrasStore(root, shipped)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const dir = (id: string): string => store.shellVars(id)['BIKUBE_EXTRAS']!

/** The workspace's guards' commands, as its plugin's `hooks.json` has them. */
function commands(id: string): string[] {
  const { hooks } = JSON.parse(readFileSync(join(dir(id), 'hooks/hooks.json'), 'utf8')) as {
    hooks: { PreToolUse: { hooks: { command: string }[] }[] }
  }
  return hooks.PreToolUse.map((group) => group.hooks[0]!.command)
}

/** `sh` here, and `dash`, which it is on Debian and Ubuntu: they differ on a background job's stdin. */
const shells = ['/bin/sh', '/bin/dash'].filter((shell) => existsSync(shell))

/** What the workspace's hooks for a Bash `command` print, run as Claude Code runs a plugin's. */
const guards = (id: string, command: string, shell = '/bin/sh'): string =>
  commands(id)
    .map((hook) =>
      execFileSync(shell, ['-c', hook], {
        env: { PATH: process.env['PATH'], CLAUDE_PLUGIN_ROOT: dir(id) },
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
        encoding: 'utf8'
      })
    )
    .join('')

describe("a workspace's plugin folder", () => {
  it('runs only the guards switched on, following each switch at once', () => {
    store.apply({ a: ['secret-guard'], b: ['online-write-guard'], c: [] })
    expect(guards('a', 'cat server.pem')).toContain('"permissionDecision": "ask"')
    expect(guards('a', 'npm publish')).toBe('')
    expect(guards('b', 'npm publish')).toContain('"permissionDecision": "ask"')
    expect(guards('b', 'cat server.pem')).toBe('')
    expect(guards('c', 'npm publish; cat server.pem')).toBe('')
    store.apply({ a: [], b: ['online-write-guard'], c: ['secret-guard'] })
    expect(guards('a', 'cat server.pem')).toBe('')
    expect(guards('c', 'cat server.pem')).toContain('ask')
    expect(guards('b', 'ls')).toBe('')
  })

  it.each(shells)(
    'exits at once in %s while switched off, its input read or never ended',
    async (shell) => {
      store.apply({ a: [] })
      expect(guards('a', 'x'.repeat(1_000_000), shell)).toBe('')
      for (const command of commands('a')) {
        const hook = spawn(shell, ['-c', command], {
          env: { PATH: process.env['PATH'], CLAUDE_PLUGIN_ROOT: dir('a') }
        })
        const code = await new Promise((done) => hook.on('exit', done))
        hook.stdin.end()
        expect(code).toBe(0)
      }
    }
  )

  it('holds only the skills switched on, and goes with its workspace', () => {
    store.apply({ a: ['handoff'], b: ['plan-cards'] })
    expect(existsSync(join(dir('a'), 'skills/handoff/SKILL.md'))).toBe(true)
    expect(existsSync(join(dir('a'), 'skills/plan-cards'))).toBe(false)
    store.apply({ a: [] })
    expect(existsSync(join(dir('a'), 'skills/handoff'))).toBe(false)
    expect(existsSync(dir('b'))).toBe(false)
  })

  it('takes any workspace id, one never stopping the others, and stays in its folder', () => {
    expect(store.shellVars(undefined)).toEqual({})
    const odd = '../x y/é'
    store.apply(parseExtras({ [odd]: ['secret-guard'], a: ['secret-guard'] })!)
    expect(dirname(dir(odd))).toBe(join(root, 'extras'))
    for (const id of [odd, 'a']) expect(guards(id, 'cat server.pem')).toContain('ask')
    expect(parseExtras([])).toBeNull()
    expect(parseExtras({ a: ['handoff', '../y', 3] })).toEqual({ a: ['handoff'] })
  })
})

it('every extra ships its file, a skill named as its folder', () => {
  for (const extra of EXTRAS) {
    if (extra.kind === 'hook') {
      expect(existsSync(join(shipped, 'hooks', extra.script))).toBe(true)
    } else {
      const text = readFileSync(join(shipped, 'skills', extra.id, 'SKILL.md'), 'utf8')
      expect(text).toContain(`\nname: ${extra.id}\n`)
    }
  }
})

it('a list keeps an id it does not know and drops what is not one', () => {
  expect(readExtras(['z-new', 'handoff', 'handoff', 'No!', 1])).toEqual(['handoff', 'z-new'])
  expect(readExtras('handoff')).toEqual([])
  expect(withExtra(['handoff'], 'secret-guard', true)).toEqual(['handoff', 'secret-guard'])
  expect(withExtra(['handoff'], 'handoff', false)).toEqual([])
})

it('a workspace is made with extras, saved, and has no key with none on', () => {
  const workspaces = new InMemoryWorkspaceStore()
  const made = workspaces.createWorkspace({ name: 'A', directory: '/a', extras: ['handoff'] })
  if (!made.ok) throw new Error('not made')
  const saved = validateWorkspaceState(JSON.parse(JSON.stringify(workspaces.getState())))
  expect(saved.ok && saved.value.workspaces[0]!.extras).toEqual(['handoff'])
  workspaces.updateWorkspace(made.value.id, { name: 'B' })
  expect(workspaces.getState().workspaces[0]!.extras).toEqual(['handoff'])
  workspaces.updateWorkspace(made.value.id, { extras: [] })
  expect(workspaces.getState().workspaces[0]).not.toHaveProperty('extras')
})

it('lists what is on among the hooks and skills, as Bikube’s', () => {
  const snapshot = { hooks: [], skills: [] } as unknown as AgentSetupSnapshot
  const shown = withExtras(snapshot, ['handoff', 'secret-guard'])
  expect(shown.hooks.map((h) => [h.matcher, h.source.kind])).toEqual([['Read|Grep|Bash', 'bikube']])
  expect(shown.skills.map((s) => s.name)).toEqual(['bikube:handoff'])
})

it('an SSH card starts without the extras', () => {
  const card = {
    startup: { kind: 'claude' as const },
    agentSessionId: '0b0e1b1c-1111-4111-8111-111111111111',
    claudeStarted: false
  }
  expect(startLine(card)).toContain('--plugin-dir "$BIKUBE_EXTRAS"')
  expect(startLine({ ...card, host: 'dev' })).not.toContain('--plugin-dir')
})
