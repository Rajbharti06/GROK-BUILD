import type { Action, Attachment, Room } from '../api'

export function watch(listener: (state: Room) => void): () => void
export function submit(action: Action & {by?: string; seenVersion: number; seenPlan?: string}): Promise<Room>
export function html(n: number): string
export function attach(input: File | string, signal: AbortSignal): Promise<Attachment>
