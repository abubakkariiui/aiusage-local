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
export function Mark({ name }: { name: string }) {
  return (
    <span title={agentName(name)} className={'mark ' + name}>
      {name === 'claude' ? (
        <svg viewBox="0 0 24 24">
          {Array.from({ length: 13 }, (_, i) => (
            <path
              key={i}
              d="M12 12L12 2.5"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              transform={'rotate(' + (i * 360) / 13 + ' 12 12)'}
            />
          ))}
        </svg>
      ) : name === 'gemini' ? (
        <svg viewBox="0 0 24 24">
          <path d="M12 0Q13 11 24 12Q13 13 12 24Q11 13 0 12Q11 11 12 0" fill="currentColor" />
        </svg>
      ) : (
        <Terminal />
      )}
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
