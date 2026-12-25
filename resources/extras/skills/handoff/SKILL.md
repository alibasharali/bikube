---
name: handoff
description: Writes down where the current work stands so another agent or a later session can continue it, as a new Bikube card or in this card's description. Use when the user asks to hand off, wrap up for now, or continue the work elsewhere.
---

# Hand off the work

1. Check the real state first: `git status` and `git diff --stat` in a repository, and what the last test run said. Don't rely on memory.
2. Write the handoff:
   - **Goal:** what the user wants, in their terms, with any limits they set.
   - **Done:** what is finished, and what was checked and how.
   - **Left:** the next steps in order, the first one concrete enough to start on.
   - **Know this:** decisions made and why, what was tried and did not work, files that matter.

   Say plainly what is untested or failing. Leave out secrets.

3. Save it where the user asked. If they didn't say, make a new card in the column this work is in:

   ```sh
   "$BIKUBE_BIN/board" create --description-file - <column> '<title>' <<'EOF'
   <handoff>
   EOF
   ```

   Add `--workspace <workspace>` for another workspace (`"$BIKUBE_BIN/board" workspaces` lists them). To update this card instead, read its description with `"$BIKUBE_BIN/board" description .`, keep what still holds, and write it back with `"$BIKUBE_BIN/board" describe . -`.

Finish by telling the user where the handoff is.
