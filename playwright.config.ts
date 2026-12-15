import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 45000,
  expect: { timeout: 15000 },
  use: { channel: process.env.CHROME_CHANNEL || undefined, viewport: { width: 1440, height: 900 } },
})
