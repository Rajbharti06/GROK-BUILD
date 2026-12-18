import { useEffect, useLayoutEffect, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { ChevronDown, Columns2, MapPin, Monitor, Smartphone, X } from 'lucide-react'
import { DEMO, versionHtml, type Action, type Comment, type Room, type Version } from './api'
import { pinTarget } from './pin'
import { AttachmentPicker, AttachmentPreview, useAttachment } from './Attachments'
import './preview.css'

type Props = {
  room: Room
  version: Version
  onSelect: (n: number) => void
  onAction: (action: Action) => Promise<boolean>
  busy: boolean
  focusPin?: Comment
}

function versionLabel(room: Room, version: Version) {
  const results = Object.values(version.checks)
  const passed = results.length > 0 && results.every((status) => status === 'pass')
  const approved = room.approvals.some((approval) => approval.version === version.n)
  return `v${version.n}${passed ? ' ✓' : ''}${approved ? ' ★' : ''}`
}

export function Preview(props: Props) {
  const { room, version, onSelect } = props
  const [phone, setPhone] = useState(() => matchMedia('(max-width: 430px)').matches)
  const [compare, setCompare] = useState(false)
  const [placing, setPlacing] = useState(false)
  const parent = room.versions.find((v) => v.n === version.parent)

  useEffect(() => {
    setPlacing(false)
    if (!parent) setCompare(false)
  }, [version.at, props.focusPin, parent?.n])

  return (
    <div className="preview-wrap">
      <div className="preview-toolbar">
        <label className="pv-version">
          <span className={room.current === version.n ? 'pv-latest' : ''} />
          {versionLabel(room, version)}
          <ChevronDown size={14} />
          <select
            aria-label="Preview version"
            value={version.n}
            onChange={(event) => onSelect(Number(event.target.value))}
          >
            {room.versions.slice().reverse().map((v) => (
              <option key={v.n} value={v.n}>
                {versionLabel(room, v)} · {v.n === room.current ? 'Latest' : v.note || v.by}
              </option>
            ))}
          </select>
        </label>
        <div className="pv-devices">
          <button aria-pressed={!phone} title="Desktop preview" aria-label="Desktop preview" onClick={() => setPhone(false)}>
            <Monitor size={16} />
          </button>
          <button aria-pressed={phone} title="Phone preview" aria-label="Phone preview" onClick={() => setPhone(true)}>
            <Smartphone size={16} />
          </button>
        </div>
        <button
          className="pv-compare"
          aria-pressed={compare}
          aria-label="Before / after"
          title={parent ? 'Before / after' : 'Build a version to compare it with the original'}
          disabled={!parent}
          onClick={() => setCompare(!compare)}
        >
          <Columns2 size={16} />
          <span>Before / after</span>
        </button>
        <button
          className="pv-add"
          aria-pressed={placing}
          onClick={() => setPlacing(!placing)}
        >
          {placing ? <X size={15} /> : <MapPin size={15} />}
          {placing ? 'Cancel' : 'Add pin'}
        </button>
      </div>
      <div className={`pv-canvas${phone ? ' pv-phone' : ''}${compare && parent ? ' pv-pair' : ''}`}>
        {compare && parent && (
          <Page key={'before-' + parent.at} version={parent} label={`Before · v${parent.n}`} />
        )}
        <Page
          key={version.n + '@' + version.at}
          version={version}
          label={compare && parent ? `After · v${version.n}` : undefined}
          pins={{ ...props, placing, cancel: () => setPlacing(false) }}
        />
      </div>
    </div>
  )
}

type PinProps = Props & { placing: boolean; cancel: () => void }

function Page({ version, label, pins }: { version: Version; label?: string; pins?: PinProps }) {
  const [html, setHtml] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    let current = true
    setFailed(false)
    versionHtml(version).then(
      (page) => { if (current) setHtml(page) },
      () => { if (current) setFailed(true) },
    )
    return () => { current = false }
  }, [version.n, version.at, attempt])

  // Scroll the page and its overlay together so pin mode works with touch and wheel.
  useLayoutEffect(() => {
    const doc = frame?.contentDocument
    if (!doc?.body) return
    const body = doc.body
    // A srcDoc fragment otherwise navigates the iframe to the outer app's URL.
    function followAnchor(event: MouseEvent) {
      const link = (event.target as Element | null)?.closest('a[href]')
      if (!link) return
      event.preventDefault()
      const href = link.getAttribute('href')
      if (href?.startsWith('#')) doc?.getElementById(href.slice(1))?.scrollIntoView({ block: 'start' })
    }
    doc.addEventListener('click', followAnchor)
    const resize = new ResizeObserver(() => {
      const { width, height } = body.getBoundingClientRect()
      setSize({ width, height: Math.ceil(height) })
    })
    resize.observe(body)
    return () => {
      doc.removeEventListener('click', followAnchor)
      resize.disconnect()
    }
  }, [frame])

  // Put the changed hours in view during the tour. Keep the two panes aligned
  // in comparison mode and never scroll the surrounding app on a phone.
  useLayoutEffect(() => {
    if (!DEMO || !frame || !size.height || !version.tasks?.some(text => /Sunday/i.test(text))) return
    const row = [...(frame.contentDocument?.querySelectorAll('tr') ?? [])]
      .find(tr => tr.querySelector('th')?.textContent?.trim() === 'Sunday')
    const viewport = frame.closest<HTMLElement>(label ? '.pv-canvas' : '.pv-window')
    if (!row || !viewport) return
    const id = requestAnimationFrame(() => {
      const offset = frame.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      viewport.scrollTop += offset + row.getBoundingClientRect().top - viewport.clientHeight * 0.7
      row.style.backgroundColor = '#f9d79c'
      row.style.outline = '4px solid #f9d79c'
    })
    return () => {
      cancelAnimationFrame(id)
      row.style.removeProperty('background-color')
      row.style.removeProperty('outline')
    }
  }, [frame, label, size.height, version.n])

  return (
    <div className="pv-pane">
      {label && <div className="pv-caption">{label}</div>}
      <div className="pv-window">
        {failed ? (
          <div className="pv-loading" role="alert">
            Couldn’t load v{version.n}.
            <button onClick={() => setAttempt(attempt + 1)}>Try again</button>
          </div>
        ) : html === undefined ? (
          <div className="pv-loading" role="status">Loading v{version.n}…</div>
        ) : (
          <div className="pv-page">
            <iframe
              title={`v${version.n}`}
              sandbox="allow-same-origin"
              srcDoc={html}
              height={size.height}
              onLoad={(event) => setFrame(event.currentTarget)}
            />
            {pins && frame && size.height > 0 && <Pins {...pins} frame={frame} />}
          </div>
        )}
      </div>
    </div>
  )
}

