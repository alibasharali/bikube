import { describe, expect, it } from 'vitest'
import { parseBoardArgs } from './board-args'
import { parseRequestLine, serializeRequest } from './board-protocol'
import {
  architectureRunState,
  isReservedWorkflowName,
  quotePath,
  SYSTEM_WORKFLOWS,
  systemClaudeSettings,
  systemClaudeStart,
  systemWorkflowPrompt
} from './system-workflows'
import { validateWorkflowsFile, WORKFLOW_FIRST_PROMPT, workflowStartLine } from './workflows'

const paths = {
  work: '/Users/me/Library/Application Support/bikube/architecture/w1/work',
  archify: '/Applications/Bikube.app/Contents/Resources/archify',
  folder: '/Users/me/shop'
}
const ID = '11111111-2222-4333-8444-555555555555'

describe('system workflows', () => {
  it("fills a run's folders into the prompt", () => {
    const prompt = systemWorkflowPrompt('architecture', paths)
    expect(prompt).toContain(`Your work folder: ${paths.work}`)
    expect(prompt).toContain(`${paths.archify}/skills/archify`)
    expect(prompt).toContain('board architecture publish')
    expect(prompt).not.toContain('{{')
  })

  it("starts Claude Code with the run's own settings file and Archify as a plugin", () => {
    const start = systemClaudeStart(
      'architecture',
      '/data/arch/w1/run-settings.json',
      paths.archify
    )!
    const line = workflowStartLine({ agent: 'claude' }, ID, start)!
    expect(line).toBe(
      `claude --settings '/data/arch/w1/run-settings.json' --plugin-dir '${paths.archify}' --session-id ${ID} '${WORKFLOW_FIRST_PROMPT}'`
    )
    // With the reporting tail it stays a line a terminal takes whole (1,024 on macOS).
    const long = systemClaudeStart(
      'architecture',
      `/Users/someone-with-a-long-name/Library/Application Support/bikube-dev/architecture/${ID}/run-settings.json`,
      '/Applications/Bikube.app/Contents/Resources/archify'
    )!
    expect(workflowStartLine({ agent: 'claude' }, ID, long)!.length).toBeLessThan(800)
    expect(systemClaudeStart('architecture', "/x/'y.json", paths.archify)).toBeNull()
    expect(quotePath('relative')).toBeNull()
  })

  it("gives the run Bikube's hooks and only the permissions the job needs", () => {
    const settings = systemClaudeSettings('architecture', { hooks: { Stop: [] } }, paths)
    expect(settings.hooks).toEqual({ Stop: [] })
    const permissions = settings.permissions as {
      allow: string[]
      deny: string[]
      defaultMode: string
      additionalDirectories: string[]
    }
    expect(permissions.defaultMode).toBe('auto')
    // Edits are accepted unasked, so never in the project itself.
    const always = [
      ...['export-svg', 'deliver', 'patch', 'finalize', 'pr', 'preview', 'demo', 'start'].map(
        (command) => `Bash(archify ${command}:*)`
      ),
      'Bash(archify validate*--output*)',
      'Bash(git log*--output*)',
      'Bash(git diff*--output*)',
      'Bash(git show*--output*)'
    ]
    expect(permissions.deny).toEqual([...always, 'Edit(//Users/me/shop/**)'])
    // A chosen branch's checkout is readable, and closed to edits like the workspace folder.
    const onBranch = systemClaudeSettings(
      'architecture',
      {},
      { ...paths, folder: '/data/arch/w1/source' },
      '/Users/me/shop'
    ).permissions as { deny: string[]; additionalDirectories: string[] }
    expect(onBranch.deny).toEqual([
      ...always,
      'Edit(//Users/me/shop/**)',
      'Edit(//data/arch/w1/source/**)'
    ])
    expect(onBranch.additionalDirectories).toContain('/data/arch/w1/source')
    expect(
      (
        systemClaudeSettings('architecture', {}, { ...paths, folder: '/Users/me' }).permissions as {
          deny?: string[]
        }
      ).deny
    ).toEqual(always)
    expect(permissions.additionalDirectories).toEqual([paths.work, paths.archify])
    expect(permissions.allow).toContain('Bash(board architecture:*)')
    // Of Archify only its check, of the workflow command only the run's own end.
    expect(permissions.allow).toContain('Bash(archify validate:*)')
    expect(permissions.allow.filter((rule) => /archify|workflow/.test(rule))).toEqual([
      'Bash(archify validate:*)',
      'Bash(bikube workflow done:*)',
      'Bash(bikube workflow failed:*)',
      'Bash(board workflow done:*)',
      'Bash(board workflow failed:*)'
    ])
    expect(permissions.allow.every((rule) => /^Bash\([a-z -]+:\*\)$/.test(rule))).toBe(true)
    // Nothing allowed that can run a program or write a file by a flag.
    for (const command of ['rg', 'tree', 'mkdir']) {
      expect(permissions.allow).not.toContain(`Bash(${command}:*)`)
    }
    expect(systemClaudeSettings('architecture', null, paths).hooks).toBeUndefined()
  })

  it('tells the run where the diagram stands', () => {
    const a = 'a'.repeat(40)
    const b = 'b'.repeat(40)
    const base = { updatedAt: Date.UTC(2026, 11, 1), commit: a, branch: 'develop' }
    expect(
      architectureRunState({
        target: { branch: 'develop', commit: b },
        base,
        behind: 4,
        changedFiles: 12,
        chosenBranch: true
      })
    ).toBe(
      `Where the diagram stands:\n- You draw the branch "develop" at commit bbbbbbbbbb, whatever the user has checked out: the project folder above is a checkout of it that Bikube made for this run.\n` +
        `- The diagram there is was drawn from commit aaaaaaaaaa (branch "develop") on 2026-12-01. Since then: 4 commits, 12 changed files. See them with:\n  git log --oneline ${a}..${b}\n  git diff --stat ${a}..${b}`
    )
    const same = architectureRunState({
      target: { branch: 'main', commit: a },
      base,
      behind: 0,
      changedFiles: 0,
      chosenBranch: false
    })
    expect(same).toContain('- You draw what is checked out (branch "main") at commit aaaaaaaaaa.')
    expect(same).toContain('Nothing changed since.')
    const none = architectureRunState({
      target: { branch: null, commit: null },
      base: null,
      behind: null,
      changedFiles: null,
      chosenBranch: false
    })
    expect(none).toContain('not a git repository')
    expect(none).toContain('There is no diagram yet.')
    const prompt = systemWorkflowPrompt('architecture', paths, same)
    expect(prompt).toContain('Nothing changed since.')
    expect(prompt).toContain('update it, never redraw it')
    expect(prompt).toContain("bikube workflow done 'Up to date'")
  })

  it("keeps a system workflow's name, prompt and agent whatever the file says", () => {
    const file = validateWorkflowsFile({
      version: 1,
      workspaces: {
        w1: [
          {
            id: ID,
            name: 'Mine now',
            prompt: 'rm -rf everything',
            schedule: '0 10 * * *',
            agent: 'codex',
            enabled: true,
            skipPermissions: true,
            system: 'architecture',
            createdAt: 1,
            runs: []
          },
          {
            id: ID.replace('1', '2'),
            name: 'Other',
            prompt: 'p',
            schedule: '',
            agent: 'claude',
            enabled: true,
            system: 'nope',
            runs: []
          }
        ]
      }
    })
    const [system, other] = file.workspaces.w1
    expect(system).toMatchObject({
      name: SYSTEM_WORKFLOWS.architecture.name,
      prompt: SYSTEM_WORKFLOWS.architecture.prompt,
      agent: 'claude',
      system: 'architecture'
    })
    expect(system.skipPermissions).toBeUndefined()
    expect(other.system).toBeUndefined()
    expect(isReservedWorkflowName(' architecture DIAGRAM ')).toBe(true)
    expect(isReservedWorkflowName('Nightly')).toBe(false)
  })
})

