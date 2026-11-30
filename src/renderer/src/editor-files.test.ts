import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorState, type Transaction } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import {
  EDITOR_TEXT_LIMIT,
  formatSize,
  type EditorDraft,
  type EditorFileBase,
  type EditorFileRef,
  type EditorReadResult,
  type EditorWrite,
  type EditorWriteResult
} from '../../core/editor-files-types'
import { activeTab, workspaceTabs } from '../../core/editor-tabs'
import { createEditorFiles, DRAFT_DELAY_MS, editorTextState } from './editor-files'

const base = { size: 2, mtimeMs: 1, sha256: 'x' }
const ref = (path: string): EditorFileRef => ({ kind: 'folder', folder: '/repo', path })
const text = (realPath: string, body = 'a\n'): EditorReadResult => ({
  kind: 'text',
  text: body,
  eol: 'lf',
  bom: false,
  base,
  realPath
})

describe('the editor files store (#83 D3)', () => {
  it('opens a tab by real path and shows the editor; the same file again focuses its one tab', async () => {
    const reads = new Map<string, EditorReadResult>([
      ['a.ts', text('/real/a.ts')],
      ['link.ts', text('/real/a.ts', 'again\n')],
      ['b.md', text('/real/b.md')]
    ])
    const files = createEditorFiles(async (r) => reads.get(r.path)!)
    const shown = vi.fn()
    files.onShow(shown)
    expect(await files.open('w', ref('a.ts'))).toBe('opened')
    await files.open('w', ref('b.md'))
    await files.open('w', ref('link.ts'))
    const memory = files.get()
    expect(workspaceTabs(memory, 'w').tabs.map((t) => t.id)).toEqual(['/real/a.ts', '/real/b.md'])
    expect(activeTab(memory, 'w')?.ref).toEqual(ref('a.ts'))
    // The open tab keeps what it read (and its edits): a second open reads nothing into it.
    expect(files.doc('w', '/real/a.ts')).toEqual({ read: text('/real/a.ts'), state: null })
    expect(shown).toHaveBeenCalledTimes(3)
    expect(shown).toHaveBeenLastCalledWith('w')
  })

  it('a refused file opens nothing; a missing one opens a tab by its path', async () => {
    const files = createEditorFiles(async (r) =>
      r.path === 'gone.ts' ? { kind: 'missing' } : { kind: 'refused' }
    )
    expect(await files.open('w', ref('../x'))).toBe('refused')
    expect(workspaceTabs(files.get(), 'w').tabs).toEqual([])
    await files.open('w', ref('gone.ts'))
    expect(activeTab(files.get(), 'w')?.id).toBe('/repo/gone.ts')
  })

  it('closing tabs forgets what they held', async () => {
    const files = createEditorFiles(async (r) => text(`/real/${r.path}`))
    await files.open('w', ref('a'))
    await files.open('w', ref('b'))
    await files.open('v', ref('c'))
    files.close('w', '/real/a')
    expect(files.doc('w', '/real/a')).toBeNull()
    files.closeAll('w')
    expect(files.doc('w', '/real/b')).toBeNull()
    files.keep(['w'])
    expect(files.doc('v', '/real/c')).toBeNull()
    expect(files.get()).toEqual({})
  })

  it('a file reopened in front after it read missing shows its new read', async () => {
    let result: EditorReadResult = { kind: 'missing' }
    const files = createEditorFiles(async () => result)
    await files.open('w', ref('new.ts'))
    const changed = vi.fn()
    files.subscribe(changed)
    result = text('/repo/new.ts')
    await files.open('w', ref('new.ts'))
    expect(files.doc('w', '/repo/new.ts')?.read).toEqual(text('/repo/new.ts'))
    expect(changed).toHaveBeenCalled()
  })

  it('a tab whose real path holds a newline keeps its document', async () => {
    const files = createEditorFiles(async (r) =>
      text(r.path === 'x' ? '/real/a\nb' : '/real/other')
    )
    await files.open('w', ref('x'))
    // Another tab opened: the tab list changes, and open tabs' documents stay.
    await files.open('w', ref('y'))
    expect(files.doc('w', '/real/a\nb')).not.toBeNull()
  })
})