type Target = NonNullable<ReturnType<typeof pinTarget>>

function anchor(frame: HTMLIFrameElement, pin: Comment) {
  const section = frame.contentDocument?.getElementById(pin.section)
  if (!section || !pin.row) return section
  return [...section.querySelectorAll('tr')].find(
    (row) => row.querySelector('th')?.textContent?.trim() === pin.row,
  ) ?? section
}

function PinEditor({ target, room, version, onAction, busy, cancel }: PinProps & { target: Target }) {
  const [text, setText] = useState('')
  const draft = useAttachment()
  const hero = target.section === 'hero'
  const history = hero && room.checks.some((c) => c.kind === 'section_theme' || c.kind === 'hero_media')
  const caption = draft.caption(text, hero)
  const blocked = busy || !!draft.progress
  return (
    <form className="pv-card" onSubmit={async (event) => {
      event.preventDefault()
      if (blocked || !caption) return
      if (await draft.send((attachmentId) => onAction({
        type: 'comment', version: version.n, section: target.section, row: target.row, text: caption, attachmentId,
      }))) cancel()
    }}>
      <div className="pv-card-title">
        <MapPin size={15} />
        <strong>v{version.n} · {target.row || target.section}</strong>
        <button type="button" aria-label="Cancel pin" onClick={cancel}><X size={16} /></button>
      </div>
      <textarea
        autoFocus
        aria-label="Pin comment"
        placeholder={draft.caption('', hero) || (history
          ? 'Try “bring back the previous background” or “redo the background”'
          : 'What should change here?')}
        value={text}
        disabled={blocked}
        onChange={(event) => setText(event.target.value)}
        maxLength={400}
        rows={history && !draft.item ? 3 : 2}
      />
      <AttachmentPicker draft={draft} text={text} disabled={busy} hero={hero} model={room.model} />
      <div className="pv-pin-actions">
        <button className="pv-post" disabled={blocked || !caption}>Post pin</button>
      </div>
    </form>
  )
}

