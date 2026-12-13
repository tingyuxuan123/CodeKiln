import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import mark from '../assets/codekiln.svg'
import { hosts, projectOf, projects, type Attachment, type Session } from './data'
import { useWorkspace } from './Workspace'

export function Brand() {
  return (
    <div className="flex items-center gap-2">
      <img className="size-[22px]" src={mark} alt="" />
      <strong className="text-[18px] font-semibold tracking-[-0.5px]">CodeKiln</strong>
    </div>
  )
}

export function Sheet({ title, close, children }: { title: string, close: () => void, children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement
    panel.current?.focus({ preventScroll: true })
    return () => previous?.focus({ preventScroll: true })
  }, [])
  return (
    <div className="absolute inset-0 z-40 flex items-end bg-primary/25" onClick={close}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onKeyDown={event => { if (event.key === 'Escape') close() }} onClick={event => event.stopPropagation()}
        className="scroll foot max-h-[87%] w-full overflow-y-auto rounded-t-[20px] bg-surface px-5 shadow-dialog outline-none">
        <header className="sticky top-0 z-10 flex h-[72px] items-center justify-between bg-surface">
          <h2 className="text-[20px] font-semibold">{title}</h2>
          <button className="-mr-2 grid size-12 place-items-center" onClick={close} aria-label="关闭">
            <span className="icon-[lucide--x] size-5" />
          </button>
        </header>
        {children}
      </div>
    </div>
  )
}

export function TopBar() {
  const [visible, show] = useState(false)
  const { setFilter, setQuery, setFolded } = useWorkspace()
  const navigate = useNavigate()
  return (
    <>
      <header className="flex h-[64px] shrink-0 items-center justify-between bg-nav px-5">
        <Brand />
        <button onClick={() => show(true)} className="-mr-1 flex h-12 items-center gap-2 px-1 text-[13px] text-muted">
          <span className="size-2 rounded-full bg-success" />
          {hosts.length} 台电脑在线
          <span className="icon-[lucide--chevron-down] size-4" />
        </button>
      </header>
      {visible && (
        <Sheet title="我的电脑" close={() => show(false)}>
          {hosts.map(host => (
            <button key={host} className="flex min-h-[76px] w-full items-center gap-4 text-left" onClick={() => {
              setQuery(host)
              setFilter('all')
              setFolded([])
              show(false)
              navigate('/projects')
            }}>
              <span className="icon-[lucide--monitor] size-6 text-muted" />
              <span className="flex-1">
                <strong className="block font-semibold">{host}</strong>
                <span className="text-[13px] text-muted">
                  <span className="text-success">在线</span> · {projects.filter(p => p.host === host).length} 个项目
                </span>
              </span>
              <span className="text-[13px] text-subtle">查看会话</span>
              <span className="icon-[lucide--chevron-right] size-4 text-muted" />
            </button>
          ))}
        </Sheet>
      )}
    </>
  )
}

const states = {
  ask: { icon: 'icon-[lucide--message-circle-question-mark] text-warning', label: '待回答' },
  running: { icon: 'icon-[lucide--loader-circle] text-brand', label: '运行中' },
  idle: { icon: 'icon-[lucide--message-square] text-subtle', label: '' },
}

export function SessionRow({ item, recent = false }: { item: Session, recent?: boolean }) {
  const { open } = useWorkspace()
  const info = states[item.status]
  const project = projectOf(item.project)
  return (
    <button onClick={() => open(item.id)} className={`flex w-full items-center gap-3 rounded-lg text-left hover:bg-hover ${recent ? 'h-[80px]' : 'h-[62px] pl-3'}`}>
      <span className={`${info.icon} size-[18px] shrink-0 self-start ${recent ? 'mt-[19px]' : 'mt-2.5'}`} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-3">
          <span className="truncate font-medium">{item.title}</span>
          <time className="shrink-0 text-[13px] text-subtle">{item.time}</time>
        </span>
        <span className="mt-0.5 block truncate text-[13px] leading-5 text-muted">
          {info.label && <span className={item.status === 'ask' ? 'font-medium text-warning' : 'font-medium'}>{info.label} · </span>}
          {recent ? `${project.name} · ${project.host}` : item.goal}
        </span>
      </span>
    </button>
  )
}

