/**
 * The extras: hooks and skills for Claude Code that ship with Bikube to help the user's own work,
 * each switched on per workspace (`Workspace.extras`), apart from the hooks Bikube itself needs
 * (`claude-hooks.ts`). Node-free: the renderer lists them; their files are in `resources/extras`
 * and `extras-store.ts` gives each workspace's Claude Code the ones that are on.
 * To add one: its file there, and its entry here.
 */
import type { AgentSetupSnapshot, DefinitionEntry, HookEntry } from './agent-setup-snapshot'

interface ExtraBase {
  /** Saved and synced: never change one that shipped. */
  id: string
  name: string
  description: string
}

export interface HookExtra extends ExtraBase {
  kind: 'hook'
  event: string
  matcher: string
  /** Its Python 3 script in `resources/extras/hooks`. */
  script: string
}

/** A skill's id is its folder in `resources/extras/skills`; Claude Code names it `bikube:<id>`. */
export interface SkillExtra extends ExtraBase {
  kind: 'skill'
}

export type Extra = HookExtra | SkillExtra

/** Seconds a hook extra may take. */
export const EXTRA_HOOK_TIMEOUT = 5

export const EXTRAS: readonly Extra[] = [
  {
    id: 'secret-guard',
    kind: 'hook',
    name: 'Secret guard',
    description: 'Claude asks before reading keys, environment files, tokens and other secrets',
    event: 'PreToolUse',
    matcher: 'Read|Grep|Bash',
    script: 'secret-guard.py'
  },
  {
    id: 'online-write-guard',
    kind: 'hook',
    name: 'Online write guard',
    description:
      'Claude asks before a command or MCP tool changes an online service, such as a cloud, a hosted repository or a deployment',
    event: 'PreToolUse',
    matcher: 'Bash|mcp__.*',
    script: 'online-write-guard.py'
  },
  {
    id: 'plan-cards',
    kind: 'skill',
    name: 'Plan as cards',
    description:
      'Splits a task into cards on the board, each with a description an agent can start on'
  },
  {
    id: 'handoff',
    kind: 'skill',
    name: 'Handoff',
    description: 'Writes down where the work stands, in a card another agent can continue from'
  }
]

const ID = /^[a-z0-9-]{1,60}$/

/** The extras in `raw`; one this version doesn't know stays, for a newer Bikube it syncs with. */
export function readExtras(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const ids = raw.filter((id): id is string => typeof id === 'string' && ID.test(id))
  return [...new Set(ids)].sort().slice(0, 100)
}

/** `ids` with `id` in or out. */
export const withExtra = (ids: readonly string[] = [], id: string, on: boolean): string[] =>
  readExtras(on ? [...ids, id] : ids.filter((other) => other !== id))

/** `snapshot` with the extras that are on listed among its hooks and skills, as Bikube's. */
export function withExtras(
  snapshot: AgentSetupSnapshot,
  ids: readonly string[] = []
): AgentSetupSnapshot {
  const source = { kind: 'bikube' } as const
  const hooks: HookEntry[] = []
  const skills: DefinitionEntry[] = []
  for (const extra of EXTRAS) {
    if (!ids.includes(extra.id)) continue
    if (extra.kind === 'hook') {
      const { event, matcher, script } = extra
      const command = `python3 ${script}`
      hooks.push({ event, matcher, command, timeout: EXTRA_HOOK_TIMEOUT, source, warnings: [] })
    } else {
      const { id, description } = extra
      skills.push({ name: `bikube:${id}`, description, file: '', source, warnings: [] })
    }
  }
  const isOwn = (hook: HookEntry): boolean => hook.source.kind === 'bikube'
  return {
    ...snapshot,
    hooks: [
      ...snapshot.hooks.filter(isOwn),
      ...hooks,
      ...snapshot.hooks.filter((hook) => !isOwn(hook))
    ],
    skills: [...snapshot.skills, ...skills]
  }
}
