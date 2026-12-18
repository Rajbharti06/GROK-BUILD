import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { Activity, Room } from './api'
import { imageUrl } from './images'
import { Modal } from './ui'
import './hive.css'

export const workers = ['Planner', 'Builder', 'Argus', 'Fixer'] as const
export type Member = 'Guide' | typeof workers[number]
const crew = {
  Guide: { name: 'Pip', art: 'wave', job: 'Guide', line: 'I point you to the next step. Only the client can sign off a version.' },
  Planner: { name: 'Atlas', art: 'caller', job: 'Planner', line: 'I turn feedback into tasks and ask for details when a request is unclear.' },
  Builder: { name: 'Nova', art: 'coder', job: 'Builder', line: 'I edit the requested parts of the café site and keep the previous version intact.' },
  Argus: { name: 'Echo', art: 'queen', job: 'Argus', line: 'I check the changes against every active promise, including the ones from older versions.' },
  Fixer: { name: 'Fixer', art: 'sunglasses', job: 'Repair', line: 'When a check fails, I try a targeted repair. Echo checks my work before it can reach you.' },
}

export function isWorker(actor: Activity['agent']): actor is typeof workers[number] {
  return workers.some(role => actor === role)
}

export function Bee({ member, size = 40, animate = true }: { member: Member; size?: number; animate?: boolean }) {
  const path = 'bees/' + crew[member].art + '-bee'
  return <picture className="bee" data-bee={member} aria-hidden="true">
    {animate && <source media="(prefers-reduced-motion: no-preference)" srcSet={imageUrl(path + '-animated.webp')} />}
    <img width={size} height={size} src={imageUrl(path + '.webp')} alt="" draggable={false} />
  </picture>
}

export function Agents({ room, meet }: { room: Room; meet: (member: Member) => void }) {
  const recent = [...room.activity].reverse()
  const active = room.building && recent.find(event => isWorker(event.agent))?.agent
  return <section className="room-agents" aria-label="Agents">
    <h2><button onClick={() => meet('Guide')}>Meet the hive <ArrowUpRight size={14} /></button></h2>
    {workers.map(role => {
      const { name, job, line } = crew[role]
      const last = recent.find(entry => entry.agent === role)
      const pin = last?.forComment && room.comments.find(item => item.id === last.forComment)
      const summary = pin && pin.status === 'open'
        ? `${pin.id} · ${pin.needsHuman ? 'Needs revision' : 'Awaiting lead to start build'}`
        : last?.text
      return <button type="button" className="agent-summary" key={role} data-active={active === role}
        onClick={() => meet(role)} aria-label={'Meet ' + name + ', ' + job} title={summary ?? line}>
        <Bee member={role} size={46} />
        <span><strong>{name}<span> · {job}</span></strong>
          <span className="bee-summary">{summary ?? ({
            Planner: 'Plans each request', Builder: 'Edits the website', Argus: 'Verifies every check', Fixer: 'Repairs failed checks',
          })[role]}</span>
        </span>
      </button>
    })}
  </section>
}

export function Hive({ initial, room, close }: { initial: Member; room: Room; close: () => void }) {
  const [selected, select] = useState(initial)
  const { name, job, line } = crew[selected]
  const last = [...room.activity].reverse().find(event => selected === 'Guide' || event.agent === selected)
  return <Modal title="Meet the hive" close={close}>
    <div className="hive-profile">
      <div className="hive-portrait">
        <Bee member={selected} size={132} />
      </div>
      <div aria-live="polite">
        <h3>{name} <span>{job}</span></h3>
        <p>{line}</p>
        <div className="hive-latest"><strong>{selected === 'Guide' ? 'Latest in this room' : 'Latest activity'}</strong>
          <p>{last?.text ?? 'No activity yet.'}</p>
        </div>
      </div>
      <div className="hive-picker">
        {(['Guide', ...workers] as const).map(role => <button key={role} aria-pressed={selected === role}
          onClick={() => select(role)}><Bee member={role} size={46} animate={false} />{crew[role].name}</button>)}
      </div>
    </div>
  </Modal>
}
