import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SHORTCUTS } from './card-view'
import { launchApp, newDataDir, removeDataDirs } from './launch'
import { plainCards } from './plain-cards'

// The Git view: a workspace's commit graph in the main area, opened from the toolbar, the Files
// tab and the palette, with its sidebar row. The repository is a real one: `main` with a merged
// `feature` branch that a linked worktree has checked out, a tag, and uncommitted work in both.

let app: ElectronApplication | undefined
let page: Page
let dataDir: string
let root: string
let repo: string

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Ada Byron',
      '-c',
      'user.email=ada@x.test',
      '-c',
      'commit.gpgsign=false',
      ...args
    ],
    { cwd, encoding: 'utf8' }
  ).trim()

test.beforeEach(() => {
  dataDir = newDataDir()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bikube-git-view-')))
  repo = join(root, 'proj')
  git(root, 'init', '-q', '-b', 'main', 'proj')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'First commit')
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/graph', join(root, 'wt'))
  writeFileSync(join(root, 'wt', 'f.txt'), 'f\n')
  git(join(root, 'wt'), 'add', '.')
  git(join(root, 'wt'), 'commit', '-q', '-m', 'Draw the graph')
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
  git(repo, 'commit', '-q', '-am', 'Second commit')
  git(repo, 'merge', '-q', '--no-ff', '-m', 'Merge feature/graph', 'feature/graph')
  git(repo, 'tag', 'v1')
  // Uncommitted: one changed and one new file here, one new file in the worktree.
  writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n')
  writeFileSync(join(repo, 'new.txt'), 'n\n')
  writeFileSync(join(root, 'wt', 'g.txt'), 'g\n')
})

test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = undefined
  removeDataDirs()
  rmSync(root, { recursive: true, force: true })
})

async function workspace(directory: string, name: string): Promise<void> {
  await page.getByTestId('workspace-add').click()
  await plainCards(page)
  await page.getByTestId('workspace-directory').fill(directory)
  await page.getByTestId('workspace-name').fill(name)
  await page.getByTestId('workspace-submit').click()
}

