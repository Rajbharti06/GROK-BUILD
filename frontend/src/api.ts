// Server builds always use the shared room. The Pages build runs a separate
// browser room and never connects to someone else's laptop.
export const DEMO = import.meta.env.MODE === 'pages'

export type Who = 'client' | 'lead'
export type CheckStatus = 'pass' | 'fail' | 'pending'
export type SectionId = 'hero' | 'hours' | 'menu' | 'booking'
export type CheckKind = 'text_in_section' | 'link_target_exists' | 'element_exists' | 'unchanged' | 'safe_markup' | 'section_theme' | 'hero_media'
export const heroThemes = ['green', 'blue', 'rose', 'amber', 'plum', 'classic'] as const

export interface Attachment {
  id: string; name: string; kind: 'image' | 'video' | 'file'; mime: string
  size: number; url: string; generated?: boolean
}
export interface Expect {
  row?: string; value?: string; forbid?: string; href?: string; label?: string; rows?: string[]
  theme?: typeof heroThemes[number]; mediaId?: string; mediaKind?: 'image' | 'video' | 'illustration' | 'original'
}
export interface Restore { version: number; field: string; mode: 'undo' | 'redo' | 'restore' }
export interface Task { id: string; text: string; section: 'hours' | 'hero'; label: string; expectation: Expect & { kind: CheckKind }; restore?: Restore }
export interface Check {
  id: string; from: string; label: string; kind: CheckKind; section: string; expect: Expect
  status: CheckStatus; lastRun: number | null; message?: string
  supersededBy?: string; supersedes?: string; change?: { from: string; to: string }
}
export interface Version {
  n: number; parent: number | null; by: string; at: string; source?: string; note?: string
  tasks?: string[]; checks: Record<string, CheckStatus>; forComment?: string | null; restores?: Restore[]
}
export interface Comment {
  id: string; version: number; section: SectionId; row: string | null; text: string; by: string; at: string
  status: 'open' | 'dispatched' | 'resolved' | 'closed'; resolvedIn?: number; closedBy?: string; needsHuman?: string; attachment?: Attachment
}
export interface Activity {
  at: string; agent: 'Planner' | 'Builder' | 'Argus' | 'Fixer' | 'Client' | 'Lead' | 'System'
  text: string; tone: 'info' | 'ok' | 'bad'; source?: string; forComment?: string | null
}
export interface Plan {
  status: 'proposed' | 'approved' | 'built' | 'failed'; tasks: Task[]; source: string; at?: string
  outOfScope?: string | null; forComment?: string | null; reviewer?: string; approvedBy?: string; checkIds?: string[]; version?: number
}
export interface Room {
  id: string; venue: string; clientName: string; leadName: string; model: string
  waitingOn: 'client' | 'lead' | 'agents' | 'nobody'; building: boolean; current: number
  brief: { text: string; by: string; at: string; attachment?: Attachment } | null
  plannerReply?: { text: string; source: string; kind: 'clarify' | 'error'; forComment?: string | null } | null
  versions: Version[]; plan: Plan | null; checks: Check[]; comments: Comment[]
  approvals: { version: number; by: string; at: string }[]; activity: Activity[]
  lastFailure?: { at: string; checks: { id: string; message: string }[] } | null
}

export type Action =
  | { type: 'request'; text: string; attachmentId?: string }
  | { type: 'edit_plan'; taskId: string; value: string }
  | { type: 'approve_plan'; reviewer?: string }
  | { type: 'comment'; version: number; section: SectionId; row?: string | null; text: string; attachmentId?: string }
  | { type: 'edit_comment'; commentId: string; text: string; attachmentId?: string | null }
  | { type: 'dispatch_comment'; commentId: string; seenText: string; seenAttachmentId: string | null }
  | { type: 'close_comment'; commentId: string; seenText: string; seenAttachmentId: string | null }
  | { type: 'discard_plan' }
  | { type: 'approve_version'; version: number }
  | { type: 'retry' }
  | { type: 'reset' }

// '' when the room server serves the built app, or when Vite proxies /room (see vite.config.ts).
export const BASE: string = DEMO ? '' : import.meta.env.VITE_ROOM_URL ?? ''
export const ROOM = 'cafe'

