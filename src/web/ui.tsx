import { Dialog as Primitive, Slot } from 'radix-ui'
import { type ComponentProps, type ReactNode } from 'react'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { X, Terminal, ChevronDown } from 'lucide-react'
import { agentName, money, type Summary } from '../shared'

export function Button({
  className,
  asChild = false,
  ...props
}: ComponentProps<'button'> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button'
  return (
    <Comp
      className={twMerge(
        clsx(
          'btn inline-flex items-center justify-center gap-2 disabled:pointer-events-none disabled:opacity-50',
          className,
        ),
      )}
      {...props}
    />
  )
}
export function Dialog({
  title,
  children,
  close,
  kind = '',
}: {
  title: string
  children: ReactNode
  close: () => void
  kind?: string
}) {
  return (
    <Primitive.Root
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Primitive.Portal>
        <Primitive.Overlay className="veil" />
        <Primitive.Content className={'modal ' + kind} aria-describedby={undefined}>
          <div className="flex items-center justify-between mb-5">
            <Primitive.Title>{title}</Primitive.Title>
            <Primitive.Close asChild>
              <Button className="icon" aria-label="Close">
                <X />
              </Button>
            </Primitive.Close>
          </div>
          {children}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  )
}
export function Select({ children, label, ...props }: ComponentProps<'select'> & { label: string }) {
  return (
    <label className="select">
      <select aria-label={label} {...props}>
        {children}
      </select>
      <ChevronDown size={14} />
    </label>
  )
}
export const colors = ['#9674fa', '#50cabb', '#7198fc', '#e4b469', '#d697cc', '#88b269', '#c9adff']
export const color = (s: string, i = 0) =>
  ({ claude: colors[0], codex: colors[1], gemini: colors[2] })[s] ?? colors[3 + (i % 4)]
const images = import.meta.glob<string>('./assets/*.png', { eager: true, import: 'default' })
const logos = new Map(
  Object.entries(images).map(([file, src]) => [file.slice('./assets/'.length).replace(/(-color)?\.png$/, ''), src]),
)

const modelLogos: [RegExp, string, string][] = [
  [/^(claude|sonnet|opus|haiku)\b/i, 'anthropic', 'Anthropic'],
  [/^(gpt|o[134]|codex)\b/i, 'openai', 'OpenAI'],
  [/^gemini\b/i, 'gemini', 'Gemini'],
  [/^grok/i, 'grok', 'Grok'],
  [/^gemma/i, 'gemma', 'Gemma'],
  [/^deepseek/i, 'deepseek', 'DeepSeek'],
  [/^qwen/i, 'qwen', 'Qwen'],
  [/^lfm\d/i, 'liquid', 'Liquid AI'],
  [/^mai-code\b/i, 'microsoft', 'Microsoft AI'],
  [/^mimo\b/i, 'xiaomimimo', 'Xiaomi MiMo'],
  [/^minimax\b/i, 'minimax', 'MiniMax'],
  [/^nemotron\b/i, 'nvidia', 'NVIDIA'],
  [/^ring-\d/i, 'antgroup', 'Ant Group'],
  [/^big-pickle$/i, 'opencode', 'OpenCode Zen'],
]

export function ModelMark({ name }: { name: string }) {
  const model = name.replace(/^.*\//, '').replace(/^(anthropic|openai):/i, '')
  const match = modelLogos.find(([pattern]) => pattern.test(model))
  return match ? <Mark name={match[1]} title={match[2]} /> : null
}

export function Mark({ name, title = agentName(name) }: { name: string; title?: string }) {
  const logo = logos.get(name)
  return (
    <span title={title} className={'mark ' + name}>
      {logo ? <img src={logo} alt="" width={20} height={20} /> : <Terminal />}
    </span>
  )
}
export const costLabel = (x: Pick<Summary, 'cost' | 'partial'>) =>
  money(x.cost) + (x.partial ? ' (partial)' : '')
export const when = (value: string) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'Never'
export const cache = (s: Summary) =>
  s.input + s.write + s.read ? ((s.read * 100) / (s.input + s.read + s.write)).toFixed(1) + '%' : '—'
export const exact = (n: number) => n.toLocaleString('en-US')
export const encode = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => [k, String(v)]),
  ).toString()
export async function get<T>(route: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/' + route, { signal })
  if (!res.ok) throw Error('Request failed')
  return res.json()
}
