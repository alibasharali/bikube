/**
 * `board files . <transcript>` (#85 D6) on the CLI's side: the transcript and its subagents'
 * (`<session>/subagents/*.jsonl`) read through the Agent tab's What changed parser (#75 D9).
 * Plain Node.
 */
import { basename } from 'node:path'
import {
  addSubagentLine,
  addTranscriptLine,
  agentSummary,
  newTranscriptState
} from './agent-summary'
import { sessionChangedPaths } from './changed-files'
import { eachLine, subagentFiles } from './claude-usage'

/**
 * Every file the session changed, in the order first changed, as the transcript names them
 * (absolute, or relative where Claude gave no folder); rejects when a file can't be read.
 */
export async function readChangedFiles(transcriptPath: string): Promise<string[]> {
  const state = newTranscriptState()
  await eachLine(transcriptPath, (line) => addTranscriptLine(state, line, null))
  for (const file of await subagentFiles(transcriptPath)) {
    const key = basename(file, '.jsonl')
    await eachLine(file, (line) => addSubagentLine(state, key, line))
  }
  return sessionChangedPaths(agentSummary(state).changes ?? [])
}
