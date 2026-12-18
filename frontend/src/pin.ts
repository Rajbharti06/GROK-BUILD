// frontend/src/pin.ts: turn a click on the preview into {section, row} for a comment.
//
// Render a version like this (React):
//   <div className="frame-wrap" style={{ position: 'relative' }}>
//     <iframe ref={frameRef} sandbox="allow-same-origin" srcDoc={html} title={`v${n}`} />
//     {pinMode && <div className="pin-overlay" style={{ position: 'absolute', inset: 0, cursor: 'crosshair' }}
//                      onClick={(e) => onPin(pinTarget(frameRef.current!, e.clientX, e.clientY))} />}
//   </div>
//
// sandbox="allow-same-origin" WITHOUT allow-scripts: the agent-written page can't run code,
// but the parent can read its DOM. Never add allow-scripts next to allow-same-origin.
// Clicks inside an iframe don't reach the parent, which is why pin mode uses a transparent overlay.

import type { SectionId } from './api'

const SECTIONS: SectionId[] = ['hero', 'hours', 'menu', 'booking']

export function pinTarget(frame: HTMLIFrameElement, clientX: number, clientY: number):
  { section: SectionId; row: string | null; x: number; y: number } | null {
  const doc = frame.contentDocument
  if (!doc) return null
  const box = frame.getBoundingClientRect()
  const x = clientX - box.left
  const y = clientY - box.top
  const el = doc.elementFromPoint(x, y)
  const id = el?.closest('section[id]')?.id as SectionId | undefined
  if (!id || !SECTIONS.includes(id)) return null
  const row = el?.closest('tr')?.querySelector('th')?.textContent?.trim() ?? null
  // x/y are for drawing the pin marker only; the server stores section + row.
  return { section: id, row, x: (x / box.width) * 100, y: (y / box.height) * 100 }
}
