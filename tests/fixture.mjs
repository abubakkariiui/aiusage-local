import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import path from 'node:path'
export function isolated(root) {
  return {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    APPDATA: root,
    LOCALAPPDATA: root,
    XDG_CONFIG_HOME: root,
    XDG_DATA_HOME: root,
    CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
    CODEX_HOME: path.join(root, '.codex'),
    CLINE_DATA_DIR: '',
    AIUSAGE_HOME: path.join(root, 'db'),
    CCUSAGE_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    CCUSAGE_TELEMETRY: '0',
  }
}
export function fixture(root, date = '2026-10-21') {
  const env = isolated(root)
  const c = path.join(env.CLAUDE_CONFIG_DIR, 'projects', '-Users-secret-atlas')
  const x = path.join(env.CODEX_HOME, 'sessions', ...date.split('-'))
  for (const dir of [c, x]) mkdirSync(dir, { recursive: true })
  const session = '0199abcf-1234-7000-8000-123456789abc'
  const timestamp = date + 'T09:00:00Z'
  const claude = path.join(c, 'test.jsonl')
  const codex = path.join(x, 'rollout-' + date + 'T09-00-00-' + session + '.jsonl')
  const usage = {
    input_tokens: 1000,
    cached_input_tokens: 200,
    output_tokens: 100,
    reasoning_output_tokens: 50,
    total_tokens: 1100,
  }
  writeFileSync(
    codex,
    [
      { type: 'session_meta', payload: { id: session, cwd: '/Users/secret/atlas', timestamp } },
      { type: 'turn_context', payload: { model: 'gpt-5' } },
      {
        type: 'event_msg',
        payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } },
      },
    ]
      .map((r) => JSON.stringify({ ...r, timestamp }))
      .join('\n') + '\n',
  )
  writeFileSync(claude, '')
  // Separate single-model sessions share a day. The second reports more total
  // tokens than appear in its categories, which ccusage omits from model detail.
  function addCodexGap() {
    const id = '0199abcf-1234-7000-8000-123456789abd'
    const extra = { ...usage, total_tokens: 1150 }
    const rows = [
      { type: 'session_meta', payload: { id, cwd: '/Users/secret/atlas', timestamp } },
      { type: 'turn_context', payload: { model: 'gpt-5.1' } },
      {
        type: 'event_msg',
        payload: { type: 'token_count', info: { total_token_usage: extra, last_token_usage: extra } },
      },
    ]
    writeFileSync(
      codex.replace(session, id),
      rows.map((r) => JSON.stringify({ ...r, timestamp })).join('\n') + '\n',
    )
  }
  function add(id = '1', day = date, model = 'claude-sonnet-4-20250514') {
    appendFileSync(
      claude,
      JSON.stringify({
        type: 'assistant',
        sessionId: 'session-a',
        timestamp: day + 'T10:00:00Z',
        cwd: '/Users/secret/atlas',
        requestId: 'req' + id,
        costUSD: 0.025,
        message: {
          id: 'msg' + id,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'text', text: 'secret message' }],
          model,
          usage: {
            input_tokens: 1000,
            output_tokens: 200,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 300,
          },
        },
      }) + '\n',
    )
  }
  add()
  return { add, addCodexGap, claude, codex, env }
}
