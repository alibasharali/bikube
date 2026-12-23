import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cardView } from './card-view'
import { claudeLogLines, fakeClaudeHome, type FakeClaudeHome } from './fake-claude'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// The title bar's Agents button, left of the bell: its panel of the coding agents on this
// machine, read from a fake home (`BIKUBE_HOME_DIR`): Claude Code's account and plan from
// `.claude.json`, the limits a status line saved in `bikube-limits.json`, today's and the week's
// tokens from a transcript, the agents the login shell lacks as Not installed, and the button
// starting one in a new terminal.

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let root: string
let fake: FakeClaudeHome

test.beforeEach(() => {
  dataDir = newDataDir()
  root = mkdtempSync(join(tmpdir(), 'bikube-agents-panel-'))
  mkdirSync(join(root, 'proj'))
  fake = fakeClaudeHome(root)
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
  rmSync(root, { recursive: true, force: true })
})

test('the Agents panel shows the plan, the limits, today’s tokens and starts an agent', async () => {
  const now = Date.now()
  writeFileSync(
    join(fake.home, '.claude.json'),
    JSON.stringify({
      oauthAccount: {
        displayName: 'Ali',
        organizationName: 'Acme',
        organizationType: 'claude_max',
        userRateLimitTier: 'default_claude_max_20x'
      }
    })
  )
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(
    join(dataDir, 'bikube-limits.json'),
    JSON.stringify({
      version: 1,
      claude: {
        at: now,
        windows: [
          {
            label: '5-hour',
            used: 42,
            resetsAt: now + 2 * 3600_000 + 600_000,
            windowMs: 5 * 3600_000
          },
          {
            label: 'Weekly',
            used: 93,
            resetsAt: now + 3 * 86400_000 + 4 * 3600_000 + 60_000,
            windowMs: 7 * 86400_000
          }
        ]
      }
    })
  )
  const project = join(fake.home, '.claude', 'projects', '-p')
  mkdirSync(project, { recursive: true })
  writeFileSync(
    join(project, 's.jsonl'),
    `${JSON.stringify({
      type: 'assistant',
      timestamp: new Date(now).toISOString(),
      requestId: 'r',
      message: { id: 'm', model: 'x', usage: { input_tokens: 23_800_000, output_tokens: 0 } }
    })}\n`
  )
  ;({ app, page } = await launchApp({
    dataDir,
    env: { ...fake.env, BIKUBE_HOME_DIR: fake.home }
  }))
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(join(root, 'proj'))
  await page.getByTestId('workspace-name').fill('Proj')
  await page.getByTestId('workspace-submit').click()

  // Left of the bell, in the title bar.
  const button = page.getByTestId('agents-button')
  const bell = page.getByTestId('notification-bell')
  expect((await button.boundingBox())!.x).toBeLessThan((await bell.boundingBox())!.x)
  await button.click()
  const panel = page.getByTestId('agents-panel')
  await expect(panel.getByTestId('agents-today')).toHaveText('23.8M tokens today')

  // A tab per agent, Claude Code's in front: the first installed one.
  const tabs = panel.getByTestId('agents-tab')
  await expect(tabs).toHaveText(['Claude', 'Codex', 'Gemini', 'OpenCode', 'Pi'])
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  const body = panel.getByTestId('agent-section')
  await expect(body).toHaveAttribute('data-agent', 'claude')
  await expect(body.getByTestId('agent-account')).toHaveText('Ali · Acme · Max 20x')
  const limits = body.getByTestId('agent-limit')
  await expect(limits.locator('.agent-limit-label')).toHaveText(['5-hour', 'Weekly'])
  await expect(limits.locator('.agent-limit-used')).toHaveText(['42% used', '93% used'])
  await expect(limits.locator('.agent-limit-reset')).toHaveText([
    /^Resets in 2h (9|10)m · /,
    /^Resets in 3d 4h · /
  ])
  await expect(limits.nth(1)).toHaveAttribute('data-level', 'high')
  // 93% used with over half the week left runs ahead of it.
  await expect(limits.nth(1).locator('.agent-limit-pace')).toHaveText('Running ahead of the window')
  await expect(body.getByTestId('agent-stats')).toHaveText(
    'Today23.8MtokensSessions1today7 days23.8Mtokens'
  )
  await expect(body.getByTestId('agent-days').locator('li')).toHaveCount(7)
  await expect(body.getByTestId('agent-models')).toContainText('x')
  // Everything fits: the tab's body doesn't scroll.
  expect(await body.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)

  // Only the fake claude is on the login PATH: another agent's tab says so, with no button.
  await tabs.nth(1).click()
  await expect(body).toHaveAttribute('data-agent', 'codex')
  await expect(body.getByTestId('agent-account')).toHaveText('Not installed')
  await expect(body.getByTestId('agent-missing')).toContainText('codex')
  await expect(body.getByTestId('agent-start')).toHaveCount(0)
  // Left and Right move through the tabs.
  await page.keyboard.press('ArrowLeft')
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')

  // Its button starts it in a new terminal of the active workspace.
  await body.getByTestId('agent-start').click()
  await expect(panel).toHaveCount(0)
  await expect(cardView(page)).toBeVisible()
  await expect.poll(() => claudeLogLines(fake.log).length).toBe(1)

  // The tab last shown comes back, and Escape closes the panel.
  await page.getByTestId('agents-button').click()
  await tabs.nth(1).click()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await page.getByTestId('agents-button').click()
  await expect(body).toHaveAttribute('data-agent', 'codex')
})
