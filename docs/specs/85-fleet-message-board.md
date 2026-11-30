---
item: 85
type: feature
title: Fleet functionality
status: approved
branch: claude/85-fleet-message-board
---

# Message board

## Problem

Agents in a workspace's cards work side by side (often in their own worktrees and branches) without knowing what the others plan or which files they touch, so a card started later duplicates work or walks into merge conflicts. After this ships, every workspace has a **Message board**: agents post what they plan, what they are doing and what they finished with `board post`, Bikube adds each Claude Code terminal's changed files on its own, and agents read the board with `board messages`, told to by Bikube's instruction before they start and handed what is new on every following prompt. The user sees the board in a view opened beside Agent setup, can delete messages, open the card that wrote one, and comment or reply so the agents read it next. Messages of finished work go 72 hours after the card is done (its pull request merged, or in the last column).

Related: #84 (spec approved, not merged) adds a `view` to its reopen record with `card`, `agentSetup` and `files` kinds and touches `view-memory.ts`, `App.tsx`, `settings.ts`, `api.ts`, the preload and `src/main/index.ts`. This item adds a `messages` view kind (D17) and its own IPC; both edits are additive. Whichever merges second makes #84's record keep the `messages` view (it is a view like `agentSetup`).

## Domain decisions

### The board and its messages

- **D1 – One per workspace:** each workspace (local or SSH) has one message board. Its messages are posted and read only from that workspace's local terminals (D12); an SSH workspace's board is readable in the view but nothing posts to it except the user. *Why:* round 1 Q1, Q10.
- **D2 – A message:** a message is
  ```
  { id: <uuid>, workspaceId, kind: 'plan'|'progress'|'done'|'warning'|'files'|'comment',
    text: string,            // 1..2,000 characters after trimming; '' only for kind 'files'
    files?: string[],        // 1..50 paths, each 1..1,024 characters, duplicates removed, in given order
    filesMore?: number,      // kind 'files' only: how many changed files didn't fit in the 50
    author: { kind: 'card'|'shell'|'orchestrator'|'user', id?: string, title: string },
    branch?: string,         // the author's branch at posting (D4); absent for the user
    to?: string,             // a user comment's addressed card id (D10)
    replyTo?: string,        // a user reply's parent message id (D10)
    toShell?: true,          // set by Bikube on a comment addressed to a shell (D12)
    postedAt: <ms>, updatedAt: <ms> }
  ```
  `author.title` is the card's or shell's title at posting (`Orchestrator` for it, `You` for the user), shown as written later even if renamed; `author.id` the card's, shell's or Orchestrator's id. Control characters other than newline and tab are removed from text and paths. Kinds show as pills: `Plan`, `Progress`, `Done`, `Warning`, `Files`, `Comment`. *Why:* round 1 Q5 (text up to 2,000, optional files, a kind pill, author, branch and time added by Bikube); `files` and `comment` come from round 2 Q3, Q4.
