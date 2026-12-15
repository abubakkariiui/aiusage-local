// NTFS has no POSIX mode bits. Ensure the Unix CLI is executable in Windows-built archives.
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
const file = `${process.env.npm_package_name}-${process.env.npm_package_version}.tgz`
const data = gunzipSync(readFileSync(file))
let found = false
for (let start = 0; start < data.length;) {
  const header = data.subarray(start, start + 512)
  const name = header.toString('utf8', 0, 100).split('\0')[0]
  if (!name) break
  const size = parseInt(header.toString('ascii', 124, 136), 8)
  if (!Number.isSafeInteger(size) || size < 0) throw Error('Unexpected tar entry size')
  if (name === 'package/dist/cli.js') {
    found = true
    if (parseInt(header.toString('ascii', 100, 108), 8) !== 0o755) {
      header.write('0000755\0', 100, 'ascii')
      header.fill(32, 148, 156)
      const checksum = header
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, '0')
      header.write(checksum + '\0 ', 148, 'ascii')
      writeFileSync(file, gzipSync(data, { level: 9 }))
    }
  }
  start += 512 + Math.ceil(size / 512) * 512
}
if (!found) throw Error('Missing executable in archive')
console.log(file, 'SHA-256', createHash('sha256').update(readFileSync(file)).digest('hex'))
