import { useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  ArrowUpRight, CircleCheck, CircleDashed, CircleDot, CircleFadingArrowUp,
  Clock3, History, MapPin, UserRound, Wrench,
} from 'lucide-react'
import Bot from './Bot'
import type { Activity as Event, Comment, Room, Version } from './api'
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
          ? `${pin.id} · ${pin.needsHuman ? 'Needs revision' : 'Ready for lead review'}`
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

export function Board({ room, onSelect }: { room: Room; onSelect: (n: number, pin?: Comment) => void }) {
  const approved = new Map(room.approvals.map((a) => [a.version, a.by]))
  const openPins = room.comments.filter((pin) => pin.status === 'open')
  const tasks = !room.building && room.plan?.status === 'proposed' ? room.plan.tasks : []
  // A client may add another pin while agents are working.
  const latest = room.building
    ? [...room.activity].reverse().find((event) => agents.some(({ role }) => role === event.agent))
    : undefined
  const current = room.versions.find((v) => v.n === room.current && v.parent !== null)
  const done = room.versions.filter((v) => approved.has(v.n)).reverse()

  function versionCard(version: Version) {
    return (
      <button type="button" className="board-card" key={version.n} onClick={() => onSelect(version.n)}>
        <span className="card-title">v{version.n} <ArrowUpRight size={16} aria-hidden="true" /></span>
        {version.tasks?.map((text, i) => <span key={i}>{text}</span>)}
        {approved.has(version.n)
          ? <small className="card-approved"><CircleCheck size={14} /> Approved by {approved.get(version.n)}</small>
          : <small><Clock3 size={14} /> Awaiting {room.clientName}</small>}
      </button>
    )
  }

  const cards: ReactNode[][] = [
    [
      ...openPins.map((pin) => (
        <button type="button" className="board-card" key={pin.id} onClick={() => onSelect(pin.version, pin)}>
          <span className="card-title">{pin.id} · {pin.row || pin.section} · v{pin.version} <ArrowUpRight size={16} /></span>
          <span>{pin.text}</span>
          <small className={pin.needsHuman ? 'card-revision' : ''}>
            <MapPin size={14} />{pin.needsHuman ? 'Needs revision' : 'Ready for lead review'}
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
