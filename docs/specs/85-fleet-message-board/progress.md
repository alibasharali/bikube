# Progress #85 Fleet functionality

Ledger for the orchestrator. Survives compaction and session restarts: the `item` skill resumes from here. Commit with each slice.

## Slices

| Slice | Status | Commits | Review | Interfaces for later slices |
|---|---|---|---|---|
| S1 Store, post and read | done (ruling pending) | `0123103..5f77383` | HUMAN: AC18 wording, `--new --json` empty | `message-board.ts` (checkPost, parseMessageDraft, addMessage, nextStamp, markRead, selectMessages, formatMessages, parseMessageBoard, userComment); `MessageBoardStore` (get, post, comment, read, deleteBoard, prune, flush, onChange); IPC `window.bikube.messages` list/post/read/deleteBoard + push `messages:changed`; renderer `useMessageBoard`, `messageBoard`, `deleteMessageBoard`, `branchOf(dir)`; dev hook `globalThis.__bikubeMessageComment(workspaceId, text, {to, replyTo})` |
| S2 Hooks and instruction | done | `af794eb..32a62a6` | CLEAN | protocol `files` {card, files(1..50), more}; CLI `readChangedFiles`, `sessionChangedPaths`, `filesReport` (changed-files.ts, transcript-changed-files.ts); renderer `boardFilePaths(paths, folder)`; message-board.ts `FilesDraft`, `cleanFilePaths`, `parseFilesDraft`, `filesMessageOf`, `rollFilesMessage`; `MessageBoardStore.postFiles`; IPC `messages:postFiles`; fake claude logs UserPromptSubmit output to `$FAKE_CLAUDE_HOOK_LOG.prompt` |
| S3 The view | done | `8eb0b6c..b46168c` | CLEAN | view kind `{kind:'messages'}` (`rememberMessages`, `showsMessages`); message-board.ts `messageAuthorKey` (user = ''), `deleteMessage`, `deleteAuthorMessages`, `clearMessages` (tombstones), `markSeen`, `unseenCount`; message-board-view.ts `boardGroups`, `authorOptions`, `KIND_FILTERS`, `MessageFilter`, `badgeLabel`, `deleteAuthorQuestion`, `clearBoardQuestion`, `messageFileTarget`; store deleteMessage/deleteAuthor/clear/seen; IPC `messages:delete/deleteAuthor/clear/seen`; palette action `messageBoard`; `MessageBoardView` {workspace,onBack,onClose,onOpenTerminal}, S4 slot comment between filter row and groups; test ids `message-board-*`, `message-group*`, `message*` |
| S4 Comments and replies | done | `aa6acf4..a9182a8` | CLEAN | `CommentDraft`, `checkComment(board, value, targets)`; `commentTargets(workspace)`; store `postComment`; IPC `messages:comment` (`window.bikube.messages.comment`); `MessageComposer.tsx`; replies only under top-level messages; test ids `message-comment*`, `message-reply-button`, `message-reply-input*` |
| S5 Expiry | done | `b35e3cc..aa650c7` | fixed r1 (boardKnows counts clocks) | message-board.ts `MESSAGES_EXPIRY_MS`, `AuthorClockChange` ({done}|{gone:true}), `parseAuthorClockChange`, `setAuthorClock` (sets `at`), `expireBoard(board, now, expiryMs?)`, `nextExpiry`; store option `expiryMs`, `setClock`, `expire(ids)`, `nextExpiry()`; IPC `messages:clock`; pull-requests.ts `onPullRequestRead`, `checkPullRequest`; renderer `subscribeMessageBoards`, `messageBoardRead`; core/message-clocks.ts `doneChanges`, `goneTerminals`, `boardKnows`, `worktreeCardsWithMessages`. Expiry leaves no tombstones; gone clocks + read marks dropped after expiry |
| S6 Sync | done | `a703b41..8aa8eff` | CLEAN | message-sync-file.ts (`parseMessagesFile`, `serializeMessagesFile`, `mergeSynced`, `syncedPart`); message-sync.ts `MessageSync`; store `applySynced`; `SyncFolder.queue`; MainSync `attachMessages`. File written only when merge adds what the file lacks |
| S7 Opt-in | done | `2089838..8702ddc`, fix `da45421..e43dd3f` | HUMAN→spec D21 amended (guide off, no Clear board, no seen while off), then CLEAN | `Workspace.messageBoard?: true`; pref `messageBoardDefault`; `board messages --guide`; `MESSAGE_BOARD_OFF`, `messageBoardOn`; `orchestratorGuide(name, folder, instructions, messageBoard)`; test ids `workspace-message-board-switch`, `message-board-off*`, `message-board-turn-on`, `settings-message-board-default` |

## Rulings

- Round 3 Q1 (a): amend AC18 (SSH's own `board` prints usage, exit 2; `invalid request` only through the socket) — spec amended. Round 3 Q2: keep `{"messages":[]}` for `--new --json` — D8 amended. Round 3 comment: opt-in per workspace + Settings default (off) with explanation; button stays and prompts to turn on — spec D19–D21, S7. Was: AC18 — SSH card's own `board post x` prints SSH usage, exit 2 (remote client unchanged per Out of scope); `invalid request` exit 1 only through the forwarded socket. Recommend amending AC18. Also `board messages --new --json` with nothing new prints `{"messages":[]}` (recommend keep).

- Note for PR: a card in Done for >72 h that posts loses the new message at once (D12 literal); a failed gh read (pr: null) counts as not merged, delaying expiry only.

## Verification

- S1–S6: done (ALL PASS). S7: done (ALL PASS: AC1, AC6, AC9, AC18, AC20–AC22)
- UX review S7: done (CLEAN). Polish: dialog switch track 36×20 (label clickable); pre-existing: workspace dialogs' View control cut at 320.
- UX review: done (CLEAN). Polish: icon-only button at 1100 between labelled ones, badge over icon corner at 320; header title truncates at 320; Files message with 50 path buttons is long, targets < 24 px; Kind chips have no label; Author select width varies. Pre-existing: confirm dialog wider than a 377 px window.

## Ship

- Branch review (fresh context): 11 findings; fixed in `b2a6ce6..ea036ff` and `9831325..` (sync keeps other workspaces, absent authors gone, synced text cleaned, worktree file folders, failed gh read, IPC guards, deleted boards, done cards keep read marks, clock merge respects clears, empty Files refused); spec D2/D8/D12 amended to match. Trade-offs left: cross-machine stamps vs read marks, full transcript re-read per turn, stale-machine one-time 72 h restart, stale workspace in sync file, renderer sweep untested.
- Merged main (#84): reopen record keeps the `messages` view and row.
- Retro: the developer's opt-in request arrived after build (one-off, now D19–D21); slice reviews missed multi-machine sync cases the whole-branch review caught (one-off: S6 was reviewed alone, before S5's clocks met sync).
