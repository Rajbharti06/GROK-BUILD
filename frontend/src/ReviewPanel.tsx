import { useState } from 'react'
import { ArrowUp, Check, CircleAlert, CircleCheck, ClipboardList, History, ListChecks, MapPin, MessageSquare, Pencil, RotateCw, Send, X } from 'lucide-react'
import { checkLabel, heroThemes, type Action, type Comment, type Plan, type Room, type Version, type Who } from './api'
import { AttachmentPicker, AttachmentPreview, useAttachment } from './Attachments'
import { Bee, isWorker } from './Hive'
import './review.css'

type Controls = {
  busy: boolean
  onAction: (...actions: Action[]) => Promise<boolean>
}
type Props = Controls & {
  room: Room
  who: Who
  version: Version
  onSelect: (n: number, pin?: Comment) => void
}

export function ReviewProgress({ room }: { room: Room }) {
  // A new pin can land while a build is running. Keep the active agent in view.
  const latest = [...room.activity].reverse().find((event) =>
    isWorker(event.agent))
  return (
    <div className="review-progress" role="status">
      <Bee member={latest && isWorker(latest.agent) ? latest.agent : 'Guide'} size={42} />
      <strong>{latest?.agent ?? 'Agents'}</strong>
      <span>{latest?.text ?? 'Working…'}</span>
    </div>
  )
}

const example = 'Open Sundays from 09:00 to 14:00 and add a Reserve a table button'

function PlannerMessage({ reply }: { reply: NonNullable<Room['plannerReply']> }) {
  const error = reply.kind === 'error'
  const source = reply.source === 'grok build' ? 'Grok Build' : reply.source === 'grok' ? 'Grok'
    : reply.source === 'offline template' ? 'Offline template' : 'Beespatch'
  return (
    <div className={`planner-reply ${reply.kind}`} role={error ? 'alert' : 'status'}>
      <strong>
        {error ? <CircleAlert size={15} /> : <MessageSquare size={15} />}
        {error ? 'Planner error' : 'Planner'} · {source}
      </strong>
      <p>{reply.text}</p>
    </div>
  )
}

function RequestBox({ busy, onAction, reply, room }: Controls & { reply: Room['plannerReply']; room: Room }) {
  const [text, setText] = useState('')
  const draft = useAttachment()
  const blocked = busy || !!draft.progress
  // A request awaiting a file already has a description. Keep it available
  // for generation or attachment without making a blank resubmit possible.
  const prior = reply?.kind === 'clarify' && !room.brief?.attachment && /upload|attach/i.test(reply.text)
    ? room.brief?.text || '' : ''
  const caption = draft.caption(text.trim() || (draft.item ? prior : ''))
  const hasHistory = room.checks.some((c) => c.kind === 'section_theme' || c.kind === 'hero_media')
  return (
    <form className="request-box" onSubmit={async (e) => {
      e.preventDefault()
      if (blocked || !caption) return
      if (await draft.send((attachmentId) => onAction({ type: 'request', text: caption, attachmentId }))) {
        setText('')
        draft.reset()
      }
    }}>
      <label htmlFor="request"><MessageSquare size={17} /> Ask for a change</label>
      <div className="composer">
        <textarea id="request" rows={3} placeholder={prior || draft.caption('') || (hasHistory
          ? 'Try “bring back the previous background” or “redo the background”'
          : 'Describe new hours or a reservation button…')}
          value={text} maxLength={600} disabled={blocked} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              if (!e.repeat) e.currentTarget.form?.requestSubmit()
            }
          }} />
        <AttachmentPicker draft={draft} text={text.trim() || prior} disabled={busy} hero model={room.model} />
        <div className="request-actions">
          {!text.trim() && !draft.item && !prior && <button className="use-example" type="button" disabled={blocked} onClick={(event) => {
            setText(example)
            event.currentTarget.form?.querySelector('textarea')?.focus()
          }}>Use example</button>}
          <button className="btn primary" disabled={!caption || blocked}>Send request <ArrowUp size={15} /></button>
        </div>
      </div>
      {reply && <PlannerMessage reply={reply} />}
    </form>
  )
}

