/**
 * Gives each workspace's Claude Code its extras (`extras.ts`): a Claude Code plugin folder per
 * workspace, `<userData>/extras/<sha256 of the workspace id>`, named by `BIKUBE_EXTRAS` in the workspace's local
 * terminals and passed as `--plugin-dir`. The files are copies, since an AppImage's own folder is
 * gone once it quits.
 *
 * Claude Code reads a plugin when a session starts, so every hook is in it and first looks for its
 * `on/<id>` file: switching a guard applies at once, in running sessions too. A skill's folder is
 * there only while it is on, which new sessions see.
 */
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { EXTRA_HOOK_TIMEOUT, EXTRAS, readExtras, type HookExtra } from './extras'

/** A workspace's folder name: the sha256 of its id, hex, so any id is a safe name. */
const folderName = (workspaceId: string): string =>
  createHash('sha256').update(workspaceId).digest('hex')

/** Each workspace's extras that are on, by its id. */
export type ExtrasByWorkspace = Record<string, string[]>

/** What the renderer sent, or null when it isn't that. */
export function parseExtras(value: unknown): ExtrasByWorkspace | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return Object.fromEntries(Object.entries(value).map(([id, ids]) => [id, readExtras(ids)]))
}

const hookExtras = EXTRAS.filter((extra): extra is HookExtra => extra.kind === 'hook')

/** The plugin's `hooks.json`. A guard that can't run blocks the tool rather than letting it by. */
function hooksJson(): string {
  const hooks: Record<string, object[]> = {}
  for (const { id, event, matcher, script } of hookExtras) {
    // Off, it exits at once while `cat` reads its input: unread, the caller's pipe breaks (EPIPE).
    // Through fd 3, since dash gives a background job an empty stdin before it applies `<&0`.
    const command =
      `[ -e "\${CLAUDE_PLUGIN_ROOT}/on/${id}" ] || { exec 3<&0; cat <&3 >/dev/null 2>&1 & exit 0; }; ` +
      `python3 "\${CLAUDE_PLUGIN_ROOT}/hooks/${script}"`
    ;(hooks[event] ??= []).push({
      matcher,
      hooks: [{ type: 'command', command, timeout: EXTRA_HOOK_TIMEOUT, onFailure: 'block' }]
    })
  }
  return `${JSON.stringify({ hooks }, null, 2)}\n`
}

const PLUGIN_JSON = `${JSON.stringify(
  { name: 'bikube', version: '1.0.0', description: 'The extras switched on for this workspace' },
  null,
  2
)}\n`

export class ExtrasStore {
  private readonly root: string

  /** `shipped`: `resources/extras`. */
  constructor(
    userData: string,
    private readonly shipped: string
  ) {
    this.root = join(userData, 'extras')
  }

  /** What a local terminal of `workspaceId` gets; nothing for one of no known workspace. */
  shellVars(workspaceId: unknown): Record<string, string> {
    return typeof workspaceId === 'string' && workspaceId !== ''
      ? { BIKUBE_EXTRAS: join(this.root, folderName(workspaceId)) }
      : {}
  }

  /** Makes every workspace's plugin folder hold its extras, and removes other workspaces'. */
  apply(workspaces: ExtrasByWorkspace): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const kept = new Set(Object.keys(workspaces).map(folderName))
    for (const name of readdirSync(this.root)) {
      if (!kept.has(name)) {
        rmSync(join(this.root, name), { recursive: true, force: true })
      }
    }
    for (const [id, on] of Object.entries(workspaces))
      this.write(join(this.root, folderName(id)), on)
  }

  private write(dir: string, on: readonly string[]): void {
    put(join(dir, '.claude-plugin', 'plugin.json'), PLUGIN_JSON)
    for (const { script } of hookExtras) {
      put(join(dir, 'hooks', script), readFileSync(join(this.shipped, 'hooks', script), 'utf8'))
    }
    put(join(dir, 'hooks', 'hooks.json'), hooksJson())
    for (const { id, kind } of EXTRAS) {
      const skill = join('skills', id, 'SKILL.md')
      if (!on.includes(id)) {
        const path = kind === 'hook' ? join(dir, 'on', id) : join(dir, 'skills', id)
        rmSync(path, { recursive: true, force: true })
      } else if (kind === 'hook') put(join(dir, 'on', id), '')
      else put(join(dir, skill), readFileSync(join(this.shipped, skill), 'utf8'))
    }
  }
}

/** Writes `text` to `file` unless it is there already, whole or not at all. */
function put(file: string, text: string): void {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}
