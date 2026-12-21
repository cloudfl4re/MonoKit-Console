import type {
  LightingState,
  PyroAction,
  PyroCueState,
  PyroPatch,
  ShowFrameEvent,
  UdpFramePayload,
} from '../types/monokit'

type UdpListener = (frame: UdpFramePayload) => void
type ShowFrameListener = (ev: ShowFrameEvent) => void
type ShowTimeListener = (timeMs: number, playing: boolean, reset?: boolean) => void
type LocalPyroListener = (ids: string[], mode: PyroAction, active: boolean, patch?: PyroPatch) => void

const udpListeners = new Set<UdpListener>()
const showFrameListeners = new Set<ShowFrameListener>()
const showTimeListeners = new Set<ShowTimeListener>()
const localPyroListeners = new Set<LocalPyroListener>()

const latestUdpMap = new Map<string, LightingState>()
let latestUdpServerTimeMs = 0
let udpStateVersion = 0

let latestShowStates: Record<string, LightingState> = {}
let latestPyroActive: Record<string, boolean> = {}
let latestPyroCues: Record<string, PyroCueState> = {}
let latestShowTimeMs = 0
let latestShowPlaying = false

function sameFields<T extends object>(previous: T, next: T, ignoredKey?: keyof T): boolean {
  const keys = Object.keys(next) as (keyof T)[]
  return keys.length === Object.keys(previous).length &&
    keys.every((key) => key === ignoredKey || previous[key] === next[key])
}

export const liveFrameBus = {
  publishUdpFrame(frame: UdpFramePayload) {
    latestUdpServerTimeMs = frame.serverTimeMs
    let changed = false
    for (const [id, st] of Object.entries(frame.updates)) {
      const previous = latestUdpMap.get(id)
      if (previous && sameFields(previous, st, 'effect') && sameFields(previous.effect, st.effect)) continue
      latestUdpMap.set(id, st)
      changed = true
    }
    if (changed) udpStateVersion++
    for (const fn of udpListeners) {
      fn(frame)
    }
  },

  publishShowFrame(ev: ShowFrameEvent) {
    latestShowTimeMs = ev.timeMs
    latestShowPlaying = ev.playing
    latestPyroActive = ev.pyroActive ?? {}
    latestPyroCues = ev.pyroCues ?? {}
    if (ev.reset) {
      latestShowStates = ev.changes ? { ...ev.changes } : {}
    } else if (ev.changes) {
      for (const [id, st] of Object.entries(ev.changes)) {
        latestShowStates[id] = st
      }
    }
    for (const fn of showFrameListeners) {
      fn(ev)
    }
    for (const fn of showTimeListeners) {
      fn(ev.timeMs, ev.playing, ev.reset)
    }
  },

  publishShowTime(timeMs: number, playing: boolean) {
    latestShowTimeMs = timeMs
    latestShowPlaying = playing
    for (const fn of showTimeListeners) {
      fn(timeMs, playing)
    }
  },

  publishLocalShowPreview(
    states: Record<string, LightingState>,
    timeMs: number,
    playing = false,
    pyroActive: Record<string, boolean> = {},
    pyroCues?: Record<string, PyroCueState>,
  ) {
    latestShowStates = states
    latestPyroActive = pyroActive
    latestPyroCues = pyroCues ?? {}
    latestShowTimeMs = timeMs
    latestShowPlaying = playing
    const ev: ShowFrameEvent = {
      reset: true,
      playing,
      timeMs,
      changes: states,
      pyroActive,
      pyroCues,
    }
    for (const fn of showFrameListeners) {
      fn(ev)
    }
  },

  publishLocalPyroTrigger(ids: string[], mode: PyroAction, active: boolean, patch?: PyroPatch) {
    for (const fn of localPyroListeners) {
      fn(ids, mode, active, patch)
    }
  },

  getLatestUdpState(id: string): LightingState | undefined {
    return latestUdpMap.get(id)
  },

  getUdpStateVersion(): number {
    return udpStateVersion
  },

  getUdpSnapshot(): { serverTimeMs: number; map: Map<string, LightingState> } {
    return { serverTimeMs: latestUdpServerTimeMs, map: latestUdpMap }
  },

  getShowSnapshot(): {
    states: Record<string, LightingState>
    pyroActive: Record<string, boolean>
    pyroCues: Record<string, PyroCueState>
    timeMs: number
    playing: boolean
  } {
    return {
      states: latestShowStates,
      pyroActive: latestPyroActive,
      pyroCues: latestPyroCues,
      timeMs: latestShowTimeMs,
      playing: latestShowPlaying,
    }
  },

  subscribeLocalPyro(fn: LocalPyroListener): () => void {
    localPyroListeners.add(fn)
    return () => {
      localPyroListeners.delete(fn)
    }
  },

  subscribeUdp(fn: UdpListener): () => void {
    udpListeners.add(fn)
    return () => {
      udpListeners.delete(fn)
    }
  },

  subscribeShowFrame(fn: ShowFrameListener): () => void {
    showFrameListeners.add(fn)
    return () => {
      showFrameListeners.delete(fn)
    }
  },

  subscribeShowTime(fn: ShowTimeListener): () => void {
    showTimeListeners.add(fn)
    return () => {
      showTimeListeners.delete(fn)
    }
  },
}
