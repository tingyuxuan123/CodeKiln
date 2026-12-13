import { useRef, useState } from 'react'
import { projects } from './data'
import { SessionRow, TopBar } from './Shared'
import { useWorkspace } from './Workspace'

export function Projects() {
  const { items, filter, setFilter, query, setQuery, folded, setFolded, compose } = useWorkspace()
  const [searching, search] = useState(false)
  const scroll = useRef<HTMLElement>(null)
  const key = query.trim().toLowerCase()
  const groups = projects.map(project => ({
    ...project,
    rows: items.filter(row => row.project === project.id && [row.title, project.name, project.host].some(str => str.toLowerCase().includes(key))),
  }))
  const matches = groups.flatMap(group => group.rows)
  const tabs = [
    { id: 'all', label: '全部', count: matches.length },
    { id: 'ask', label: '待处理', count: matches.filter(row => row.status === 'ask').length },
    { id: 'running', label: '运行中', count: matches.filter(row => row.status === 'running').length },
  ]
  const visible = groups.map(group => ({ ...group, rows: group.rows.filter(row => filter === 'all' || row.status === filter) })).filter(group => group.rows.length)
  function reset() {
    setFilter('all')
    setQuery('')
    search(false)
  }
  return (
    <>
      <TopBar />
      <div className="shrink-0 bg-nav px-5 pb-3">
        <div className="mb-3 flex h-[56px] items-center justify-between gap-2">
          {searching || query ? (
            <>
              <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg bg-panel pl-3 focus-within:ring-1 focus-within:ring-brand">
                <span className="icon-[lucide--search] size-5 shrink-0 text-muted" />
                <input aria-label="搜索会话" className="min-w-0 flex-1" autoFocus={searching} placeholder="搜索会话、项目或电脑" value={query} onChange={event => {
                  search(true)
                  setFolded([])
                  setQuery(event.target.value)
                  scroll.current?.scrollTo(0, 0)
                }} />
                {query && (
                  <button aria-label="清除搜索" className="grid size-11 place-items-center" onClick={() => { setQuery(''); search(true) }}>
                    <span className="icon-[lucide--circle-x] size-4 text-muted" />
                  </button>
                )}
              </div>
              <button onClick={reset} className="h-12 min-w-11 text-[15px]">取消</button>
            </>
          ) : (
            <>
              <h1 className="text-[28px] font-semibold leading-9">项目会话</h1>
              <button className="-mr-3 grid size-12 place-items-center" aria-label="搜索会话、项目或电脑" onClick={() => search(true)}>
                <span className="icon-[lucide--search] size-[22px]" />
              </button>
            </>
          )}
        </div>
        <div className="grid grid-cols-3 rounded-xl bg-panel p-1" role="group" aria-label="筛选会话">
          {tabs.map(tab => (
            <button key={tab.id} aria-pressed={filter === tab.id} onClick={() => {
              setFilter(tab.id)
              setFolded([])
              scroll.current?.scrollTo(0, 0)
            }} className={`flex h-11 items-center justify-center gap-2 rounded-lg text-[15px] ${filter === tab.id ? 'bg-surface font-semibold shadow-card' : 'text-muted'}`}>
              {tab.label}
              <span className={`text-[13px] tabular-nums ${tab.id === 'ask' && tab.count ? 'text-warning' : 'text-subtle'}`}>{tab.count}</span>
            </button>
          ))}
        </div>
      </div>
      <main ref={scroll} className="min-h-0 flex-1 overflow-y-auto px-5">
        {visible.map(group => {
          const closed = folded.includes(group.id)
          return (
            <section key={group.id} className="border-b border-border pb-2 last:border-none">
              <div className="flex h-[56px] items-center justify-between gap-1">
                <button className="flex h-12 flex-1 items-center gap-2 text-left" aria-expanded={!closed} onClick={() => {
                  setFolded(closed ? folded.filter(id => id !== group.id) : [...folded, group.id])
                }}>
                  <span className={`${closed ? 'icon-[lucide--chevron-right]' : 'icon-[lucide--chevron-down]'} size-4 text-muted`} />
                  <span className={`${closed ? 'icon-[lucide--folder]' : 'icon-[lucide--folder-open]'} size-[19px]`} />
                  <strong className="text-[17px] font-semibold">{group.name}</strong>
                  <span className="text-[13px] text-subtle">{group.host}</span>
                </button>
                <button className="-mr-3 grid size-12 place-items-center" aria-label={`在 ${group.name} 新建会话`} onClick={() => compose(group.id)}>
                  <span className="icon-[lucide--plus] size-5 text-muted" />
                </button>
              </div>
              {!closed && (
                <div className="ml-2 border-l border-border pl-2">
                  {group.rows.map(row => <SessionRow item={row} key={row.id} />)}
                </div>
              )}
            </section>
          )
        })}
        {!visible.length && (
          <div className="py-16 text-center">
            <p>{key ? '没有匹配的会话' : filter === 'ask' ? '没有待处理的会话' : '没有运行中的会话'}</p>
            <button className="mt-3 h-12 px-4 text-[15px] underline underline-offset-4" onClick={reset}>显示全部会话</button>
          </div>
        )}
      </main>
      <footer className="foot shrink-0 bg-nav px-5 pt-3">
        <button onClick={() => compose(visible.length === 1 ? visible[0].id : undefined)} className="flex h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-primary font-medium text-primary-foreground">
          <span className="icon-[lucide--plus] size-5" />
          新会话
        </button>
      </footer>
    </>
  )
}
