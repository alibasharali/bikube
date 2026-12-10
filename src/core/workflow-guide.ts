/**
 * What `board guide` prints in a workflow's run: that it is one, its task (the workflow's prompt)
 * and this run's payload, how a run ends and how to notify the user, then the Orchestrator guide's reference
 * (what Bikube has, every command, how to), since a run may drive the board and the app as the
 * Orchestrator does. Plain TS.
 */
import { describeSchedule } from './cron'

/** Where the Orchestrator guide's reference starts: everything before it is its own introduction. */
const REFERENCE = '## What Bikube has'

export interface WorkflowGuideInput {
  /** The workflow's name, prompt and cron schedule ('' for none). */
  workflow: { name: string; prompt: string; schedule: string }
  workspace: string
  folder: string
  /** `orchestratorGuide`'s text for the workspace, without the user's orchestrator instructions. */
  orchestratorGuide: string
  /** When the run started, as text. */
  startedAt: string
  /** What this run was started with (`bikube workflow run <workflow> <payload>`); '' for none. */
  payload?: string
}

export function workflowGuide(input: WorkflowGuideInput): string {
  const { workflow, workspace, folder, orchestratorGuide, startedAt } = input
  const at = orchestratorGuide.indexOf(REFERENCE)
  const reference = at < 0 ? orchestratorGuide : orchestratorGuide.slice(at)
  const schedule = workflow.schedule
    ? `It has a schedule (${describeSchedule(workflow.schedule)}, cron ${workflow.schedule}), and the user\nor another agent may also start it at any time.`
    : 'It has no schedule: the user or another agent starts it when it is needed.'
  const payload = input.payload?.trim()
    ? `## Payload

Whoever started this run handed it this, to use with the task above (what to work on this time):

${input.payload.trim()}
`
    : `## Payload

This run was started with no payload: do the task as it is written.
`
  return `# Bikube workflow run

You are running as the workflow "${workflow.name}" of the Bikube workspace "${workspace}", whose
folder is ${folder}. Bikube is a kanban board where every card is a live terminal, most of them
running a coding agent. A workflow is a task Bikube runs unattended, each run in a new session.
${schedule} This run started ${startedAt}. You remember nothing from
earlier runs unless you wrote it down somewhere.

You run in a background terminal with nobody watching. Nobody reads what you write here and nobody
answers a question, so never ask one and never wait for input: decide yourself. When you cannot
go on, report the run as failed.

## This run

${workflow.prompt}

${payload}
## How a run ends

- Do the task under This run, with its payload, and only that.
- When the task says to tell the user something, or you found something the user must act on,
  send a notification. It is listed under the bell in Bikube's sidebar with its title, this
  workspace's name and your message:
  board notify '<title>' '<message>'
  Add a button for each thing the user may want to do next, run when they click it: --button
  runs a shell command in the background (a hidden terminal that ends with it), --button-show
  in a new terminal shown to the user (a dev server, something to watch), and --button-board
  runs a board command in Bikube itself (create a card, open or close one, run a workflow, and
  so on; see board notify below):
  board notify --button-show 'Run dev server' 'npm run dev' --button 'Run the tests' 'npm test' --button-board 'Create a follow-up card' "create --description 'Add a test for the empty state.' Todo 'Test the empty state'" 'Login fix is ready to test' 'Branch fix-login passes every test. Start the server and try logging in.'
  Use --tone success, warning or error to mark what kind of news it is.
- A task that only says to do something needs no notification: do it and finish.
- Finish with exactly one of these, as your very last command, since Bikube closes this terminal
  when it runs:
  bikube workflow done '<one-line result>'
  bikube workflow failed '<one line saying why>'
  The line is what the user sees as the run's result in the Workflows tab. A failed run also sends
  the user a notification by itself.
- You may drive the board and the app as the workspace's Orchestrator does, when the task asks for
  it: every command below is yours.

${reference}`
}
