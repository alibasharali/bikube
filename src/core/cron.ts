/**
 * Cron schedules for workflows: the five-field form (minute, hour, day of month, month, day
 * of week) in local time, with `*`, lists, ranges, steps and three-letter month and weekday names.
 * As in cron, when both day fields are restricted a day matching either runs. Plain TS.
 */

export interface CronSchedule {
  minutes: ReadonlySet<number>
  hours: ReadonlySet<number>
  days: ReadonlySet<number>
  months: ReadonlySet<number>
  /** 0 (Sunday) to 6. */
  weekdays: ReadonlySet<number>
  /** Whether the day-of-month and day-of-week fields were `*`. */
  anyDay: boolean
  anyWeekday: boolean
}

export type CronResult = { ok: true; value: CronSchedule } | { ok: false; error: string }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** Longest expression taken, in characters. */
export const MAX_CRON_LENGTH = 200

interface Field {
  name: string
  min: number
  max: number
  names?: readonly string[]
  /** The value the first name stands for. */
  nameBase?: number
}

const FIELDS: readonly Field[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS, nameBase: 1 },
  // 7 is Sunday too.
  { name: 'day of week', min: 0, max: 7, names: WEEKDAYS, nameBase: 0 }
]

function parseValue(text: string, field: Field): number | null {
  if (/^[0-9]+$/.test(text)) {
    const value = Number(text)
    return value >= field.min && value <= field.max ? value : null
  }
  const index = field.names?.indexOf(text.toLowerCase()) ?? -1
  return index < 0 ? null : index + (field.nameBase ?? 0)
}

function parseField(text: string, field: Field): Set<number> | null {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    const [range, stepText, extra] = part.split('/')
    if (extra !== undefined || range === '') return null
    let step = 1
    if (stepText !== undefined) {
      if (!/^[0-9]+$/.test(stepText)) return null
      step = Number(stepText)
      if (step < 1) return null
    }
    let from: number
    let to: number
    if (range === '*') {
      from = field.min
      to = field.name === 'day of week' ? 6 : field.max
    } else {
      const [a, b, more] = range.split('-')
      if (more !== undefined) return null
      const start = parseValue(a, field)
      if (start === null) return null
      // `5/15` runs from 5 to the end, as in cron.
      const end =
        b === undefined ? (stepText === undefined ? start : field.max) : parseValue(b, field)
      if (end === null || end < start) return null
      from = start
      to = end
    }
    for (let value = from; value <= to; value += step) values.add(value)
  }
  return values
}

/** The schedule in `expression`, or why it isn't one. */
export function parseCron(expression: string): CronResult {
  const text = expression.trim()
  if (!text) return { ok: false, error: 'A schedule is required' }
  if (text.length > MAX_CRON_LENGTH) return { ok: false, error: 'The schedule is too long' }
  const parts = text.split(/\s+/)
  if (parts.length !== 5) {
    return { ok: false, error: 'A cron schedule has 5 fields: minute hour day month weekday' }
  }
  const sets: Set<number>[] = []
  for (let i = 0; i < 5; i++) {
    const set = parseField(parts[i], FIELDS[i])
    if (!set || set.size === 0) {
      return { ok: false, error: `"${parts[i]}" is not a valid ${FIELDS[i].name}` }
    }
    sets.push(set)
  }
  const [minutes, hours, days, months, rawWeekdays] = sets
  const weekdays = new Set([...rawWeekdays].map((d) => d % 7))
  const anyDay = parts[2] === '*'
  const anyWeekday = parts[4] === '*'
  // A date no month has (the 31st of February) would never run.
  const longest = Math.max(
    ...[...months].map((m) => (m === 2 ? 29 : [4, 6, 9, 11].includes(m) ? 30 : 31))
  )
  if (!anyDay && anyWeekday && Math.min(...days) > longest) {
    return { ok: false, error: 'That day never comes in the months given' }
  }
  return { ok: true, value: { minutes, hours, days, months, weekdays, anyDay, anyWeekday } }
}

function dayMatches(schedule: CronSchedule, date: Date): boolean {
  if (!schedule.months.has(date.getMonth() + 1)) return false
  const day = schedule.days.has(date.getDate())
  const weekday = schedule.weekdays.has(date.getDay())
  if (schedule.anyDay && schedule.anyWeekday) return true
  if (schedule.anyDay) return weekday
  if (schedule.anyWeekday) return day
  return day || weekday
}

/**
 * The first minute after `after` (ms since the epoch) the schedule runs at, in local time, as ms;
 * null when none comes within 5 years.
 */
