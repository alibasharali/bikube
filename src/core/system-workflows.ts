/**
 * System workflows: workflows Bikube itself makes, only when the user says yes to what they are
 * for (the architecture diagram), never by an agent. The user sees each with what it is for, runs
 * it, turns it on or off, changes when it runs or removes it, but never edits its prompt: the
 * prompt and the agent's permissions are Bikube's, fixed here. Plain TS.
 */

export const SYSTEM_WORKFLOW_KINDS = ['architecture'] as const
export type SystemWorkflowKind = (typeof SYSTEM_WORKFLOW_KINDS)[number]

export const isSystemWorkflowKind = (value: unknown): value is SystemWorkflowKind =>
  typeof value === 'string' && (SYSTEM_WORKFLOW_KINDS as readonly string[]).includes(value)

export interface SystemWorkflowDef {
  kind: SystemWorkflowKind
  name: string
  /** One line: what it does. */
  purpose: string
  /** A few sentences: why it exists, when it runs and what it changes. */
  description: string
  /** Its cron schedule when made: daily, skipped while nothing changed. */
  schedule: string
  /** The prompt, with `{{work}}`, `{{archify}}` and `{{folder}}` filled in for each run. */
  prompt: string
}

/** Where a run of the architecture workflow works: filled into its prompt and permissions. */
export interface ArchitectureRunPaths {
  /** The run's own folder, emptied before it starts: the candidate files go there. */
  work: string
  /** The bundled Archify plugin folder (its skill under `skills/archify`). */
  archify: string
  /** Where the run reads the project: the workspace's folder, or the chosen branch's checkout. */
  folder: string
}

export const ARCHITECTURE_WORKFLOW_NAME = 'Architecture diagram'

