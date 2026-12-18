import { useState } from 'react'
import { ArrowUp, Check, CircleCheck, ClipboardList, ListChecks, MapPin, MessageSquare, RotateCw, Send } from 'lucide-react'
import { checkLabel, type Action, type Comment, type Plan, type Room, type Version, type Who } from './api'
import './review.css'

type Controls = {
  busy: boolean
  onAction: (action: Action) => Promise<boolean>
}
type Props = Controls & {
  room: Room
  who: Who
  version: Version
  onSelect: (n: number, pin?: Comment) => void
}

function RequestBox({ busy, onAction }: Controls) {
  const [text, setText] = useState('')
  return (
    <form className="request-box" onSubmit={async (e) => {
      e.preventDefault()
      if (text.trim() && await onAction({ type: 'request', text: text.trim() })) setText('')
    }}>
      <label htmlFor="request"><MessageSquare size={17} /> Ask for a change</label>
      <div className="composer">
        <textarea id="request" placeholder="Describe new hours or a reservation button…" rows={3}
          value={text} maxLength={600} disabled={busy} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit()
          }} />
        <button className="btn primary" disabled={!text.trim() || busy}>Send request <ArrowUp size={15} /></button>
      </div>
    </form>
  )
}

const hours = /^([01]\d|2[0-3]):[0-5]\d\s*[-–—]\s*([01]\d|2[0-3]):[0-5]\d$/

function ProposedPlan({ plan, busy, onAction }: Controls & { plan: Plan }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const editable = plan.tasks.filter((task) => task.expectation.kind === 'text_in_section')
  const edits = editable.filter((task) => drafts[task.id] !== undefined && drafts[task.id] !== task.expectation.value)
  const invalid = edits.some((task) => !hours.test(drafts[task.id].trim()))

  async function submit(build: boolean) {
    if (busy || saving || invalid) return
    setSaving(true)
    try {
      for (const { id } of edits) {
        const value = drafts[id].trim().replace(/\s*[-–—]\s*/, '–')
        if (!await onAction({ type: 'edit_plan', taskId: id, value })) return
      }
      setDrafts({})
      if (build) await onAction({ type: 'approve_plan' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(true) }}>
      <ul className="plan-tasks">
        {plan.tasks.map((task) => (
          <li key={task.id}>
            <span className="code">{task.id}</span>
            <div>
              {task.text}
              {task.expectation.kind === 'text_in_section' && (
                <input aria-label={`${task.expectation.row} hours`} placeholder="HH:MM–HH:MM"
                  value={drafts[task.id] ?? task.expectation.value ?? ''} disabled={busy || saving}
                  onChange={(e) => setDrafts({ ...drafts, [task.id]: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); submit(false) }
                  }} />
              )}
            </div>
          </li>
        ))}
      </ul>
      {invalid && <p className="warning" role="alert">Use 24-hour times in HH:MM–HH:MM format.</p>}
      <div className="plan-actions">
        {edits.length > 0 && <button className="btn" type="button" disabled={busy || saving || invalid}
          onClick={() => submit(false)}>Save hours</button>}
        <button className="btn primary" disabled={busy || saving || invalid}><Check size={16} />Approve &amp; build</button>
      </div>
    </form>
  )
}

function LeadPlan({ room, busy, onAction }: Controls & { room: Room }) {
  const { plan, lastFailure } = room
  return (
    <section>
      <h2><ClipboardList size={18} /> Plan {plan && <small>{plan.status}</small>}</h2>
      {!plan && <p className="hint">{room.building ? 'Planner is reviewing the request…' :
        room.brief ? 'No proposed tasks.' : 'The proposed tasks will appear here.'}</p>}
      {plan?.status === 'proposed' && (
        <ProposedPlan key={room.brief?.at + '/' + plan.forComment} plan={plan} busy={busy} onAction={onAction} />
      )}
      {plan && plan.status !== 'proposed' && (
        <ul className="plan-tasks">{plan.tasks.map((task) => (
          <li key={task.id}><span className="code">{task.id}</span> {task.text}</li>
        ))}</ul>
      )}
      {plan?.status === 'failed' && <>
        <div className="warning">
          {lastFailure?.checks.length ? lastFailure.checks.map((check) => (
            <p key={check.id}>{check.id} · {check.message}</p>
          )) : room.activity.at(-1)?.text}
        </div>
        <button className="btn" disabled={busy} onClick={() => onAction({ type: 'retry' })}>
          <RotateCw size={15} /> Retry
        </button>
      </>}
    </section>
  )
}

