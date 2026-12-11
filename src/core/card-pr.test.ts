import { describe, expect, it } from 'vitest'
import { answerBoardCommand } from './board-answer'
import { parseBoardArgs } from './board-args'
import { INVALID_REQUEST, parseRequestLine, serializeRequest } from './board-protocol'
import { checkPrLink, isPrLink, prLinkLabel } from './card-pr'
import { toSyncBoard } from './sync-file'
import { InMemoryWorkspaceStore, type Card, type Workspace } from './workspace-store'

const URL = 'https://github.com/acme/app/pull/412'

const card = (id: string, host?: string): Card => ({
  id,
  columnId: 'todo',
  title: id,
  directory: '/tmp/proj',
  ...(host !== undefined && { host }),
  startup: { kind: 'claude' },
  agentSessionId: 'x',
  claudeStarted: false,
  startedAgents: []
})
const workspace = (id: string, cards: Card[], host?: string): Workspace => ({
  id,
  name: id,
  directory: '/tmp/proj',
  ...(host !== undefined && { host }),
  columns: [{ id: 'todo', name: 'Todo' }],
  cards,
  nextCardNumber: 1,
  defaultStartup: { kind: 'claude' },
  shells: [],
  worktreeSetup: ''
})
const setup = (): InMemoryWorkspaceStore =>
  new InMemoryWorkspaceStore({
    initialState: {
      workspaces: [
        workspace('w1', [card('c1'), card('c2')]),
        workspace('w2', [card('other')]),
        workspace('w3', [card('remote', 'host')], 'host')
      ],
      activeId: 'w1'
    }
  })
const pr = (store: InMemoryWorkspaceStore, from: string, target: string, url: string): unknown =>
  answerBoardCommand(
    store,
    from,
    { command: 'pr', card: target, url },
    () => true,
    () => {}
  )
const linkOf = (store: InMemoryWorkspaceStore, id: string): string | undefined =>
  store
    .getState()
    .workspaces.flatMap((w) => w.cards)
    .find((c) => c.id === id)?.pr

describe('checkPrLink', () => {
  it('takes an http or https URL and reads empty as none', () => {
    expect(checkPrLink(` ${URL} `)).toEqual({ ok: true, value: URL })
    expect(checkPrLink('  ')).toEqual({ ok: true, value: undefined })
    for (const bad of ['412', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://x/y']) {
      expect(checkPrLink(bad)).toEqual({
        ok: false,
        error: 'board: a pull request link is an http or https URL'
      })
    }
    expect(isPrLink(URL)).toBe(true)
    expect(isPrLink('javascript:alert(1)')).toBe(false)
    expect(isPrLink(7)).toBe(false)
  })

  it('labels the chip with the request’s number when the URL names one', () => {
    expect(prLinkLabel(URL)).toBe('#412')
    expect(prLinkLabel(`${URL}/files`)).toBe('#412')
    expect(prLinkLabel('https://dev.azure.com/o/p/_git/r/pullrequest/9')).toBe('#9')
    expect(prLinkLabel('https://gitlab.com/g/p/-/merge_requests/31')).toBe('#31')
    expect(prLinkLabel('https://bitbucket.org/w/r/pull-requests/5')).toBe('#5')
    expect(prLinkLabel('https://example.com/review/abc')).toBe('PR')
  })
})

describe('board pr', () => {
  it('parses and travels the protocol', () => {
    expect(parseBoardArgs(['pr', '.', URL])).toEqual({
      kind: 'command',
      command: { command: 'pr', card: '.', url: URL }
    })
    expect(parseBoardArgs(['pr', '--workspace', 'w2', 'other', ''])).toEqual({
      kind: 'command',
      command: { command: 'pr', card: 'other', url: '', workspace: 'w2' }
    })
    expect(parseBoardArgs(['pr', '.']).kind).toBe('usage')
    const sent = { command: 'pr', card: '.', url: URL } as const
    expect(parseRequestLine(serializeRequest('c1', sent))).toEqual({
      ok: true,
      request: { v: 1, cardId: 'c1', ...sent }
    })
    expect(
      parseRequestLine(JSON.stringify({ v: 1, cardId: 'c1', command: 'pr', card: '.' }))
    ).toEqual({ ok: false, error: INVALID_REQUEST })
  })

  it('links the calling card, a sibling, and another workspace’s card by id; "" unlinks', () => {
    const store = setup()
    expect(pr(store, 'c1', '.', URL)).toEqual({ ok: true })
    expect(pr(store, 'c1', 'c2', 'https://example.com/review/abc')).toEqual({ ok: true })
    expect(pr(store, 'c1', 'other', URL)).toEqual({ ok: true })
    expect([linkOf(store, 'c1'), linkOf(store, 'c2'), linkOf(store, 'other')]).toEqual([
      URL,
      'https://example.com/review/abc',
      URL
    ])
    expect(pr(store, 'c1', '.', '')).toEqual({ ok: true })
    expect(linkOf(store, 'c1')).toBeUndefined()
    expect('pr' in store.getState().workspaces[0].cards[0]).toBe(false)
  })

  it('refuses anything but a web link, an unknown card and an SSH card', () => {
    const store = setup()
    expect(pr(store, 'c1', '.', 'javascript:alert(1)')).toEqual({
      ok: false,
      error: 'board: a pull request link is an http or https URL'
    })
    expect(pr(store, 'c1', 'nope', URL)).toMatchObject({ ok: false })
    expect(pr(store, 'remote', '.', URL)).toEqual({ ok: false, error: INVALID_REQUEST })
    expect(linkOf(store, 'c1')).toBeUndefined()
  })

  it('travels with the card in the sync file', () => {
    const store = setup()
    pr(store, 'c1', '.', URL)
    const state = store.getState()
    expect(toSyncBoard(state, '/home/me').workspaces[0].cards[0]).toMatchObject({ pr: URL })
  })
})
