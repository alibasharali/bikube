/**
 * Where an agent's edits stand in a file as it is now: the editor marks these lines when a
 * changed file is opened from the changelog. Node- and DOM-free.
 */

/**
 * The lines of `doc` (1-based) the edit `texts` cover: each text where it is found whole, every
 * place it stands, by its non-blank lines. A text that is the whole document marks nothing: a new
 * file is new everywhere.
 */
export function changedLines(doc: string, texts: readonly string[]): number[] {
  const starts: number[] = [0]
  for (let i = 0; i < doc.length; i++) if (doc[i] === '\n') starts.push(i + 1)
  const lineOf = (offset: number): number => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid] <= offset) low = mid
      else high = mid - 1
    }
    return low + 1
  }
  const lines = new Set<number>()
  const whole = doc.trim()
  for (const raw of texts) {
    const text = raw.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '')
    if (!text.trim() || text.trim() === whole) continue
    let from = 0
    for (let found = 0; found < 20; found++) {
      const at = doc.indexOf(text, from)
      if (at < 0) break
      const first = lineOf(at)
      const last = lineOf(at + text.length - 1)
      for (let line = first; line <= last; line++) {
        const end = line < starts.length ? starts[line] - 1 : doc.length
        if (doc.slice(starts[line - 1], end).trim()) lines.add(line)
      }
      from = at + text.length
    }
  }
  return [...lines].sort((a, b) => a - b)
}
