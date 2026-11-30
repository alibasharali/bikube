# Progress #84 ReOpen tabs on launch

Ledger for the orchestrator. Survives compaction and session restarts: the `item` skill resumes from here. Commit with each slice.

## Slices

| Slice | Status | Commits | Review | Interfaces for later slices |
|---|---|---|---|---|
| S1 | done | `ab3576f..925d85d` | fixed r1 | `src/core/reopen-record.ts`: ReopenRecord/Workspace/Running/Layout/View/Tabs types, validateReopenRecord, buildReopenRecord, planReopen(record, board) → {workspaces, starts} (active first, then sidebar; orchestrator, cards, shells, temporaries), reopenCounts(plan), runStartQueue(items,start). `src/core/reopen-writer.ts` ReopenWriter. IPC reopen:read/save/delete as window.bikube.reopen. Prefs reopenAtLaunch/reopenAsked; switch testid settings-reopen-at-launch in settings-section-general. Renderer `startReopenWriter()` in main.tsx after stores load (S2 must read the record BEFORE it runs); App calls noteReopenViews(views, openSetups). Record captures running terminals, temp name+dir, layouts, views, openSetups, tabs+markdown. Not done: autostart in plan, listed-ref filtering (S3). |
| S2 | running | | | |
| S3 | todo | | | |
| S4 | todo | | | |
| S5 | todo | | | |

## Rulings

## Verification

- todo
- UX review: todo
