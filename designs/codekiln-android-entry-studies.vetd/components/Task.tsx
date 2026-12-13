import { useState } from 'react'
import { blank, models, projects } from './data'
import { Attach, Files, Recent, Send, Sheet, TopBar } from './Shared'
import { useWorkspace } from './Workspace'

export function Task() {
  const { project, draft, edit, model, setModel, setTarget, create } = useWorkspace()
  const [sheet, setSheet] = useState('')
  const [carry, setCarry] = useState(false)
  const { text, files } = draft(project.id)
  const hasDraft = Boolean(text || files.length)
  const close = () => setSheet('')
  function choose(id: string) {
    if (carry && id !== project.id) {
      edit(id, { text, files })
      edit(project.id, blank)
    }
    setTarget(id)
    close()
  }
  return (
    <>
      <TopBar />
      <main className="foot flex-1 overflow-y-auto">
        <section className="bg-nav px-5 pb-7">
          <div className="flex h-[56px] items-center justify-between">
            <h1 className="text-[28px] font-semibold leading-9">新会话</h1>
            {hasDraft && (
              <button className="flex h-12 items-center gap-1.5 text-[14px] text-muted" onClick={() => setSheet('clear')}>
                <span className="icon-[lucide--eraser] size-4" />
                清空草稿
              </button>
            )}
          </div>
          <button onClick={() => { setCarry(false); setSheet('project') }} className="mb-3 flex h-12 w-full items-center gap-2.5 text-left">
            <span className="icon-[lucide--folder-open] size-5" />
            <strong className="font-semibold">{project.name}</strong>
            <span className="text-[14px] text-muted">{project.host}</span>
            <span className="icon-[lucide--chevron-down] size-4 text-muted" />
          </button>
          <div className="rounded-2xl border border-border-strong bg-surface p-4 pb-3 shadow-composer focus-within:border-brand/60 focus-within:shadow-focus">
            <textarea aria-label="任务内容" placeholder="想让 CodeKiln 做什么？" className="mb-3 block h-[108px] w-full resize-none text-[17px] leading-7" value={text} onChange={event => edit(project.id, { text: event.target.value })} />
            <Files files={files} remove={index => edit(project.id, { files: files.filter((_, i) => i !== index) })} />
            <div className="mt-4 flex items-center justify-between gap-1 border-t border-border pt-3">
              <Attach onAdd={more => edit(project.id, { files: [...files, ...more] })} />
              <button className="flex h-11 min-w-0 items-center gap-1 text-[13px] font-medium text-muted" onClick={() => setSheet('model')}>
                <span className="truncate">{model}</span>
                <span className="icon-[lucide--chevron-down] size-4 shrink-0" />
              </button>
              <Send disabled={!text.trim()} label="创建会话并发送" onClick={create} />
            </div>
          </div>
        </section>
        <div className="px-5 pt-4">
          <Recent />
        </div>
      </main>
      {sheet === 'project' && (
        <Sheet title="选择项目和电脑" close={close}>
          {projects.map(p => {
            const saved = Boolean(draft(p.id).text || draft(p.id).files.length)
            return (
              <button key={p.id} className="flex min-h-[72px] w-full items-center gap-3 text-left disabled:opacity-50" disabled={p.id !== project.id && carry && saved} onClick={() => choose(p.id)}>
                <span className="icon-[lucide--folder] size-5 text-muted" />
                <span className="flex-1">
                  <strong className="block font-medium">{p.name}</strong>
                  <span className="block text-[13px] text-muted">{p.host}{saved ? ' · 有草稿' : ''}</span>
                </span>
                {p.id === project.id && <span className="icon-[lucide--check] size-5" />}
              </button>
            )
          })}
          {hasDraft && (
            <label className="mt-3 flex min-h-[60px] items-center gap-3 border-t border-border text-[15px]">
              <input className="size-[18px] accent-brand" type="checkbox" checked={carry} onChange={event => setCarry(event.target.checked)} />
              移动当前草稿和附件到新项目
            </label>
          )}
          <p className="text-[13px] text-muted">{carry ? '已有草稿的项目不会被覆盖。' : '切换项目不会发送消息，草稿保留在原项目。'}</p>
        </Sheet>
      )}
      {sheet === 'model' && (
        <Sheet title="选择模型" close={close}>
          {models.map(name => (
            <button key={name} className="flex h-14 w-full items-center justify-between" onClick={() => { setModel(name); close() }}>
              {name}
              {model === name && <span className="icon-[lucide--check] size-5" />}
            </button>
          ))}
        </Sheet>
      )}
      {sheet === 'clear' && (
        <Sheet title="清空这份草稿？" close={close}>
          <p className="text-[15px] text-muted">将移除 {project.name} 的草稿和附件，不会删除手机上的文件。</p>
          <div className="mt-6 grid grid-cols-2 gap-3">
            <button className="h-12 rounded-lg bg-panel" onClick={close}>取消</button>
            <button className="h-12 rounded-lg bg-danger text-danger-foreground" onClick={() => { edit(project.id, blank); close() }}>清空草稿</button>
          </div>
        </Sheet>
      )}
    </>
  )
}