describe('saving, closing and changes on disk (#83 D12, D13)', () => {
  const sha = (c: string): string => c.repeat(64)
  const textRead = (body: string, s: string, mtimeMs = 1): EditorReadResult => ({
    kind: 'text',
    text: body,
    eol: 'crlf',
    bom: false,
    base: { size: body.length, mtimeMs, sha256: sha(s) },
    realPath: '/real/a.ts'
  })
  /** A store over one file whose disk state the test sets; writes are recorded. */
  const setup = (): {
    files: ReturnType<typeof createEditorFiles>
    disk: { read: EditorReadResult; writeResult: EditorWriteResult | null }
    writes: EditorWrite[]
    type: (text: string) => void
  } => {
    const disk = {
      read: textRead('a\n', 'a') as EditorReadResult,
      writeResult: null as EditorWriteResult | null
    }
    const writes: EditorWrite[] = []
    const files = createEditorFiles(async () => disk.read, {
      stat: async () =>
        disk.read.kind === 'text'
          ? { kind: 'file', size: disk.read.base.size, mtimeMs: disk.read.base.mtimeMs }
          : { kind: 'missing' },
      write: async (_ref, write) => {
        writes.push(write)
        const result = disk.writeResult ?? {
          ok: true as const,
          base: { size: write.text.length, mtimeMs: 9, sha256: sha('s') }
        }
        if (result.ok) disk.read = { ...textRead(write.text, 's', 9) }
        return result
      }
    })
    const type = (text: string): void => {
      const doc = files.doc('w', '/real/a.ts')!
      const state =
        doc.state ?? EditorState.create({ doc: doc.read.kind === 'text' ? doc.read.text : '' })
      files.edited(
        'w',
        '/real/a.ts',
        state.update({ changes: { from: 0, to: state.doc.length, insert: text } }).state
      )
    }
    return { files, disk, writes, type }
  }

  it('is dirty while the text differs from what it read, and clean once saved', async () => {
    const { files, writes, type } = setup()
    await files.open('w', ref('a.ts'))
    type('ax\n')
    expect(files.status('w', '/real/a.ts').dirty).toBe(true)
    expect(files.dirtyCount('w')).toBe(1)
    type('a\n')
    expect(files.status('w', '/real/a.ts').dirty).toBe(false)
    type('ax\n')
    expect(await files.save('w', '/real/a.ts')).toBe(true)
    expect(writes).toEqual([
      { text: 'ax\n', eol: 'crlf', bom: false, base: { size: 2, mtimeMs: 1, sha256: sha('a') } }
    ])
    expect(files.status('w', '/real/a.ts')).toEqual({ dirty: false, notice: null, saveError: null })
  })

  it('a save after an outside write writes nothing and shows the bar', async () => {
    const { files, disk, writes, type } = setup()
    await files.open('w', ref('a.ts'))
    type('mine\n')
    disk.read = textRead('changed\n', 'c', 2)
    expect(await files.save('w', '/real/a.ts')).toBe(false)
    expect(writes).toEqual([])
    expect(files.status('w', '/real/a.ts').notice).toBe('changed')
    // Keep mine: the disk version is the base, and the next save writes over it.
    await files.keepMine('w', '/real/a.ts')
    expect(files.status('w', '/real/a.ts')).toMatchObject({ dirty: true, notice: null })
    expect(await files.save('w', '/real/a.ts')).toBe(true)
    expect(writes.map((w) => [w.text, w.base.sha256])).toEqual([['mine\n', sha('c')]])
  })

  it('a check reloads a clean tab and shows a dirty one the bar; Reload drops the edits', async () => {
    const { files, disk, type } = setup()
    await files.open('w', ref('a.ts'))
    type('a\n')
    disk.read = textRead('changed\n', 'c', 2)
    await files.check()
    expect(files.doc('w', '/real/a.ts')!.state!.doc.toString()).toBe('changed\n')
    expect(files.status('w', '/real/a.ts')).toEqual({ dirty: false, notice: null, saveError: null })

    type('mine\n')
    disk.read = textRead('again\n', 'd', 3)
    await files.check()
    expect(files.status('w', '/real/a.ts')).toMatchObject({ dirty: true, notice: 'changed' })
    expect(files.doc('w', '/real/a.ts')!.state!.doc.toString()).toBe('mine\n')
    await files.reload('w', '/real/a.ts')
    expect(files.doc('w', '/real/a.ts')!.state!.doc.toString()).toBe('again\n')
    expect(files.status('w', '/real/a.ts')).toEqual({ dirty: false, notice: null, saveError: null })

    disk.read = { kind: 'missing' }
    await files.check()
    expect(files.status('w', '/real/a.ts').notice).toBe('deleted')
  })

  it('a failed save keeps the tab dirty with the reason', async () => {
    const { files, disk, type } = setup()
    await files.open('w', ref('a.ts'))
    type('x\n')
    disk.writeResult = { ok: false, reason: 'failed', message: 'permission denied' }
    expect(await files.save('w', '/real/a.ts')).toBe(false)
    expect(files.status('w', '/real/a.ts')).toEqual({
      dirty: true,
      notice: null,
      saveError: 'permission denied'
    })
  })

  it('closing asks for each dirty tab in turn, stopping at Cancel', async () => {
    const files = createEditorFiles(async (r) => text(`/real/${r.path}`), {
      stat: async () => ({ kind: 'file', size: 2, mtimeMs: 1 }),
      write: async () => ({ ok: true, base })
    })
    for (const p of ['a', 'b', 'c']) await files.open('w', ref(p))
    const dirty = (id: string): void => {
      const state = EditorState.create({ doc: 'a\n' })
      files.edited('w', id, state.update({ changes: { from: 0, insert: 'x' } }).state)
    }
    dirty('/real/a')
    dirty('/real/c')
    files.askClose('w', ['/real/a', '/real/b', '/real/c'])
    expect(files.closeQuestion()).toMatchObject({ id: '/real/a', name: 'a' })
    await files.answerClose('discard')
    // b was clean: closed at once; c asks.
    expect(workspaceTabs(files.get(), 'w').tabs.map((t) => t.id)).toEqual(['/real/c'])
    expect(files.closeQuestion()).toMatchObject({ id: '/real/c' })
    await files.answerClose('cancel')
    expect(files.closeQuestion()).toBeNull()
    expect(workspaceTabs(files.get(), 'w').tabs.map((t) => t.id)).toEqual(['/real/c'])
    files.askClose('w', ['/real/c'])
    await files.answerClose('save')
    expect(workspaceTabs(files.get(), 'w').tabs).toEqual([])
  })
})