- **D3 – Limits:** a workspace keeps its newest 500 messages by `updatedAt` (replies count); when a post makes 501, the oldest goes (its replies with it). *Why:* round 2 Q6.
- **D4 – The author's branch:** a worktree card's branch; else the branch of the folder the author runs in (the workspace folder, or a named shell's `runIn` worktree) as the title bar's branch chip last read it (`useBranch`), read once more if it was never read; absent outside a repository or on a detached HEAD. *Why:* round 1 Q5; another card's agent needs it to tell parallel branches apart.

### Posting

- **D5 – `board post`:** `board post [--kind plan|progress|done|warning] [--file <path>]... <text>|-` (`-` reads stdin, read by the CLI; kind `progress` by default; at most 50 `--file`) adds a message from the calling terminal to its own workspace's board and prints its id. Errors (exit 1): an empty text `board: post needs a text`, over 2,000 characters `board: text is over 2,000 characters`, an unknown kind `board: unknown kind "<k>"`, over 50 files `board: at most 50 files`. Paths are taken as given (the instruction asks for paths relative to the repository root). No `--workspace`: a terminal posts only to its own workspace. *Why:* round 2 Q1.
- **D6 – Files changed, posted by Bikube:** at the end of every Claude Code turn in a local terminal (Bikube's Stop hook, which already reports usage), a hidden command `board files . <transcript>` (not in `board help`, as `usage`) makes the CLI read the transcript as the Agent tab's What changed does (#75: `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `rm`/`mv`/`git rm`/`git mv` steps, subagents' changes included, through the same Node-free parser) and send every file the whole session changed, in the order first changed, as paths relative to the terminal's folder (`./`-less; files outside it absolute), deleted files included. Bikube keeps **one** message of kind `files` per author (`text` empty, the first 50 paths, `filesMore` the rest), replacing its `files` and `updatedAt` (its id and `postedAt` kept); a session with no changes posts nothing and leaves an existing one as it is; a new conversation (`board session` with another id) keeps updating the same message, so it lists only the new session's files. *Why:* round 2 Q3: one rolling entry per card, not one message per turn.

### Reading

- **D7 – `board messages`:** `board messages [--json] [--all] [--all-time] [--new]` prints the calling terminal's workspace's board, newest first, at most the newest 100 messages unless `--all-time`:
  - default: other authors' messages, plus the caller's own messages that have user replies, plus every user comment (to all or to the caller); `--all` includes all of the caller's own;
  - each message as
    ```
    [<YYYY-MM-DD HH:MM local>] <Kind> · <author title> (<author kind> <author id>, branch <branch>)
      <text, every line indented two spaces>
      Files: <path>, <path>, … (+<filesMore> more)
      ↳ You (<time>): <reply text>
    ```
    a comment addressed to the caller printed first (before the newest-first list) under the line `For you:`; replies under their parent, oldest first; parts without a value left out;
  - `--json`: `{ "messages": [ <D2 message with replies nested as "replies"> ] }` in the same order;
  - nothing to print: `No messages.` (`--json`: an empty list).
  
  Every run marks the caller as having read everything up to now (D8). *Why:* round 1 Q4, round 2 Q1, Q6.
- **D8 – What is new, every prompt:** each terminal (card, shell, Orchestrator id) has a read mark, the newest `updatedAt` it was shown; `board messages --new` prints only what D7 would print with `updatedAt` (or a reply's) after that mark, under the line `New on this workspace's message board since you last read it:` and nothing at all (not even `No messages.`) when there is none; with `--json` and nothing new it prints `{"messages":[]}`, valid JSON as D7's empty list (round 3 Q2). Bikube's UserPromptSubmit hook runs `board messages --new` and its output reaches Claude's context, so a card prompted again sees new messages, comments and replies without running anything. A terminal with no mark yet gets everything D7 would print. Read marks are this machine's (kept with the board on disk, never synced, dropped 72 h after the terminal is gone; a done card keeps its mark, so a card left in the last column never gets the whole board again). *Why:* round 1 Q4 (re-check during work, not only at start), round 2 Q2.
- **D9 – Bikube's instruction:** the local instruction (`claude-instruction.txt`, and the Orchestrator's guide's list of commands) gains: before starting work, run `"$BIKUBE_BIN/board" messages` to see what other cards in this workspace plan and which files they changed; post your plan with `board post --kind plan` (with `--file` for files you expect to change, relative to the repository root) before you start, `--kind progress` on notable progress, `--kind done` when finished, `--kind warning` for anything others must know (a shared file changed, a migration); before each new task and before editing a file another card listed, run `board messages` again; avoid duplicating another card's work and tell the user about overlaps. The SSH instruction is unchanged. Both `claude-settings.json` files are regenerated from `claudeSettings()`. *Why:* round 1 Q3, Q4; round 2 Q2.

### The user's comments

- **D10 – Comments and replies:** in the view the user can write a **comment** (kind `comment`, author `You`) to the whole board, optionally addressed to one card or shell of the workspace (a select: `Everyone` or each card and named shell by title), and **reply** under any message (`replyTo`, kind `comment`), 1 to 2,000 characters each. Every agent sees a comment to everyone on its next read; an addressed comment and a reply to its own message reach the addressed or authoring terminal (D7's default and `For you:`); others see addressed comments and replies too (under `--all`'s rules, they are part of the board). Replies show under their message in the view. *Why:* round 1 Q9 (comments read next time the board is read), round 2 Q4 (both).

### Expiry and removal

- **D11 – When an author is done:** a card is **done** while its worktree card's pull request is merged (as the PR chip reads it, #38) or while it is in its workspace's last column (Kanban order; Grid workspaces too). Bikube keeps, per author, a `doneAt` (set when it becomes done, cleared when it stops being done, so moving a card out of the last column before the 72 h stops the clock; a merged PR stays done) and a `goneAt` (set when the card, shell or Orchestrator is deleted, or a temporary shell removed). PR state is noticed whenever the PR chip is read today, plus once an hour (and once at launch) for worktree cards with at least one message on the board. *Why:* round 1 Q6, Q7; round 2 Q7.
- **D12 – Removal at 72 h:** every 10 minutes while the app runs, at launch and on every change, Bikube removes a card's messages (and their replies) once `doneAt` or `goneAt` is more than 72 h ago; messages from shells, temporary shells and the Orchestrator 72 h after their `updatedAt`; a user comment addressed to a card follows that card's clock, one addressed to a shell (`toShell`) and a comment to everyone 72 h after posting; a card a board's message names that its workspace no longer holds (deleted while this machine was away) is gone, its clock set by this machine and cleared again if the card shows up (a synced message can arrive before its card); when two machines' clocks for an author are both done (or both gone) and the newer one has been so since before the older one's last change, the earlier time wins (else the newer clock wins, so a move out of the last column in between still stops the clock); a stale machine newly marking a card done that already expired elsewhere can bring its messages back for one more 72 h, never for good; a reply goes with its parent. *Why:* round 1 Q7 and the item's 72 h.
- **D13 – Deleting by hand:** in the view the user can delete a message (with its replies, no confirmation), all of an author's messages (from its group's menu, confirmation `Delete <n> messages from <title>?`, `message` for 1) and **Clear board** (confirmation `Delete all <n> messages on <workspace>'s message board?`). A deleted message is remembered by id (a tombstone) for 72 h so a sync can't bring it back (D15). Deleting a workspace deletes its board. *Why:* round 1 Q9.

### Storage and sync

- **D14 – On this machine:** main alone owns the boards: `<userData>/message-boards/<sha256 of workspace id>.json` (folder 0700, files 0600, written to a `.tmp` and renamed, 200 ms after the last change), each `{ version: 1, messages, tombstones: { [id]: ms }, authors: { [authorId]: { doneAt?, goneAt?, at } }, readMarks: { [terminalId]: ms }, lastSeen?: ms }`, through a Node-free merge/expiry core module (`message-board`) and a store with fs injected; never in `bikube-state.json` or `bikube-board.json`. At launch main drops files of workspaces on neither board (local or launch-read sync board). The renderer gets every board with `messages:list` and each change pushed (`messages:changed`), and sends posts, deletes, comments, author clocks and read marks through IPC (`messages:*`, main window's main frame only); `board post`/`messages`/`files` are answered by the renderer (which knows the calling terminal, its workspace, title and branch) through main's store. *Why:* round 1 Q2; up to 500 × 2,000-character messages per workspace is too large to rewrite with every state save.
- **D15 – In the Sync folder:** with a Sync folder set, main also keeps `bikube-messages.json` there (`{ version: 1, workspaces: { [id]: { messages, tombstones, authors } } }`, no read marks or `lastSeen`), through `SyncFolder`'s queue (never blocking main, #26), written 200 ms after a local change and read whenever the folder's watch or retry fires. Reading merges: messages by id (the newer `updatedAt` wins), tombstones unioned (a tombstoned id removed, tombstones over 72 h old dropped), author clocks per author by the newer `at`; a merge that changes nothing writes nothing (no echo, #13 D4); an unreadable or invalid file is never overwritten (#13 D12) and local posting goes on. Workspaces the sync board doesn't hold are left out. *Why:* round 1 Q2, round 2 Q5.

### The view

- **D16 – Toolbar button:** the workspace toolbar gains **Message board** right of Agent setup (`MessagesSquare` icon), with a `Tooltip` (`Message board`, `What this workspace's agents plan, do and changed`), and a count badge of messages from agents (not the user's) whose `updatedAt` is after this machine's `lastSeen` for the workspace (none at 0, `99+` above 99), `lastSeen` set to now whenever the view shows (and while it stays shown). The palette gains `Message board` (opens it) for the active workspace. *Why:* round 1 Q8, round 2 Q8.
- **D17 – A view like Agent setup:** the Message board is a workspace's main-area view (`{ kind: 'messages' }` in view memory, runtime only), main window only, beside the side panel like the board; it has a sidebar row after Agent setup's (`Message board`, kept through Back and other views until its close button, Close pane or Close card closes it, as Agent setup's row, #68), Back and the palette's Back return to the board. An SSH workspace's view works (only the user's comments post to it). *Why:* round 1 Q8.
- **D18 – What it shows:** a header (`<workspace> › Message board`, the count of messages, Clear board, close button), then a filter row: **Author** select (`All`, then each author by title) and **Kind** chips (`All`, `Plan`, `Progress`, `Done`, `Warning`, `Files`, `Comment`), then the comment box (text area with counter past 1,800, the `To` select, **Post**, Mod+Enter posting); then messages grouped by author, groups ordered by their newest message, each group's heading the author's title, kind of author, branch and a `⋯` menu (**Open** for a card or shell still there, **Delete all**), messages newest first, each with its kind pill, time (`now`, `4m`, `2h`, `3d` as #79's `formatAge`, the full date in its tooltip), text (plain text, preserving line breaks, never rendered as markdown), its files (each a button opening it in the file editor (#83) when inside the workspace folder, else plain text; `+<n> more`), its replies, **Reply** and **Delete**. Clicking a group heading's **Open** (or the author's title) opens that card or shell as a sidebar click would. A user's comment group is `You`. Updates are live (D14's push); nothing scrolls on its own while the user reads. Empty: `No messages yet. Agents post here with board post.`; nothing matches the filter: `No messages match the filter.`. At 320 px nothing scrolls sideways. *Why:* round 1 Q9, round 2 Q8.

### Opt-in (round 3's comment)

- **D19 – Off until turned on, per workspace:** a workspace's message board is on only while its `messageBoard` is `true` (saved in `bikube-state.json` and synced in `bikube-board.json` like `view`; absent when off, anything but `true` read as off). Every workspace from before this item starts off. The New workspace and Edit workspace dialogs gain a **Message board** switch (under the view choice) with the line `Agents share what they plan, do and changed here.`; New workspace's starts at Settings' D20 default, Edit's at the workspace's value; saving writes it. *Why:* the developer's round 3 comment: opt-in per project.
- **D20 – The default for new workspaces:** Settings > Agents gains **Message board for new workspaces** (`messageBoardDefault`, a preference, off by default, written to `bikube-settings.json` only when on), with the explanation: `A shared board per workspace where its agents post what they plan, what they are doing and which files they changed, and read what the others posted, so cards in other worktrees or branches avoid duplicate work and merge conflicts. You read it and comment from the workspace's Message board button. A card's messages go 72 hours after it is done.` It only sets the New workspace dialog's switch; it never changes an existing workspace. *Why:* round 3's comment: a global setting so every new project starts with it on, off by default, with an explanation.
- **D21 – While off:** the toolbar's Message board button and the palette's `Message board` row stay, with no badge; they open the view, which in place of its filter, comment box and messages shows the off prompt: the heading `The message board is off for <workspace>`, D20's explanation, and **Turn on** (sets `messageBoard: true`; the view then shows the board at once) and a line `New workspaces can start with it on in Settings > Agents.`. From the workspace's terminals while off: `board post` and `board messages` (without `--new`) exit 1 with `board: the message board is off for this workspace`; `board messages --new` (the prompt hook) and `board files` (the Stop hook) print nothing and exit 0, and `files` posts nothing; Bikube's instruction about the board (D9) reaches Claude only while the board is on: the SessionStart hook prints it with a hidden `board messages --guide` (not in `board help`, printing D9's text while on and nothing while off, exit 0), so `claude-instruction.txt` no longer holds it; the Orchestrator's guide (`board guide`, D9's list of commands) leaves its message-board lines out while its workspace's board is off (the shipped template keeps them, as the on-board text). While off, the view's header shows no Clear board and opening the view doesn't mark the board seen (D16's `lastSeen`). Messages already on a board that is turned off are kept, still expire (D12) and still sync (D15), and show again when it is turned on. *Why:* round 3's comment: the button stays, clicking it while off prompts to turn it on; agents of a workspace that didn't opt in get no board.

## Acceptance criteria

- **AC1 – Post and read:** Given workspace `P` with a running plain card `A` and `Terminal 1`, when `board post --kind plan --file src/a.ts --file src/b.ts 'Add login'` runs in `A`, then it prints a UUID and exits 0; `board messages` in `Terminal 1` prints a block starting `[<now>] Plan · A (card <A's id>` with `  Add login` and `  Files: src/a.ts, src/b.ts`; `board messages` in `A` prints `No messages.` and `board messages --all` in `A` prints the block; `--json` in `Terminal 1` is `{"messages":[…]}` with `kind` `plan`, `author.title` `A` and both files.
- **AC2 – Post errors:** Given card `A`, when `board post ''`, a 2,001-character text, `--kind big` or 51 `--file` run, then each exits 1 with `board: post needs a text`, `board: text is over 2,000 characters`, `board: unknown kind "big"` and `board: at most 50 files`; `printf 'from stdin' | board post -` posts `from stdin` as `Progress`.
- **AC3 – Branch:** Given a worktree card `W` on `bikube/w` and a plain card `A` in a repository on `main`, when each posts, then their messages read `branch bikube/w` and `branch main`.
- **AC4 – New since last read:** Given `B` ran `board messages`, when `A` posts `one` and the user posts a comment `hi all`, then `board messages --new` in `B` prints `New on this workspace's message board since you last read it:` followed by both, and a second `board messages --new` prints nothing (empty output, exit 0).
- **AC5 – The prompt hook:** Given a fake `claude` card `C` whose hook log is on (`FAKE_CLAUDE_HOOK_LOG`), when `A` posts `heads up` and a prompt reaches `C`'s fake `claude` (running its UserPromptSubmit hook), then the hook's output holds `heads up`; with nothing new it holds none of the header. `claude-settings.json` in `resources/bin` equals `claudeSettings()`'s output.
- **AC6 – Instruction:** Given a workspace whose board is on, when `board messages --guide` runs in its card, then it prints text containing `board" messages` and `board" post --kind plan`, and the SessionStart hook in `claude-settings.json` runs it; with the board off it prints nothing and exits 0; neither the shipped `claude-instruction.txt` nor the SSH instruction contains `board" post`. *Amended by D21.*
- **AC7 – Files from the transcript:** Given a fake `claude` card `C` whose transcript fixture holds a `Write` of `src/x.ts` and an `Edit` of `README.md` with their results, when its Stop hook runs (`board files . <transcript>`), then the board has one `Files` message by `C` listing `src/x.ts, README.md`; after a fixture `Edit` of `src/y.ts` is appended and the hook runs again, it is still one message, now listing three files, with the same id; a transcript with 60 changed files lists 50 and `(+10 more)`.
- **AC8 – Comments and replies:** Given cards `A` and `B` with messages, when the user, in the view, posts `Use the new API` to `Everyone` and `Wait for A` to `B`, and replies `Looks good` under `A`'s message, then `board messages` in `B` prints `For you:` with `Wait for A` first, the comment to everyone in the list, and `A`'s message with `↳ You (<time>): Looks good`; `board messages` in `A` prints `A`'s own message with its reply and `Use the new API`, not `Wait for A`.
- **AC9 – The view:** Given `P`'s toolbar, when `A` posts twice and `B` once, then **Message board** shows the badge `3`; clicking it shows `P › Message board` with groups `A` (2 messages, newest first, `Plan`/`Progress` pills) and `B`, a `Message board` sidebar row marked current, and the badge gone; Back shows the board with the sidebar row still there; the palette's `Message board` opens it again; its close button removes the row.
- **AC10 – Filter, open and delete:** Given the view with `A`'s and `B`'s messages, when Kind `Plan` is picked, then only Plan messages show; Author `B` with Kind `Plan` and none matching shows `No messages match the filter.`; **Open** on `A`'s group opens `A` at full size; Delete on one message removes it at once; **Delete all** on `B` asks `Delete 1 message from B?` and removes them; **Clear board** asks and leaves `No messages yet. Agents post here with board post.`.
- **AC11 – Live:** Given the view open, when `A` posts `live one`, then it appears in `A`'s group within 1 s without any click.
- **AC12 – Opening a file:** Given a message listing `src/a.ts` inside `P`'s folder, when the user clicks it, then the file editor opens `a.ts` in a tab; a path outside the folder is not a button.
- **AC13 – Done after 72 h:** Given card `A` with 2 messages and its clock at time T (Vitest on the core module with an injected clock), when `A` is moved to the last column at T, then at T+71 h its messages remain and at T+72 h+1 ms they are gone; moved back out at T+10 h, they remain at T+100 h; a worktree card whose PR reads merged at T loses them at T+72 h even when moved out of the last column; a deleted card's at deletion+72 h; a `Terminal 1`'s message 72 h after its `updatedAt`; a reply goes with its parent.
- **AC14 – Done in the app:** Given card `A` with a message and `BIKUBE_MESSAGES_EXPIRY_MS=2000` (honoured only by the development build), when `A` is dragged to `Done`, then within 15 s its message is gone from `board messages` and the view.
- **AC15 – Limits:** Given 500 messages on a board (Vitest), when one more is posted, then the oldest by `updatedAt` is gone and 500 remain; `board messages` prints 100, `--all-time` prints all 500.
- **AC16 – Kept on this machine:** Given messages posted, when Bikube restarts, then `board messages` prints them; `<userData>/message-boards` is 0700, its file 0600; `bikube-state.json` holds no message text; deleting workspace `P` removes its file; `board messages --new` in a card that read before the restart prints nothing new.
- **AC17 – Sync:** Given two instances A and B on one Sync folder, when a card on A posts `from A`, then `board messages` in a card of the same workspace on B prints it within 5 s, and `bikube-messages.json` holds it but no `readMarks`; when both post at the same time, both messages are on both boards; a message deleted on A doesn't come back on B and is gone there too; the merge (Vitest) keeps the newer `updatedAt` of the same id and drops tombstones over 72 h old.
- **AC18 – SSH workspaces:** Given an SSH card (fake `ssh`), when `board post x` runs in it, then its own `board` (the remote client, unchanged) prints its usage and exits 2; the local CLI sending `post`, `messages` or `files` through the card's forwarded socket gets `board: invalid request` and exits 1 (the server refuses them, `REMOTE_REFUSED`); its Stop hook's `board files` prints nothing visible; the SSH workspace's view opens and posts a user comment (once its board is on, D19). *Amended by round 3 Q1.*
- **AC20 – Off by default:** Given a new workspace created with Settings' default untouched, then its toolbar's Message board button shows no badge after a card posts nothing (`board post x` exits 1 with `board: the message board is off for this workspace`, `board messages` the same, `board messages --new` and `board files . <transcript>` print nothing and exit 0, `board messages --guide` prints nothing); clicking the button shows `The message board is off for <workspace>` with the explanation and **Turn on**; **Turn on** shows the empty board and `board post x` then exits 0; `bikube-state.json` holds `"messageBoard":true` for it and the sync file too when a Sync folder is set.
- **AC21 – Settings default:** Given Settings > Agents, then **Message board for new workspaces** is off with D20's explanation; turned on, `bikube-settings.json` holds `"messageBoardDefault":true`, the New workspace dialog's Message board switch starts on and a workspace created with it is on; an existing workspace stays off; the Edit dialog's switch turns a workspace off and on, and off keeps its messages (shown again when on).
- **AC22 – State file:** Given a `bikube-state.json` from before this item (no `messageBoard`) or with `"messageBoard":"yes"`, when Bikube launches, then the workspace's board is off (Vitest on the state reader and the sync reader).
- **AC19 – Looks:** Given Dark, Light and Nord, then the view's text, muted text and pills meet the WCAG ratios of `docs/agents/ux-standard.md` on their backgrounds, and at a 320 px main area nothing scrolls sideways.

## Slices

Build in this order. Each slice is vertical and ends with green checks.

1. **S1 – Store, post and read:** D1–D5, D7, D14: the Node-free `message-board` core module (message validation, caps, newest-500, read marks, formatting `board messages` text and JSON), main's store with its folder and IPC, the renderer's live copy, `board post` and `board messages [--json] [--all] [--all-time] [--new]` (protocol fields, CLI parsing with stdin, relay, renderer answer for local cards, shells and the Orchestrator; `REMOTE_REFUSED` for SSH), launch pruning and the workspace delete; `board help`. Satisfies AC1, AC2, AC3, AC4 (CLI comments added by a test hook or the store directly until S4), AC15, AC16, AC18 (CLI part).
2. **S2 – Hooks and instruction:** D6, D8, D9: the hidden `board files . <transcript>` (CLI reading the transcript through the What changed parser, one rolling `files` message), the Stop and UserPromptSubmit hooks, the local instruction and the Orchestrator guide's command list, both settings files regenerated, the fake `claude` logging its UserPromptSubmit hook output. Satisfies AC5, AC6, AC7.
3. **S3 – The view:** D16–D18, D13: the toolbar button and badge, `lastSeen`, the `messages` view kind, sidebar row, palette rows, grouping, filter, kind pills, open author, delete, delete all, Clear board with confirmations, opening files in the editor, live updates, SSH workspace view. Satisfies AC9, AC10, AC11, AC12, AC19.
4. **S4 – Comments and replies:** D10: the comment box with its `To` select, replies, their printing in `board messages` (`For you:`, nested replies, the caller's own messages with replies). Satisfies AC8, AC4 (with view comments), AC18 (view part).
5. **S5 – Expiry:** D11, D12: author clocks from column moves, the PR chip's reads plus the hourly check, deletions and removed shells; the 10-minute and on-change cleanup; tombstones; the development build's `BIKUBE_MESSAGES_EXPIRY_MS`. Satisfies AC13, AC14.
6. **S6 – Sync:** D15: `bikube-messages.json` through `SyncFolder`'s queue, the merge, no echo, invalid file never overwritten, the launch-read board's workspaces kept. Satisfies AC17.
7. **S7 – Opt-in:** D19–D21: the workspace's `messageBoard` (state, sync, store), the New and Edit workspace dialogs' switch, Settings > Agents' `messageBoardDefault`, the view's off prompt and Turn on, no badge while off, `board post`/`messages`/`files` while off, the hidden `board messages --guide` and the SessionStart hook printing it (instruction text moved out of `claude-instruction.txt`, both settings files regenerated), existing e2e tests turning the board on. Satisfies AC20, AC21, AC22, AC6 (amended), AC18 (amended).

## Test seams and verification

| AC | Test seam | How to verify on the running app |
|---|---|---|
| AC1–AC3 | Vitest on `message-board` (validation, formatting); e2e `e2e/message-board.spec.ts` typing `board` in cards and `Terminal 1` | Type the commands in two cards, read the output |
| AC4 | Vitest on read marks; e2e | `board messages --new` twice in a card |
| AC5, AC6 | Vitest on `claude-hooks` (settings file equal, instruction text); e2e with the fake `claude`'s hook log | Fake `claude` card prompted after a post |
| AC7 | Vitest on the files collector over fixture transcripts; e2e with a fixture transcript | `board files . <fixture>` typed in a card, then `board messages` |
| AC8 | Vitest on formatting (`For you:`, replies); e2e posting from the view | View comment + `board messages` in two cards |
| AC9–AC12 | e2e (`e2e/message-board.spec.ts`), file editor through #83's tab | Toolbar button, sidebar row, filter, delete, open |
| AC13, AC15 | Vitest on `message-board` with an injected clock | — |
| AC14 | e2e with `BIKUBE_MESSAGES_EXPIRY_MS` | Drag a card to Done, watch the message go |
| AC16 | e2e restart (`e2e/persistence.spec.ts` style), file modes | Restart, `board messages` |
| AC17 | Vitest on the merge; e2e in `e2e/sync.spec.ts` with two instances | Post on one instance, read on the other |
| AC18 | e2e in `e2e/ssh.spec.ts` with the fake `ssh` | `board post` in an SSH card |
| AC20–AC22 | Vitest on the state and sync readers and `claude-hooks`; e2e in `e2e/message-board.spec.ts` and `e2e/settings.spec.ts` | Create a workspace, try `board post`, open the view, Turn on, Settings > Agents |
| AC19 | e2e colour checks in Dark, Light and Nord; UX review | Screenshot at 320 px and full width |

## Stack changes

None.

## Data and migrations

- New: `<userData>/message-boards/<sha256 of workspace id>.json` (D14) and, with a Sync folder, `bikube-messages.json` there (D15). Nothing exists before, so every workspace starts with an empty board.
- `bikube-state.json` and `bikube-board.json` gain a workspace's optional `messageBoard: true` (D19); absent reads as off, so every existing workspace starts off. `bikube-settings.json` gains an optional `messageBoardDefault: true` (D20).
- `resources/bin/claude-settings.json` and `claude-instruction.txt` regenerated (D6, D8, D9); `orchestrator-instruction.txt` gains the two commands; D9's text moves from `claude-instruction.txt` to `board messages --guide` (D21).
- `board` protocol: new commands `post` (`text`, optional `kind`, `files`), `messages` (optional `format`, `all`, `allTime`, `new`) and `files` (`card`, `files`, `more`); `files` and post's text may exceed 8 KiB within the 512 KiB line.

## Out of scope

- SSH cards posting or reading (their `board` is unchanged); messages across workspaces or repositories.
- Agents replying to messages or comments (they post their own messages); editing a posted message.
- Automatic conflict detection (Bikube doesn't compare files between cards; agents and the user read the lists).
- Files changed by agents other than Claude Code (presets) being posted automatically; they post with `board post`.
- Notifications for new messages (the badge is the only signal).
- Rendering message text as markdown.

## Open questions

None.
