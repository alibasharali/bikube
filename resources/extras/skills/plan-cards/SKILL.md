---
name: plan-cards
description: Breaks a task or plan into cards on this workspace's Bikube board, each one a separate agent can pick up. Use when the user asks to split up work, plan it on the board, or make cards for it.
---

# Plan work as cards

1. Run `"$BIKUBE_BIN/board" list --json` to see the columns and the cards already there. Never make a second card for work a card covers.
2. Read enough of the project to know which parts change. Split the work into cards one agent can finish alone and that touch different files where possible. Prefer a few whole cards over many small ones.
3. Show the user the list (title, one line each, what waits for what) and ask before creating anything.
4. Once they agree, write each card's description to its command's input:

   ```sh
   "$BIKUBE_BIN/board" create --description-file - <column> '<title>' <<'EOF'
   <description>
   EOF
   ```

   Use the board's first column unless the user names another. Add `--worktree` when cards will change the same repository at the same time.

A description stands on its own, since the agent that gets it has not seen this conversation. Say what to achieve and why, which files or folders matter, what is out of scope, which card it waits for, and how to check that it is done.

Finish by listing the cards you created. Don't start them unless the user asks.
