import { useEffect, useRef, useState } from 'react'
import { Download, Paperclip, Sparkles, X, ZoomIn } from 'lucide-react'
import { BASE, DEMO, createAttachment, type Attachment } from './api'
import { Modal } from './ui'
import './attachments.css'

const formats = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf', 'text/plain']
const fileHint = 'JPEG, PNG, WebP, MP4, WebM, PDF or TXT · 25 MiB max'
type Selected = Attachment & { file?: File }

/** A selected file stays local until the user sends the form. Keep a completed upload for retries. */
export function useAttachment(original?: Attachment) {
  const [item, setItem] = useState<Selected | undefined>(original)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => { if (item?.file) URL.revokeObjectURL(item.url) }, [item])
  useEffect(() => () => pending.current?.abort(), [])

  function choose(file?: File) {
    setError('')
    if (!file) return setItem(undefined)
    if (!formats.includes(file.type)) return setError(`Choose a supported file. ${fileHint}.`)
    if (!file.size || file.size > 25 * 1024 * 1024) return setError('Choose a nonempty file up to 25 MiB.')
    setItem({
      file, id: '', name: file.name, size: file.size, mime: file.type, url: URL.createObjectURL(file),
      kind: file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'file',
    })
  }

  async function prepare(input: File | string) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setError('')
    setProgress(DEMO ? 'Saving in this browser…' : typeof input === 'string' ? 'Grok is drawing…' : 'Uploading to the room…')
    try {
      const attachment = await createAttachment(input, controller.signal)
      if (controller.signal.aborted) return
      setItem(attachment)
      return attachment
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Please try again.')
    } finally {
      pending.current = null
      setProgress('')
    }
  }

  async function send(save: (id?: string) => Promise<boolean>) {
    if (pending.current) return false
    const ready = item?.file ? await prepare(item.file) : item
    if (item && !ready) return false
    return save(ready?.id)
  }

  function reset() {
    setItem(original)
    setError('')
  }

  const changed = item?.id !== original?.id
  const caption = (text: string, hero = true) => text.trim() ||
    (!item ? '' : hero && item.kind !== 'file' ? 'Use this as the banner' : 'For the lead to review')

  return { item, changed, caption, choose, send, reset, prepare, progress, error }
}

function sizeLabel(size: number) {
  return size >= 1024 * 1024 ? (size / (1024 * 1024)).toFixed(1) + ' MiB' : Math.ceil(size / 1024) + ' KiB'
}

export function AttachmentPreview({ item, remove }: { item: Selected; remove?: () => void }) {
  const [open, setOpen] = useState(false)
  const url = item.file ? item.url : BASE + item.url
  const kind = item.generated ? 'Grok illustration' : item.kind === 'file' ? 'Reference only'
    : item.kind === 'image' ? 'Photo' : 'Video'
  return (
    <div className="attachment-preview">
      {item.kind === 'image' && <button className="attachment-image" type="button"
        aria-label={`Enlarge ${item.name}`} onClick={() => setOpen(true)}>
        <img src={url} alt={item.name} />
        <ZoomIn size={20} aria-hidden="true" />
      </button>}
      {item.kind === 'video' && <video src={url} aria-label={item.name} controls playsInline muted preload="metadata" />}
      <div className="attachment-meta">
        <div><strong title={item.name}>{item.name}</strong><small>{kind} · {sizeLabel(item.size)}</small></div>
        {(item.kind === 'file' || item.generated) && <a className="icon-button" href={url} download={item.name}
          aria-label={`Download ${item.name}`} title="Download file"><Download size={16} /></a>}
        {remove && <button type="button" className="icon-button" aria-label="Remove attachment"
          title="Remove attachment" onClick={remove}><X size={15} /></button>}
      </div>
      {open && <Modal title={item.name} close={() => setOpen(false)}>
        <img className="attachment-large" src={url} alt={item.name} />
      </Modal>}
    </div>
  )
}

export function AttachmentPicker({ draft, text, disabled, hero, model }: {
  draft: ReturnType<typeof useAttachment>; text: string; disabled: boolean; hero: boolean; model: string
}) {
  const file = useRef<HTMLInputElement>(null)
  const offline = !model || model === 'offline template'
  const blocked = disabled || !!draft.progress
  return (
    <div className="attachment-picker">
      <input ref={file} type="file" aria-label="Attach file" hidden accept={formats.join(',')}
        disabled={blocked} onChange={(event) => {
          const selected = event.target.files?.[0]
          if (selected) draft.choose(selected)
          event.target.value = ''
        }} />
      {draft.item
        ? <AttachmentPreview item={draft.item} remove={blocked ? undefined : () => draft.choose()} />
        : <div className="attachment-tools">
            <button type="button" title={fileHint} disabled={blocked} onClick={() => file.current?.click()}>
              <Paperclip size={14} />Attach file
            </button>
            {hero && <button type="button" disabled={blocked || (!DEMO && (offline || !text.trim()))}
              title={DEMO ? 'Use the café exterior previously drawn by Grok Build' : offline ? 'Requires live Grok' : 'Describe the illustration above. Generating may use credits.'}
              onClick={() => draft.prepare(text.trim())}>
              <Sparkles size={14} />{DEMO ? 'Use sample illustration' : 'Generate illustration'}
            </button>}
          </div>}
      {draft.progress ? <span role="status">{draft.progress}</span>
        : DEMO ? <span>Files stay in this browser.{hero && !draft.item && ' Sample drawn by Grok Build.'}</span>
        : draft.item ? <span>{draft.item.file && 'Uploads on submit. '}Files stay in this room. Grok receives text only.</span>
        : hero && <span>{offline ? 'Illustrations require live Grok.' : 'Grok draws from your text. Generating may use credits.'}</span>}
      {draft.error && <span role="alert">{draft.error}</span>}
    </div>
  )
}