describe('Markdown Preview / Edit and the text it renders (#83 D10)', () => {
  const md = (realPath: string, body = '# a\n'): EditorReadResult => text(realPath, body)

  it('a Markdown tab opens in Preview, kept per tab while it is open; others have no mode', async () => {
    const files = createEditorFiles(async (r) => md(`/real/${r.path}`))
    await files.open('w', ref('README.md'))
    await files.open('w', ref('x.MARKDOWN'))
    await files.open('w', ref('a.ts'))
    expect(files.mode('w', '/real/README.md')).toBe('preview')
    expect(files.mode('w', '/real/x.MARKDOWN')).toBe('preview')
    expect(files.mode('w', '/real/a.ts')).toBeNull()
    const changed = vi.fn()
    files.subscribe(changed)
    files.setMode('w', '/real/README.md', 'edit')
    expect(changed).toHaveBeenCalledTimes(1)
    files.setMode('w', '/real/README.md', 'edit')
    files.setMode('w', '/real/a.ts', 'edit')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(files.mode('w', '/real/README.md')).toBe('edit')
    expect(files.mode('w', '/real/x.MARKDOWN')).toBe('preview')
    // Opened again while open, it keeps its mode; closed and opened, Preview again.
    await files.open('w', ref('README.md'))
    expect(files.mode('w', '/real/README.md')).toBe('edit')
    files.close('w', '/real/README.md')
    expect(files.mode('w', '/real/README.md')).toBeNull()
    await files.open('w', ref('README.md'))
    expect(files.mode('w', '/real/README.md')).toBe('preview')
  })

  it('gives the tab’s current text, dirty or not, and tells when a reload changes it', async () => {
    let body = '# a\n'
    const read = (r: EditorFileRef): EditorReadResult => ({
      kind: 'text',
      text: body,
      eol: 'lf',
      bom: false,
      base: { size: body.length, mtimeMs: body.length, sha256: body },
      realPath: `/real/${r.path}`
    })
    const files = createEditorFiles(async (r) => read(r), {
      stat: async () => ({ kind: 'file', size: body.length, mtimeMs: body.length }),
      write: async () => ({ ok: false, reason: 'refused' })
    })
    await files.open('w', ref('README.md'))
    expect(files.text('w', '/real/README.md')).toBe('# a\n')
    expect(files.text('w', '/nope')).toBeNull()
    // A silent reload of a tab never shown in the editor: the preview hears of it.
    const changed = vi.fn()
    files.subscribe(changed)
    body = '# changed\n'
    await files.check()
    expect(files.text('w', '/real/README.md')).toBe('# changed\n')
    expect(changed).toHaveBeenCalled()
    const state = EditorState.create({ doc: '# changed\n' })
    files.edited('w', '/real/README.md', state.update({ changes: { from: 0, insert: 'x' } }).state)
    expect(files.text('w', '/real/README.md')).toBe('x# changed\n')
  })
})

