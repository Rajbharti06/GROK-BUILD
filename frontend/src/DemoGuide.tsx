import { ArrowLeftRight, ArrowRight, Check, RotateCcw } from 'lucide-react'
import type { Action, Room, Who } from './api'
import { Bee, type Member } from './Hive'
import './demo-guide.css'

type Props = {
  room: Room
  meet: (member: Member) => void
  who: Who
  busy: boolean
  tab: string
  onAction: (action: Action) => Promise<boolean>
  onSwitch: () => void
  onBoard: () => void
  onPreview: () => void
  onReset: () => void
}

const example = 'Open Sundays from 09:00 to 14:00 and add a Reserve a table button'

type Step = {
  number: number
  message: string
  role?: Who
  label?: string
  target?: string
  action?: Action
  complete?: boolean
}

// Derive the walkthrough from the actual room, including manual edits and page reloads.
function nextStep(room: Room, tab: string): Step {
  const { current, plan, building } = room
  const pin = room.comments.find((item) => item.status === 'open')
  if (building) return {
    number: current ? 4 : 2, message: 'Preparing the changes and running checks in this browser.',
  }
  if (plan?.status === 'failed' || room.lastFailure) return {
    number: current ? 4 : 2, role: 'lead', message: 'The build stopped. Review the issue before retrying.',
    label: 'Review issue', target: '.plan .warning + .plan-actions .btn',
  }
  if (plan?.status === 'proposed') return {
    number: 2, role: 'lead', message: 'As lead, review the plan and choose “Approve & build”.',
    label: 'Review plan', target: '.plan-actions .primary',
  }
  if (pin) return pin.needsHuman ? {
    number: 4, message: `${pin.id} needs more detail. Revise the pin or close it.`,
    label: `Find ${pin.id}`, target: `#pin-card-${pin.id} :is(textarea, [data-revise-pin])`,
  } : {
    number: 4, role: 'lead', message: `As lead, choose “Send to agents” on ${pin.id}.`,
    label: `Review pin ${pin.id}`, target: `#pin-card-${pin.id} .btn.primary`,
  }
  if (!current) return {
    number: 1, role: 'client', label: 'Send example',
    message: room.brief ? 'Try the example for Sunday hours and a booking button.'
      : 'Request Sunday hours and a booking button.',
    action: { type: 'request', text: example },
  }
  const lastPlanner = !plan && [...room.activity].reverse().find((event) => event.agent === 'Planner')
  if (room.plannerReply || (lastPlanner && !lastPlanner.forComment && lastPlanner.text.startsWith('Needs a human:'))) return {
    number: 1, role: 'client', message: 'Review the reply and update the request.',
    label: 'Edit request', target: '#request',
  }
  if (room.approvals.some((approval) => approval.version === current)) return {
    number: 5, complete: true,
    message: tab === 'Project board' ? `v${current} is in Done. Nothing was published.`
      : `v${current} is approved. Find it in Done on the board.`,
    label: tab === 'Project board' ? undefined : 'See board',
  }
  const sunday = room.checks.find((check) => !check.supersededBy && check.expect.row === 'Sunday')
  if (current === 1 && room.brief?.text === example && !room.comments.length &&
      !sunday?.expect.value?.endsWith('16:00')) return {
    number: 3, role: 'client', label: 'Add Sunday pin',
    message: 'Sunday ends at 14:00. Pin a request to close at 16:00.',
    action: { type: 'comment', version: current, section: 'hours', row: 'Sunday', text: 'Close at 16:00 instead.' },
  }
  return {
    number: 5, role: 'client', message: `Compare the versions, then choose “Approve v${current}”.`,
    label: 'Review checks', target: '.ledger',
  }
}

export function DemoGuide({ meet, room, who, busy, onAction, onSwitch, onPreview, onBoard, onReset, tab }: Props) {
  const step = nextStep(room, tab)
  const switchNeeded = !!step.role && step.role !== who
  const finished = step.complete && tab === 'Project board'
  const guide: Member = room.lastFailure || room.plan?.status === 'failed' ? 'Fixer'
    : room.building ? 'Builder' : step.number === 5 ? 'Argus'
    : step.number === 3 ? 'Builder' : step.number === 1 ? 'Guide' : 'Planner'
  const blocked = busy || room.building

  function focusTarget() {
    // Let the requested role and tab render before focusing the existing control.
    requestAnimationFrame(() => {
      if (!step.target) return
      const target = document.querySelector<HTMLElement>(step.target)
      if (!target) return
      if (target.tagName === 'SECTION') target.tabIndex = -1
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'center', inline: 'nearest' })
    })
  }

  function advance() {
    if (step.complete) return onBoard()
    onPreview()
    focusTarget()
    if (step.action) void onAction(step.action)
  }

  return (
    <aside className="demo-guide" aria-label="Interactive demo">
      <div className="demo-copy" aria-live="polite" aria-atomic="true">
        <button type="button" className="guide-bee" aria-label="Meet the hive" title="Meet the hive" onClick={() => meet(guide)}>
          <Bee member={guide} size={62} />
        </button>
        <div>
          <strong><b className="demo-step">{step.complete ? <Check size={12} /> : step.number + '/5'}</b>
            Guided tour <span>· Runs in this browser · No live AI</span></strong>
          <p>{step.message}</p>
        </div>
      </div>
      <div className="demo-actions">
        {step.label && !switchNeeded && <button className="demo-next" disabled={blocked} onClick={advance}>
          {step.label}<ArrowRight size={14} />
        </button>}
        <button className={switchNeeded ? 'demo-next' : 'demo-switch'} onClick={() => {
          onSwitch()
          if (switchNeeded) focusTarget()
        }}>
          <ArrowLeftRight size={14} />Switch to {who === 'client' ? 'lead' : 'client'}
        </button>
        <button aria-label="Start over" title="Start over" className={finished ? 'demo-next' : 'demo-reset'}
          disabled={blocked} onClick={onReset}>
          <RotateCcw size={14} />{finished && 'Start over'}
        </button>
      </div>
    </aside>
  )
}
