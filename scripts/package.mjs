import { build } from 'esbuild'
import { readFileSync, writeFileSync, chmodSync, readdirSync, existsSync } from 'node:fs'
const result = await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  minify: true,
  metafile: true,
  banner: {
    js: "import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);",
  },
})
const inputs = [
  ...Object.keys(result.metafile.inputs),
  ...JSON.parse(readFileSync('dist/web-modules.json', 'utf8')).map((id) => 'node_modules/' + id),
  'node_modules/@fontsource-variable/inter/inter.css',
]
chmodSync('dist/cli.js', 0o755)
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const notices = [
  'AIUsage • Third-party software',
  'Bundled browser and server libraries',
  readFileSync('src/web/assets/NOTICE.txt', 'utf8').replaceAll('\r\n', '\n'),
]
for (const [dir, meta] of Object.entries(lock.packages)) {
  if (!dir || !existsSync(dir) || !inputs.some((p) => p.startsWith(dir + '/'))) continue
  const file = readdirSync(dir).find((x) => /^(licen[cs]e|ofl)(\.\w+)?$/i.test(x))
  notices.push(dir.split('node_modules/').at(-1) + ' ' + meta.version + ' • ' + meta.license)
  if (file) notices.push(readFileSync(dir + '/' + file, 'utf8'))
  if (existsSync(dir + '/NOTICE')) notices.push(readFileSync(dir + '/NOTICE', 'utf8'))
}
writeFileSync(
  'THIRD_PARTY_NOTICES.txt',
  notices
    .join('\n\n')
    .replaceAll('\r\n', '\n')
    .replace(/[ \t]+$/gm, '')
    .trimEnd() + '\n',
)
