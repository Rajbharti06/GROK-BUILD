// GitHub Pages runs the same room state machine as the Node server. Only this
// build uses local browser storage. Nothing typed or selected goes over the wire.
import { RoomCore, HttpError } from '../../../room/src/core.mjs'
import seed from '../../../room/seed/site.html?raw'
import exterior from '../../../docs/cafe-flora/exterior.svg?raw'
import { imageUrl } from '../images'

// Local files can share a storage origin. Give each downloaded copy its own room.
const name = location.protocol === 'file:' ? 'dispatch-hive-v1-' + location.pathname : 'dispatch-cafe-demo-v1'
const listeners = new Set()
const events = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(name) : null
const urls = new Map()
let visible, memory
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open(name, 1)
  request.onupgradeneeded = () => request.result.createObjectStore('room')
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
}).catch(() => null) // Restricted browsing can still try the flow in a single tab.

async function record(value) {
  const db = await database
  if (!db) {
    if (value) memory = structuredClone(value)
    return structuredClone(memory)
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction('room', value ? 'readwrite' : 'readonly')
    const store = tx.objectStore('room')
    const request = value ? store.put(value, 'cafe') : store.get('cafe')
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(new Error('Browser storage is full or unavailable. Clear site data or use a smaller file.'))
  })
}

class BrowserRoom extends RoomCore {
  constructor(saved) {
    super()
    this.pages = saved?.pages || []
    this.files = saved?.files || new Map()
    this.state = saved?.state
    if (this.state) this.restore()
    else this.reset()
  }
  resetStorage() {
    this.pages = []
    this.files.clear()
    return seed
  }
  writeVersion(n, html) { this.pages[n] = html }
  html(n) { return this.pages[n] }
  persist() {} // One atomic commit per complete action, including all check results.
  attachment(id) {
    if (id == null) return
    const saved = this.files.get(id)
    if (!saved) throw new HttpError(400, 'Please choose the file again.')
    return saved.item
  }
  data() { return { state: this.state, pages: this.pages, files: this.files } }
}

// Never store object URLs. They belong to the tab that issued them.
function view(room) {
  const state = room.snapshot()
  const resolve = item => {
    if (item && room.files.has(item.id)) item.url = urls.get(item.id)
  }
  resolve(state.brief?.attachment)
  for (const pin of state.comments) resolve(pin.attachment)
  return state
}

function apply(room) {
  for (const [id, url] of urls) {
    if (room.files.has(id)) continue
    URL.revokeObjectURL(url)
    urls.delete(id)
  }
  for (const [id, file] of room.files) {
    if (!urls.has(id)) urls.set(id, URL.createObjectURL(file.blob))
  }
  visible = room
  const snapshot = view(room)
  for (const listener of listeners) listener(snapshot)
  return snapshot
}

// Serialize read → validate → save across client and lead tabs. An old tab
// submits the version it actually saw, so the server's stale guard applies.
let queue = Promise.resolve()
function locked(run) {
  const job = queue.then(() => navigator.locks ? navigator.locks.request(name, run) : run())
  queue = job.catch(() => {})
  return job
}

function refresh() {
  return locked(async () => {
    const saved = await record()
    const room = new BrowserRoom(saved)
    if (!saved) await record(room.data())
    apply(room)
  })
}

export function watch(listener) {
  listeners.add(listener)
  const sync = () => refresh().catch(() => {
    if (!visible) apply(new BrowserRoom())
  })
  events?.addEventListener('message', sync)
  window.addEventListener('focus', sync)
  sync()
  return () => {
    listeners.delete(listener)
    events?.removeEventListener('message', sync)
    window.removeEventListener('focus', sync)
  }
}

export function submit(action) {
  return locked(async () => {
    const room = new BrowserRoom(await record())
    try {
      await room.act(action)
      if (room.state.building) {
        await new Promise(resolve => {
          const off = room.onChange(state => {
            if (!state.building) { off(); resolve() }
          })
        })
      }
    } catch (error) {
      if (error instanceof HttpError) error.room = apply(room)
      throw error
    }
    await record(room.data())
    const snapshot = apply(room)
    events?.postMessage('updated')
    return snapshot
  })
}

export function html(n) {
  const page = visible?.html(n)
  if (!page) throw new Error('Review the latest version.')
  // Keep the original seed paths in stored versions and agent checks.
  return page.replace(/url\('\/images\/([^']+)'\)/g, (_, file) =>
    "url('" + new URL(imageUrl(file), location.href).href + "')")
    .replace(/\/room\/cafe\/uploads\/([0-9a-f]{32})/g, (_, id) => urls.get(id) || '')
}

const formats = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'application/pdf', 'text/plain'])

export function attach(input, signal) {
  return locked(async () => {
    signal.throwIfAborted()
    const sample = typeof input === 'string'
    const blob = sample ? new Blob([exterior], { type: 'image/svg+xml' }) : input
    if (!sample && !formats.has(blob.type)) throw new Error('Unsupported file type.')
    if (!blob.size || blob.size > 25 * 1024 * 1024) throw new Error('Choose a file up to 25 MiB.')
    const room = new BrowserRoom(await record())
    let size = blob.size
    for (const file of room.files.values()) size += file.blob.size
    if (room.files.size >= 100 || size > 100 * 1024 * 1024) throw new Error('Reset this demo to free browser storage.')
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('')
    const item = {
      id, name: sample ? 'Grok illustration.svg' : input.name, size: blob.size,
      mime: blob.type, kind: blob.type.startsWith('image/') ? 'image' : blob.type.startsWith('video/') ? 'video' : 'file',
      url: '/room/cafe/uploads/' + id, generated: sample,
    }
    room.files.set(id, { item, blob })
    signal.throwIfAborted()
    await record(room.data())
    apply(room)
    return { ...item, url: urls.get(id) }
  })
}