function validHours(value: string) {
  const range = value.trim().match(/^((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–—]\s*((?:[01]\d|2[0-3]):[0-5]\d)$/)
  return range && range[1] < range[2]
}

function ProposedPlan({ plan, busy, onAction }: Controls & { plan: Plan }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const editable = plan.tasks.filter((task) => !task.restore && task.expectation.kind === 'text_in_section')
  const edits = editable.filter((task) => drafts[task.id] !== undefined && drafts[task.id] !== task.expectation.value)
  const invalid = edits.some((task) => !validHours(drafts[task.id]))

  async function submit(build: boolean) {
    if (busy || invalid) return
    const actions: Action[] = edits.map(({ id }) => ({
      type: 'edit_plan', taskId: id, value: drafts[id].trim().replace(/\s*[-–—]\s*/, '–'),
    }))
    if (build) actions.push({ type: 'approve_plan' })
    if (actions.length && await onAction(...actions)) setDrafts({})
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(true) }}>
      <ul className="plan-tasks">
        {plan.tasks.map((task) => (
          <li key={task.id}>
            <span className="code">{task.id}</span>
            <div>
              {task.text}
              {!task.restore && task.expectation.kind === 'text_in_section' && (
                <input aria-label={`${task.expectation.row} hours`} placeholder="HH:MM–HH:MM"
                  value={drafts[task.id] ?? task.expectation.value ?? ''} disabled={busy}
                  aria-invalid={drafts[task.id] !== undefined && !validHours(drafts[task.id])}
                  onChange={(e) => setDrafts({ ...drafts, [task.id]: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); submit(false) }
                  }} />
              )}
            </div>
          </li>
        ))}
      </ul>
      {invalid && <p className="warning" role="alert">Use HH:MM–HH:MM, with opening before closing on the same day.</p>}
      <div className="plan-actions">
        {edits.length > 0 && <button className="btn" type="button" disabled={busy || invalid}
          onClick={() => submit(false)}>Save hours</button>}
        <button className="btn" type="button" disabled={busy}
          onClick={() => onAction({ type: 'discard_plan' })}>Discard plan</button>
        <button className="btn primary" disabled={busy || invalid}><Check size={16} />Approve &amp; build</button>
      </div>
    </form>
  )
}

function PlanReview({ room, who, busy, onAction }: Props) {
  const { plan, lastFailure } = room
  const lead = who === 'lead'
  if (room.building && plan?.status !== 'approved') return null
  if (!lead && (!plan || plan.status === 'built')) return null
  const editable = lead && plan?.status === 'proposed'
  return (
    <section className="plan">
      <h2><ClipboardList size={18} /> Plan {plan && <small>{plan.status}</small>}</h2>
      {!plan && <p className="hint">{room.brief ? 'No proposed tasks.' : 'The proposed tasks will appear here.'}</p>}
      {editable && (
        <ProposedPlan key={plan.at ?? room.brief?.at} plan={plan} busy={busy} onAction={onAction} />
      )}
      {plan && !editable && (
        <ul className="plan-tasks">{plan.tasks.map((task) => (
          <li key={task.id}><span className="code">{task.id}</span> {task.text}</li>
        ))}</ul>
      )}
      {!lead && plan?.status === 'proposed' && <p className="hint">Waiting for {room.leadName} to approve the plan.</p>}
      {plan?.status === 'failed' && <>
        <div className="warning" role="status">
          <strong>Build blocked. v{room.current} is unchanged.</strong>
          {lastFailure?.checks.length ? lastFailure.checks.map((check) => (
            <p key={check.id}>{check.id} · {check.message}</p>
          )) : <p>See Activity for details.</p>}
          {!lead && <p>{room.leadName} can retry or discard it, or you can send a revised request.</p>}
        </div>
        {lead && <div className="plan-actions">
          <button className="btn" disabled={busy} onClick={() => onAction({ type: 'retry' })}>
            <RotateCw size={15} /> Retry
          </button>
          <button className="btn" disabled={busy} onClick={() => onAction({ type: 'discard_plan' })}>Discard plan</button>
        </div>}
      </>}
    </section>
  )
}

function RestoreNote({ version, onSelect }: Pick<Props, 'version' | 'onSelect'>) {
  const { restores, parent } = version
  if (!restores?.length) return null
  const sources = [...new Set(restores.map((change) => change.version))]
  return (
    <div className="restore-note">
      <History size={16} aria-hidden="true" />
      <div>
        {restores.map((change) => <strong key={change.field}>
          {change.field} {change.mode === 'redo' ? 'reapplied' : 'restored'} from v{change.version}
        </strong>)}
        <p>Other edits{parent !== null && ` from v${parent}`} are preserved.</p>
      </div>
      <div>
        {sources.map((n) => <button key={n} type="button" onClick={() => onSelect(n)}>View v{n}</button>)}
      </div>
    </div>
  )
}