export function nextCronTime(schedule: CronSchedule, after: number): number | null {
  const date = new Date(after)
  date.setSeconds(0, 0)
  date.setMinutes(date.getMinutes() + 1)
  const limit = after + 5 * 366 * 24 * 3600 * 1000
  const hours = [...schedule.hours].sort((a, b) => a - b)
  const minutes = [...schedule.minutes].sort((a, b) => a - b)
  while (date.getTime() <= limit) {
    if (!dayMatches(schedule, date)) {
      date.setDate(date.getDate() + 1)
      date.setHours(0, 0, 0, 0)
      continue
    }
    const day = date.getDate()
    for (const hour of hours) {
      if (hour < date.getHours()) continue
      for (const minute of minutes) {
        if (hour === date.getHours() && minute < date.getMinutes()) continue
        const at = new Date(date)
        at.setHours(hour, minute, 0, 0)
        // A time the clocks skip (spring forward) lands elsewhere: not this day's run.
        if (at.getDate() !== day || at.getHours() !== hour || at.getTime() <= after) continue
        return at.getTime()
      }
    }
    date.setDate(date.getDate() + 1)
    date.setHours(0, 0, 0, 0)
  }
  return null
}

/** `nextCronTime` for an expression; null for one that isn't a schedule. */
export function nextRun(expression: string, after: number): number | null {
  const parsed = parseCron(expression)
  return parsed.ok ? nextCronTime(parsed.value, after) : null
}

/** How the dialog offers a schedule: the common ones as choices, anything else as cron. */
export type SchedulePreset =
  | { kind: 'minutes'; every: number }
  | { kind: 'hours'; every: number; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; weekday: number; hour: number; minute: number }
  | { kind: 'cron'; expression: string }

/** The every-N choices the dialog offers. */
export const MINUTE_STEPS = [1, 2, 5, 10, 15, 20, 30] as const
export const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const

/** The cron expression a preset stands for. */
export function presetCron(preset: SchedulePreset): string {
  switch (preset.kind) {
    case 'minutes':
      return preset.every === 1 ? '* * * * *' : `*/${preset.every} * * * *`
    case 'hours':
      return preset.every === 1
        ? `${preset.minute} * * * *`
        : `${preset.minute} */${preset.every} * * *`
    case 'daily':
      return `${preset.minute} ${preset.hour} * * *`
    case 'weekdays':
      return `${preset.minute} ${preset.hour} * * 1-5`
    case 'weekly':
      return `${preset.minute} ${preset.hour} * * ${preset.weekday}`
    case 'cron':
      return preset.expression.trim()
  }
}

const NUMBER = /^[0-9]+$/

/** The preset an expression reads as: one of the dialog's choices when it has that shape. */
export function schedulePreset(expression: string): SchedulePreset {
  const custom: SchedulePreset = { kind: 'cron', expression: expression.trim() }
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5 || !parseCron(expression).ok) return custom
  const [minute, hour, day, month, weekday] = parts
  if (day !== '*' || month !== '*') return custom
  const stepOf = (text: string, steps: readonly number[]): number | null => {
    if (text === '*') return 1
    const match = /^\*\/([0-9]+)$/.exec(text)
    const step = match ? Number(match[1]) : NaN
    return steps.includes(step) ? step : null
  }
  if (weekday === '*' && hour === '*') {
    const every = stepOf(minute, MINUTE_STEPS)
    if (every !== null) return { kind: 'minutes', every }
  }
  if (!NUMBER.test(minute)) return custom
  const m = Number(minute)
  if (weekday === '*') {
    const every = stepOf(hour, HOUR_STEPS)
    if (every !== null) return { kind: 'hours', every, minute: m }
  }
  if (!NUMBER.test(hour)) return custom
  const h = Number(hour)
  if (weekday === '*') return { kind: 'daily', hour: h, minute: m }
  if (weekday === '1-5') return { kind: 'weekdays', hour: h, minute: m }
  if (NUMBER.test(weekday))
    return { kind: 'weekly', weekday: Number(weekday) % 7, hour: h, minute: m }
  return custom
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const clock = (hour: number, minute: number): string =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

/** The schedule in words: `Every 15 minutes`, `Every day at 09:00`, else the expression itself. */
export function describeSchedule(expression: string): string {
  if (!expression.trim()) return 'On demand'
  const preset = schedulePreset(expression)
  switch (preset.kind) {
    case 'minutes':
      return preset.every === 1 ? 'Every minute' : `Every ${preset.every} minutes`
    case 'hours': {
      const at = `at :${String(preset.minute).padStart(2, '0')}`
      return preset.every === 1 ? `Every hour ${at}` : `Every ${preset.every} hours ${at}`
    }
    case 'daily':
      return `Every day at ${clock(preset.hour, preset.minute)}`
    case 'weekdays':
      return `Weekdays at ${clock(preset.hour, preset.minute)}`
    case 'weekly':
      return `Every ${WEEKDAY_NAMES[preset.weekday]} at ${clock(preset.hour, preset.minute)}`
    case 'cron':
      return `Cron: ${preset.expression}`
  }
}
