import { hash, safeName } from './identity.js'

export type Counts = {
  model: string
  input: number
  output: number
  read: number
  write: number
  hour?: number
  fast?: boolean
}
export type Event = Counts & { last: string; request?: string; stored?: number; tokens: number }
export type Cursor = {
  forked?: boolean
  records?: boolean
  model?: string
  fast?: boolean
  previous?: number
  total?: number[]
}
export function usage(
  model: unknown,
  time: unknown,
  counts: Omit<Counts, 'model'>,
  stored?: unknown,
  request?: unknown,
  tokens?: number,
): Event | undefined {
  if (typeof model !== 'string' || !model || !['string', 'number'].includes(typeof time)) return
  const when = new Date(time as string)
  const { input, output, read, write } = counts
  const sum = input + output + read + write
  if (
    !Number.isFinite(when.getTime()) ||
    ![input, output, read, write, counts.hour ?? 0, sum, tokens ?? sum].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    !(tokens ?? sum)
  )
    return
  return {
    ...counts,
    model: safeName(model.replace(/^Ollama \(Deprecated\)\//, '')),
    last: when.toISOString(),
    tokens: tokens ?? sum,
    stored:
      typeof stored === 'number' && Number.isFinite(stored) && stored >= 0 ? stored : undefined,
    request: typeof request === 'string' && request ? hash(request) : undefined,
  }
}

// Only normalized fields leave the parser. No chat text, raw identifiers or tool results.
export function parseEvent(row: Record<string, unknown>, state: Cursor): Event | undefined {
  const p = row.payload as
    | {
        forked_from_id?: string
        usage?: TokenUsage
        response_id?: string
        type?: string
        model?: string
        service_tier?: string
        thread_settings?: { model?: string; service_tier?: string }
        info?: { total_token_usage?: TokenUsage; last_token_usage?: TokenUsage }
      }
    | undefined
  if (row.type === 'assistant') {
    const m = row.message as { id?: string; model?: string; usage?: TokenUsage }
    const u = m?.usage
    if (!u || m.model === '<synthetic>') return
    return usage(
      m.model,
      row.timestamp,
      {
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        read: u.cache_read_input_tokens ?? 0,
        write: Math.max(
          u.cache_creation_input_tokens ?? 0,
          (u.cache_creation?.ephemeral_1h_input_tokens ?? 0) +
            (u.cache_creation?.ephemeral_5m_input_tokens ?? 0),
        ),
        hour: u.cache_creation?.ephemeral_1h_input_tokens,
      },
      row.costUSD,
      m.id && row.requestId ? m.id + ':' + row.requestId : undefined,
    )
  }
  if (
    row.type === 'turn_context' ||
    row.type === 'session_meta' ||
    p?.type === 'thread_settings_applied'
  ) {
    if (row.type === 'session_meta') state.forked = !!p?.forked_from_id
    const cfg = p?.thread_settings ?? p
    if (typeof cfg?.model === 'string') state.model = safeName(cfg.model)
    if (cfg && typeof cfg === 'object' && 'service_tier' in cfg)
      state.fast = ['priority', 'fast'].includes(cfg.service_tier ?? '')
    return
  }
  // New rollouts include per-response usage alongside legacy counter snapshots.
  const record = row.type === 'token_usage_record' && p?.usage
  if (!p || (!record && (state.records || p.type !== 'token_count' || !p.info))) return
  const total = record ? undefined : p.info?.total_token_usage,
    last = record || p.info?.last_token_usage
  if (total?.total_tokens != null && state.previous === total.total_tokens) return
  const fields = (u: TokenUsage) => [
    u.input_tokens ?? 0,
    u.output_tokens ?? 0,
    u.cached_input_tokens ?? u.cache_read_input_tokens ?? 0,
    u.cache_write_input_tokens ?? 0,
    u.total_tokens ?? (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
  ]
  const now = total && fields(total)
  if (now?.some((n) => !Number.isSafeInteger(n) || n < 0)) return
  const prev = state.total
  const delta = now?.map((v, i) => v - (prev?.[i] ?? 0))
  const values = last ? fields(last) : delta?.some((n) => n < 0) ? now : delta
  if (now) {
    state.previous = total?.total_tokens
    state.total = now
  }
  if (!values) return
  const [gross, output, read, write, tokens] = values
  const model = p.model ?? state.model
  return usage(
    model === 'codex-auto-review' ? 'gpt-5.6-luna' : (model ?? 'unknown'),
    row.timestamp,
    { input: Math.max(0, gross - read - write), output, read, write, fast: state.fast },
    undefined,
    record ? p.response_id : undefined,
    tokens,
  )
}
type TokenUsage = {
  input_tokens?: number
  output_tokens?: number
  cached_input_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_write_input_tokens?: number
  total_tokens?: number
  cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number }
}
