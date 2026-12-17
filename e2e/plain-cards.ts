import type { Locator, Page } from '@playwright/test'

/**
 * Cards are agent sessions, and a new workspace defaults to Claude Code, which a test must never
 * start for real. With the New workspace dialog open, this sets its default for new cards to a
 * Custom command that does nothing (`:`), so a test's cards are plain shell prompts, as Shell
 * cards were, and turns the dialog's Architecture diagram switch off. A test choosing its own
 * default does so after this.
 */
export async function plainCards(scope: Page | Locator): Promise<void> {
  await scope.getByTestId('workspace-startup').selectOption('custom')
  await scope.getByTestId('workspace-command').fill(':')
  // Nor the architecture diagram's run, which is on once Claude Code is found installed: set
  // on, then off, so the choice is the test's whenever that check answers.
  const architecture = scope.getByTestId('workspace-architecture-switch')
  if ((await architecture.count()) > 0) {
    await architecture.check()
    await architecture.uncheck()
  }
}
