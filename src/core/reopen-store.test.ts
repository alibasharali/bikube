import * as fs from 'node:fs'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReopenStore, REOPEN_FILE } from './reopen-store'
import type { ReopenRecord } from './reopen-record'

const record: ReopenRecord = {
  version: 1,
  savedAt: 7,
  workspaces: { w: { running: [{ id: 'a', kind: 'card' }] } }
}

describe('ReopenStore (#84 D5)', () => {
  let dir: string
  let store: ReopenStore
  const file = (): string => join(dir, REOPEN_FILE)

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'reopen-'))
    store = new ReopenStore({ dir, fs, log: () => {} })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads no record before one is saved', () => {
    expect(store.read()).toBeNull()
  })

  it('saves a record as bikube-session.json, mode 0600, and reads it back', () => {
    expect(store.save(record)).toBe(true)
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(record)
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(existsSync(`${file()}.tmp`)).toBe(false)
    expect(store.read()).toEqual(record)
  })

  it('refuses a malformed record, writing nothing', () => {
    expect(store.save({ version: 9 })).toBe(false)
    expect(existsSync(file())).toBe(false)
  })

  it('reads a damaged file as no record, and drops bad entries', () => {
    writeFileSync(file(), '{nope')
    expect(store.read()).toBeNull()
    writeFileSync(
      file(),
      JSON.stringify({ ...record, workspaces: { ...record.workspaces, bad: { running: 1 } } })
    )
    expect(store.read()).toEqual(record)
  })

  it('deletes the record; nothing happens without one', () => {
    store.save(record)
    store.delete()
    expect(existsSync(file())).toBe(false)
    store.delete()
    expect(store.read()).toBeNull()
  })
})
