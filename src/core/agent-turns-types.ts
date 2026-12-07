/** `board turns`' shared shapes (no Node imports: the renderer answers the command). */

/** The turns `board turns` prints by default. */
export const TURNS_DEFAULT = 1

/** What main answers for `board turns`: the text, none (no transcript or prompt), or an error. */
export type TurnsRead =
  { state: 'turns'; text: string } | { state: 'none' } | { state: 'error'; reason: string }