function Checks({ room, version, onSelect }: Pick<Props, 'room' | 'version' | 'onSelect'>) {
  const approval = room.approvals.find((a) => a.version === version.n)
  const latest = version.n === room.current
  const results = Object.values(version.checks)
  const passed = results.filter((result) => result === 'pass').length
  // An older preview should never show later checks as if they were still pending.
  const checks = latest ? room.checks : room.checks.filter((c) => c.from === 'system' || c.id in version.checks)
  return (
    <section className="ledger">
      <h2><ListChecks size={18} /> Checks
        <small className={passed && passed === results.length ? 'complete' : ''}>
          v{version.n}{results.length > 0 && ` · ${passed}/${results.length} passed`}
        </small>
      </h2>
      {!latest && <button className="jump" onClick={() => onSelect(room.current)}>
        Review latest version · v{room.current}
      </button>}
      <RestoreNote version={version} onSelect={onSelect} />
      <ul>
        {checks.map((check) => {
          const status = check.id in version.checks ? version.checks[check.id]
            : check.supersededBy ? 'replaced' : 'pending'
          return (
            <li key={check.id} className={status === 'replaced' ? 'superseded' : ''}>
              <span className={'mark ' + status} aria-label={status}>
                {status === 'pass' ? '✓' : status === 'fail' ? '✗' : status === 'replaced' ? '–' : '·'}
              </span>
              <span>{checkLabel(check)}
                {status === 'replaced' && <small>replaced by {check.supersededBy}</small>}
              </span>
              <span className="code">{check.id}</span>
            </li>
          )
        })}
      </ul>
      {approval && <p className="signed" role="status"><CircleCheck size={16} /> Approved by {approval.by} · v{version.n}</p>}
      {version.source === 'offline template' && room.model !== 'offline template' &&
        <p className="hint">v{version.n} used the offline template. See Activity for details.</p>}
      {version.source === 'theme renderer' && !version.restores?.length &&
        <p className="hint">The theme renderer applied the selected hero colors.</p>}
      {version.parent !== null && <p className="hint">Approval records a decision. It never publishes the site.</p>}
    </section>
  )
}

/** Puts a pin aside without a build, so it no longer holds up the sign-off. */
function ClosePin({ pin, who, busy, onAction }: Controls & { pin: Comment; who: Who }) {
  return (
    <button type="button" className="btn" disabled={busy}
      title="Closes this pin without changing the page"
      onClick={() => onAction({
        type: 'close_comment', commentId: pin.id, seenText: pin.text, seenAttachmentId: pin.attachment?.id ?? null,
      })}>
      <X size={14} />{who === 'lead' ? 'Won’t do' : 'Withdraw pin'}
    </button>
  )
}

function PinRevision({ pin, who, busy, onAction, model }: Controls & { pin: Comment; who: Who; model: string }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(pin.text)
  const draft = useAttachment(pin.attachment)
  const blocked = busy || !!draft.progress
  const caption = draft.caption(text, pin.section === 'hero')
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
  const unchanged = !caption || (!draft.changed && normalize(caption) === normalize(pin.text))

  function cancel() {
    draft.reset()
    setText(pin.text)
    setEditing(false)
  }

  return (
    <>
      {!editing && pin.attachment && <AttachmentPreview item={pin.attachment} />}
      <div className="pin-reason" role="status">
        <p>{pin.needsHuman}</p>
        <strong>Revise this pin before sending it again, or close it.</strong>
      </div>
      {editing ? (
        <form className="pin-revision" onSubmit={async (event) => {
          event.preventDefault()
          if (blocked || unchanged) return
          if (await draft.send((id) => onAction({
            type: 'edit_comment', commentId: pin.id, text: caption, attachmentId: draft.changed ? id ?? null : undefined,
          }))) setEditing(false)
        }}>
          <label htmlFor={`revise-${pin.id}`}>Revise pin {pin.id}</label>
          <textarea id={`revise-${pin.id}`} autoFocus rows={3} maxLength={400} value={text} disabled={blocked}
            placeholder={draft.caption('', pin.section === 'hero')}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => { if (!blocked && event.key === 'Escape') cancel() }} />
          <AttachmentPicker draft={draft} text={text} disabled={busy} hero={pin.section === 'hero'} model={model} />
          {pin.section === 'hero' && !draft.item && !/upload|attach/i.test(pin.needsHuman || '') && <p className="hint">Available hero themes include {heroThemes.join(', ')}.</p>}
          <div className="revision-actions">
            <button type="button" className="btn" disabled={blocked} onClick={cancel}>Cancel</button>
            <button className="btn primary" disabled={blocked || unchanged}>Save revision</button>
          </div>
        </form>
      ) : (
        <div className="pin-actions">
          <ClosePin pin={pin} who={who} busy={busy} onAction={onAction} />
          <button className="btn" data-revise-pin disabled={busy} onClick={() => setEditing(true)}>
            <Pencil size={14} />Revise pin
          </button>
        </div>
      )}
    </>
  )
}

