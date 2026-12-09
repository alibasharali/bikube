import { describe, expect, it } from 'vitest'
import {
  describeSchedule,
  nextRun,
  parseCron,
  presetCron,
  schedulePreset,
  type SchedulePreset
} from './cron'

/** Local time, so the tests read the same in any time zone. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number =>
  new Date(y, mo - 1, d, h, mi, s).getTime()

describe('parseCron', () => {
  it('takes stars, lists, ranges, steps and names', () => {
    const parsed = parseCron('*/15 9-17 1,15 jan-mar mon-fri')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect([...parsed.value.minutes]).toEqual([0, 15, 30, 45])
    expect([...parsed.value.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect([...parsed.value.days]).toEqual([1, 15])
    expect([...parsed.value.months]).toEqual([1, 2, 3])
    expect([...parsed.value.weekdays]).toEqual([1, 2, 3, 4, 5])
  })

  it('reads 7 as Sunday and a start with a step as running to the end', () => {
    const sunday = parseCron('0 0 * * 7')
    expect(sunday.ok && [...sunday.value.weekdays]).toEqual([0])
    const stepped = parseCron('5/20 * * * *')
    expect(stepped.ok && [...stepped.value.minutes]).toEqual([5, 25, 45])
  })

  it.each([
    ['', 'A schedule is required'],
    ['* * * *', 'A cron schedule has 5 fields: minute hour day month weekday'],
    ['60 * * * *', '"60" is not a valid minute'],
    ['* 24 * * *', '"24" is not a valid hour'],
    ['* * 0 * *', '"0" is not a valid day of month'],
    ['* * * 13 *', '"13" is not a valid month'],
    ['* * * * 8', '"8" is not a valid day of week'],
    ['*/0 * * * *', '"*/0" is not a valid minute'],
    ['5-1 * * * *', '"5-1" is not a valid minute'],
    ['a * * * *', '"a" is not a valid minute'],
    ['0 0 31 2 *', 'That day never comes in the months given']
  ])('refuses %j', (expression, error) => {
    expect(parseCron(expression)).toEqual({ ok: false, error })
  })
})

describe('nextRun', () => {
  it('gives the next matching minute, never the one it is asked at', () => {
    expect(nextRun('*/15 * * * *', at(2026, 3, 10, 9, 15))).toBe(at(2026, 3, 10, 9, 30))
    expect(nextRun('*/15 * * * *', at(2026, 3, 10, 9, 14, 59))).toBe(at(2026, 3, 10, 9, 15))
    expect(nextRun('* * * * *', at(2026, 3, 10, 23, 59, 30))).toBe(at(2026, 3, 11, 0, 0))
  })

  it('rolls over the day, the month and the year', () => {
    expect(nextRun('0 9 * * *', at(2026, 3, 10, 9, 0))).toBe(at(2026, 3, 11, 9, 0))
    expect(nextRun('30 8 1 * *', at(2026, 1, 31, 12))).toBe(at(2026, 2, 1, 8, 30))
    expect(nextRun('0 0 1 1 *', at(2026, 6, 1))).toBe(at(2027, 1, 1))
  })

  it('follows weekdays, and either day field when both are set', () => {
    // 2026-03-13 is a Friday.
    expect(nextRun('0 9 * * 1-5', at(2026, 3, 13, 10))).toBe(at(2026, 3, 16, 9))
    expect(nextRun('0 9 * * 0', at(2026, 3, 13, 10))).toBe(at(2026, 3, 15, 9))
    // The 20th or a Monday, whichever comes first: Monday the 16th.
    expect(nextRun('0 9 20 * 1', at(2026, 3, 13, 10))).toBe(at(2026, 3, 16, 9))
  })

  it('waits for a leap day, and gives null for an expression that is none', () => {
    expect(nextRun('0 0 29 2 *', at(2026, 3, 1))).toBe(at(2028, 2, 29))
    expect(nextRun('nope', at(2026, 3, 1))).toBeNull()
  })
})

describe('presets', () => {
  const presets: SchedulePreset[] = [
    { kind: 'minutes', every: 1 },
    { kind: 'minutes', every: 15 },
    { kind: 'hours', every: 1, minute: 5 },
    { kind: 'hours', every: 6, minute: 0 },
    { kind: 'daily', hour: 9, minute: 30 },
    { kind: 'weekdays', hour: 8, minute: 0 },
    { kind: 'weekly', weekday: 1, hour: 7, minute: 45 }
  ]

  it('round-trip through their cron expression', () => {
    for (const preset of presets) expect(schedulePreset(presetCron(preset))).toEqual(preset)
    expect(presets.map(presetCron)).toEqual([
      '* * * * *',
      '*/15 * * * *',
      '5 * * * *',
      '0 */6 * * *',
      '30 9 * * *',
      '0 8 * * 1-5',
      '45 7 * * 1'
    ])
  })

  it('read anything else as a cron expression', () => {
    for (const expression of ['*/7 * * * *', '0 9 1 * *', '0 9 * * 1,3', '0 9-17 * * *', 'x']) {
      expect(schedulePreset(expression)).toEqual({ kind: 'cron', expression })
    }
  })

  it('are described in words', () => {
    expect(presets.map((p) => describeSchedule(presetCron(p)))).toEqual([
      'Every minute',
      'Every 15 minutes',
      'Every hour at :05',
      'Every 6 hours at :00',
      'Every day at 09:30',
      'Weekdays at 08:00',
      'Every Monday at 07:45'
    ])
    expect(describeSchedule('0 9 1 * *')).toBe('Cron: 0 9 1 * *')
  })
})
