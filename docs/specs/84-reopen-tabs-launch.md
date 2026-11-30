---
item: 84
type: feature
title: ReOpen tabs on launch
status: approved
branch: claude/84-reopen-tabs-launch
---

# Reopen at launch

## Problem

Today, quitting Bikube loses everything that was open: after a launch every card is Stopped, temporary terminals and split panes are gone, every workspace shows its board and only dirty editor tabs come back (drafts, #83 D11). A developer running many agents has to find and reopen each card, shell and file by hand. After this ships, a setting (offered once after the first quit) makes the next launch reopen what was open: running cards, shells, the Orchestrator and temporary terminals are listed again in the sidebar and each starts (agents resuming their conversations, with their split panes) when it is shown, while each workspace's open view and its editor tabs come back on the workspace that was active.

## Domain decisions

- **D1 – What is reopened:** with the setting on, a launch brings back, for every workspace still on the board (each terminal below *reopened*: listed open, started when shown, D3):
  1. every card that was running (its main pane), started as an open from the board would start it: a Claude Code card resumes its conversation (`--resume`, with #80's restore-or-ask, so a gone conversation shows its `ConversationCheckView` as on any open), a preset card its latest session, a Custom card re-runs its startup command, a plain card its shell;
  2. every named shell that was running, except a trigger (a one-shot command, #42-era `type: 'trigger'`, never re-run unattended), and the workspace's Orchestrator if it was running (resuming its conversation, #81);
  3. every temporary shell (`Terminal N`) that was running, with the same name, started in the last local directory its main pane reported (`splitDirectory`'s rules, #45 D8: OSC 7, local host, still an existing directory), else the workspace folder; a temporary shell's own command (`board terminal <command>`) is not typed again;
  4. each running card's, shell's and terminal's split layout: the tree, its ratios, the focused pane and zoom; each extra pane a fresh shell started in that pane's last reported directory (as D1.3), else the card's directory;
  5. each workspace's view (#31 D19): its open card, shell, terminal or Orchestrator, its Agent setup page (and every workspace's Agent setup sidebar row, App's `openSetups`), or its file editor; and every editor tab (#83), clean ones too, in its order with the active tab, each tab's Markdown mode, reopened by its `EditorFileRef`; a dirty tab still comes back from its draft as today, the draft winning over the record;
  6. the active workspace (already kept per machine by the state file) and the side panel's state (already a setting) stay as they are.
  *Why:* the developer picked all of these in round 1, plus "editor and files"; round 3 Q2 left triggers out.
- **D2 – Not reopened:** card windows (#53): a card that was in its own window comes back running on the main window's board, not in a window. Find, the palette, dialogs, scroll positions and inline images are not kept. A card, shell or workspace that no longer exists (deleted, or removed by sync, #13) is skipped; an editor tab whose file is gone or refused opens as it would today (D7 `missing`, #83) and a listed (Agent setup) ref no longer listed is skipped. *Why:* round 1 left card windows out; the rest is runtime state no item keeps.
- **D3 – When things start (revised in round 3):** at launch only the terminal in focus starts: the active workspace's view when it is one of the reopened terminals (its card, shell, terminal or Orchestrator shown at full size). Every other reopened terminal is *pending*: listed in the sidebar tree under its workspace (and in Split's Agents section for an agent row, in its Idle group) like a running one, but marked not started (no running dot, muted, `Not started` as its status word and in its tooltip), and nothing spawns for it. A pending terminal starts the first time it is shown: a click on its sidebar row, the palette, `board open`/`board start`, a card opened from the board, or its workspace becoming active while its reopened view (D1.5) is that terminal; it then starts as an open from the board starts it (D1.1–D1.3) and its split layout (D1.4) comes back right after its main pane spawned, before its extra panes start one after another. A pending temporary shell exists in its workspace (same name, D1.3 folder) from launch, so its name is taken, and is removed when its row is closed. A start that fails (a refused spawn, `SSH failed`, a failed pending worktree) shows as it does today. Closing a pending row (its Close, or Close card on it) forgets it without starting it. Autostart shells keep their rule and are not started twice; a pending entry already running (an autostart shell) is simply no longer pending. *Why:* round 1 Q2 asked for every terminal at launch; round 3 Q1 replaced it: "only what is in focus … when you click on another session that is open the terminal starts then, so that we don't get a bunch of terminals launching at the same time".
- **D4 – SSH:** cards and shells of SSH workspaces reopen like local ones; a failed connection shows `SSH failed` as today. *Why:* round 2 Q2.
- **D5 – The record:** what to reopen is a record (`ReopenRecord`) in `<userData>/bikube-session.json` (0600, written to a `.tmp` and renamed; this machine's only, never in `bikube-state.json` or the Sync folder's `bikube-board.json`). Shape (version 1):
  ```
  { version: 1, savedAt: <ms>,
    workspaces: { [workspaceId]: {
      running: [{ id, kind: 'card'|'shell'|'orchestrator'|'temporary', name?, directory?,
                  layout?: { tree, focused, zoomed, panes: { [paneId]: { directory? } } } }],
      view?: { kind: 'card', cardId } | { kind: 'agentSetup' } | { kind: 'files' },
      agentSetupOpen?: true,
      tabs?: { active?: <tab id>, items: [{ ref: EditorFileRef, markdown?: 'preview'|'edit' }] } } } }
  ```
  `name` and `directory` only for a temporary shell; anything malformed is dropped entry by entry (a bad file reads as no record). The renderer builds it (a Node-free `reopen-record` core module: build from the live state, validate, plan the launch) and main alone reads and writes the file (IPC `reopen:read`, `reopen:save`, `reopen:delete`, main window's main frame only). *Why:* round 1 Q5: this machine only, separate file, never synced.
- **D6 – Kept up to date, and crashes:** the renderer writes the record 1 s after the last change to anything in D1 (a start, a stop, an open, a split, a tab, a pending terminal started or forgotten) and once more at `app:quitting` through card-terminals' `onQuitSave` (sent before `scrollback:quitSaved`, so main's `QUIT_SAVE_WAIT_MS` covers it). A pending terminal (D3) is written as a running entry with the layout and folder the launch record gave it, so a quit or crash before it is shown loses nothing and the next launch lists it again; this replaces the writer hold of the ship review. A starting pending terminal stays in the record that way until its main pane runs (its layout and folders then read live, an extra pane or temporary shell that reported no folder keeping the one it started in) or its start ended. The writer writes nothing, not even at a quit, until the launch has put back what the launch record holds (views, Agent setup rows, editor tabs and the pending terminals, some only after main answered; at most 15 s), so a quit right after launch keeps the launch record. After `app:quitting` it writes nothing more, so the shells the quit stops never leave the record. A crash or SIGKILL leaves the last debounced write, which the next launch uses. *Why:* round 1 Q6, round 3 Q1.
- **D7 – The setting:** the preference `reopenAtLaunch` (`Preferences`, off by default, written only when on) is a switch in Settings > General labelled `Reopen terminals and tabs at launch`, with the line `Cards, shells and terminals that were running start again, with their panes, views and editor tabs.` Turning it off stops nothing, but deletes the record and stops writing it unless D8's prompt is still to come. *Why:* round 1 Q4: off by default.
- **D8 – The one-time prompt:** Bikube never cancels a quit, so the offer comes at the next launch. While `reopenAtLaunch` is off and the preference `reopenAsked` (false by default) is false, the renderer keeps writing the record anyway, so there is something to offer. At a launch where that holds and the record names at least one running terminal or editor tab in a workspace on the board, a modal dialog shows before anything in D1 starts (autostart shells wait too): title `Reopen what was open when Bikube quit?`, the line `<n> terminals and <m> files` (each part only when non-zero, singular for 1), and three buttons: **Reopen** (default, Enter: sets `reopenAtLaunch` on, saves `reopenAsked: true`, reopens now per D1), **Not now** (Esc: reopens nothing and starts autostart shells; asks again at the next launch that has a record) and **Don't ask again** (saves `reopenAsked: true`, deletes the record, reopens nothing). It is not shown over the first launch's view prompt (`ViewPrompt`, which only shows with no workspace) and never while `reopenAtLaunch` is on. Settings' switch saves `reopenAsked: true` when changed either way. *Why:* round 2 Q1.
- **D9 – Launch order:** the record is read once at launch, after the board state and settings are loaded and before the first autostart. With the setting on (or on Reopen) the launch plan (`planReopen`: the record filtered against the current board, D2, triggers dropped, D1.2) is applied in one step: views, `openSetups`, tabs and the pending terminals first, then the active workspace's terminal in focus starts (D3). The `no remembered view after a restart` behaviour (`e2e/persistence.spec.ts`) stays as it is while the setting is off.

## Acceptance criteria

- **AC1 – Running cards come back:** Given the setting on, a workspace with a plain card `A` running and a Stopped card `B`, when Bikube quits and launches, then `A`'s sidebar tree row is listed `Not started` with no shell spawned for it and `B` has none; a click on `A`'s row opens it running.
- **AC2 – Agents resume:** Given the setting on and a Claude Code card running the fake `claude` with session id `S`, when Bikube quits and launches, then the fake `claude` logs nothing until the card's sidebar row is clicked, and then logs `--resume S`.
- **AC3 – Custom command re-runs:** Given the setting on and a running card with the Custom command `echo reopened-ok; exec sleep 100`, when Bikube quits and launches, then once it is opened its terminal shows `reopened-ok` again after the `── Previous output ·` separator.
- **AC4 – Shells, Orchestrator and temporary terminals:** Given the setting on, a running named shell `Dev`, a stopped named shell `Idle`, the Orchestrator running and `Terminal 2` running after `cd /tmp` (bash's shell integration), when Bikube quits and launches, then `Dev`, the Orchestrator and a `Terminal 2` are listed `Not started` and `Idle` isn't; each starts when its row is clicked (the Orchestrator logging `--resume`), and `pwd` typed in `Terminal 2` prints `/tmp`. A trigger shell running at quit is neither listed nor run again.
- **AC5 – Views and active workspace:** Given the setting on, workspace `P` showing card `A` at full size, workspace `Q` (active) showing its Agent setup page, when Bikube quits and launches, then `Q` is active showing Agent setup with nothing started, and selecting `P` from another workspace shows `A` at full size, running, with its `Agent setup` sidebar row still under `Q`.
- **AC6 – Split panes:** Given the setting on and card `A`, the active workspace's open card, split right then down (3 panes), the middle pane focused and zoomed, the down pane after `cd /tmp`, when Bikube quits and launches, then `A` starts at launch (the terminal in focus) and shows the `Zoomed · 3 panes` chip, Zoom pane again shows 3 panes with the same ratios, and `pwd` in the down pane prints `/tmp`.
- **AC7 – Editor tabs:** Given the setting on and the file editor showing clean tabs `a.ts` and `README.md` (Preview, active) and a dirty `b.ts`, when Bikube quits and launches, then the workspace shows the file editor with the three tabs in that order, `README.md` active in Preview, `b.ts` dirty with its unsaved text.
- **AC8 – Off by default and gone when off:** Given a fresh data directory, then Settings > General shows `Reopen terminals and tabs at launch` off and `bikube-settings.json` has no `reopenAtLaunch`; given the setting on with a record, when it is turned off, then `bikube-session.json` is gone and after a quit and launch nothing reopens and every workspace shows its board.
- **AC9 – Crash:** Given the setting on and card `A` running for at least 2 s, when main is killed with SIGKILL and Bikube launches, then `A` is listed `Not started` and runs once clicked.
- **AC10 – One-time prompt:** Given the setting off and never asked, card `A` running and an editor tab open, when Bikube quits and launches, then the dialog `Reopen what was open when Bikube quit?` with `1 terminal and 1 file` shows and `A` is Stopped behind it; **Reopen** lists `A` `Not started`, opens the tab and saves `"reopenAtLaunch": true`; on another run **Not now** leaves `A` Stopped and the dialog shows again at the next launch; **Don't ask again** leaves `A` Stopped, saves `"reopenAsked": true`, deletes `bikube-session.json`, and no dialog shows at the next launch. An autostart shell starts only after the dialog is answered.
- **AC11 – Deleted meanwhile and card windows:** Given the setting on, card `A` running in its own window and card `B` running, when Bikube quits, `B` is removed from `bikube-state.json`, and Bikube launches, then `A` is listed under its workspace and opens running in the main window, with no card window open, and nothing errors for `B`.
- **AC12 – Never synced:** Given the setting on and a Sync folder, when Bikube quits, then neither `bikube-state.json` nor `bikube-board.json` contains the record's keys, and `bikube-session.json` is mode 0600.
- **AC13 – SSH:** Given the setting on and an SSH workspace's card running through the fake `ssh`, when Bikube quits and launches, then the fake `ssh` logs no new connection until the card is opened, and one once it is.
- **AC14 – Only the focus starts:** Given a record with three running cards in two workspaces, the active workspace showing one of them, when the launch plan runs, then only that card starts and the other two are pending (Vitest on the plan and the start queue with injected starts); given the pending card `B` opened, then it starts once, its layout comes back after its main pane spawned, and it is no longer pending.
- **AC15 – Pending survives a quit:** Given the setting on and a launch that left card `A` pending, when Bikube quits without `A` being opened and launches again, then `A` is listed `Not started` again; when it is closed from its row instead, then after a quit and launch it isn't listed.

## Slices

Build in this order. Each slice is vertical and ends with green checks.

1. **S1 – Record, file and setting:** the core `reopen-record` module (types, validation, `buildReopenRecord` from cards' run states, temporary shells with their last directory, layouts, views, `openSetups` and tabs; `planReopen` against a board), main's `bikube-session.json` store and IPC, the `reopenAtLaunch` and `reopenAsked` preferences, the Settings > General switch, the renderer writer (1 s debounce, `onQuitSave`, nothing after `app:quitting`, deleting when off and asked). Satisfies AC8, AC12.
2. **S2 – Reopen running terminals:** at launch with the setting on, apply the plan's starts one at a time (cards, named shells, the Orchestrator, temporary shells by name and folder), skipping what's gone, card windows' cards on the board, autostart not doubled. Satisfies AC1, AC2, AC3, AC4, AC9, AC11, AC13, AC14.
3. **S3 – Panes, views and tabs:** split layouts with extra panes in their folders, zoom and focus; each workspace's view and `openSetups`; editor tabs with order, active tab and Markdown mode, drafts winning. Satisfies AC5, AC6, AC7.
4. **S4 – The one-time prompt:** the launch dialog and its three answers, holding autostart until answered. Satisfies AC10.
5. **S5 – Docs:** `CONTEXT.md` (Reopen at launch, the record), `AGENTS.md` (the architecture bullet and the new `e2e/reopen.spec.ts` in the smoke list).
6. **S6 – Start on focus (round 3):** pending terminals instead of launch-wide starts (D3): the pending set, its sidebar rows and status, starting on first show with the layout restored, closing a pending row, pending entries kept in the record (D6, the writer hold removed), triggers dropped from the plan (D1.2); e2e and docs updated. Satisfies AC1–AC6, AC9–AC11, AC13–AC15 as revised.

## Test seams and verification

| AC | Test seam | How to verify on the running app |
|---|---|---|
| AC1 | e2e `e2e/reopen.spec.ts` (setting written to `bikube-settings.json`, quit with `app.close()`, relaunch on the same data dir) | Run a card, quit, launch |
| AC2 | e2e with the fake `claude` log | Claude Code card, quit, launch, log |
| AC3 | e2e reading the terminal with `flatText` | Custom card, quit, launch, open |
| AC4 | e2e; Vitest for temporary shells' name and directory in the record | Shells tab, Terminal 2, quit, launch |
| AC5 | e2e; Vitest `planReopen` views | Two workspaces' views, quit, launch |
| AC6 | e2e (the chip, `pwd`); Vitest layout round trip | Split, zoom, quit, launch |
| AC7 | e2e beside `e2e/file-editor-drafts.spec.ts` | Open three files, quit, launch |
| AC8 | e2e Settings + file checks; Vitest preferences | Settings > General |
| AC9 | e2e SIGKILL of main as `e2e/persistence.spec.ts` does | Kill, launch |
| AC10 | e2e (dialog, three runs, an autostart shell) | Quit with setting off, launch |
| AC11 | e2e editing the state file between runs; Vitest `planReopen` skipping | Card window, quit, launch |
| AC12 | e2e reading both files and the mode | Sync folder set, quit |
| AC13 | e2e in `e2e/ssh.spec.ts` with the fake `ssh` log | SSH card, quit, launch |
| AC14 | Vitest on the plan, start queue and pending set | Launch with two workspaces' cards |
| AC15 | e2e two relaunches | Quit with a pending card, launch |

## Stack changes

None.

## Data and migrations

New file `<userData>/bikube-session.json` (D5); absent until the renderer first writes it. New preferences `reopenAtLaunch` and `reopenAsked` in `bikube-settings.json`, absent at their defaults (false). Existing state and sync files are unchanged.

## Out of scope

- Reopening card windows (D2).
- Keeping Find, scroll positions, inline images, dialogs or the palette.
- Re-typing a temporary shell's `board terminal` command or an extra pane's last command.
- Syncing what was open to other machines.

## Open questions

None.