function Pins(props: PinProps & { frame: HTMLIFrameElement }) {
  const { frame, room, version, placing, cancel, focusPin } = props
  const [draft, setDraft] = useState<Target | null>(null)
  const [selected, setSelected] = useState<string>()
  const [missed, setMissed] = useState(false)
  const comments = room.comments.filter((pin) => pin.version === version.n)
  const active = comments.find((pin) => pin.id === selected)

  useEffect(() => {
    if (placing) {
      setSelected(undefined)
      frame.closest('.pv-pane')?.scrollIntoView({ block: 'nearest', inline: 'end' })
    }
    setDraft(null)
    setMissed(false)
  }, [placing, frame])

  useEffect(() => {
    if (!focusPin || focusPin.version !== version.n) return
    setSelected(focusPin.id)
    anchor(frame, focusPin)?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [focusPin, frame, version.n])

  useEffect(() => {
    if (!placing && !selected) return
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        setSelected(undefined)
        cancel()
      }
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [placing, selected, cancel])

  function place(event: ReactMouseEvent) {
    const target = pinTarget(frame, event.clientX, event.clientY)
    setDraft(target)
    setMissed(!target)
  }

  return (
    <>
      {placing && !draft && (
        <>
          <div className="pin-overlay" onClick={place} />
          <div className="pv-float">
            <div role="status" className="pv-tip">
              {missed ? 'Choose the banner, hours, menu or booking section' : 'Tap a section or a row to place your pin'}
            </div>
          </div>
        </>
      )}
      {!placing && comments.map((pin, index) => {
        const rect = anchor(frame, pin)?.getBoundingClientRect()
        if (!rect) return null
        const adjacent = comments.slice(0, index).filter(
          (other) => other.section === pin.section && other.row === pin.row,
        )
        // Keep the first two pins in a phone table's margins, clear of the hours and day.
        const margin = Math.floor(frame.clientWidth - rect.right)
        const diameter = pin.row ? Math.max(24, Math.min(30, margin - 3)) : 30
        const left = !pin.row ? frame.clientWidth - 42 - adjacent.length * 34
          : adjacent.length === 1 ? rect.left - diameter - 2
          : Math.min(rect.right + 2, frame.clientWidth - diameter) - adjacent.length * 34
        return (
          <button
            key={pin.id}
            className={`pv-marker ${pin.status}`}
            aria-label={`Pin ${pin.id} · ${pin.row || pin.section}`}
            aria-expanded={selected === pin.id}
            title={pin.text}
            style={{
              top: rect.top + (pin.row ? rect.height / 2 : 36),
              left: Math.max(0, left),
              width: diameter,
              height: diameter,
            }}
            onClick={() => setSelected(selected === pin.id ? undefined : pin.id)}
          >
            {pin.id}
          </button>
        )
      })}
      {draft && (
        <>
          <span className="pv-draft" style={{ left: draft.x + '%', top: draft.y + '%' }} />
          <div className="pv-float">
            <PinEditor {...props} target={draft} />
          </div>
        </>
      )}
      {active && !placing && (
        <div className="pv-float">
          <div className="pv-card">
            <div className="pv-card-title">
              <MapPin size={15} />
              <strong>{active.by} · {active.row || active.section}</strong>
              <button aria-label="Close pin" onClick={() => setSelected(undefined)}><X size={16} /></button>
            </div>
            <p>{active.text}</p>
            {active.attachment && <AttachmentPreview item={active.attachment} />}
            <small>
              {active.status === 'resolved' ? `resolved in v${active.resolvedIn} ✓`
                : active.status === 'closed' ? `closed by ${active.closedBy}`
                : active.status === 'dispatched' ? 'sent to agents'
                : active.needsHuman ? `Revise ${active.id} in Pins to continue.` : 'open'}
            </small>
          </div>
        </div>
      )}
    </>
  )
}