test('the Git view draws the graph, its chips and WIP rows, and acts like the other views', async () => {
  ;({ app, page } = await launchApp({ dataDir }))
  await workspace(repo, 'Proj')

  await page.getByTestId('toolbar-git').click()
  const view = page.getByTestId('git-view')
  await expect(view.getByTestId('git-title')).toHaveText('Proj › Git')
  await expect(view.getByTestId('git-subtitle')).toHaveText('On main · 4 commits · 2 uncommitted')
  // Its sidebar row, marked current.
  const row = page.getByTestId('workspace-git')
  await expect(row).toHaveAttribute('aria-current', 'true')

  // The rows: this folder's work first, then the merge; the worktree's work above its head.
  const rows = view.getByTestId('git-row')
  await expect(rows).toHaveCount(6)
  await expect(rows.locator('.gitv-message')).toHaveText([
    /^\/\/ WIP\s*1\s*1$/,
    'Merge feature/graph',
    'Second commit',
    /^\/\/ WIP\s*1\s*on feature\/graph$/,
    'Draw the graph',
    'First commit'
  ])
  // The merge carries the checked-out branch and the tag; the worktree's branch has its own chip.
  await expect(rows.nth(1).locator('.gitv-chips > [data-testid=git-chip]')).toHaveText('main')
  await expect(rows.nth(1).locator('.gitv-chip-more')).toHaveText('+1')
  await expect(rows.nth(1).locator('.gitv-chip-current')).toHaveCount(2)
  await expect(rows.nth(4).locator('.gitv-chips > [data-testid=git-chip]')).toHaveText(
    'feature/graph'
  )
  // Two branches side by side: the feature's commit sits in another lane and colour.
  const lane = (index: number): Promise<string> =>
    rows.nth(index).evaluate((el) => (el as HTMLElement).style.getPropertyValue('--node-x'))
  expect(await lane(2)).not.toBe(await lane(4))
  expect(await rows.nth(2).getAttribute('class')).not.toBe(await rows.nth(4).getAttribute('class'))
  // Who made a commit, on its node.
  await expect(rows.nth(2).locator('.gitv-node')).toHaveText('AB')
  await expect(rows.nth(2).locator('.gitv-node')).toHaveAttribute('title', 'Ada Byron <ada@x.test>')

  // The lists at the side.
  const lists = view.getByTestId('git-lists')
  await expect(lists.locator('.gitv-list-head')).toHaveText([/^Worktrees\s*2$/, /^Tags\s*1$/])

  // A commit's details and files; the uncommitted work's files.
  await rows.nth(2).click()
  const detail = view.getByTestId('git-detail')
  await expect(detail.locator('h3')).toHaveText('Second commit')
  await expect(detail.locator('.gitv-author')).toContainText('Ada Byron')
  await expect(detail.getByTestId('git-file')).toHaveText([/^M\s*a\.txt\s*\+1$/])
  if (process.env.BIKUBE_E2E_SHOT) {
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1500, 800))
    await page.screenshot({ path: process.env.BIKUBE_E2E_SHOT })
  }
  await rows.nth(0).click()
  await expect(detail.locator('h3')).toHaveText('Uncommitted work')
  await expect(detail.getByTestId('git-file')).toHaveCount(2)

  // Stash puts the work away and Pop brings it back.
  await view.getByTestId('git-stash').click()
  await expect(view.getByTestId('git-note')).toContainText('Stashed')
  await expect(rows).toHaveCount(5)
  await expect(lists.locator('.gitv-list-head')).toHaveText([
    /^Worktrees/,
    /^Stashes\s*1$/,
    /^Tags/
  ])
  await view.getByTestId('git-pop').click()
  await expect(view.getByTestId('git-note')).toContainText('Popped')
  await expect(rows).toHaveCount(6)

  // A new branch here, switched to.
  await view.getByTestId('git-branch').click()
  await view.getByLabel('New branch name').fill('topic')
  await view.getByLabel('New branch name').press('Enter')
  await expect(view.getByTestId('git-note')).toHaveText(/Created topic/)
  await expect(view.getByTestId('git-subtitle')).toContainText('On topic')
  expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('topic')

  // Back shows the board with the row kept; the row brings the view back with its pick.
  await rows.nth(2).click()
  await page.keyboard.press(SHORTCUTS.back)
  await expect(view).toBeHidden()
  await expect(row).toBeVisible()
  await expect(row).not.toHaveAttribute('aria-current', 'true')
  await row.click()
  await expect(view.getByTestId('git-detail').locator('h3')).toHaveText('Second commit')

  // The Files tab's button opens it too; the close button takes the row away.
  await view.getByTestId('git-close').click()
  await expect(row).toHaveCount(0)
  await page.getByTestId('files-git').click()
  await expect(view).toBeVisible()
  await expect(row).toBeVisible()
})

test('a folder outside git says so, and its Files tab button is off', async () => {
  mkdirSync(join(root, 'plain'))
  ;({ app, page } = await launchApp({ dataDir }))
  await workspace(join(root, 'plain'), 'Plain')
  await expect(page.getByTestId('files-git')).toBeDisabled()
  await page.getByTestId('toolbar-git').click()
  await expect(page.getByTestId('git-empty')).toHaveText('plain is not a git repository.')
})

test('a closed tab gives way to the one shown before it, then the one before that', async () => {
  ;({ app, page } = await launchApp({ dataDir }))
  await workspace(repo, 'Proj')
  await page.getByTestId('toolbar-agent-setup').click()
  await expect(page.getByTestId('agent-setup')).toBeVisible()
  // The toolbar is the board's: Back shows it, Agent setup's row staying in the sidebar.
  await page.keyboard.press(SHORTCUTS.back)
  await page.getByTestId('toolbar-git').click()
  await expect(page.getByTestId('git-view')).toBeVisible()
  await page.getByTestId('workspace-agent-setup').click()
  await expect(page.getByTestId('agent-setup')).toBeVisible()
  await page.getByTestId('workspace-git').click()
  await expect(page.getByTestId('git-view')).toBeVisible()

  // Git closed: Agent setup, shown before it. Agent setup closed: nothing left, the board.
  await page.getByTestId('git-close').click()
  await expect(page.getByTestId('agent-setup')).toBeVisible()
  await expect(page.getByTestId('workspace-git')).toHaveCount(0)
  await page.getByTestId('agent-setup-close').click()
  await expect(page.getByTestId('agent-setup')).toBeHidden()
  await expect(page.getByTestId('toolbar-git')).toBeVisible()
})
