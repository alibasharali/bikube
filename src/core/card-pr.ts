/**
 * A card's linked pull request: a URL an agent (or the user) sets with `board pr <card> <url>`,
 * shown as a chip on the board card that opens it. Just a link: Bikube reads nothing from it.
 * Saved and synced like the card's description. Plain TS.
 */
import { openableUrl } from './terminal-links'

export type PrLinkCheck = { ok: true; value: string | undefined } | { ok: false; error: string }

/** The link as kept: an http or https URL; '' (or only spaces) for none. */
export function checkPrLink(text: string): PrLinkCheck {
  const trimmed = text.trim()
  if (!trimmed) return { ok: true, value: undefined }
  const url = openableUrl(trimmed)
  return url
    ? { ok: true, value: url }
    : { ok: false, error: 'board: a pull request link is an http or https URL' }
}

/** Whether `value` is a link a file may hold. */
export const isPrLink = (value: unknown): value is string =>
  typeof value === 'string' && openableUrl(value) === value

/**
 * The chip's text: `#<n>` when the URL names a numbered pull or merge request (GitHub's `/pull/12`,
 * Azure DevOps' `/pullrequest/12`, GitLab's `/merge_requests/12`, Bitbucket's `/pull-requests/12`),
 * else `PR`.
 */
export function prLinkLabel(url: string): string {
  const match = /\/(?:pull|pulls|pullrequest|pull-requests|merge_requests)\/(\d+)(?:[/?#]|$)/i.exec(
    url
  )
  return match ? `#${match[1]}` : 'PR'
}
