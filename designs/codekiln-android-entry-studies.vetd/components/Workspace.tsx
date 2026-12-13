import { createContext, useContext, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { blank, models, projectOf, projects, sample, sessions, type Draft, type Session } from './data'

function useWorkspaceState() {
  const navigate = useNavigate()
  const [items, setItems] = useState(sessions)
  const [current, setCurrent] = useState(sessions[0].id)
  const [target, setTarget] = useState(projects[0].id)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({ [projects[0].id]: sample })
  const [model, setModel] = useState(models[0])
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [folded, setFolded] = useState<string[]>([])
  const active = items.find(item => item.id === current) || items[0]
  const project = projectOf(target)
  const draft = (key: string) => drafts[key] || blank
  const edit = (key: string, patch: Partial<Draft>) => setDrafts(old => ({ ...old, [key]: { ...(old[key] || blank), ...patch } }))
  const change = (patch: Partial<Session>) => setItems(rows => rows.map(row => row.id === current ? { ...row, ...patch } : row))
  const open = (id: string) => {
    setCurrent(id)
    navigate('/')
  }
  const compose = (id?: string) => {
    if (id) setTarget(id)
    navigate('/task')
  }
  const create = () => {
    const { text, files } = draft(target)
    if (!text.trim()) return
    const id = `local-${items.length}`
    const row: Session = {
      id, project: target, title: text.trim().split(/[，。？\n]/)[0].slice(0, 18) || '新会话',
      goal: text.trim(), time: '刚刚', status: 'running', model, prompt: text.trim(), files, reply: '',
    }
    setItems(old => [row, ...old])
    edit(target, blank)
    setFilter('all')
    setQuery('')
    setFolded(old => old.filter(key => key !== target))
    open(id)
  }
  return { items, active, project, model, setModel, filter, setFilter, query, setQuery, folded, setFolded,
    draft, edit, change, open, compose, create, setTarget }
}

const Context = createContext<ReturnType<typeof useWorkspaceState> | null>(null)
export const useWorkspace = () => useContext(Context)!

export function Workspace({ children }: { children: ReactNode }) {
  const state = useWorkspaceState()
  return (
    <Context.Provider value={state}>
      <div className="kiln relative flex h-full flex-col overflow-hidden bg-surface font-sans text-[16px] leading-6 text-surface-foreground">
        {children}
      </div>
    </Context.Provider>
  )
}