describe('drafts (#83 D11)', () => {
  const sha = (c: string): string => c.repeat(64)
  const fileRead = (body: string, s: string, mtimeMs = 1): EditorReadResult => ({
    kind: 'text',
    text: body,
    eol: 'crlf',
    bom: true,
    base: { size: body.length, mtimeMs, sha256: sha(s) },
    realPath: '/real/a.ts'
  })
  const setup = (): {
    files: ReturnType<typeof createEditorFiles>
    disk: { read: EditorReadResult }
    calls: string[]
    saved: EditorDraft[]
    type: (text: string) => void
  } => {
    const disk = { read: fileRead('a\n', 'a') }
    const calls: string[] = []
    const saved: EditorDraft[] = []
    const files = createEditorFiles(
      async () => disk.read,
      {
        stat: async () =>
          disk.read.kind === 'text'
            ? { kind: 'file', size: disk.read.base.size, mtimeMs: disk.read.base.mtimeMs }
            : { kind: 'missing' },
        write: async (_ref, write) => {
          if (disk.read.kind !== 'text' && !write.recreate) return { ok: false, reason: 'missing' }
          disk.read = fileRead(write.text, 's', 9)
          return { ok: true, base: (disk.read as { base: EditorFileBase }).base }
        }
      },
      {
        save: (draft) => {
          calls.push(`save ${draft.text}`)
          saved.push(draft)
        },
        delete: (workspaceId, realPath) => calls.push(`delete ${workspaceId} ${realPath}`),
        dirty: (count) => calls.push(`dirty ${count}`)
      }
    )
    const type = (text: string): void => {
      const doc = files.doc('w', '/real/a.ts')!
      const state = doc.state ?? EditorState.create({ doc: files.text('w', '/real/a.ts') ?? '' })
      files.edited(
        'w',
        '/real/a.ts',
        state.update({ changes: { from: 0, to: state.doc.length, insert: text } }).state
      )
    }
    return { files, disk, calls, saved, type }
  }
  const draftOf = (text: string, over: Partial<EditorDraft> = {}): EditorDraft => ({
    workspaceId: 'w',
    ref: ref('a.ts'),
    realPath: '/real/a.ts',
    text,
    eol: 'crlf',
    bom: true,
    base: { size: 2, mtimeMs: 1, sha256: sha('a') },
    ...over
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('saves a dirty tab’s draft 2 s after its last edit, and deletes it once clean', async () => {
    vi.useFakeTimers()
    const { files, calls, saved, type } = setup()
    await files.open('w', ref('a.ts'))
    type('d\n')
    vi.advanceTimersByTime(1500)
    type('dr\n')
    vi.advanceTimersByTime(1999)
    expect(calls).toEqual(['dirty 1'])
    vi.advanceTimersByTime(1)
    expect(saved).toEqual([draftOf('dr\n')])
    type('a\n')
    expect(calls.slice(2)).toEqual(['delete w /real/a.ts', 'dirty 0'])
    vi.advanceTimersByTime(5000)
    expect(saved).toHaveLength(1)
  })

  it('a clean edit before the 2 s writes no draft and deletes none', async () => {
    vi.useFakeTimers()
    const { files, calls, type } = setup()
    await files.open('w', ref('a.ts'))
    type('d\n')
    type('a\n')
    vi.advanceTimersByTime(5000)
    expect(calls).toEqual(['dirty 1', 'dirty 0'])
  })

  it('flushes every dirty tab’s pending draft at once (the quit save)', async () => {
    vi.useFakeTimers()
    const { files, saved, type } = setup()
    await files.open('w', ref('a.ts'))
    type('d\n')
    files.flushDrafts()
    expect(saved).toEqual([draftOf('d\n')])
    // Written already: nothing more at the 2 s, nor at a second flush.
    vi.advanceTimersByTime(5000)
    files.flushDrafts()
    expect(saved).toHaveLength(1)
  })

  it('saving, closing or discarding deletes the draft', async () => {
    const { files, calls, type } = setup()
    await files.open('w', ref('a.ts'))
    type('d\n')
    files.flushDrafts()
    expect(await files.save('w', '/real/a.ts')).toBe(true)
    expect(calls).toContain('delete w /real/a.ts')
    calls.length = 0
    type('e\n')
    files.flushDrafts()
    files.close('w', '/real/a.ts')
    expect(calls).toEqual(['dirty 1', 'save e\n', 'delete w /real/a.ts', 'dirty 0'])
  })

  it('restores a draft as a dirty tab without showing the editor; a gone workspace’s is deleted', async () => {
    const { files, calls } = setup()
    const shown = vi.fn()
    files.onShow(shown)
    await files.restore([draftOf('draft\n'), draftOf('x', { workspaceId: 'gone' })], ['w'])
    expect(calls).toContain('delete gone /real/a.ts')
    expect(workspaceTabs(files.get(), 'w').tabs.map((t) => t.id)).toEqual(['/real/a.ts'])
    expect(files.text('w', '/real/a.ts')).toBe('draft\n')
    expect(files.status('w', '/real/a.ts')).toEqual({ dirty: true, notice: null, saveError: null })
    expect(shown).not.toHaveBeenCalled()
    // Its draft is on disk already: a flush writes nothing, and typing back the file's text cleans it.
    files.flushDrafts()
    expect(calls.filter((c) => c.startsWith('save'))).toEqual([])
    const doc = files.doc('w', '/real/a.ts')!
    const state = EditorState.create({ doc: 'a\n' })
    files.edited('w', '/real/a.ts', state)
    expect(doc.state).toBe(state)
    expect(files.status('w', '/real/a.ts').dirty).toBe(false)
    expect(calls).toContain('delete w /real/a.ts')
  })

  it('a draft whose file changed meanwhile shows the bar', async () => {
    const { files, disk } = setup()
    disk.read = fileRead('changed\n', 'c', 5)
    await files.restore([draftOf('draft\n')], ['w'])
    expect(files.status('w', '/real/a.ts')).toMatchObject({ dirty: true, notice: 'changed' })
    // Keep mine takes the disk as the base; the tab stays dirty (its draft differs).
    await files.keepMine('w', '/real/a.ts')
    expect(files.status('w', '/real/a.ts')).toMatchObject({ dirty: true, notice: null })
  })

  it('a draft whose file is gone shows Deleted on disk; Save writes it again', async () => {
    const { files, disk } = setup()
    disk.read = { kind: 'missing' }
    await files.restore([draftOf('draft\n')], ['w'])
    expect(files.status('w', '/real/a.ts')).toEqual({
      dirty: true,
      notice: 'deleted',
      saveError: null
    })
    expect(await files.save('w', '/real/a.ts')).toBe(true)
    expect(disk.read).toMatchObject({ kind: 'text', text: 'draft\n' })
    expect(files.status('w', '/real/a.ts')).toEqual({ dirty: false, notice: null, saveError: null })
  })
})

describe('a save racing a check (#83 D12, D13)', () => {
  it('waits for a check that started before it, so an outside rewrite of the same bytes saves', async () => {
    const sha = 'a'.repeat(64)
    let diskMtime = 1
    const deferred = (): { promise: Promise<void>; resolve: () => void } => {
      let resolve = (): void => {}
      const promise = new Promise<void>((r) => (resolve = r))
      return { promise, resolve }
    }
    const statGate = deferred()
    const writeGate = deferred()
    let stats = 0
    const files = createEditorFiles(
      async () => ({
        kind: 'text',
        text: 'a\n',
        eol: 'lf',
        bom: false,
        base: { size: 2, mtimeMs: diskMtime, sha256: sha },
        realPath: '/real/a.ts'
      }),
      {
        stat: async () => {
          // The check's stat is slow, and answers after the outside rewrite.
          if (stats++ === 0) await statGate.promise
          return { kind: 'file', size: 2, mtimeMs: diskMtime }
        },
        write: async (_ref, write) => {
          await writeGate.promise
          return write.base.mtimeMs === diskMtime
            ? { ok: true, base: { size: 3, mtimeMs: 9, sha256: 'b'.repeat(64) } }
            : { ok: false, reason: 'conflict' }
        }
      }
    )
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 20; i++) await Promise.resolve()
    }
    await files.open('w', ref('a.ts'))
    files.edited('w', '/real/a.ts', EditorState.create({ doc: 'ax\n' }))
    const check = files.check()
    const saved = files.save('w', '/real/a.ts')
    await flush()
    // Rewritten outside with the same bytes: a new mtime, the same hash.
    diskMtime = 2
    statGate.resolve()
    await flush()
    writeGate.resolve()
    await check
    expect(await saved).toBe(true)
    expect(files.status('w', '/real/a.ts')).toEqual({ dirty: false, notice: null, saveError: null })
  })
})

