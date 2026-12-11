import { describe, expect, it } from 'vitest'
import {
  addNotification,
  badgeText,
  checkNotification,
  MAX_NOTIFICATIONS,
  unreadCount,
  validateNotificationsFile,
  type AppNotification
} from './notifications'

const notification = (patch: Partial<AppNotification> = {}): AppNotification => ({
  id: 'n1',
  title: 'Ready to test',
  body: 'Start the server.',
  workspaceId: 'w1',
  workspace: 'Proj',
  tone: 'info',
  at: 10,
  read: false,
  buttons: [],
  ...patch
})

describe('checkNotification', () => {
  it('cleans the title to one line and keeps the body’s lines', () => {
    expect(
      checkNotification({
        title: '  Ready\n to\u0007 test ',
        body: 'one\r\ntwo\u001b ',
        buttons: [{ label: ' Run ', command: ' npm run dev ' }]
      })
    ).toEqual({
      ok: true,
      value: {
        title: 'Ready to test',
        body: 'one\ntwo',
        tone: 'info',
        buttons: [{ label: 'Run', command: 'npm run dev' }]
      }
    })
  })

  it.each([
    [{ title: ' ' }, 'board: a notification needs a title'],
    [{ title: 'x'.repeat(121) }, 'board: the title is over 120 characters'],
    [{ title: 't', body: 'x'.repeat(2001) }, 'board: the message is over 2000 characters'],
    [
      { title: 't', buttons: Array.from({ length: 6 }, () => ({ label: 'a', command: 'b' })) },
      'board: at most 5 buttons'
    ],
    [{ title: 't', buttons: [{ label: ' ', command: 'b' }] }, 'board: a button needs a label'],
    [
      { title: 't', buttons: [{ label: 'Run', command: ' ' }] },
      'board: the button "Run" needs a command'
    ],
    [
      { title: 't', buttons: [{ label: 'Run', command: 'a\nb' }] },
      'board: the command of "Run" must be one line'
    ]
  ])('refuses %j', (draft, error) => {
    expect(checkNotification(draft)).toEqual({ ok: false, error })
  })
})

describe('the list', () => {
  it('adds the newest first and keeps the newest 200', () => {
    let list: AppNotification[] = []
    for (let i = 0; i < MAX_NOTIFICATIONS + 5; i++) {
      list = addNotification(list, notification({ id: `n${i}` }))
    }
    expect(list).toHaveLength(MAX_NOTIFICATIONS)
    expect(list[0].id).toBe(`n${MAX_NOTIFICATIONS + 4}`)
  })

  it('counts the unread ones for the badge', () => {
    const list = [notification(), notification({ id: 'n2', read: true })]
    expect(unreadCount(list)).toBe(1)
    expect([0, 1, 99, 100].map(badgeText)).toEqual(['', '1', '99', '99+'])
  })
})

describe('validateNotificationsFile', () => {
  it('keeps valid notifications and drops malformed and repeated ones', () => {
    const good = notification({
      source: 'Event: Nightly',
      terminalId: 'event:abc',
      tone: 'error',
      read: true,
      buttons: [{ label: 'Run', command: 'npm test' }]
    })
    const file = validateNotificationsFile({
      version: 1,
      notifications: [
        good,
        good,
        { ...notification({ id: 'n2' }), title: '' },
        { ...notification({ id: 'n3' }), at: 'now' },
        { ...notification({ id: 'n4' }), tone: 'loud', buttons: 'x' },
        'nope'
      ]
    })
    expect(file.notifications).toEqual([good, notification({ id: 'n4' })])
  })

  it('reads anything else as empty', () => {
    for (const raw of [undefined, [], { version: 1 }, { version: 2, notifications: [] }]) {
      expect(validateNotificationsFile(raw)).toEqual({ version: 1, notifications: [] })
    }
  })
})

describe('button modes', () => {
  it('keeps a show and a board button’s mode, and none for a background one', () => {
    const checked = checkNotification({
      title: 't',
      buttons: [
        { label: 'Tests', command: 'npm test' },
        { label: 'Server', command: 'npm run dev &', mode: 'show' },
        { label: 'Card', command: "board create Todo 'Fix it'", mode: 'board' }
      ]
    })
    expect(checked.ok && checked.value.buttons).toEqual([
      { label: 'Tests', command: 'npm test' },
      { label: 'Server', command: 'npm run dev &', mode: 'show' },
      { label: 'Card', command: "board create Todo 'Fix it'", mode: 'board' }
    ])
  })

  it('refuses a background command that could not end with exit, and a bad action', () => {
    for (const command of ['npm run dev &', 'make;', 'a |', 'npm test # all']) {
      expect(checkNotification({ title: 't', buttons: [{ label: 'Go', command }] })).toEqual({
        ok: false,
        error: 'board: the command of "Go" can\'t end with ; & or | or hold a # comment'
      })
    }
    const bad = checkNotification({
      title: 't',
      buttons: [{ label: 'Go', command: 'list', mode: 'board' }]
    })
    expect(bad.ok).toBe(false)
  })
})
