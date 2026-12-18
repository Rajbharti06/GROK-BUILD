import { useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  ArrowUpRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleFadingArrowUp,
  Clock3, History, MapPin, Paperclip, UserRound, Video, Wrench,
} from 'lucide-react'
import Bot from './Bot'
import { BASE, type Activity as Event, type Attachment, type Comment, type Room, type Version } from './api'
import './board.css'

const agents = [
  { role: 'Planner', name: 'Atlas', sprite: 'atlas' },
  { role: 'Builder', name: 'Nova', sprite: 'nova' },
  { role: 'Argus', name: 'Echo', sprite: 'echo' },
  { role: 'Fixer', name: 'Fixer', sprite: null },
] as const

function Portrait({ actor }: { actor: Event['agent'] }) {
  const agent = agents.find(({ role }) => role === actor)
  if (agent?.sprite) return <Bot id={agent.sprite} size={28} />
  if (actor === 'Fixer') return <Wrench size={22} aria-hidden="true" />
  if (actor === 'System') return <History size={19} aria-hidden="true" />
  return <UserRound size={19} aria-hidden="true" />
}

export function Agents({ room }: { room: Room }) {
  const recent = [...room.activity].reverse()
  return (
    <section className="room-agents" aria-label="Agents" data-building={room.building}>
      <h2>Agents</h2>
      {agents.map(({ role, name }) => {
        const last = recent.find((entry) => entry.agent === role)
        const pin = last?.forComment && room.comments.find((item) => item.id === last.forComment)
        const summary = pin && pin.status === 'open'
          ? `${pin.id} · ${pin.needsHuman ? 'Needs revision' : 'Awaiting lead to start build'}`
          : last?.text
        return (
          <div className="agent-summary" key={role}>
            <span className="agent-icon"><Portrait actor={role} /></span>
            <div>
              <strong>{name}{name !== role && <span> · {role}</span>}</strong>
              <p title={summary}>{summary ?? 'No activity yet'}</p>
            </div>
          </div>
        )
      })}
    </section>
  )
}

const lanes = [
  { name: 'To do', icon: CircleDashed, empty: 'No proposed tasks' },
  { name: 'In progress', icon: CircleFadingArrowUp, empty: 'No active build' },
  { name: 'In review', icon: CircleDot, empty: 'No version awaiting review' },
  { name: 'Done', icon: CircleCheck, empty: 'No approved versions' },
]

// Cards are buttons. Keep playback, downloads and other controls in the review panel.
function CardAttachment({ item }: { item: Attachment }) {
  const label = item.generated ? 'Grok illustration' : item.kind === 'image' ? 'Photo'
    : item.kind === 'video' ? 'Video' : 'Reference file'
  return (
    <span className="card-attachment">
      {item.kind === 'image'
        ? <img src={BASE + item.url} alt="" loading="lazy" />
        : item.kind === 'video' ? <Video size={18} /> : <Paperclip size={18} />}
      <span><strong>{label}</strong><span title={item.name}>{item.name}</span></span>
    </span>
  )
}

function PinDetails({ pin }: { pin: Comment }) {
  return (
    <>
      <span>{pin.text}</span>
      {pin.attachment && <CardAttachment item={pin.attachment} />}
    </>
  )
}

