import { test, expect } from '@playwright/test'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fixture } from './fixture.mjs'
import { dayKey, shift } from '../src/shared.js'
import { binary } from './reference.js'
import type { serve as serveType } from '../src/server.js'
import type { Engine as EngineType } from '../src/engine.js'
import { pathToFileURL } from 'node:url'
const dist = (name: string) => pathToFileURL(join(process.cwd(), 'dist', name + '.js')).href
async function start(demo = true) {
  const { serve }: { serve: typeof serveType } = await import(dist('server'))
  const { Engine }: { Engine: typeof EngineType } = await import(dist('engine'))
  const engine = new Engine(demo)
  const server = await serve(engine, 0)
  engine.start()
  return server
}
test('select a spike, isolate the leading agent and model, inspect sessions and restore filters', async ({
  page,
}) => {
  const server = await start()
  try {
    await page.goto(server.url)
    const canvas = page.locator('.chart canvas')
    await expect(canvas).toBeVisible()
    const stats = await (await page.request.get(server.url + '/api/overview')).json()
    const costs = stats.series.map((d: { cost: number }) => d.cost)
    const peak = costs.indexOf(Math.max(...costs))
    // ECharts may replace its canvas during the first SSE refresh. Measure its stable host.
    const box = await page.locator('.chart').evaluate((host) => ({
      width: host.clientWidth,
      height: host.clientHeight,
    }))
    await canvas.click({
      position: { x: 43 + ((box.width - 57) * (peak + 0.5)) / 30, y: box.height - 37 },
    })
    await expect(page.getByText(/Model contributions/)).toBeVisible()
    expect(page.url()).toContain(stats.series[peak].day)
    await page.locator('.legend button').first().click()
    await expect(page).toHaveURL(/agent=/)
    await expect(page.locator('.legend button')).toHaveCount(1)
    await page
      .locator('section')
      .filter({ hasText: 'Model contributions' })
      .getByRole('button')
      .first()
      .click()
    await expect(page).toHaveURL(/sessions.*model=/)
    await page.locator('tbody tr button').first().click()
    await expect(page.getByRole('dialog')).toContainText('Cache reads')
    await page.keyboard.press('Escape')
    await page.goBack()
    await expect(page).toHaveURL(/overview.*agent=/)
    await expect(page.getByRole('combobox', { name: 'Agent' })).not.toHaveValue('')
    await page.locator('.heat button').last().click()
    await expect(page).toHaveURL(new RegExp('from=' + dayKey()))
    await page.keyboard.press('Control+k')
    await page.getByRole('dialog').locator('input').fill('wrap')
    await page.keyboard.press('Enter')
    await expect(page.locator('canvas.preview')).toBeVisible()
    const [png] = await Promise.all([
      page.waitForEvent('download'),
      page.getByText('Save PNG').click(),
    ])
    expect(readFileSync(await png.path()).toString('hex', 0, 8)).toBe('89504e470d0a1a0a')
  } finally {
    await server.close()
  }
})
test('theme, project alias, budget, export, responsive navigation and clear', async ({ page }) => {
  const server = await start()
  try {
    await page.goto(server.url + '/projects')
    await page.locator('tbody button').first().click()
    await page.getByLabel('Local project alias').fill('Mercury')
    await page.getByText('Save alias').click()
    await expect(page.locator('tbody')).toContainText('Mercury')
    await page.getByLabel('Search projects').fill('mercury')
    await expect(page.locator('tbody tr')).toHaveCount(1)
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByLabel('Export CSV').click(),
    ])
    expect(readFileSync(await download.path(), 'utf8').split('\n')).toHaveLength(2)
    await page.getByRole('button', { name: 'Budgets' }).click()
    await page.getByLabel('daily budget').fill('0.01')
    await page.getByRole('button', { name: 'Save budgets' }).click()
    await expect(page.getByText(/Budget reached/)).toBeVisible()
    await page.getByLabel('Toggle theme').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.getByRole('button', { name: 'Overview' }).click()
    await page.getByRole('button', { name: 'Tokens', exact: true }).click()
    await expect(page.locator('.donut')).toContainText('Tokens')
    for (const width of [1440, 1280, 768, 390]) {
      await page.setViewportSize({ width, height: 900 })
      // Let the chart's ResizeObserver update its canvas before measuring the page.
      const scrollWidth = await page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => resolve(document.documentElement.scrollWidth))
            })
          }),
      )
      expect(scrollWidth).toBe(width)
    }
    await page.getByLabel('Open navigation').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Clear analytics' }).click()
    await page.getByRole('button', { name: 'Confirm clear' }).click()
    await expect(page.getByText('No usage detected')).toBeVisible()
  } finally {
    await server.close()
  }
})
test('isolated Claude and Codex logs refresh without a reload or duplicate count', async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'AI live Ω '))
  const f = fixture(root, dayKey())
  const complete = readFileSync(f.codex)
  appendFileSync(f.codex, '{')
  const old = { ...process.env }
  Object.assign(process.env, f.env)
  const server = await start(false)
  let closed = false
  try {
    await page.goto(server.url)
    const tokens = page.locator('.metrics section').nth(1)
    await expect(tokens).toHaveAttribute('title', '2,700 tokens')
    await expect(page.getByText(/Skipped 1 malformed/)).toBeVisible()
    await expect(page.getByText('Sync failed')).toHaveCount(0)
    const original = await page.evaluate(() => performance.timeOrigin)
    writeFileSync(f.codex, complete)
    f.add('2')
    await expect(tokens).toHaveAttribute('title', '4,300 tokens', { timeout: 25000 })
    await expect(page.getByText(/Skipped 1 malformed/)).toHaveCount(0)
    const totals = JSON.parse(
      execFileSync(binary(), ['daily', '--by-agent', '--json', '--offline'], {
        cwd: root,
        env: f.env,
        encoding: 'utf8',
      }),
    ).totals
    expect(totals.totalTokens).toBe(4300)
    await page.getByLabel('Refresh', { exact: true }).click()
    await expect(page.getByLabel('Refresh', { exact: true })).toBeEnabled()
    const stats = await (await page.request.get(server.url + '/api/overview')).json()
    expect(stats.current.tokens).toBe(totals.totalTokens)
    expect(stats.current.cost).toBeCloseTo(totals.totalCost, 8)
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(original)
    await server.close()
    closed = true
    await expect(page.getByText(/Showing the last report/)).toBeVisible()
  } finally {
    if (!closed) await server.close()
    process.env = old
  }
})
test('a model token shortfall and unfinished record do not block the overview', async ({
  page,
}) => {
  const f = fixture(mkdtempSync(join(tmpdir(), 'AI model gap ')), dayKey())
  f.addCodexGap()
  appendFileSync(f.codex, '{')
  const old = { ...process.env }
  Object.assign(process.env, f.env)
  const server = await start(false)
  try {
    await page.goto(server.url)
    const tokens = page.locator('.metrics section').nth(1)
    await expect(tokens).toHaveAttribute('title', '3,850 tokens')
    await expect(page.locator('.chart canvas')).toBeVisible()
    await expect(page.getByText(/50 tokens included in the reported total/)).toBeVisible()
    await expect(page.getByText(/Skipped 1 malformed/)).toBeVisible()
    await expect(page.getByText(/Sync failed|Could not load usage|Missing prices/)).toHaveCount(0)
    await page.getByRole('combobox', { name: 'Agent' }).selectOption('codex')
    await expect(tokens).toHaveAttribute('title', '2,250 tokens')
    await page.getByRole('combobox', { name: 'Model' }).selectOption('Unattributed')
    await expect(tokens).toHaveAttribute('title', '50 tokens')
    const csv = await (await page.request.get(server.url + '/api/exports?agent=codex')).text()
    expect(csv).toContain('"Unattributed","50"')
    await page.reload()
    await expect(tokens).toHaveAttribute('title', '50 tokens')
  } finally {
    await server.close()
    process.env = old
  }
})
test('All time shows early history, supports monthly drill-down, persists and exports on mobile', async ({
  page,
}) => {
  const f = fixture(mkdtempSync(join(tmpdir(), 'AI all time ')), dayKey())
  const first = shift(dayKey(), -1500)
  f.add('historic', first)
  const old = { ...process.env }
  Object.assign(process.env, f.env)
  const server = await start(false)
  try {
    await page.goto(server.url)
    const tokens = page.locator('.metrics section').nth(1)
    const allTime = page.getByRole('button', { name: 'All time', exact: true })
    await expect(tokens).toHaveAttribute('title', '2,700 tokens')
    await allTime.click()
    await expect(tokens).toHaveAttribute('title', '4,300 tokens')
    await expect(page.getByText(/vs prior/)).toHaveCount(0)
    await expect(page.getByText('Usage by month')).toBeVisible()
    await expect(page.getByLabel('Custom range')).toContainText(first.slice(0, 4))
    await page.locator('.usage summary').focus()
    await page.keyboard.press('Enter')
    await page.locator('.usage details button').first().click()
    await expect(page).toHaveURL(new RegExp('from=' + first))
    await expect(tokens).toHaveAttribute('title', '1,600 tokens')
    await page.goBack()
    await expect(allTime).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('combobox', { name: 'Agent' }).selectOption('claude')
    await page.reload()
    await expect(tokens).toHaveAttribute('title', '3,200 tokens')
    await page.locator('nav').getByRole('button', { name: 'Sessions' }).click()
    await expect(page.locator('tbody')).toContainText('claude-')
    await expect(allTime).toHaveAttribute('aria-pressed', 'true')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(allTime).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByLabel('Export CSV').click(),
    ])
    expect(readFileSync(await download.path(), 'utf8')).toContain('"3200"')
    await page.getByRole('button', { name: '90D' }).click()
    const row = page.locator('tbody tr').filter({ hasText: 'claude-' })
    await expect(row).toContainText('1.6K')
    await expect(row).toContainText(/Full session.*3.2K/)
    await allTime.click()
    await expect(page.locator('tbody')).toContainText('claude-')
  } finally {
    await server.close()
    process.env = old
  }
})
test('partial prices default to tokens and source counts do not expose paths', async ({ page }) => {
  const f = fixture(mkdtempSync(join(tmpdir(), 'AI price coverage ')), dayKey())
  const row = JSON.parse(readFileSync(f.claude, 'utf8'))
  delete row.costUSD
  row.message.model = 'unknown-123'
  writeFileSync(f.claude, JSON.stringify(row) + '\n')
  const old = { ...process.env }
  Object.assign(process.env, f.env)
  const server = await start(false)
  try {
    await page.goto(server.url)
    await expect(page.getByText(/Missing prices/)).toBeVisible()
    await expect(page.locator('.donut')).toContainText('Tokens')
    await expect(page.locator('.metrics section').nth(1)).toHaveAttribute('title', '2,700 tokens')
    await page.getByRole('button', { name: 'Cost', exact: true }).click()
    await expect(page.locator('.donut')).toContainText('Known cost')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page.getByText('1 total · 0 compressed · 0 archived')).toBeVisible()
    const status = await (await page.request.get(server.url + '/api/status')).json()
    expect(status.logFiles).toMatchObject({ claude: 1, codex: 1, cline: 0 })
    expect(JSON.stringify(status)).not.toMatch(/secret|rollout|\.jsonl|AI price coverage/)
  } finally {
    await server.close()
    process.env = old
  }
})
test('empty state, new directories, partial coverage and app navigation', async ({ page }) => {
  const { isolated } = await import('./fixture.mjs')
  const root = mkdtempSync(join(tmpdir(), 'empty Ω '))
  const old = { ...process.env }
  Object.assign(process.env, isolated(root))
  const server = await start(false)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  try {
    await page.goto(server.url)
    await expect(page.getByRole('heading', { name: 'No usage detected' })).toBeVisible()
    const f = fixture(root, dayKey())
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    f.add('3', dayKey(yesterday))
    await page.getByText('Rescan').click()
    await expect(page.locator('.chart canvas')).toBeVisible()
    await page.getByRole('button', { name: 'Today', exact: true }).click()
    const row = page.locator('tbody tr').filter({ hasText: 'claude-' })
    await expect(row).toContainText(/Full session.*3.2K/)
    await row.click()
    await expect(page.getByRole('dialog')).toContainText('1,600')
    await page.keyboard.press('Escape')
    await expect(page.locator('tbody')).toContainText('claude-')
    for (const name of ['Live', 'Agents', 'Models', 'Insights', 'Overview']) {
      await page.locator('nav').getByRole('button', { name, exact: true }).click()
      await expect(page.locator('h1')).toHaveText(name)
    }
    await page.getByRole('button', { name: 'Custom range' }).click()
    await page.getByLabel('From').fill(dayKey(yesterday))
    await page.getByText('Apply range').click()
    await expect(page.locator('.metrics section').nth(1)).toHaveAttribute('title', '4,300 tokens')
    expect(errors).toEqual([])
  } finally {
    await server.close()
    process.env = old
  }
})

test('initial indexing shows live file progress and clears after sync', async ({ page }) => {
  const { serve }: { serve: typeof serveType } = await import(dist('server'))
  const { Engine }: { Engine: typeof EngineType } = await import(dist('engine'))
  const engine = new Engine(true)
  engine.status.busy = true
  engine.status.progress = { checked: 1, total: 4, stage: 'Reading Codex logs' }
  const server = await serve(engine, 0)
  try {
    await page.goto(server.url)
    const bar = page.getByRole('progressbar', { name: 'Local log files checked' })
    await expect(bar).toHaveAttribute('value', '1')
    await expect(page.getByText('25%', { exact: true })).toBeVisible()
    engine.emit('progress', { ...engine.status.progress, checked: 3 })
    await expect(bar).toHaveAttribute('value', '3')
    await expect(page.getByText('3 of 4 log files checked')).toBeVisible()
    await engine.refresh()
    await expect(bar).toHaveCount(0)
    await expect(page.locator('.chart canvas')).toBeVisible()
  } finally {
    await server.close()
  }
})