function Checks({ room, version, onSelect }: Pick<Props, 'room' | 'version' | 'onSelect'>) {
  const approval = room.approvals.find((a) => a.version === version.n)
  return (
    <section className="ledger">
      <h2><ListChecks size={18} /> Checks <small>v{version.n}</small></h2>
      {version.n !== room.current && <button className="jump" onClick={() => onSelect(room.current)}>
        Review latest version · v{room.current}
      </button>}
      <ul>
        {room.checks.map((check) => {
          const status = version.checks[check.id] ?? 'pending'
          return (
            <li key={check.id} className={check.supersededBy ? 'superseded' : ''}>
              <span className={'mark ' + status} aria-label={status}>
                {status === 'pass' ? '✓' : status === 'fail' ? '✗' : '·'}
              </span>
              <span>{checkLabel(check)}
                {check.supersededBy && <small>replaced by {check.supersededBy}</small>}
              </span>
              <span className="code">{check.id}</span>
            </li>
          )
        })}
      </ul>
      {approval && <p className="signed"><CircleCheck size={16} /> Approved by {approval.by} · v{version.n}</p>}
      {version.parent !== null && <p className="hint">Approval records a decision. It never publishes the site.</p>}
    </section>
  )
}

function Pins({ room, who, onSelect, busy, onAction }: Props) {
  return (
    <section className="feedback">
      <h2><MapPin size={17} /> Pins <small>{room.comments.length}</small></h2>
      {!room.comments.length && <p className="hint">Use <strong>Add pin</strong> to leave feedback on the preview.</p>}
      {[...room.comments].reverse().map((pin) => (
        <article className="feedback-item" key={pin.id}>
          <button className="locate" onClick={() => onSelect(pin.version, { ...pin })}>
            <span className="pin-meta">
              <strong>{pin.by}</strong> · v{pin.version} · {pin.row || pin.section}
              <span className={pin.status}>{pin.status === 'resolved' ? `resolved in v${pin.resolvedIn} ✓`
                : pin.status === 'dispatched' ? 'sent to agents' : 'open'}</span>
            </span>
            <span>{pin.text}</span>
          </button>
          {who === 'lead' && pin.status === 'open' && <button className="btn primary" disabled={busy}
            onClick={() => onAction({ type: 'dispatch_comment', commentId: pin.id })}>
            <Send size={14} />Send to agents
          </button>}
        </article>
      ))}
    </section>
  )
}

export function ReviewPanel(props: Props) {
  const { room, who, onAction, busy } = props
  const blocked = busy || room.building
  const open = room.comments.some((pin) => pin.status === 'open')
  // An entirely out-of-scope request returns a null plan and the reason in the feed.
  const planner = !room.plan && [...room.activity].reverse().find((e) => e.agent === 'Planner')
  const warning = room.plan?.outOfScope ? `Needs a human: ${room.plan.outOfScope}`
    : planner && planner.text.startsWith('Needs a human:') ? planner.text : null
  return (
    <aside className="review-panel" aria-label="Review">
      {who === 'client' && <RequestBox busy={blocked} onAction={onAction} />}
      {(who === 'lead' || room.brief) && <section className="brief">
        <h2><MessageSquare size={16} /> Client brief {room.brief && <small>{room.brief.by}</small>}</h2>
        {room.brief ? <p>{room.brief.text}</p> : <p className="hint">Waiting for the client to request a change.</p>}
      </section>}
      {warning && <p className="warning" role="status">{warning}</p>}
      {open && <Pins {...props} busy={blocked} />}
      {who === 'lead' && <LeadPlan room={room} busy={blocked} onAction={onAction} />}
      <Checks {...props} />
      {!open && <Pins {...props} busy={blocked} />}
    </aside>
  )
}