describe('checks (#83 D13)', () => {
  it('a check with no tab open never blocks the next one', async () => {
    let stats = 0
    const files = createEditorFiles(async () => text('/real/a'), {
      stat: async () => {
        stats++
        return { kind: 'file', size: 2, mtimeMs: 1 }
      },
      write: async () => ({ ok: true, base })
    })
    await files.check()
    await files.open('w', ref('a'))
    await files.check()
    expect(stats).toBe(1)
  })
})

describe('lone CRs, a stuck question and text too large to save (#83 D7, D11, D12)', () => {
  /** A store over `/real/a.txt` holding `body`; writes and drafts recorded. */
  const setup = (
    body: string
  ): {
    files: ReturnType<typeof createEditorFiles>
    writes: EditorWrite[]
    drafts: EditorDraft[]
  } => {
    const read: EditorReadResult = {
      kind: 'text',
      text: body,
      eol: 'lf',
      bom: false,
      base: { size: body.length, mtimeMs: 1, sha256: 'a'.repeat(64) },
      realPath: '/real/a.txt'
    }
    const writes: EditorWrite[] = []
    const drafts: EditorDraft[] = []
    const files = createEditorFiles(
      async () => read,
      {
        stat: async () => ({ kind: 'file', size: body.length, mtimeMs: 1 }),
        write: async (_ref, write) => {
          writes.push(write)
          return { ok: true, base: { size: 1, mtimeMs: 2, sha256: 'b'.repeat(64) } }
        }
      },
      { save: (draft) => drafts.push(draft), delete: () => {}, dirty: () => {} }
    )
    return { files, writes, drafts }
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps a lone CR a character: clean when opened and after type and undo, saved as it was', async () => {
    const { files, writes } = setup('a\rb\nc\n')
    await files.open('w', ref('a.txt'))
    let state = editorTextState(files.text('w', '/real/a.txt')!, [history()])
    const view = {
      get state() {
        return state
      },
      dispatch: (tr: Transaction): void => {
        state = tr.state
        files.edited('w', '/real/a.txt', state)
      }
    }
    files.keepState('w', '/real/a.txt', state)
    expect(state.doc.lines).toBe(3)
    expect(files.text('w', '/real/a.txt')).toBe('a\rb\nc\n')
    expect(files.status('w', '/real/a.txt').dirty).toBe(false)
    view.dispatch(state.update({ changes: { from: state.doc.length, insert: 'X' } }))
    expect(files.status('w', '/real/a.txt').dirty).toBe(true)
    undo(view)
    expect(files.text('w', '/real/a.txt')).toBe('a\rb\nc\n')
    expect(files.status('w', '/real/a.txt').dirty).toBe(false)
    view.dispatch(state.update({ changes: { from: state.doc.length, insert: 'X' } }))
    expect(await files.save('w', '/real/a.txt')).toBe(true)
    expect(writes.map((w) => w.text)).toEqual(['a\rb\nc\nX'])
  })

  it('takes pasted or dropped CRLF and CR line breaks as the tab\u2019s own, in a CRLF and an LF tab', async () => {
    for (const eol of ['crlf', 'lf'] as const) {
      const writes: EditorWrite[] = []
      const files = createEditorFiles(
        async () => ({
          kind: 'text',
          text: 'a\rb\n',
          eol,
          bom: false,
          base: { size: 4, mtimeMs: 1, sha256: 'a'.repeat(64) },
          realPath: '/real/a.txt'
        }),
        {
          stat: async () => ({ kind: 'file', size: 4, mtimeMs: 1 }),
          write: async (_ref, write) => {
            writes.push(write)
            return { ok: true, base: { size: 1, mtimeMs: 2, sha256: 'b'.repeat(64) } }
          }
        }
      )
      await files.open('w', ref('a.txt'))
      const state = editorTextState(files.text('w', '/real/a.txt')!)
      // As CodeMirror's paste and drop do: the clipboard input filters, then the state's split.
      const pasted = state
        .facet(EditorView.clipboardInputFilter)
        .reduce((text, filter) => filter(text, state), 'x\r\ny\rz')
      files.edited(
        'w',
        '/real/a.txt',
        state.update({
          changes: { from: state.doc.length, insert: state.toText(pasted) },
          userEvent: 'input.paste'
        }).state
      )
      expect(await files.save('w', '/real/a.txt')).toBe(true)
      // The file's own lone CR stays; the pasted breaks are the tab's, written with its ending.
      expect(writes.map((w) => [w.text, w.eol])).toEqual([['a\rb\nx\ny\nz', eol]])
    }
  })

  it('forgets a close question whose tab is gone, so later closes still ask', async () => {
    const { files } = setup('a\n')
    await files.open('w', ref('a.txt'))
    await files.open('v', ref('a.txt'))
    const dirty = (workspaceId: string): void => {
      const state = editorTextState('a\n')
      files.edited(
        workspaceId,
        '/real/a.txt',
        state.update({ changes: { from: 0, insert: 'x' } }).state
      )
    }
    dirty('w')
    dirty('v')
    files.askClose('w', ['/real/a.txt'])
    expect(files.closeQuestion()).toMatchObject({ workspaceId: 'w' })
    // Its workspace deleted (a Sync change) while the question is up.
    files.keep(['v'])
    expect(files.closeQuestion()).toBeNull()
    files.askClose('v', ['/real/a.txt'])
    expect(files.closeQuestion()).toMatchObject({ workspaceId: 'v', id: '/real/a.txt' })
  })

  it('refuses text over 5 MB before main: the size under the header, dirty, no draft', async () => {
    vi.useFakeTimers()
    const { files, writes, drafts } = setup('a\n')
    await files.open('w', ref('a.txt'))
    // One character over main's cap, two bytes over in UTF-8.
    const big = 'x'.repeat(EDITOR_TEXT_LIMIT) + 'é'
    const state = editorTextState('a\n')
    files.edited(
      'w',
      '/real/a.txt',
      state.update({ changes: { from: 0, to: state.doc.length, insert: big } }).state
    )
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS * 2)
    files.flushDrafts()
    expect(drafts).toEqual([])
    expect(await files.save('w', '/real/a.txt')).toBe(false)
    expect(writes).toEqual([])
    expect(files.status('w', '/real/a.txt')).toEqual({
      dirty: true,
      notice: null,
      saveError: `too large to save (${formatSize(EDITOR_TEXT_LIMIT + 2)})`
    })
  })
})