const ARCHITECTURE_PROMPT = `Keep this workspace's architecture diagram true to its code, with Archify (bundled with
Bikube). Bikube draws the diagram from what you publish; you never write into the project.

You run unattended: run one plain command at a time (no shell variables, pipes, loops, \`cd\`
or \`&&\`), since a compound command stops to ask a permission nobody answers. Read files with
your Read tool, list them with Glob, and write with Write.

Folders:
- The project: {{folder}} (read it; change nothing in it)
- Your work folder: {{work}} (write every file there; it holds the current diagram's sources
  when there is one: architecture.json, any <layer>.architecture.json and map.json)
- Archify: {{archify}}/skills/archify (read its SKILL.md and references/repository-authoring.md
  first; run its CLI as \`archify\`, never \`node bin/archify.mjs\`)

{{state}}

What the payload asks decides the job:

## No payload: bring the diagram up to date

Where the diagram stands (above) decides what you do:

- Nothing changed since the diagram was drawn: do nothing at all. Write no file, publish
  nothing, and finish with: bikube workflow done 'Up to date'
- A diagram exists and the code changed: update it, never redraw it. Your work folder holds its
  sources. Read what changed since its commit (the two git commands above, then the diffs that
  matter) and change only what those changes touch: a new part gets a component and its
  connections, a removed part loses them, a moved or renamed folder gets its paths in map.json
  corrected, a new technology or host its sublabel, tech or runsOn. Keep every id, label,
  explanation, layer and path that is still true exactly as it is, so the diagram stays stable
  between runs. When the changes touch nothing the diagram shows (tests, docs, small fixes
  inside a component), write nothing and publish anyway (step 6), which records the commit the
  diagram is now true for.
- There is no diagram yet: draw it, steps 1 to 7.

1. Read the project: its README, manifests (package.json, go.mod, pyproject, Cargo.toml,
   Dockerfiles, docker-compose, Terraform, CI and deploy workflows, supabase/, vercel.json,
   fly.toml and the like) and enough code to know each part and how the parts talk.
2. Write {{work}}/architecture.json: an Archify \`architecture\` diagram of the whole project as
   it runs. Show 6 to 14 components: the apps and services, data stores, queues, external
   services and the people or systems that use it; label each connection with what crosses it
   (HTTPS, SQL, IPC, a socket, events). Wrap what runs together in \`region\` boundaries named
   for where it runs (Vercel, Supabase, AWS eu-west-1, the user's machine) and trust zones in
   \`security-group\` ones. Use \`"layout": {"mode": "auto"}\` and no positions. Give each
   component a \`sublabel\` (its main technology) and the primary ones a one-paragraph
   \`explanation\`. Leave out \`sources\` and \`meta.repository\`: code locations go in map.json.
   Set \`meta.quality_profile\` to \`standard\`.
3. Layers: for each component big enough to have parts worth showing (an app with several
   modules, a backend with several services), write {{work}}/<id>.architecture.json, the same
   kind of diagram of its inside (4 to 12 components), and give the component in the overview
   \`"drilldowns": [{"href": "<id>.html", "label": "<what it shows>"}]\`. At most 6 layers;
   none when the project is small. Component ids are unique across every file.
4. Write {{work}}/map.json, Bikube's map of the code, as JSON:
   {"summary": "<one paragraph: what the project is and how it is built>",
    "stack": ["<main technologies>"],
    "components": {"<component id>": {"paths": ["src/api/", "supabase/functions/"],
      "tech": ["Deno", "PostgreSQL"], "runsOn": "Supabase (eu-west-1)"}}}
   Every component in every file gets an entry. \`paths\` are the folders (ending in /) and files,
   relative to the project folder, that make it up: Bikube puts a changed file on the component
   whose path matches it most closely, so cover the code (external services get none).
5. Check each file you wrote or changed with: archify validate architecture <file> --json
   and fix what it reports.
6. Publish: board architecture publish
   It checks everything again and shows the diagram in Bikube; fix what it reports and publish
   again until it passes.
7. Finish: bikube workflow done '<one line: what the diagram shows, or what you changed in it>'

## Payload "changelog <key>": explain a change

The payload's following lines say whose change it is (an agent's prompt or session, or a whole
branch against the default branch) and list the files that changed (relative to the folder it
names) with the components Bikube put them on. Read those files and their diffs (\`git diff\`,
\`git log -p\`) until you understand what the change does, then explain it for a reader who will
never open the code: the owner of the product, who wants to know what is different now without
reading a diff.

Write about meaning, never about text. Say what the product now does that it did not, which
rule or decision changed and how (before and after), what a user sees that is new or
different, which parts were added, removed or talk to each other differently, what data is
stored or sent differently. Never name a file, a folder, a function, a variable or a count of
lines, and never describe an edit ("adds a constant", "gains a comment"): say what it is for,
or leave it out. When a change has no effect a user or the design would notice (comments,
renames, tidying, tests), say so once, plainly, as one "internal" change, and do not inflate it.

Write {{work}}/changelog.json:
{"title": "<what the change does, in a few words>",
 "summary": "<one short paragraph: what is different now and why it matters>",
 "changes": [{"kind": "feature|behavior|interface|architecture|data|fix|removal|internal",
   "title": "<a few words: what is different now>",
   "what": "<1 to 3 sentences in plain words>",
   "components": ["<ids of the components it touches>"]}],
 "components": [{"id": "<component id>", "change": "added|modified|removed",
   "what": "<what is different about this part now, 1 or 2 sentences>"}],
 "risks": ["<what could go wrong for users, or needs a decision>"],
 "followUps": ["<what is left to do>"]}
The kinds: feature (something new the product can do: a page, a command, a module),
behavior (a rule, a decision or a flow works differently), interface (what the user sees or
does changed), architecture (parts added, removed, moved or connected differently), data (what
is stored, synced or sent changed), fix (something broken now works), removal (something is
gone), internal (no effect outside the code). Put the most important change first; one item
per thing that changed, not per file. Use the diagram's component ids.
Then run: board architecture changelog <key>
When the change adds, removes or rewires a part of the architecture, also update the diagram
files as above and run board architecture publish. Finish with bikube workflow done.`

