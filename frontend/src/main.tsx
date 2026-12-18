import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight, Check, CircleAlert, Columns3, History, Monitor, PanelLeft, RotateCcw, X,
} from 'lucide-react'
import { act, RoomError, whoFromUrl, type Action, type Comment, type Room } from './api'
import { useRoom } from './useRoom'
import { Activity, Agents, Board } from './Board'
import { Preview } from './Preview'
import { ReviewPanel } from './ReviewPanel'
import { Modal } from './ui'
import './styles.css'

const who = whoFromUrl()
const other = who === 'client' ? 'lead' : 'client'
const tabs = { Preview: Monitor, 'Project board': Columns3, Activity: History }
type Tab = keyof typeof tabs
const waiting = {
  lead: 'Waiting on: Lead', client: 'Waiting on: Client', agents: 'Waiting on: Agents', nobody: 'Signed off',
}

function App() {
  const { room, setRoom, online } = useRoom()
  if (!room) return (
    <main className="connecting" role="status">
      <img src="/favicon.svg" width="38" alt="Dispatch" />
      <h1>Connecting to the room…</h1>
      <p>Check that the room server is running. We’ll reconnect automatically.</p>
    </main>
  )
  // Reset also replaces the seed. Clear local drafts and selections in every tab.
  return <Workspace key={room.versions[0].at} room={room} online={online} setRoom={setRoom} />
}

function Workspace({ room, online, setRoom }: {
  room: Room
  online: boolean
  setRoom: ReturnType<typeof useRoom>['setRoom']
}) {
  const [tab, setTab] = useState<Tab>('Preview')
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [reset, setReset] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [selection, setSelection] = useState<{ current: number; n: number; pin?: Comment }>()
  const content = useRef<HTMLDivElement>(null)
  const selected = selection?.current === room.current ? selection : undefined
  const version = room.versions.find((v) => v.n === (selected?.n ?? room.current))!
  const approval = room.approvals.find((a) => a.version === version.n)
  const results = Object.values(version.checks)
  const passed = results.length > 0 && results.every((value) => value === 'pass')
  const busy = pending || !online
  const name = who === 'client' ? room.clientName : room.leadName

  useEffect(() => {
    document.title = `${room.venue} · ${who === 'client' ? 'Client' : 'Lead'} · Dispatch`
    function close(e: KeyboardEvent) {
      if (e.key === 'Escape') setDrawer(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [room.venue])

  function navigate(next: Tab) {
    setDrawer(false)
    setTab(next)
  }

  function select(n: number, pin?: Comment) {
    setSelection({ current: room.current, n, pin })
    navigate('Preview')
    content.current?.scrollTo(0, 0)
  }

  async function send(action: Action) {
    if (busy) return false
    setError('')
    setPending(true)
    try {
      const result = await act(room, who, action)
      // A fast build can finish over SSE before the earlier POST response arrives.
      setRoom((latest) => latest && latest !== room && (
        latest.versions[0].at !== room.versions[0].at ||
        latest.current > result.current ||
        (latest.current === result.current && latest.activity.length > result.activity.length)
      ) ? latest : result)
      return true
    } catch (e) {
      if (e instanceof RoomError) {
        if (e.room) setRoom(e.room)
        if (e.status === 409) {
          setSelection(undefined)
          navigate('Preview')
          content.current?.scrollTo(0, 0)
        }
      }
      setError(e instanceof Error ? e.message : 'Could not reach the room. Try again.')
      return false
    } finally {
      setPending(false)
    }
  }

  const nav = (
    <aside className="rail" aria-label="Workspace">
      <div className="brand"><img width="33" src="/favicon.svg" alt="" /> Dispatch
        <button className="icon-button" aria-label="Close sidebar" onClick={() => setDrawer(false)}><X /></button>
      </div>
      <div className="rail-scroll">
        <h2>Workspace</h2>
        <nav>
          {(Object.keys(tabs) as Tab[]).map((page) => {
            const Icon = tabs[page]
            return <button key={page} aria-current={tab === page ? 'page' : undefined} onClick={() => navigate(page)}>
              <Icon size={17} />{page}
            </button>
          })}
        </nav>
        <Agents room={room} />
      </div>
      <div className="rail-foot">
        {who === 'lead' && <button disabled={busy || room.building} onClick={() => setReset(true)}>
          <RotateCcw size={15} /> Reset demo
        </button>}
        <a href={`?as=${other}`} target="_blank" rel="noopener noreferrer">Open {other} view <ArrowUpRight size={15} /></a>
      </div>
    </aside>
  )

  return (
    <div className={`shell ${collapsed ? 'collapsed' : ''} ${drawer ? 'drawer-open' : ''}`}>
      {drawer && <button className="scrim" aria-label="Dismiss navigation" onClick={() => setDrawer(false)} />}
      {nav}
      <div className="app">
        <header className="topline">
          <div className="project">
            <button className="icon-button" aria-label="Toggle sidebar" onClick={() => {
              if (matchMedia('(max-width: 1150px)').matches) setDrawer(!drawer)
              else setCollapsed(!collapsed)
            }}><PanelLeft /></button>
            <strong title={room.venue}>{room.venue}</strong>
            <span className="role" title={name}>{who === 'client' ? 'Client' : 'Lead'} · {name}</span>
          </div>
          <div className="status-group">
            <span className="model">{room.model === 'offline template' ? room.model : `Grok · ${room.model}`}</span>
            <span role="status" className={'waiting ' + (online ? room.waitingOn : 'offline')}>
              {online ? waiting[room.waitingOn] : 'Reconnecting…'}
            </span>
          </div>
          {who === 'client' && tab === 'Preview' && version.parent !== null && (
            <button className={`btn approve ${approval ? 'success' : 'primary'}`}
              disabled={busy || room.building || !passed || !!approval || version.n !== room.current}
              onClick={() => send({ type: 'approve_version', version: version.n })}
              title={version.n === room.current ? 'Approval records your decision without publishing.' : 'Review the latest version to approve.'}>
              <Check size={16} />{approval ? 'Approved' : 'Approve'} v{version.n}
            </button>
          )}
        </header>
        {error && <div className="room-error" role="alert">
          <CircleAlert size={18} />{error}
          <button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X /></button>
        </div>}
        {tab === 'Project board' && <Board room={room} onSelect={select} />}
        {tab === 'Activity' && <Activity room={room} />}
        {tab === 'Preview' && (
          <div className="review" ref={content}>
            <main className="canvas">
              <Preview room={room} version={version} onSelect={select} focusPin={selected?.pin}
                onAction={send} busy={busy} />
            </main>
            <ReviewPanel room={room} who={who} version={version} busy={busy}
              onAction={send} onSelect={select} />
          </div>
        )}
      </div>
      {reset && <Modal title="Reset demo?" close={() => setReset(false)}>
        <p>This clears the request, versions, pins and approvals for everyone in this room.</p>
        <div className="modal-actions">
          <button className="btn" onClick={() => setReset(false)}>Cancel</button>
          <button className="btn primary" disabled={busy || room.building} onClick={() => {
            setReset(false)
            setDrawer(false)
            send({ type: 'reset' })
          }}>Reset demo</button>
        </div>
      </Modal>}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
