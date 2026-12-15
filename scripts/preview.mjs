import { chromium } from '@playwright/test'
import { Engine } from '../dist/engine.js'
import { serve } from '../dist/server.js'
import { mkdirSync } from 'node:fs'
mkdirSync('docs', { recursive: true })
const engine = new Engine(true)
const server = await serve(engine, 0)
engine.start()
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
try {
  const page = await browser.newPage()
  page.on('pageerror', (e) => console.error(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  for (const width of [1440, 1280, 768, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.goto(server.url)
    await page.waitForSelector('.chart canvas', { timeout: 5000 })
    await page.waitForTimeout(500)
    console.log(
      width,
      await page.evaluate(() => [
        document.body.scrollWidth,
        document.querySelector('table')?.getBoundingClientRect().top,
      ]),
    )
    await page.screenshot({ path: 'docs/demo-' + width + '.png', fullPage: width === 390 })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByLabel('Toggle theme').click()
  await page.waitForTimeout(500)
  await page.screenshot({ path: 'docs/demo-light.png' })
} finally {
  await browser.close()
  await server.close()
}