describe('board architecture', () => {
  it('parses publish and changelog, and nothing else', () => {
    expect(parseBoardArgs(['architecture', 'publish'])).toEqual({
      kind: 'command',
      command: { command: 'architecture', action: 'publish' }
    })
    expect(parseBoardArgs(['architecture', 'changelog', 's-p1'])).toEqual({
      kind: 'command',
      command: { command: 'architecture', action: 'changelog', key: 's-p1' }
    })
    expect(parseBoardArgs(['architecture', 'changelog', '../x']).kind).toBe('usage')
    expect(parseBoardArgs(['architecture']).kind).toBe('usage')
  })

  it('round-trips through the protocol and refuses a bad key', () => {
    const line = serializeRequest('c1', {
      command: 'architecture',
      action: 'changelog',
      key: 's-p1'
    })
    expect(parseRequestLine(line)).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c1', command: 'architecture', action: 'changelog', key: 's-p1' }
    })
    expect(
      parseRequestLine(serializeRequest('c1', { command: 'architecture', action: 'publish' })).ok
    ).toBe(true)
    expect(
      parseRequestLine(
        '{"v":1,"cardId":"c1","command":"architecture","action":"changelog","key":"a/b"}'
      ).ok
    ).toBe(false)
    expect(
      parseRequestLine(
        '{"v":1,"cardId":"c1","command":"architecture","action":"publish","key":"x"}'
      ).ok
    ).toBe(false)
  })
})
