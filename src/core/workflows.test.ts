import { describe, expect, it } from 'vitest'
import {
  checkWorkflow,
  cleanSummary,
  dueWorkflows,
  workflowRunId,
  workflowStartLine,
  WORKFLOW_FIRST_PROMPT,
  formatAgo,
  formatDuration,
  formatWorkflowsListing,
  formatUntil,
  isWorkflowRunId,
  missedWorkflows,
  MAX_WORKFLOW_RUNS,
  validateWorkflowsFile,
  withRun,
  type WorkflowInput,
  type Workflow
} from './workflows'

const ID = '11111111-2222-4333-8444-555555555555'
const input: WorkflowInput = {
  name: 'Nightly review',
  prompt: 'Review the open pull requests.',
  schedule: '0 9 * * *',
  agent: 'claude',
  enabled: true,
  skipPermissions: false
}
const workflow = (patch: Partial<Workflow> = {}): Workflow => ({
  id: ID,
  name: 'Nightly review',
  prompt: 'Review the open pull requests.',
  schedule: '0 9 * * *',
  agent: 'claude',
  enabled: true,
  createdAt: 1,
  runs: [],
  ...patch
})
const at = (h: number, mi = 0): number => new Date(2026, 2, 10, h, mi).getTime()

describe('checkWorkflow', () => {
  it('trims the name and schedule and keeps the prompt', () => {
    const checked = checkWorkflow(
      { ...input, name: '  Nightly   review ', schedule: ' 0  9 * * * ' },
      []
    )
    expect(checked).toEqual({ ok: true, value: { ...input, catchUp: false } })
  })

  it('refuses a missing or taken name, a bad schedule and an empty prompt, naming the field', () => {
    expect(checkWorkflow({ ...input, name: ' ' }, [])).toMatchObject({ ok: false, field: 'name' })
    expect(checkWorkflow(input, ['nightly REVIEW'])).toEqual({
      ok: false,
      field: 'name',
      message: 'A workflow with this name already exists'
    })
    expect(checkWorkflow({ ...input, schedule: '61 * * * *' }, [])).toMatchObject({
      ok: false,
      field: 'schedule'
    })
    expect(checkWorkflow({ ...input, prompt: ' \n' }, [])).toMatchObject({
      ok: false,
      field: 'prompt'
    })
  })

  it('skips permissions for Claude Code only', () => {
    const claude = checkWorkflow({ ...input, skipPermissions: true }, [])
    expect(claude.ok && claude.value.skipPermissions).toBe(true)
    const codex = checkWorkflow({ ...input, agent: 'codex', skipPermissions: true }, [])
    expect(codex.ok && codex.value.skipPermissions).toBe(false)
  })
})

describe('validateWorkflowsFile', () => {
  it('keeps valid workflows and drops anything malformed', () => {
    const run = { startedAt: 1, endedAt: 2, outcome: 'done', summary: 'ok\u0007 fine' }
    const file = validateWorkflowsFile({
      version: 1,
      workspaces: {
        w1: [
          { ...workflow(), runs: [run, { outcome: 'nope' }], skipPermissions: true },
          { ...workflow(), id: 'not-an-id' },
          { ...workflow(), id: ID },
          { ...workflow({ id: '21111111-2222-4333-8444-555555555555' }), name: 'nightly review' },
          {
            ...workflow({ id: '31111111-2222-4333-8444-555555555555' }),
            name: 'Other',
            agent: 'vim'
          }
        ],
        w2: 'nope',
        w3: []
      }
    })
    expect(file).toEqual({
      version: 1,
      workspaces: {
        w1: [
          {
            ...workflow(),
            skipPermissions: true,
            runs: [{ startedAt: 1, endedAt: 2, outcome: 'done', summary: 'ok fine' }]
          }
        ]
      }
    })
  })

  it('keeps when the schedule was last followed, and a workflow’s catch-up', () => {
    const file = validateWorkflowsFile({
      version: 1,
      lastSeen: 42,
      workspaces: { w1: [{ ...workflow(), catchUp: true }] }
    })
    expect(file).toEqual({
      version: 1,
      lastSeen: 42,
      workspaces: { w1: [{ ...workflow(), catchUp: true }] }
    })
    expect(validateWorkflowsFile({ version: 1, lastSeen: 'x', workspaces: {} })).toEqual({
      version: 1,
      workspaces: {}
    })
  })

  it('reads anything that is no workflows file as empty', () => {
    for (const raw of [undefined, null, 'x', { version: 2, workspaces: {} }, { version: 1 }]) {
      expect(validateWorkflowsFile(raw)).toEqual({ version: 1, workspaces: {} })
    }
  })
})

describe('runs', () => {
  it('keeps the newest runs first, at most the limit', () => {
    let e = workflow()
    for (let i = 0; i < MAX_WORKFLOW_RUNS + 3; i++) {
      e = withRun(e, { startedAt: i, endedAt: i + 1, outcome: 'done' })
    }
    expect(e.runs).toHaveLength(MAX_WORKFLOW_RUNS)
    expect(e.runs[0].startedAt).toBe(MAX_WORKFLOW_RUNS + 2)
  })

  it('cleans a summary to one line and cuts a long one', () => {
    expect(cleanSummary('  two\nlines\u001b[31m here ')).toBe('two lines [31m here')
    expect(Array.from(cleanSummary('x'.repeat(500)))).toHaveLength(300)
  })

  it('names a run terminal by its prefix', () => {
    expect(workflowRunId('abc')).toBe('workflow:abc')
    expect(isWorkflowRunId('workflow:abc')).toBe(true)
    expect(isWorkflowRunId('orchestrator:abc')).toBe(false)
  })
})