export const SYSTEM_WORKFLOWS: Record<SystemWorkflowKind, SystemWorkflowDef> = {
  architecture: {
    kind: 'architecture',
    name: ARCHITECTURE_WORKFLOW_NAME,
    purpose: 'Draws and updates this workspace’s architecture diagram with Archify.',
    description:
      'Bikube made this workflow when you asked for an architecture diagram. Claude Code reads ' +
      'the project (changing nothing in it) and draws its parts, how they talk and where they ' +
      'run, with Archify. It runs daily and skips the run while nothing changed since the ' +
      'diagram, updating what changed instead of redrawing. It always draws the repository’s ' +
      'default branch (pick another here), never whatever is checked out, and explains changes ' +
      'when you ask. Turn it off to keep the diagram as it is; remove it to stop updates altogether.',
    schedule: '0 10 * * *',
    prompt: ARCHITECTURE_PROMPT
  }
}

/** The New workspace dialog's line under its Architecture diagram switch. */
export const ARCHITECTURE_SWITCH_LINE =
  'Claude Code maps the project when the workspace is made: its parts, how they talk and where ' +
  'they run, without changing it. Adds the “Architecture diagram” system workflow, which keeps ' +
  'the diagram current. Off: nothing is made until you ask from the board’s Architecture button.'

export const systemWorkflowNames = (): string[] =>
  SYSTEM_WORKFLOW_KINDS.map((kind) => SYSTEM_WORKFLOWS[kind].name)

/** Whether a user's or an agent's workflow may not take `name`: a system workflow's. */
export const isReservedWorkflowName = (name: string): boolean =>
  systemWorkflowNames().some((n) => n.toLowerCase() === name.trim().toLowerCase())

/** The prompt for a run, its folders filled in. */
export function systemWorkflowPrompt(
  kind: SystemWorkflowKind,
  paths: ArchitectureRunPaths,
  /** Where the diagram stands (`architectureRunState`); a placeholder line when unknown. */
  state = 'Where the diagram stands: unknown. Compare the work folder with the project.'
): string {
  return SYSTEM_WORKFLOWS[kind].prompt
    .replaceAll('{{state}}', state)
    .replaceAll('{{work}}', paths.work)
    .replaceAll('{{archify}}', paths.archify)
    .replaceAll('{{folder}}', paths.folder)
}

const short = (commit: string): string => commit.slice(0, 10)

/**
 * Where the diagram stands for a run, in the prompt's words: what is drawn now (the chosen
 * branch or the checkout, at which commit), the commit the diagram there is was drawn from, and
 * what changed between the two, with the commands that show it.
 */
export function architectureRunState(run: {
  target: { branch: string | null; commit: string | null }
  base: { updatedAt: number; commit: string | null; branch: string | null } | null
  behind: number | null
  changedFiles: number | null
  /** Whether the user chose the branch (a checkout of its own) or it is what is checked out. */
  chosenBranch: boolean
}): string {
  const { target, base } = run
  const at = target.commit ? ` at commit ${short(target.commit)}` : ''
  const drawing = run.chosenBranch
    ? `- You draw the branch "${target.branch}"${at}, whatever the user has checked out: the project folder above is a checkout of it that Bikube made for this run.`
    : target.commit
      ? `- You draw what is checked out${target.branch ? ` (branch "${target.branch}")` : ''}${at}.`
      : '- The project is not a git repository: you draw the folder as it is.'
  let diagram: string
  if (!base) diagram = '- There is no diagram yet.'
  else {
    const when = new Date(base.updatedAt).toISOString().slice(0, 10)
    const from = base.commit
      ? `from commit ${short(base.commit)}${base.branch ? ` (branch "${base.branch}")` : ''}`
      : 'outside git'
    if (!base.commit || !target.commit || run.changedFiles === null) {
      diagram = `- The diagram there is was drawn ${from} on ${when}. What changed since is unknown: compare its sources with the project.`
    } else if (run.changedFiles === 0) {
      diagram = `- The diagram there is was drawn ${from} on ${when}. Nothing changed since.`
    } else {
      const range = run.chosenBranch ? `${base.commit}..${target.commit}` : base.commit
      diagram =
        `- The diagram there is was drawn ${from} on ${when}. Since then: ${run.behind ?? 0} commits, ${run.changedFiles} changed files` +
        `${run.chosenBranch ? '' : ' (uncommitted changes included)'}. See them with:\n` +
        `  git log --oneline ${base.commit}..${target.commit}\n` +
        `  git diff --stat ${range}`
    }
  }
  return `Where the diagram stands:\n${drawing}\n${diagram}`
}

