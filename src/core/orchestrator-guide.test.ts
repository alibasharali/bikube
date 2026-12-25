import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ORCHESTRATOR_GUIDE,
  ORCHESTRATOR_INSTRUCTION_FILE,
  orchestratorGuide
} from './orchestrator-guide'

describe("the orchestrator's guide (#81 D12, D13)", () => {
  it('ships in the bin directory beside board, equal to its constant', () => {
    const bin = join(__dirname, '..', '..', 'resources', 'bin')
    expect(readFileSync(join(bin, ORCHESTRATOR_INSTRUCTION_FILE), 'utf8')).toBe(ORCHESTRATOR_GUIDE)
  })

  it('names the workspace and its folder, each where the template marks it', () => {
    const guide = orchestratorGuide('Proj', '/x/proj', '', true)
    expect(guide).toContain('Orchestrator of the Bikube workspace "Proj"')
    expect(guide).toContain('/x/proj')
    expect(guide).not.toMatch(/\{\{|\}\}/)
    // A name or folder holding `$&` or `{{FOLDER}}` is put in as written.
    expect(orchestratorGuide('A $& B', '/p/{{WORKSPACE}}', '', true)).toContain(
      'workspace "A $& B", whose folder is /p/{{WORKSPACE}}'
    )
  })

  it("quotes the workspace's name for the shell where a command names it, a ' included", () => {
    const guide = orchestratorGuide("Bob's app", '/x/proj', '', true)
    expect(guide).toContain('workspace "Bob\'s app"')
    expect(guide).toContain("board terminal --show --workspace 'Bob'\\''s app' 'npm run dev'")
    expect(orchestratorGuide('Proj', '/x', '', true)).toContain(
      "board terminal --show --workspace 'Proj' 'npm run dev'"
    )
    // A name holding a placeholder is put in as written there too.
    expect(orchestratorGuide('{{FOLDER}}', '/x', '', true)).toContain("--workspace '{{FOLDER}}'")
  })

  it("appends the user's instructions under their heading, and nothing when there are none (D13)", () => {
    const guide = orchestratorGuide('Proj', '/x/proj', 'Always use worktrees.', true)
    expect(guide).toBe(
      `${orchestratorGuide('Proj', '/x/proj', '', true)}\n## Your instructions\n\nAlways use worktrees.\n`
    )
    expect(orchestratorGuide('Proj', '/x/proj', '', true)).not.toContain('## Your instructions')
    expect(orchestratorGuide('Proj', '/x/proj', '', true).endsWith('\n')).toBe(true)
  })

  it('shows every board command it may run, each with an example (D12)', () => {
    for (const example of [
      'board workspaces',
      'board list',
      'board create ',
      'board rename ',
      'board move ',
      'board status . ',
      'board description ',
      'board describe ',
      'board guide',
      'board start ',
      'board open ',
      'board send ',
      'board wait ',
      'board reply ',
      'board terminal ',
      'board terminal --show ',
      'board shell list',
      'board shell create ',
      'board palette list',
      'board palette run ',
      'board post --kind plan ',
      'board messages'
    ]) {
      expect(ORCHESTRATOR_GUIDE).toContain(example)
    }
  })

  it("explains the item's examples (D12)", () => {
    expect(ORCHESTRATOR_GUIDE).toContain("board palette run 'Switch to workspace")
    expect(ORCHESTRATOR_GUIDE).toContain("board palette run 'Agent setup'")
    expect(ORCHESTRATOR_GUIDE).toContain('board create --worktree --description-file -')
    expect(ORCHESTRATOR_GUIDE).toMatch(
      /board create[^\n]*\n[^]*board start[^]*board wait[^]*board reply/
    )
  })

  it("leaves the message board's lines out while the workspace's board is off (#85 D21)", () => {
    const on = orchestratorGuide('Proj', '/x/proj', 'Mine.', true)
    const off = orchestratorGuide('Proj', '/x/proj', 'Mine.', false)
    for (const text of [
      'board messages',
      'board post',
      'Before handing out work',
      'message board'
    ]) {
      expect(on).toContain(text)
      expect(off).not.toContain(text)
    }
    // Only those lines go: the rest reads as before, with no blank lines left behind.
    const neighbours = [
      "  Example: board palette run 'Open Settings'\n\n## How to\n\n- Switch to another workspace",
      '## Your instructions\n\nMine.\n'
    ]
    for (const text of neighbours) expect(off).toContain(text)
    expect(off).not.toContain('\n\n\n')
    expect(on.length - off.length).toBeGreaterThan(900)
  })

  it('has no backslash, so it can be printed by any shell as it is', () => {
    expect(ORCHESTRATOR_GUIDE).not.toContain('\\')
  })
})