describe('reopening tabs at launch (#84 D1.5, D2)', () => {
  it('opens the recorded tabs in order with the active one and Markdown modes, the editor not shown', async () => {
    const reads = new Map<string, EditorReadResult>([
      ['a.ts', text('/real/a.ts')],
      ['README.md', text('/real/README.md', '# Hi\n')],
      ['doc.md', text('/real/doc.md', '# Doc\n')]
    ])
    const files = createEditorFiles(
      async (r) => reads.get(r.path) ?? { kind: r.path === 'gone.ts' ? 'missing' : 'refused' }
    )
    const shown = vi.fn()
    files.onShow(shown)
    await files.restoreTabs('w', {
      active: '/real/README.md',
      items: [
        { ref: ref('a.ts') },
        { ref: ref('README.md'), markdown: 'preview' },
        // Refused now (a listed file Agent setup no longer lists): skipped.
        { ref: ref('../outside.ts') },
        { ref: ref('doc.md'), markdown: 'edit' },
        // Gone: a tab by its path, as an open would show it.
        { ref: ref('gone.ts') }
      ]
    })
    expect(workspaceTabs(files.get(), 'w').tabs.map((t) => t.id)).toEqual([
      '/real/a.ts',
      '/real/README.md',
      '/real/doc.md',
      '/repo/gone.ts'
    ])
    expect(activeTab(files.get(), 'w')?.id).toBe('/real/README.md')
    expect(files.mode('w', '/real/README.md')).toBe('preview')
    expect(files.mode('w', '/real/doc.md')).toBe('edit')
    expect(files.doc('w', '/repo/gone.ts')?.read).toEqual({ kind: 'missing' })
    expect(shown).not.toHaveBeenCalled()
  })

  it('keeps a tab restored from its draft, dirty with its text, in its recorded place', async () => {
    const reads = new Map<string, EditorReadResult>([
      ['a.ts', text('/real/a.ts')],
      ['b.ts', text('/real/b.ts')]
    ])
    const files = createEditorFiles(async (r) => reads.get(r.path)!)
    await files.restore(
      [
        {
          workspaceId: 'w',
          ref: ref('b.ts'),
          realPath: '/real/b.ts',
          text: 'unsaved\n',
          eol: 'lf',
          bom: false,
          base
        }
      ],
      ['w']
    )
    await files.restoreTabs('w', {
      active: '/real/a.ts',
      items: [{ ref: ref('a.ts') }, { ref: ref('b.ts') }]
    })
    expect(workspaceTabs(files.get(), 'w').tabs.map((t) => t.id)).toEqual([
      '/real/a.ts',
      '/real/b.ts'
    ])
    expect(activeTab(files.get(), 'w')?.id).toBe('/real/a.ts')
    expect(files.text('w', '/real/b.ts')).toBe('unsaved\n')
    expect(files.status('w', '/real/b.ts').dirty).toBe(true)
  })

  it('keeps a draft tab the record never named after the recorded ones', async () => {
    const files = createEditorFiles(async (r) => text(`/real/${r.path}`))
    await files.restore(
      [
        {
          workspaceId: 'w',
          ref: ref('z.ts'),
          realPath: '/real/z.ts',
          text: 'z\n',
          eol: 'lf',
          bom: false,
          base
        }
      ],
      ['w']
    )
    await files.restoreTabs('w', { items: [{ ref: ref('a.ts') }] })
    expect(workspaceTabs(files.get(), 'w').tabs.map((t) => t.id)).toEqual([
      '/real/a.ts',
      '/real/z.ts'
    ])
    // No recorded active tab: the one in front stays.
    expect(activeTab(files.get(), 'w')?.id).toBe('/real/z.ts')
  })
})
