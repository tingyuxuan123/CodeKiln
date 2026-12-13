import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ask, blank, models, projectOf, steps, type Draft } from './data'
import { Attach, Brand, Files, Recent, Send, Sheet } from './Shared'
import { useWorkspace } from './Workspace'

function Process() {
  const [expanded, expand] = useState([1])
  const icons = ['icon-[lucide--file-search]', 'icon-[lucide--file-pen-line]', 'icon-[lucide--terminal]']
  return (
    <div className="my-3">
      {steps.map((step, i) => {
        const active = expanded.includes(i)
        return (
          <div key={step.name} className="relative">
            {i < steps.length - 1 && <div className="absolute top-[35px] bottom-[-9px] left-[10px] w-px bg-border-strong" />}
            <button className="flex h-11 w-full items-center gap-2 text-left text-[14px]" aria-expanded={active} onClick={() => expand(active ? expanded.filter(n => n !== i) : [...expanded, i])}>
              <span className={`${icons[i]} mr-1 size-[20px] text-muted`} />
              <span className="font-medium">{step.name}</span>
              <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-muted">{step.file}</code>
              {step.changes && (
                <span className="flex gap-2 text-[13px] font-medium tabular-nums">
                  <span className="text-success">+{step.changes.filter(line => line.sign === '+').length}</span>
                  <span className="text-danger">−{step.changes.filter(line => line.sign === '−').length}</span>
                </span>
              )}
              {step.checks && (
                <span className="flex items-center gap-1 text-[13px] font-medium text-success">
                  <span className="icon-[lucide--check] size-4" />
                  {step.checks.length} 项通过
                </span>
              )}
              <span className={`${active ? 'icon-[lucide--chevron-up]' : 'icon-[lucide--chevron-down]'} size-4 text-muted`} />
            </button>
            {active && (
              <div className="ml-8 overflow-hidden rounded-lg border border-border bg-shell">
                {step.changes && (
                  <pre className="overflow-x-auto font-mono text-[13px] leading-[25px]">
                    {step.changes.map(line => (
                      <code key={line.code} className={`block min-w-max px-2 ${line.sign === '+' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'}`}>{line.sign} {line.code}</code>
                    ))}
                  </pre>
                )}
                {step.detail && <p className="p-3 text-[14px]">{step.detail}</p>}
                {step.checks?.map(test => (
                  <div key={test} className="flex items-center gap-2 px-3 py-1.5 text-[14px]">
                    <span className="icon-[lucide--check] size-4 text-success" />
                    {test}
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function Prompt({ draft }: { draft: Draft }) {
  return (
    <div className="ml-auto w-fit max-w-[86%] space-y-2 rounded-[16px] bg-panel px-4 py-3 leading-[26px]">
      <Files files={draft.files} />
      <p className="whitespace-pre-wrap break-words">{draft.text}</p>
    </div>
  )
}

function Question() {
  const { active, change, draft, edit } = useWorkspace()
  const [deferred, defer] = useState(false)
  const key = `answer-${active.id}`
  const { text } = draft(key)
  const input = useRef<HTMLTextAreaElement>(null)
  const write = (value: string) => edit(key, { text: value })
  if (deferred) return (
    <footer className="foot border-t border-border bg-nav px-5 pt-3">
      <button className="flex h-14 w-full items-center gap-2 text-left" onClick={() => defer(false)}>
        <span className="icon-[lucide--message-circle-question-mark] size-5 text-warning" />
        <span className="flex-1 text-[15px]">{ask.text}</span>
        <span className="text-[14px] font-medium">回答</span>
        <span className="icon-[lucide--chevron-up] size-4" />
      </button>
    </footer>
  )
  return (
    <footer className="foot shrink-0 border-t border-border bg-nav px-5 pt-1">
      <div className="flex h-12 items-center justify-between text-[14px]">
        <div className="flex items-center gap-2 font-medium text-warning">
          <span className="icon-[lucide--message-circle-question-mark] size-[18px]" />
          等你回答
        </div>
        <button className="flex h-11 items-center gap-1 text-muted" onClick={() => defer(true)}>
          稍后处理
          <span className="icon-[lucide--chevron-down] size-4" />
        </button>
      </div>
      <h2 className="text-[19px] font-semibold leading-7">{ask.text}</h2>
      <div className="mt-4 grid grid-cols-2 gap-3">
        {ask.options.map(option => (
          <button key={option} aria-pressed={option === text} onClick={() => write(option === text ? '' : option)} className={`flex h-12 items-center justify-center gap-2 whitespace-nowrap rounded-lg border text-[15px] ${option === text ? 'border-selection-border bg-selection font-medium' : 'border-border-strong bg-surface'}`}>
            {option === text && <span className="icon-[lucide--check] size-4" />}
            {option}
          </button>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-2 rounded-2xl border border-border-strong bg-surface p-2 pl-4 shadow-composer focus-within:border-brand/60 focus-within:shadow-focus">
        <textarea className="min-w-0 flex-1 resize-none self-center py-1 leading-6" rows={text.length > 16 ? 2 : 1} ref={input} aria-label="回答问题" placeholder="选择一项，或输入回答…" value={text} onChange={event => write(event.target.value)} />
        <Send label="发送回答" disabled={!text.trim()} onClick={() => {
          if (!text.trim()) return
          change({ answer: text.trim(), status: 'running', time: '刚刚' })
          write('')
        }} />
      </div>
    </footer>
  )
}

function Composer() {
  const { active, draft, edit, change } = useWorkspace()
  const [sheet, show] = useState('')
  const { text, files } = draft(active.id)
  const running = active.status === 'running'
  const queue = active.queue || []
  const close = () => show('')
  function send(queued = false) {
    if (!text.trim()) return
    const message = { text: text.trim(), files }
    if (queued) change({ queue: [...queue, message] })
    else change({ messages: [...(active.messages || []), message], status: 'running', stopped: false, time: '刚刚' })
    edit(active.id, blank)
  }
  return (
    <footer className="foot shrink-0 bg-surface px-4 pt-2">
      {queue.length > 0 && (
        <button onClick={() => show('queue')} className="flex h-12 w-full items-center gap-2 text-[14px]">
          <span className="icon-[lucide--list-ordered] size-5" />
          {queue.length} 条排队消息
          <span className="ml-auto max-w-[55%] truncate text-muted">{queue[0].text}</span>
          <span className="icon-[lucide--chevron-up] size-4" />
        </button>
      )}
      <div className="rounded-2xl border border-border-strong bg-surface p-3 shadow-composer focus-within:border-brand/60 focus-within:shadow-focus">
        <Files files={files} remove={index => edit(active.id, { files: files.filter((_, i) => i !== index) })} />
        <textarea rows={2} aria-label="追问" value={text} onChange={event => edit(active.id, { text: event.target.value })} placeholder={running ? '继续追问，或补充要求…' : '发送消息…'} className="mt-1 block w-full resize-none px-1" />
        <div className="mt-2 flex items-center justify-between gap-2">
          <Attach onAdd={more => edit(active.id, { files: [...files, ...more] })} />
          {running && text.trim() ? (
            <>
              <button className="ml-auto flex h-11 items-center rounded-lg bg-panel px-3 text-[14px]" onClick={() => send(true)}>加入队列</button>
              <button className="flex h-11 items-center gap-1 rounded-lg bg-primary px-3 text-[14px] text-primary-foreground" onClick={() => send()}>立即插话</button>
            </>
          ) : (
            <>
              <span className="truncate text-[13px] text-muted">{active.model || models[0]}</span>
              {running ? (
                <button className="grid size-11 place-items-center rounded-full bg-primary text-primary-foreground" aria-label="停止运行" onClick={() => show('stop')}>
                  <span className="size-3.5 rounded-xs bg-primary-foreground" />
                </button>
              ) : <Send disabled={!text.trim()} onClick={() => send()} />}
            </>
          )}
        </div>
      </div>
      {sheet === 'stop' && (
        <Sheet title="停止当前任务？" close={close}>
          <p className="mb-6 text-muted">只停止「{active.title}」，保留会话和未发送的草稿。</p>
          <div className="grid grid-cols-2 gap-3">
            <button className="h-12 rounded-lg bg-panel" onClick={close}>继续运行</button>
            <button className="h-12 rounded-lg bg-danger text-danger-foreground" onClick={() => { change({ status: 'idle', stopped: true }); close() }}>停止任务</button>
          </div>
        </Sheet>
      )}
      {sheet === 'queue' && (
        <Sheet title="排队消息" close={close}>
          {queue.map((entry, index) => (
            <div className="flex items-center gap-3 border-t border-border py-3" key={index}>
              <div className="min-w-0 flex-1">
                <p className="break-words">{entry.text}</p>
                <Files files={entry.files} />
              </div>
              <button className="h-11 px-2 text-[14px] text-danger" onClick={() => {
                change({ queue: queue.filter((_, i) => i !== index) })
                if (queue.length === 1) close()
              }}>移除</button>
            </div>
          ))}
        </Sheet>
      )}
    </footer>
  )
}

export function Conversation() {
  const { active, compose, setFilter, setQuery } = useWorkspace()
  const [visible, show] = useState(false)
  const project = projectOf(active.project)
  const body = useRef<HTMLElement>(null)
  useEffect(() => {
    if (active.answer || active.messages?.length) body.current?.scrollTo(0, body.current.scrollHeight)
    else body.current?.scrollTo(0, 0)
  }, [active.answer, active.messages, active.id])
  return (
    <>
      <header className="flex h-[76px] shrink-0 items-center gap-2 border-b border-border bg-nav px-2">
        <Link to="/projects" aria-label="项目会话" className="grid size-12 shrink-0 place-items-center" onClick={() => { setFilter('all'); setQuery('') }}>
          <span className="icon-[lucide--menu] size-[23px]" />
        </Link>
        <button aria-label="切换会话" onClick={() => show(true)} className="min-w-0 flex-1 text-left">
          <span className="flex items-center gap-1.5">
            <h1 className="truncate text-[18px] font-semibold">{active.title}</h1>
            <span className="icon-[lucide--chevron-down] size-4 shrink-0 text-muted" />
          </span>
          <span className="mt-0.5 flex items-center gap-2 text-[13px] leading-5 text-muted">
            <span className="size-[7px] rounded-full bg-success" />
            {project.name} · {project.host}
          </span>
        </button>
        <button onClick={() => compose(active.project)} className="grid size-12 shrink-0 place-items-center" aria-label="新会话">
          <span className="icon-[lucide--square-pen] size-[21px]" />
        </button>
      </header>
      <main ref={body} className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        <Prompt draft={{ text: active.prompt, files: active.files || [] }} />
        {active.reply && (
          <div className="mt-6">
            <div className="mb-3 flex items-center gap-3">
              <Brand />
              <time className="text-[13px] text-subtle">{active.id === 'search' ? '14:32' : active.time}</time>
            </div>
            <p className="leading-[27px]">{active.reply}</p>
          </div>
        )}
        {active.id === 'search' && (
          <>
            <Process />
            <p className="leading-[27px]">现在同名会话会排在最前面，按项目名和电脑名搜索的规则不变。</p>
          </>
        )}
        {active.answer && (
          <div className="mt-5 space-y-3">
            <h2 className="font-semibold">{ask.text}</h2>
            <Prompt draft={{ text: active.answer, files: [] }} />
          </div>
        )}
        {active.messages?.map((message, i) => (
          <div className="mt-4" key={i}>
            <Prompt draft={message} />
          </div>
        ))}
        {active.status === 'running' && (
          <div role="status" className="mt-6 flex items-center gap-2 text-[14px] text-muted">
            <span className="icon-[lucide--loader-circle] size-[18px] text-brand" />
            {active.reply || active.messages?.length ? '正在处理' : '电脑已接收，正在处理'}
          </div>
        )}
        {active.stopped && <p role="status" className="mt-5 text-[14px] text-muted">任务已停止</p>}
      </main>
      {active.status === 'ask' ? <Question /> : <Composer key={active.id} />}
      {visible && (
        <Sheet title="切换会话" close={() => show(false)}>
          <div onClick={() => show(false)}>
            <Recent limit={6} />
          </div>
        </Sheet>
      )}
    </>
  )
}
