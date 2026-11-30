# Progress #84 ReOpen tabs on launch

Ledger for the orchestrator. Survives compaction and session restarts: the `item` skill resumes from here. Commit with each slice.

## Slices

| Slice | Status | Commits | Review | Interfaces for later slices |
|---|---|---|---|---|
| S1 | done | `ab3576f..925d85d` | fixed r1 | `src/core/reopen-record.ts`: ReopenRecord/Workspace/Running/Layout/View/Tabs types, validateReopenRecord, buildReopenRecord, planReopen(record, board) → {workspaces, starts} (active first, then sidebar; orchestrator, cards, shells, temporaries), reopenCounts(plan), runStartQueue(items,start). `src/core/reopen-writer.ts` ReopenWriter. IPC reopen:read/save/delete as window.bikube.reopen. Prefs reopenAtLaunch/reopenAsked; switch testid settings-reopen-at-launch in settings-section-general. Renderer `startReopenWriter()` in main.tsx after stores load (S2 must read the record BEFORE it runs); App calls noteReopenViews(views, openSetups). Record captures running terminals, temp name+dir, layouts, views, openSetups, tabs+markdown. Not done: autostart in plan, listed-ref filtering (S3). |
| S2 | done | `089fff6..cc37381` | CLEAN | `src/core/reopen-launch.ts` runReopenStarts(starts, deps) (one at a time, skips running, cancelled() at quit, returns temp-shell old→new id map). Renderer `src/renderer/src/reopen-launch.ts`: readLaunchRecord() (in main.tsx Promise.all before startReopenWriter), launchPlan(), reopenFromLaunchRecord() (S4's Reopen calls it; S3 hook comment for views/setups/tabs before starts and extra panes after each main pane), reopenAtLaunch() after render (no-op when off). createTemporaryShell(ws, command?, {name?, directory?}); runtime WorkspaceShell.directory for temp shells. Starts via startForBoard. Follow-up for S3: skip a start whose terminal is gone (findTerminal) to avoid the 60 s START_WAIT_MS stall. |
| S3 | done | `2053844..3e74cd5` | CLEAN | CardPanes.restore(card, layout); ReopenStartDeps.afterStart; editor-tabs placeTabs; editorFiles.restoreTabs; editor-drafts draftsRestored(); reopen-views showReopenedView/onReopenedView; reopenFromLaunchRecord() applies setups+views, then tabs after drafts, then starts. Gone terminals skipped (no 60 s stall). |
| S4 | done | `9c5517b..f002cb2` | CLEAN | core reopen-prompt.ts showReopenPrompt/reopenPromptLine/NO_REOPEN_PROMPT_ARG; ReopenWriter.start({keepUntilContent}); renderer reopen-prompt.ts askReopenAtLaunch/useReopenPrompt/answerReopenPrompt; ReopenPrompt.tsx (testids reopen-prompt*); BIKUBE_E2E_NO_REOPEN_PROMPT (dev only, set by e2e/launch.ts unless BIKUBE_E2E_REOPEN_PROMPT=1). |
| S5 | done | `a8379a6..2fff8cf` | fixed r1 | CONTEXT.md and AGENTS.md updated |

## Rulings

## Verification

- done (ALL PASS, 2026-11-30)
- UX review: done (CLEAN; polish: prompt buttons wrap at 320 px; pre-existing .modal 338 px at 320 px)
