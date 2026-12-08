/**
 * Ends a `working` activity no hook ended: Claude Code runs no Stop hook after an interrupt (Esc),
 * and a hook can land after the Stop one, so a terminal would spin on with its agent idle. A
 * terminal shown `working` for `STALE_WORKING_MS` is checked against its session's transcript
 * every `STALE_CHECK_MS`, and cleared once that reads as a finished turn.
 */
import type { Activity } from './activity'

export const STALE_WORKING_MS = 10_000
export const STALE_CHECK_MS = 5_000

export interface StaleWorkingDeps {
  now(): number
  /** The terminal's Claude Code session id, if it has one. */
  sessionOf(id: string): string | undefined
  /** Whether the session's last turn is over by its transcript. */
  turnEnded(sessionId: string): Promise<boolean>
  /** Clears the terminal's activity; only called while it is still the same `working`. */
  clear(id: string): void
}

export class StaleWorking {
  /** Each working terminal's time of its last `working` set. */
  private readonly since = new Map<string, number>()
  /** Each terminal's count of `board activity` sets, any value, the same one too. */
  private readonly sets = new Map<string, number>()
  private readonly checking = new Set<string>()

  constructor(private readonly deps: StaleWorkingDeps) {}

  /** Every activity change, as `CardSessions.onActivity` gives it (a stop clearing it too). */
  activity(id: string, activity: Activity | null): void {
    if (activity === 'working') {
      if (!this.since.has(id)) this.since.set(id, this.deps.now())
    } else {
      this.since.delete(id)
    }
  }

  /**
   * Every `board activity` set, whether or not it changed anything: a repeated `working` (a new
   * prompt after an interrupt) starts the wait again, and any set while a check reads the
   * transcript keeps that check from clearing.
   */
  set(id: string, activity: Activity | null): void {
    this.sets.set(id, (this.sets.get(id) ?? 0) + 1)
    if (activity === 'working') this.since.set(id, this.deps.now())
    else this.since.delete(id)
  }

  /** One round of checks; resolves once every check it started is answered. */
  async check(): Promise<void> {
    const now = this.deps.now()
    const due = [...this.since].filter(
      ([id, since]) => now - since >= STALE_WORKING_MS && !this.checking.has(id)
    )
    await Promise.all(due.map(([id]) => this.checkOne(id)))
  }

  private async checkOne(id: string): Promise<void> {
    const sessionId = this.deps.sessionOf(id)
    if (sessionId === undefined) return
    const before = this.sets.get(id) ?? 0
    const since = this.since.get(id)
    this.checking.add(id)
    try {
      const ended = await this.deps.turnEnded(sessionId).catch(() => false)
      // A set since the read began (a new prompt) is newer than what the transcript said.
      if (ended && (this.sets.get(id) ?? 0) === before && this.since.get(id) === since) {
        this.since.delete(id)
        this.deps.clear(id)
      }
    } finally {
      this.checking.delete(id)
    }
  }
}
