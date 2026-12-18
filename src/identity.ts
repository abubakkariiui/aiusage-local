import { createHash } from 'node:crypto'
export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
export function safeName(value: string) {
  return /^[\p{L}\p{N}_. +:@()-]{1,96}$/u.test(value) &&
    !/(?:sk-|gh[pousr]_|api[_-]?key|token=|password|^[a-z]:|[a-zA-Z0-9]{38})/i.test(value)
    ? value
    : 'redacted'
}
