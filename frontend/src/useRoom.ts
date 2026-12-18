// frontend/src/useRoom.ts: live room state over Server-Sent Events. Replace state on every event; never merge.
import { useEffect, useState } from 'react'
import { BASE, DEMO, ROOM, type Room } from './api'

export function useRoom() {
  const [room, setRoom] = useState<Room | null>(null)
  const [online, setOnline] = useState(false)

  useEffect(() => {
    if (DEMO) {
      let close: (() => void) | undefined
      let disposed = false
      import('./pages/room.mjs').then(({ watch }) => {
        if (!disposed) close = watch(state => { setRoom(state); setOnline(true) })
      }).catch(() => setOnline(false))
      return () => { disposed = true; close?.() }
    }
    let es: EventSource | null = null
    let retry: number | undefined
    let stopped = false
    const connect = () => {
      es = new EventSource(`${BASE}/room/${ROOM}/events`)
      es.addEventListener('room', (e) => {
        setRoom(JSON.parse((e as MessageEvent<string>).data) as Room)
        setOnline(true)
      })
      es.onerror = () => {
        es?.close()
        setOnline(false)
        if (!stopped) retry = window.setTimeout(connect, 2000)
      }
    }
    connect()
    return () => { stopped = true; es?.close(); window.clearTimeout(retry) }
  }, [])

  // setRoom is exposed so a POST reply (the new room) can be shown before the SSE event lands.
  return { room, setRoom, online }
}
