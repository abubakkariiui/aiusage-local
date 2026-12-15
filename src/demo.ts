import { dayKey, shift, local, type Snapshot } from './shared.js'
export function demo(today = dayKey()): Snapshot {
  const data: Snapshot = {
    daily: [],
    sessions: [],
    sources: ['Claude Code · synthetic', 'Codex · synthetic', 'Gemini CLI · synthetic'],
  }
  let seed = 5728
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const names = [
    'atlas-web',
    'relay-api',
    'design-system',
    'cloud-console',
    'docs-site',
    'data-pipeline',
    'mobile-app',
    'auth-service',
    'checkout',
    'playground',
    'infra',
    'search-index',
  ]
  for (let i = 364; i >= 0; i--) {
    const day = shift(today, -i)
    const factor =
      ([0, 6].includes(local(day).getDay()) ? 0.52 : 1) *
      (0.52 + random() * 0.86) *
      ([6, 17, 26, 60, 101, 260].includes(i) ? 2.4 : 1)
    if (i === 12 || i === 23 || (i > 30 && random() < 0.15)) continue
    for (const [j, agent] of ['claude', 'codex', 'gemini'].entries()) {
      const count = Math.max(1, Math.floor((5 - j) * factor * (0.6 + random())))
      for (let k = 0; k < count; k++) {
        const id = agent + '-' + day.replaceAll('-', '') + '-' + (100 + k)
        const index = Math.floor(random() ** 1.65 * names.length)
        const model = [
          ['Sonnet 4.5', 'Opus 4.5'],
          ['GPT-5.2 Codex', 'GPT-5.1 Mini'],
          ['Gemini 3 Pro', 'Gemini 2.5 Flash'],
        ][j][Number(random() < 0.26)]
        const tokens = Math.floor(36000 + random() * 161000)
        const output = Math.floor(tokens * (0.07 + random() * 0.12)),
          read = Math.floor(tokens * (0.33 + random() * 0.36)),
          write = Math.floor(tokens * 0.04)
        const input = tokens - output - read - write
        const cost =
          (((input + output * 5 + read * 0.1 + write * 1.25) * [6.6, 4.6, 2.9][j]) / 1e6) *
          (model.startsWith('Opus') ? 1.8 : 1)
        const row = {
          agent,
          model,
          tokens,
          cost,
          input,
          output,
          read,
          write,
          price: 'estimate' as const,
        }
        data.daily.push({ ...row, day })
        const d = local(day)
        d.setHours(Math.floor(random() * 15 + 7), Math.floor(random() * 60))
        if (i === 0) d.setHours(0, 0, 0, 0)
        data.sessions.push({
          ...row,
          id,
          dates: [day],
          last: d.toISOString(),
          project: 'demo-' + index,
          name: names[index],
        })
      }
    }
  }
  return data
}
