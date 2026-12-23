/**
 * Bikube's own hover hints, in place of the browser's: every `title` in a document shows in the
 * app's look when its element is pointed at or focused with the keyboard, never as the native
 * tooltip. By default it shows after the pointer has rested a moment (`HINT_DELAY_MS`), as a
 * tooltip does; inside an element marked `data-hint-now` (the architecture diagram) it shows at
 * once. Code keeps writing plain `title="…"` (a line break in it is a line break in
 * the hint); this layer takes each over the moment it is hovered, by holding the text and taking
 * the attribute off while the pointer is there, and puts it back when the pointer leaves, so the
 * DOM reads as React wrote it whenever nothing is hovered. One per document: the main page and
 * every card window. Plain DOM, no React, and no `instanceof` (a card window is another realm).
 */

/** The attribute holding a taken-over title while its element is hovered or focused. */
export const HINT_ATTR = 'data-hint'
/** On an element or one around it: its hints show at once, with no wait. */
export const HINT_NOW_ATTR = 'data-hint-now'
/** How long the pointer rests on an element before its hint shows. */
export const HINT_DELAY_MS = 400

const GAP = 6
const EDGE = 8

interface Shown {
  target: Element
  observer: MutationObserver
}

const isElement = (node: unknown): node is Element =>
  typeof node === 'object' && node !== null && (node as Node).nodeType === 1

/** The nearest element with a title to show, taken over or not. */
function hinted(from: unknown): Element | null {
  if (!isElement(from)) return null
  const found = from.closest(`[title], [${HINT_ATTR}]`)
  // An SVG's own <title> child is its name, not an attribute.
  if (!found) return null
  const text = found.getAttribute('title') || found.getAttribute(HINT_ATTR)
  return text && text.trim() ? found : null
}

/**
 * Shows every `title` of `doc` as Bikube's hint. Returns what removes it again (a card window
 * closing). Does nothing when hints are switched off (`window.bikube.nativeTitles`, smoke tests).
 */
export function installHoverHints(doc: Document): () => void {
  const view = doc.defaultView
  if (!view) return () => {}
  const hint = doc.createElement('div')
  hint.className = 'hover-hint'
  hint.setAttribute('role', 'tooltip')
  hint.hidden = true
  doc.body.append(hint)
  let shown: Shown | null = null
  let timer: ReturnType<typeof setInterval> | undefined
  let wait: ReturnType<typeof setTimeout> | undefined

  /** Takes the element's title: kept in `data-hint`, off the element so no native tooltip comes. */
  const take = (target: Element): string => {
    const title = target.getAttribute('title')
    if (title !== null) {
      target.setAttribute(HINT_ATTR, title)
      target.removeAttribute('title')
    }
    return target.getAttribute(HINT_ATTR) ?? ''
  }

  const place = (target: Element): void => {
    const rect = target.getBoundingClientRect()
    const width = hint.offsetWidth
    const height = hint.offsetHeight
    const left = Math.max(
      EDGE,
      Math.min(view.innerWidth - width - EDGE, rect.left + rect.width / 2 - width / 2)
    )
    // Below its element, or above when there is no room below.
    const below = rect.bottom + GAP
    const top = below + height + EDGE <= view.innerHeight ? below : rect.top - GAP - height
    hint.style.left = `${Math.round(left)}px`
    hint.style.top = `${Math.round(Math.max(EDGE, top))}px`
  }

  const hide = (): void => {
    clearTimeout(wait)
    if (!shown) return
    const { target, observer } = shown
    shown = null
    observer.disconnect()
    clearInterval(timer)
    hint.hidden = true
    // Back as it was written, for whatever reads the DOM while nothing is hovered.
    const text = target.getAttribute(HINT_ATTR)
    if (text !== null && target.isConnected) {
      if (!target.hasAttribute('title')) target.setAttribute('title', text)
      target.removeAttribute(HINT_ATTR)
    }
  }

  const show = (target: Element): void => {
    if (shown?.target === target) return
    hide()
    // Taken at once, so the native tooltip never comes; shown once the pointer has rested.
    const text = take(target)
    if (!text.trim()) return
    hint.textContent = text
    const reveal = (): void => {
      if (shown?.target !== target) return
      hint.hidden = false
      place(target)
    }
    if (target.closest(`[${HINT_NOW_ATTR}]`)) wait = setTimeout(reveal, 0)
    else wait = setTimeout(reveal, HINT_DELAY_MS)
    // A title written again while it shows (a live count, a changed label) is taken at once.
    const observer = new view.MutationObserver(() => {
      if (!target.hasAttribute('title')) return
      hint.textContent = take(target)
      if (!hint.hidden) place(target)
    })
    observer.observe(target, { attributes: true, attributeFilter: ['title'] })
    shown = { target, observer }
    // Gone, or no longer under the pointer or focused (its row re-rendered, a menu closed).
    timer = setInterval(() => {
      if (!shown) return
      const el = shown.target
      if (!el.isConnected || !(el.matches(':hover') || el.matches(':focus-visible'))) hide()
    }, 250)
  }

  const onOver = (event: Event): void => {
    const target = hinted(event.target)
    if (target) show(target)
    else hide()
  }
  const onOut = (event: Event): void => {
    if (!shown) return
    const to = (event as PointerEvent).relatedTarget
    if (isElement(to) && shown.target.contains(to)) return
    hide()
  }
  const onFocus = (event: Event): void => {
    const target = isElement(event.target) ? event.target : null
    // Keyboard focus only: a click's focus would show it under a pointer that may have left.
    if (!target || !target.matches(':focus-visible')) return
    const own = target.hasAttribute('title') || target.hasAttribute(HINT_ATTR) ? target : null
    if (own) show(own)
  }
  const onKey = (event: Event): void => {
    if ((event as KeyboardEvent).key === 'Escape') hide()
  }

  doc.addEventListener('pointerover', onOver, true)
  doc.addEventListener('pointerout', onOut, true)
  doc.addEventListener('pointerdown', hide, true)
  doc.addEventListener('focusin', onFocus, true)
  doc.addEventListener('focusout', hide, true)
  doc.addEventListener('keydown', onKey, true)
  doc.addEventListener('scroll', hide, true)
  doc.addEventListener('wheel', hide, { capture: true, passive: true })
  view.addEventListener('blur', hide)
  return () => {
    hide()
    doc.removeEventListener('pointerover', onOver, true)
    doc.removeEventListener('pointerout', onOut, true)
    doc.removeEventListener('pointerdown', hide, true)
    doc.removeEventListener('focusin', onFocus, true)
    doc.removeEventListener('focusout', hide, true)
    doc.removeEventListener('keydown', onKey, true)
    doc.removeEventListener('scroll', hide, true)
    doc.removeEventListener('wheel', hide, true)
    view.removeEventListener('blur', hide)
    hint.remove()
  }
}