export function Board({ room, onSelect }: { room: Room; onSelect: (n: number, pin?: Comment) => void }) {
  const approved = new Map(room.approvals.map((a) => [a.version, a.by]))
  const failed = !room.building && room.plan?.status === 'failed' ? room.plan : null
  const failedPin = failed?.forComment && room.comments.find((pin) => pin.id === failed.forComment && pin.status !== 'resolved')
  const openPins = room.comments.filter((pin) => pin.status === 'open' && pin !== failedPin)
  const tasks = !room.building && room.plan?.status === 'proposed' ? room.plan.tasks : []
  // The dispatched pin is already known while the planner is still preparing its tasks.
  const activePin = room.building && room.comments.find((pin) => pin.status === 'dispatched' &&
    (!room.plan || room.plan.forComment === pin.id))
  const latest = room.building
    ? [...room.activity].reverse().find((event) => agents.some(({ role }) => role === event.agent))
    : undefined
  const current = room.versions.find((v) => v.n === room.current && v.parent !== null)
  const done = room.versions.filter((v) => approved.has(v.n)).reverse()

  function versionCard(version: Version) {
    // A pin's original version only anchors the comment. The new build owns its resolution.
    const pin = room.comments.find((item) => item.status === 'resolved' && item.resolvedIn === version.n &&
      (!version.forComment || version.forComment === item.id))
    return (
      <button type="button" className="board-card" key={version.n} onClick={() => onSelect(version.n)}>
        <span className="card-title">{pin && `${pin.id} · `}v{version.n} <ArrowUpRight size={16} aria-hidden="true" /></span>
        {pin && <PinDetails pin={pin} />}
        {version.tasks?.map((text, i) => text !== pin?.text && <span key={i}>{text}</span>)}
        {approved.has(version.n)
          ? <small className="card-approved"><CircleCheck size={14} /> Approved by {approved.get(version.n)}</small>
          : <small><Clock3 size={14} /> Awaiting {room.clientName}</small>}
      </button>
    )
  }

  const cards: ReactNode[][] = [
    [
      ...(failed ? [
        <button type="button" className="board-card card-blocked" key="blocked"
          onClick={() => failedPin ? onSelect(failedPin.version, failedPin) : onSelect(room.current)}>
          <span className="card-title">{failed.forComment && `${failed.forComment} · `}Build blocked <ArrowUpRight size={16} /></span>
          {failedPin ? <PinDetails pin={failedPin} /> : failed.tasks.map((task) => <span key={task.id}>{task.text}</span>)}
          <small className="card-revision"><CircleAlert size={14} />Lead can retry or discard</small>
        </button>,
      ] : []),
      ...openPins.map((pin) => (
        <button type="button" className="board-card" key={pin.id} onClick={() => onSelect(pin.version, pin)}>
          <span className="card-title">{pin.id} · {pin.row || pin.section} · v{pin.version} <ArrowUpRight size={16} /></span>
          <PinDetails pin={pin} />
          <small className={pin.needsHuman ? 'card-revision' : ''}>
            <MapPin size={14} />{pin.needsHuman ? 'Needs revision' : 'Awaiting lead to start build'}
          </small>
          {pin.needsHuman && <span>{pin.needsHuman}</span>}
        </button>
      )),
      ...tasks.map((task) => (
        <article className="board-card" key={task.id}>
          <small>{task.id} <span className="card-tag" data-section={task.section}>#{task.section}</span></small>
          <h3>{task.text}</h3>
        </article>
      )),
    ],
    room.building ? [
      <article className="board-card" key="building">
        {activePin && <>
          <h3>{activePin.id} · {activePin.row || activePin.section} · v{activePin.version}</h3>
          <PinDetails pin={activePin} />
        </>}
        <small>{latest && <Portrait actor={latest.agent} />}{latest?.agent ?? 'Agents'}</small>
        <h3>{latest?.text ?? 'Working…'}</h3>
      </article>,
    ] : [],
    current && !approved.has(current.n) ? [versionCard(current)] : [],
    done.map(versionCard),
  ]

  return (
    <section className="room-board" aria-label="Project board">
      <h1>Project board</h1>
      <div className="room-lanes">
        {lanes.map(({ name, icon: Icon, empty }, i) => (
          <section className="room-lane" key={name} aria-label={name}>
            <h2><Icon size={16} aria-hidden="true" /> {name} <span>{cards[i].length}</span></h2>
            {cards[i].length ? cards[i] : <p>{empty}</p>}
          </section>
        ))}
      </div>
    </section>
  )
}

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium', hour12: false })

export function Activity({ room }: { room: Room }) {
  const feed = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [room.activity])

  return (
    <section className="room-activity" aria-label="Activity">
      <h1>Activity</h1>
      <div
        ref={feed}
        role="log"
        aria-label="Room activity"
        className="room-feed"
        onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16
        }}
      >
        <ol>
          {room.activity.map(({ at, agent, text, tone, source }, i) => (
            <li key={at + i} data-agent={agent} data-tone={tone}>
              <span className="agent-icon"><Portrait actor={agent} /></span>
              <div>
                <strong>{agent}</strong>
                {source && <small>[{source}]</small>}
                <p>{text}</p>
              </div>
              <time dateTime={at} title={new Date(at).toLocaleString()}>{clock.format(new Date(at))}</time>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
