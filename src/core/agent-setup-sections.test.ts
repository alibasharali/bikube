import { describe, expect, it } from 'vitest'
import {
  AGENT_SETUP_GROUPS,
  AGENT_SETUP_SECTIONS,
  adjacentSection,
  toggleCollapsedGroup
} from './agent-setup-sections'

describe('Agent setup sections (#68 D7)', () => {
  it('lists the sections in four groups, in order', () => {
    expect(AGENT_SETUP_GROUPS.map((g) => g.map((s) => s.label))).toEqual([
      ['Overview', 'Status', 'Stats'],
      ['Plugins', 'MCP servers', 'Extras'],
      ['Skills', 'Agents', 'Commands', 'Hooks'],
      ['Memory', 'Permissions', 'Sandbox', 'Config']
    ])
    expect(AGENT_SETUP_SECTIONS.map((s) => s.id)).toEqual([
      'overview',
      'status',
      'stats',
      'plugins',
      'mcp',
      'extras',
      'skills',
      'agents',
      'commands',
      'hooks',
      'memory',
      'permissions',
      'sandbox',
      'config'
    ])
  })

  it('steps to the next or previous section across groups, wrapping (AC19)', () => {
    let at = adjacentSection('overview', 1)
    at = adjacentSection(at, 1)
    expect(adjacentSection(at, 1)).toBe('plugins')
    expect(adjacentSection('plugins', -1)).toBe('stats')
    expect(adjacentSection('permissions', 1)).toBe('sandbox')
    expect(adjacentSection('sandbox', 1)).toBe('config')
    expect(adjacentSection('config', 1)).toBe('overview')
    expect(adjacentSection('overview', -1)).toBe('config')
  })
})

describe('Collapsed groups (#71 D9)', () => {
  it('collapses a group by section and name, and opens it again', () => {
    const none = new Set<string>()
    const hooks = toggleCollapsedGroup(none, 'hooks', 'PreToolUse')
    expect(none.size).toBe(0)
    expect(hooks.has('hooks\nPreToolUse')).toBe(true)
    // The same name in another section is another group.
    const both = toggleCollapsedGroup(hooks, 'config', 'PreToolUse')
    expect([...both].sort()).toEqual(['config\nPreToolUse', 'hooks\nPreToolUse'])
    expect([...toggleCollapsedGroup(both, 'hooks', 'PreToolUse')]).toEqual(['config\nPreToolUse'])
  })
})
