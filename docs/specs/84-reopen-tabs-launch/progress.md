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
| S6 | done | `6ee140a..cd535ac` | CLEAN | pending set `src/core/reopen-pending.ts`, `src/renderer/src/reopen-pending.ts`; `reopenLaunch`; plan `terminals`/`focus` |

## Rulings

- Round 3 (developer, board): Q1 replaced D3: only the terminal in focus starts at launch; the rest are pending in the sidebar and start when shown (spec D3, D6, D9, ACs revised; S6 added). Q2: triggers are never reopened (D1.2).

## Verification

- done (ALL PASS, 2026-11-30)
- UX review: done (CLEAN; polish: prompt buttons wrap at 320 px; pre-existing .modal 338 px at 320 px)

## Ship review (2026-11-30)

- Fresh review on origin/main...HEAD: 3 findings. SSH temporary-shell folder guard fixed (auto-fix). Writer racing the launch reopen fixed by holding the writer until `reopenFromLaunchRecord()` settles (`e919daa..cc92af2`), but this changes D6's wording: pending a developer ruling. Trigger shells re-run at launch (D1.2 includes them): pending a developer ruling.
- Next: apply the rulings (spec commit first if D6 or D1.2 change), then ship (checks were green at cc92af2; verification and UX review done).

## S6 verification (2026-11-30)

- Verifier: ALL PASS (reopen e2e + ssh #84 14/14, reopen Vitest 46/46).
- UX review: CLEAN (polish: agent logos not dimmed on pending rows; Nord dark muted close to text; close button 2 px taller than the Nested row).
- Next: ship (fresh review, retro, PR).
- Ship review 2 (round-3 diff): 5 findings, all fixed in the `fix(review)` commit after this ledger's S6 entry (temporary shell folder fallback; writer held only until views, tabs and temporary shells are restored, D6 sentence added; starting terminals and restored folders kept in the record; live temporary name; `starting()` after the guard). Checks green (root-only updater failure), reopen e2e 13/13, ssh #84 1/1.
