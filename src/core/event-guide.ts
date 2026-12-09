/**
 * What `board guide` prints in a scheduled event's run: that it is one, its task (the event's
 * prompt), how a run ends and how to notify the user, then the Orchestrator guide's reference
 * (what Bikube has, every command, how to), since a run may drive the board and the app as the
 * Orchestrator does. Plain TS.
 */
import { describeSchedule } from './cron'

/** Where the Orchestrator guide's reference starts: everything before it is its own introduction. */
const REFERENCE = '## What Bikube has'

export interface EventGuideInput {
  /** The event's name, prompt and cron schedule. */
  event: { name: string; prompt: string; schedule: string }
  workspace: string
  folder: string
  /** `orchestratorGuide`'s text for the workspace, without the user's orchestrator instructions. */
  orchestratorGuide: string
  /** When the run started, as text. */
  startedAt: string
}

export function eventGuide(input: EventGuideInput): string {
  const { event, workspace, folder, orchestratorGuide, startedAt } = input
  const at = orchestratorGuide.indexOf(REFERENCE)
  const reference = at < 0 ? orchestratorGuide : orchestratorGuide.slice(at)
  return `# Bikube scheduled event

You are running as the scheduled event "${event.name}" of the Bikube workspace "${workspace}",
whose folder is ${folder}. Bikube is a kanban board where every card is a live terminal, most of
them running a coding agent. Bikube starts this event on a schedule (${describeSchedule(event.schedule)},
cron ${event.schedule}); this run started ${startedAt}. Every run is a new session: you
remember nothing from earlier runs unless you wrote it down somewhere.

You run in a background terminal with nobody watching. Nobody reads what you write here and nobody
answers a question, so never ask one and never wait for input: decide yourself. When you cannot
go on, report the run as failed.

## This run

${event.prompt}

## How a run ends

- Do the task under This run, and only that.
- When the task says to tell the user something, or you found something the user must act on,
  send a notification. It is listed under the bell in Bikube's sidebar with its title, this
  workspace's name and your message:
  board notify '<title>' '<message>'
  Add a button for each thing the user may want to do next, run when they click it: --button
  runs a shell command in the background (a hidden terminal that ends with it), --button-show
  in a new terminal shown to the user (a dev server, something to watch), and --button-board
  runs a board command in Bikube itself (create a card, open or close one, and so on; see
  board notify below):
  board notify --button-show 'Run dev server' 'npm run dev' --button 'Run the tests' 'npm test' --button-board 'Create a follow-up card' "create --description 'Add a test for the empty state.' Todo 'Test the empty state'" 'Login fix is ready to test' 'Branch fix-login passes every test. Start the server and try logging in.'
  Use --tone success, warning or error to mark what kind of news it is.
- A task that only says to do something needs no notification: do it and finish.
- Finish with exactly one of these, as your very last command, since Bikube closes this terminal
  when it runs:
  board event done '<one-line result>'
  board event failed '<one line saying why>'
  The line is what the user sees as the run's result in the Events tab. A failed run also sends
  the user a notification by itself.
- You may drive the board and the app as the workspace's Orchestrator does, when the task asks for
  it: every command below is yours.

${reference}`
}
