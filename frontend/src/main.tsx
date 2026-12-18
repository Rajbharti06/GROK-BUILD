import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight, Check, CircleAlert, CircleCheck, Columns3, History, MapPin, Monitor, PanelLeft, RotateCcw, X,
} from 'lucide-react'
import { act, DEMO, RoomError, whoFromUrl, type Action, type Comment, type Room } from './api'
import { useRoom } from './useRoom'
import { Activity, Board } from './Board'
import { Agents, Bee, Hive, type Member } from './Hive'
import { Preview } from './Preview'
import { ReviewPanel, ReviewProgress } from './ReviewPanel'
import { Modal } from './ui'
import { DemoGuide } from './DemoGuide'
import './styles.css'

const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ?? '/favicon.svg'
const tabs = { Preview: Monitor, 'Project board': Columns3, Activity: History }
type Tab = keyof typeof tabs
const waiting = {
  lead: 'Waiting on: Lead', client: 'Waiting on: Client', agents: 'Waiting on: Agents', nobody: 'Signed off',
}

function App() {
  const { room, setRoom, online } = useRoom()
  if (!room) return (
    <main className="connecting" role="status">
      <img src={icon} width="38" alt="Beespatch" />
      <h1>{DEMO ? 'Opening your demo…' : 'Connecting to the room…'}</h1>
      {DEMO ? <button className="btn" onClick={() => location.reload()}>Reload demo</button>
        : <p>Check that the room server is running. We’ll reconnect automatically.</p>}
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
  const [who, setWho] = useState(whoFromUrl)
  const other = who === 'client' ? 'lead' : 'client'
  const [tab, setTab] = useState<Tab>(() => location.hash === '#board' ? 'Project board' : 'Preview')
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [member, meet] = useState<Member>()
  const [reset, setReset] = useState(false)
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const [error, setError] = useState('')
  const [selection, setSelection] = useState<{ current: number; n: number; pin?: Comment }>()
  const content = useRef<HTMLDivElement>(null)
  const selected = selection?.current === room.current ? selection : undefined
  const version = room.versions.find((v) => v.n === (selected?.n ?? room.current))!
  const approval = room.approvals.find((a) => a.version === version.n)
  const latest = version.n === room.current
  const pendingPins = latest ? room.comments.filter((pin) => pin.version === version.n && pin.status === 'open') : []
  const pendingPin = pendingPins[0]
  const pinIds = pendingPins.slice(0, 3).map((pin) => pin.id).join(', ') +
    (pendingPins.length > 3 ? ` and ${pendingPins.length - 3} more` : '')
  const builtPin = version.forComment
  const pendingMessage = pendingPin && `v${version.n} doesn’t include ${pinIds}. ` +
    (pendingPin.needsHuman ? `Revise or close ${pendingPin.id} in Pins.`
      : who === 'lead' ? 'Choose “Send to agents” in Pins to start a build.' : 'The lead can start a build from Pins.')
  const results = Object.values(version.checks)
  const active = room.checks.filter((c) => !c.supersededBy)
  const passed = active.length > 0 && active.every((c) =>
    c.lastRun === version.n && c.status === 'pass' && version.checks[c.id] === 'pass'
  ) && results.every((value) => value === 'pass')
  const approvalBlocked = version.n !== room.current ? 'Review the latest version to approve.'
    : room.building ? 'Wait for the agents to finish.'
    : room.lastFailure || room.plan?.status === 'failed' ? 'The latest build failed. The lead can retry or discard it.'
    : room.plan && (room.plan.status !== 'built' || room.plan.version !== version.n)
      ? 'The new plan must be built and checked first.'
    : pendingMessage || (!passed ? 'All checks must pass before sign-off.' : '')
  const pinMessage = latest && !room.building && !room.lastFailure && room.plan?.status !== 'failed' && (
    pendingMessage || (builtPin && version.parent !== null && (approval
      ? `${builtPin} is in Done with v${version.n}.`
      : !approvalBlocked && `${builtPin} is in v${version.n}. ` + (who === 'client'
        ? `Approve v${version.n} to move it to Done.` : `Waiting for ${room.clientName} to approve it.`)))
  )
  const busy = pending || !online
  const name = who === 'client' ? room.clientName : room.leadName

  useEffect(() => {
    document.title = `${room.venue} · ${who === 'client' ? 'Client' : 'Lead'} · Beespatch`
    function close(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setDrawer(false)
    }
    function openLink() {
      setDrawer(false)
      setTab(location.hash === '#board' ? 'Project board' : 'Preview')
    }
    window.addEventListener('keydown', close)
    window.addEventListener('hashchange', openLink)
    return () => {
      window.removeEventListener('keydown', close)
      window.removeEventListener('hashchange', openLink)
    }
  }, [room.venue, who])

  function navigate(next: Tab) {
    // Preserve the board on refresh and allow a direct link after sign-off.
    if (next === 'Project board' || location.hash === '#board') {
      const url = new URL(location.href)
      url.hash = next === 'Project board' ? 'board' : ''
      window.history.replaceState(null, '', url)
    }
    setDrawer(false)
    setTab(next)
  }

  function select(n: number, pin?: Comment) {
    setSelection({ current: room.current, n, pin })
    navigate('Preview')
    content.current?.scrollTo(0, 0)
  }

  function switchRole() {
    const url = new URL(location.href)
    url.searchParams.set('as', other)
    window.history.replaceState(null, '', url)
    setWho(other)
    setSelection(undefined)
    setError('')
    navigate('Preview')
    content.current?.scrollTo(0, 0)
  }

  async function send(...actions: Action[]) {
    if (inFlight.current || busy) return false
    inFlight.current = true
    setError('')
    setPending(true)
    try {
      // Keep the lock across edits and approval, using the plan we just saved for each step.
      let seen = room
      for (const action of actions) {
        const result = await act(seen, who, action)
        seen = result
        // A fast build can finish over SSE before the earlier POST response arrives.
        setRoom((latest) => latest && latest !== room && (
          latest.versions[0].at !== room.versions[0].at ||
          latest.current > result.current ||
          (latest.current === result.current && latest.activity.length > result.activity.length)
        ) ? latest : result)
      }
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
      inFlight.current = false
      setPending(false)
    }
  }

  const nav = (
    <aside className="rail" aria-label="Workspace">
      <div className="brand"><Bee member="Guide" size={48} /> Beespatch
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
        <Agents room={room} meet={meet} />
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
            <span className="model">{DEMO ? 'Browser demo' : room.model === 'offline template' || room.model.startsWith('Grok Build') ? room.model : `Grok · ${room.model}`}</span>
            <span role="status" className={'waiting ' + (online ? room.waitingOn : 'offline')}>
              {online ? waiting[room.waitingOn] : 'Reconnecting…'}
            </span>
          </div>
          {who === 'client' && tab === 'Preview' && version.parent !== null && (
            <button className={`btn approve ${approval ? 'success' : 'primary'}`}
              disabled={busy || !!approval || !!approvalBlocked}
              aria-describedby={!DEMO && pinMessage ? 'pin-approval-note' : undefined}
              onClick={() => send({ type: 'approve_version', version: version.n })}
              title={approval ? `Approved by ${approval.by}` : approvalBlocked || 'Approval records your decision without publishing.'}>
              <Check size={16} />{approval ? 'Approved' : 'Approve'} v{version.n}
            </button>
          )}
        </header>
        {error && <div className="room-error" role="alert">
          <CircleAlert size={18} />{error}
          <button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X /></button>
        </div>}
        {tab === 'Preview' && room.building && online && <ReviewProgress room={room} />}
        {DEMO && <DemoGuide meet={meet} room={room} who={who} busy={busy || room.building} onAction={send}
          onSwitch={switchRole} onBoard={() => navigate('Project board')} onPreview={() => select(room.current)}
          tab={tab} onReset={() => setReset(true)} />}
        {!DEMO && tab === 'Preview' && pinMessage && (
          <div className="pin-approval-note" id="pin-approval-note" role="status" data-pending={!!pendingPin}>
            {pendingPin ? <MapPin size={16} /> : <CircleCheck size={16} />}
            <span>{pinMessage}</span>
            {pendingPin ? <button type="button" onClick={() => {
              const card = document.getElementById('pin-card-' + pendingPin.id)
              card?.scrollIntoView({ block: 'center' })
              card?.focus({ preventScroll: true })
            }}>View {pendingPin.id}</button>
              : <button type="button" onClick={() => navigate('Project board')}>View board</button>}
          </div>
        )}
        {tab === 'Project board' && <Board room={room} onSelect={select} />}
        {tab === 'Activity' && <Activity room={room} />}
        {tab === 'Preview' && (
          <div className="review" ref={content}>
            <main className="canvas">
              <Preview room={room} version={version} onSelect={select} focusPin={selected?.pin}
                onAction={send} busy={busy} />
            </main>
            <ReviewPanel key={who} room={room} who={who} version={version} busy={busy}
              onAction={send} onSelect={select} />
          </div>
        )}
      </div>
      {member && <Hive initial={member} room={room} close={() => meet(undefined)} />}
      {reset && <Modal title="Reset demo?" close={() => setReset(false)}>
        <p>{DEMO ? 'This clears the demo versions, pins, files and approvals in this browser.'
          : 'This clears the request, versions, pins and approvals for everyone in this room.'}</p>
        <div className="modal-actions">
          <button className="btn" onClick={() => setReset(false)}>Cancel</button>
          <button className="btn primary" disabled={busy || room.building} onClick={() => {
            setReset(false)
            setDrawer(false)
            if (DEMO) {
              window.history.replaceState(null, '', location.pathname + '?as=client')
              setWho('client')
            }
            send({ type: 'reset' })
          }}>Reset demo</button>
        </div>
      </Modal>}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