export function Recent({ limit = 4 }: { limit?: number }) {
  const { items, setQuery, setFilter } = useWorkspace()
  return (
    <section>
      <div className="flex items-center justify-between">
        <h2 className="text-[18px] font-semibold">最近会话</h2>
        <Link to="/projects" onClick={() => { setQuery(''); setFilter('all') }} className="flex h-12 items-center gap-1 text-[14px] text-muted">
          全部项目
          <span className="icon-[lucide--chevron-right] size-4" />
        </Link>
      </div>
      {items.slice(0, limit).map(item => <SessionRow key={item.id} item={item} recent />)}
    </section>
  )
}

const fileSize = (size: number) => size < 1024 ? `${size} B` : size < 1048576 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`

export function Files({ files, remove }: { files: Attachment[], remove?: (i: number) => void }) {
  const [preview, view] = useState<Attachment>()
  if (!files.length) return null
  return (
    <>
      <div className="scroll flex max-h-[116px] flex-col gap-1 overflow-y-auto">
        {files.map((file, index) => (
          <div key={index} className="flex min-h-[56px] max-w-full items-center self-start rounded-lg bg-panel pl-3">
            <button className="flex min-w-0 items-center gap-2.5 py-2 pr-3 text-left" onClick={() => view(file)}>
              {file.image ? (
                <img src={file.image} className="size-9 rounded-sm object-cover" alt="" />
              ) : (
                <span className="icon-[lucide--file-text] size-6 shrink-0 text-muted" />
              )}
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-medium leading-5">{file.name}</span>
                <span className="block text-[12px] leading-[18px] text-muted">{fileSize(file.bytes)}</span>
              </span>
            </button>
            {remove && (
              <button aria-label={`移除 ${file.name}`} onClick={() => remove(index)} className="grid size-11 shrink-0 place-items-center text-muted">
                <span className="icon-[lucide--x] size-4" />
              </button>
            )}
          </div>
        ))}
      </div>
      {preview && (
        <Sheet title="附件预览" close={() => view(undefined)}>
          <p className="mb-4 break-all text-[14px] text-muted">{preview.name} · {fileSize(preview.bytes)}</p>
          {preview.image ? (
            <img src={preview.image} className="max-h-[520px] w-full object-contain" alt={preview.name} />
          ) : preview.content ? (
            <pre className="overflow-x-auto rounded-lg bg-shell p-3 font-mono text-[13px]">{preview.content}</pre>
          ) : <p>此文件仅显示名称和大小。</p>}
        </Sheet>
      )}
    </>
  )
}

export function Attach({ onAdd }: { onAdd: (additions: Attachment[]) => void }) {
  async function add(input: HTMLInputElement) {
    const selected = Array.from(input.files || [])
    input.value = ''
    const files = await Promise.all(selected.map(async file => ({
      name: file.name, bytes: file.size,
      image: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      content: /\.(log|txt|md|json|csv)$/i.test(file.name) ? await file.slice(0, 16384).text() : undefined,
    })))
    if (files.length) onAdd(files)
  }
  return (
    <div className="-ml-2 flex items-center text-muted">
      {['图片', '文件'].map((label, index) => (
        <label key={label} className="grid size-11 cursor-pointer place-items-center rounded-lg hover:bg-hover focus-within:ring-1 focus-within:ring-brand">
          <span className={index ? 'icon-[lucide--paperclip] size-5' : 'icon-[lucide--image] size-[21px]'} />
          <input className="sr-only" type="file" multiple accept={index ? undefined : 'image/*'} aria-label={`添加${label}`} onChange={event => add(event.currentTarget)} />
        </label>
      ))}
    </div>
  )
}

export function Send({ disabled, onClick, label = '发送' }: { disabled: boolean, onClick: () => void, label?: string }) {
  return (
    <button disabled={disabled} aria-label={label} onClick={onClick} className="grid size-11 shrink-0 place-items-center rounded-full bg-brand text-brand-foreground disabled:bg-selection disabled:text-faint">
      <span className="icon-[lucide--arrow-up] size-6" />
    </button>
  )
}