function Pins({ room, who, onSelect, busy, onAction }: Props) {
  const priority = { open: 0, dispatched: 1, resolved: 2, closed: 3 }
  const pins = [...room.comments].reverse().sort((a, b) => priority[a.status] - priority[b.status])
  return (
    <section className="feedback">
      <h2><MapPin size={17} /> Pins <small>{room.comments.length}</small></h2>
      {!room.comments.length && <p className="hint">Use <strong>Add pin</strong> to leave feedback on the preview.</p>}
      {pins.map((pin) => (
        <article className="feedback-item" id={'pin-card-' + pin.id} tabIndex={-1} key={pin.id}>
          <button className="locate" onClick={() => onSelect(pin.version, { ...pin })}>
            <span className="pin-meta">
              <strong>{pin.id} · {pin.by}</strong> · v{pin.version} · {pin.row || pin.section}
              <span className={pin.status}>{pin.status === 'resolved' ? `resolved in v${pin.resolvedIn} ✓`
                : pin.status === 'closed' ? `closed by ${pin.closedBy}`
                : pin.status === 'dispatched' ? 'sent to agents' : pin.needsHuman ? 'needs revision' : 'open'}</span>
            </span>
            <span>{pin.text}</span>
          </button>
          {pin.attachment && !(pin.status === 'open' && pin.needsHuman) && <AttachmentPreview item={pin.attachment} />}
          {pin.status === 'open' && (pin.needsHuman
            ? <PinRevision key={pin.text} pin={pin} who={who} busy={busy} onAction={onAction} model={room.model} />
            : <div className="pin-actions">
                <ClosePin pin={pin} who={who} busy={busy} onAction={onAction} />
                {who === 'lead' && <button className="btn primary" disabled={busy}
                  onClick={() => onAction({
                    type: 'dispatch_comment', commentId: pin.id, seenText: pin.text, seenAttachmentId: pin.attachment?.id ?? null,
                  })}>
                  <Send size={14} />Send to agents
                </button>}
              </div>)}
        </article>
      ))}
    </section>
  )
}

export function ReviewPanel(props: Props) {
  const { room, who, onAction, busy } = props
  const blocked = busy || room.building
  const open = room.comments.some((pin) => pin.status === 'open' || pin.status === 'dispatched')
  const pinReply = room.plannerReply?.forComment && room.plannerReply.kind === 'clarify'
  const reply = !room.building && !room.plan && !pinReply ? room.plannerReply : null
  // An entirely out-of-scope request returns a null plan and the reason in the feed.
  const planner = !room.plan && [...room.activity].reverse().find((e) => e.agent === 'Planner')
  const warning = room.plan?.outOfScope ? `Needs a human: ${room.plan.outOfScope}`
    : planner && !planner.forComment && planner.text.startsWith('Needs a human:') ? planner.text
    : !room.plan && room.activity.at(-1)?.text.startsWith('Planner error:')
      ? 'The planner couldn’t prepare a plan. Send the request again or check Activity.' : null
  return (
    <aside className="review-panel" aria-label="Review" data-built={room.current > 0}>
      {!room.building && !reply && warning && <p className="warning" role="status">{warning}</p>}
      {open && <Pins {...props} busy={blocked} />}
      {who === 'client' && <RequestBox busy={blocked} onAction={onAction} reply={reply} room={room} />}
      {(who === 'lead' || room.brief) && <section className="brief">
        <h2><MessageSquare size={16} /> Client brief {room.brief && <small>{room.brief.by}</small>}</h2>
        {room.brief ? <p>{room.brief.text}</p> : <p className="hint">Waiting for the client to request a change.</p>}
        {room.brief?.attachment && <AttachmentPreview item={room.brief.attachment} />}
        {who === 'lead' && reply && <PlannerMessage reply={reply} />}
      </section>}
      {!reply && <PlanReview {...props} busy={blocked} />}
      <Checks {...props} />
      {!open && <Pins {...props} busy={blocked} />}
    </aside>
  )
}
