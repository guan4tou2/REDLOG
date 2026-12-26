import { test, expect } from '@playwright/test'
import { launchWithTempHome, openTestProject, openView } from './helpers'

// UI v2 §13.7: a cleanup to-do reads 「事後清理」 on its Feed row and on its
// Timeline mark; a plain marker, and a marker an outside door wrote with the
// same category, do not. The main process decides from the stored rows.
test('a cleanup to-do is labelled on the Feed and the Timeline, nothing else is, and the Markers sub-filter shows it alone', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launchWithTempHome()
  try {
    await page.evaluate(() => localStorage.setItem('redlog-locale', 'zh-TW'))
    await page.reload()
    await openTestProject(page, 'cleanup-todo-label')
    await page.evaluate(async () => {
      await window.redlog.marker.create({ title: 'todo-canary 刪除 shell.php', category: 'cleanup' })
      await window.redlog.marker.create({ title: 'plain-canary 一般標記' })
    })

    await openView(page, 'search')
    const rows = page.getByTestId('activity-row')
    const todo = rows.filter({ hasText: 'todo-canary' })
    const plain = rows.filter({ hasText: 'plain-canary' })
    await expect(todo).toHaveCount(1)
    await expect(plain).toHaveCount(1)
    await expect(todo.getByTestId('cleanup-todo-label')).toHaveText('事後清理')
    await expect(plain.getByTestId('cleanup-todo-label')).toHaveCount(0)

    // The Markers chip's sub-filter shows the to-do alone; leaving the chip clears it.
    const sources = page.getByTestId('activity-source')
    await expect(page.getByTestId('activity-source-cleanup')).toHaveCount(0)
    await sources.getByRole('button', { name: '標記', exact: true }).click()
    await expect(plain).toHaveCount(1)
    await page.getByTestId('activity-source-cleanup').click()
    await expect(page.getByTestId('activity-source-cleanup')).toHaveAttribute('aria-pressed', 'true')
    await expect(todo).toHaveCount(1)
    await expect(plain).toHaveCount(0)
    await sources.getByRole('button', { name: '全部', exact: true }).click()
    await expect(page.getByTestId('activity-source-cleanup')).toHaveCount(0)
    await expect(plain).toHaveCount(1)

    await openView(page, 'timeline')
    await expect(page.getByRole('button', { name: /事後清理：todo-canary 刪除 shell\.php/ }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /plain-canary 一般標記/ }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /事後清理：plain-canary/ })).toHaveCount(0)
  } finally {
    await app.close()
  }
})
