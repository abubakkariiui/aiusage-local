import { readFileSync, writeFileSync, chmodSync, readdirSync, existsSync } from 'node:fs'
chmodSync('dist/cli.js', 0o755)
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const notices = [
  'AIUsage • Third-party software',
  'Bundled browser libraries and installed production dependencies',
]
for (const [dir, meta] of Object.entries(lock.packages)) {
  if (!dir || meta.dev || !existsSync(dir)) continue
  const file = readdirSync(dir).find((x) => /^(licen[cs]e|ofl)(\.\w+)?$/i.test(x))
  notices.push(dir.split('node_modules/').at(-1) + ' ' + meta.version + ' • ' + meta.license)
  if (file) notices.push(readFileSync(dir + '/' + file, 'utf8'))
  if (existsSync(dir + '/NOTICE')) notices.push(readFileSync(dir + '/NOTICE', 'utf8'))
}
writeFileSync('THIRD_PARTY_NOTICES.txt', notices.join('\n\n'))