describe('workflowStartLine', () => {
  it('starts Claude Code fresh with Bikube’s hooks and the first prompt', () => {
    expect(workflowStartLine(workflow(), ID)).toBe(
      `claude --settings "$BIKUBE_CLAUDE_SETTINGS" --plugin-dir "$BIKUBE_EXTRAS" --session-id ${ID} '${WORKFLOW_FIRST_PROMPT}'`
    )
    expect(workflowStartLine(workflow({ skipPermissions: true }), ID)).toContain(
      `--session-id ${ID} --dangerously-skip-permissions '`
    )
    expect(workflowStartLine(workflow(), 'x; rm -rf /')).toBeNull()
  })

  it('passes a preset its prompt with its own option', () => {
    expect(workflowStartLine(workflow({ agent: 'codex' }), ID)).toBe(
      `codex '${WORKFLOW_FIRST_PROMPT}'`
    )
    expect(workflowStartLine(workflow({ agent: 'gemini' }), ID)).toBe(
      `gemini -i '${WORKFLOW_FIRST_PROMPT}'`
    )
  })

  it('has a first prompt any shell reads the same single-quoted', () => {
    expect(WORKFLOW_FIRST_PROMPT).not.toMatch(/['\\$]/)
  })
})

describe('dueWorkflows', () => {
  const daily = workflow()
  it('gives a workflow whose time came since the last look, once', () => {
    expect(dueWorkflows([daily], at(8, 59), at(9, 0))).toEqual([daily])
    expect(dueWorkflows([daily], at(9, 0), at(9, 1))).toEqual([])
    expect(dueWorkflows([daily], at(8), at(8, 59))).toEqual([])
  })

  it('runs once after a long sleep, and never while off', () => {
    const minutely = workflow({ schedule: '* * * * *' })
    expect(dueWorkflows([minutely], at(1), at(9))).toEqual([minutely])
    expect(dueWorkflows([workflow({ enabled: false })], at(8, 59), at(9, 0))).toEqual([])
  })
})

describe('missedWorkflows', () => {
  const daily = workflow({ catchUp: true, createdAt: at(1) })
  it('gives a catch-up workflow whose time passed while Bikube was closed', () => {
    expect(missedWorkflows([daily], at(8), at(10))).toEqual([daily])
    // Closed and opened again before its time, or after it already ran.
    expect(missedWorkflows([daily], at(7), at(8))).toEqual([])
    expect(missedWorkflows([daily], at(9, 30), at(10))).toEqual([])
  })

  it('never for a workflow that is off or not set to catch up', () => {
    expect(missedWorkflows([workflow({ createdAt: at(1) })], at(8), at(10))).toEqual([])
    expect(missedWorkflows([{ ...daily, enabled: false }], at(8), at(10))).toEqual([])
  })

  it('counts from the last run when that is later, and from its creation with no last look', () => {
    const ran = {
      ...daily,
      runs: [{ startedAt: at(9), endedAt: at(9, 1), outcome: 'done' as const }]
    }
    expect(missedWorkflows([ran], at(8), at(10))).toEqual([])
    expect(missedWorkflows([daily], undefined, at(10))).toEqual([daily])
    expect(missedWorkflows([{ ...daily, createdAt: at(9, 30) }], undefined, at(10))).toEqual([])
  })
})

describe('formatting', () => {
  it('prints durations and distances in time', () => {
    expect([42_000, 185_000, 3_720_000].map(formatDuration)).toEqual(['42s', '3m 5s', '1h 2m'])
    expect(formatUntil(at(9, 4), at(9))).toBe('in 4m')
    expect(formatUntil(at(9, 0), at(9))).toBe('in under a minute')
    expect(formatUntil(at(12), at(9))).toBe('in 3h')
    expect(formatAgo(at(9), at(9, 0))).toBe('just now')
    expect(formatAgo(at(9), at(9, 7))).toBe('7m ago')
    expect(formatAgo(at(9), at(11))).toBe('2h ago')
  })

  it('lists workflows as text and JSON', () => {
    const ran = workflow({
      runs: [{ startedAt: 1, endedAt: 2, outcome: 'failed', summary: 'no gh' }]
    })
    const off = workflow({ id: 'b', name: 'Other', enabled: false })
    const text = formatWorkflowsListing([ran, off], (id) => id === 'b', at(8), 'text')
    expect(text).toBe(
      `${ID}  Nightly review  [0 9 * * *]  on  last failed: no gh\n` +
        'b  Other  [0 9 * * *]  running  never ran\n'
    )
    expect(formatWorkflowsListing([], () => false, at(8), 'text')).toBe('No workflows.\n')
    const json = JSON.parse(formatWorkflowsListing([ran], () => false, at(8), 'json'))
    expect(json[0]).toMatchObject({
      id: ID,
      name: 'Nightly review',
      enabled: true,
      running: false,
      nextRun: new Date(at(9)).toISOString(),
      lastRun: { outcome: 'failed', summary: 'no gh' }
    })
  })
})