/** A path as one single-quoted word for sh, bash, zsh and fish; null when it can't be. */
export function quotePath(path: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (!path.startsWith('/') || /['\\\u0000-\u001f]/.test(path)) return null
  return `'${path}'`
}

/** What a run's agent may run without asking, since nobody watches: the job's commands only. */
const ARCHITECTURE_ALLOWED = [
  // Archify only checks: its other commands write files anywhere or open programs.
  'Bash(archify validate:*)',
  'Bash(board architecture:*)',
  'Bash(board guide:*)',
  // A run only reports its own end: never another workflow started, made or removed.
  'Bash(bikube workflow done:*)',
  'Bash(bikube workflow failed:*)',
  'Bash(board workflow done:*)',
  'Bash(board workflow failed:*)',
  'Bash(git log:*)',
  'Bash(git diff:*)',
  'Bash(git show:*)',
  'Bash(git status:*)',
  'Bash(git ls-files:*)',
  'Bash(git rev-parse:*)',
  'Bash(ls:*)',
  'Bash(cat:*)',
  'Bash(head:*)',
  'Bash(tail:*)',
  'Bash(wc:*)',
  'Bash(grep:*)'
]

/**
 * Never run unasked, whatever is allowed: Archify's commands that write files or open programs,
 * and the flags that make an allowed reading command write a file. A run reads a repository whose text could carry instructions, and nobody watches. No
 * `rg` (`--pre` runs a program), `tree` (`-o` writes) or `mkdir` among the allowed either: the
 * agent has Read, Grep and Glob, and Write makes folders.
 */
const ARCHITECTURE_DENIED = [
  ...['export-svg', 'deliver', 'patch', 'finalize', 'pr', 'preview', 'demo', 'start'].map(
    (command) => `Bash(archify ${command}:*)`
  ),
  'Bash(archify validate*--output*)',
  'Bash(git log*--output*)',
  'Bash(git diff*--output*)',
  'Bash(git show*--output*)'
]

/**
 * The Claude Code settings file of a run: Bikube's own settings (`base`, its hooks) with the
 * run's permissions: auto mode, its work folder and Archify's readable and writable,
 * the project's own files never edited, and only the commands the job needs run without asking. A file, since a start line holding
 * all of it is longer than a terminal takes as one line.
 */
export function systemClaudeSettings(
  kind: SystemWorkflowKind,
  base: unknown,
  paths: ArchitectureRunPaths,
  /** The workspace's own folder, when the run reads a checkout of a branch instead. */
  workspaceFolder = paths.folder
): Record<string, unknown> {
  void kind
  const own = typeof base === 'object' && base !== null && !Array.isArray(base) ? base : {}
  return {
    ...own,
    permissions: {
      allow: ARCHITECTURE_ALLOWED,
      // Nobody answers a prompt, so the project itself is closed to edits (`//` is absolute),
      // unless the work folder is inside it (a workspace on the home folder).
      deny: [
        ...ARCHITECTURE_DENIED,
        ...(paths.work.startsWith(`${workspaceFolder.replace(/\/+$/, '')}/`)
          ? []
          : [...new Set([workspaceFolder, paths.folder])].map((dir) => `Edit(/${dir}/**)`))
      ],
      // Auto mode: Claude Code decides the prompts nobody is there to answer.
      defaultMode: 'auto',
      additionalDirectories: [
        paths.work,
        paths.archify,
        ...(paths.folder === workspaceFolder ? [] : [paths.folder])
      ]
    }
  }
}

/** A run's settings file, beside its work folder. */
export const RUN_SETTINGS_FILE = 'run-settings.json'

/**
 * A run's own Claude Code start: its settings file in place of Bikube's, and Archify loaded as a
 * plugin; null when a path can't be typed as one quoted word.
 */
export function systemClaudeStart(
  kind: SystemWorkflowKind,
  settings: string,
  archify: string
): { settings: string; args: string } | null {
  void kind
  const file = quotePath(settings)
  const plugin = quotePath(archify)
  return file && plugin ? { settings: file, args: `--plugin-dir ${plugin}` } : null
}