/** Generation is a separate, explicit action. Uploads send just the file bytes to this room. */
export async function createAttachment(input: File | string, signal: AbortSignal): Promise<Attachment> {
  if (DEMO) return (await import('./pages/room.mjs')).attach(input, signal)
  const generate = typeof input === 'string'
  const path = generate ? 'generate' : `uploads?name=${encodeURIComponent(input.name)}`
  const response = await fetch(`${BASE}/room/${ROOM}/${path}`, {
    method: 'POST', signal,
    headers: { 'content-type': generate ? 'application/json' : input.type },
    body: generate ? JSON.stringify({ type: 'generate', text: input }) : input,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.id || !data.url) {
    throw new Error(data?.error || (generate ? 'Couldn’t generate the illustration.' : 'Upload failed. Try again.'))
  }
  return data
}

export function whoFromUrl(): Who {
  const role = new URLSearchParams(location.search).get('as')
  return role === 'client' || (DEMO && role !== 'lead') ? 'client' : 'lead'
}

export class RoomError extends Error {
  constructor(message: string, public status: number, public room: Room | null) { super(message) }
}

/** The server rejects stale versions and plans, even when two leads edit the same version. */
export async function act(room: Room | null, who: Who, action: Action): Promise<Room> {
  const by = who === 'client' ? room?.clientName : room?.leadName
  const seenPlan = ['edit_plan', 'approve_plan', 'retry', 'discard_plan'].includes(action.type) ? room?.plan?.at : undefined
  const body = { ...action, by, seenVersion: room?.current ?? 0, seenPlan }
  if (DEMO) {
    try {
      return await (await import('./pages/room.mjs')).submit(body)
    } catch (error) {
      if (error instanceof Error && 'status' in error && 'room' in error) {
        throw new RoomError(error.message, Number(error.status), error.room as Room)
      }
      throw error
    }
  }
  const res = await fetch(`${BASE}/room/${ROOM}/actions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new RoomError(json.error || res.statusText, res.status, json.room ?? null)
  return json as Room
}

/** Version HTML is immutable once written, so cache it by number + timestamp. */
const pages = new Map<string, string>()
export async function versionHtml(v: Version): Promise<string> {
  if (DEMO) return (await import('./pages/room.mjs')).html(v.n)
  const key = `${v.n}@${v.at}`
  if (!pages.has(key)) {
    const res = await fetch(`${BASE}/room/${ROOM}/v/${v.n}`)
    if (!res.ok) throw new Error(`v${v.n}: ${res.status}`)
    pages.set(key, await res.text())
  }
  return pages.get(key)!
}

/** Plain-language line for a check, e.g. "Sunday closing time · 14:00 → 16:00". */
export function checkLabel(c: Check): string {
  if (c.kind === 'text_in_section' && c.change) {
    const [a1, a2] = c.change.from.split('–'), [b1, b2] = c.change.to.split('–')
    if (a1 === b1) return `${c.expect.row} closing time · ${a2} → ${b2}`
    if (a2 && a2 === b2) return `${c.expect.row} opening time · ${a1} → ${b1}`
    return `${c.expect.row} hours · ${c.change.from} → ${c.change.to}`
  }
  if (c.kind === 'text_in_section') return `${c.expect.row} hours · ${c.expect.value}`
  if (c.kind === 'section_theme' && c.expect.theme) return `Hero theme · ${c.expect.theme}`
  if (c.kind === 'hero_media' && c.expect.mediaKind) {
    const labels = { image: 'Photo', video: 'Video', illustration: 'Grok illustration', original: 'Original image' }
    return `Hero background · ${labels[c.expect.mediaKind]}`
  }
  if (c.kind === 'link_target_exists') {
    const target = c.expect.href?.replace(/^#/, '')
    if (!target) return c.label
    return `“${c.expect.label}” goes to the ${target === 'hours' ? 'opening hours' : target} section`
  }
  if (c.kind === 'unchanged') return 'Menu and weekday hours unchanged'
  if (c.kind === 'safe_markup') return 'No hidden code or outside links'
  return c.label
}
