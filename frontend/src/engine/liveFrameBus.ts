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

function lightingStatesEqual(a: LightingState, b: LightingState): boolean {
  if (
    a.enabled !== b.enabled ||
    a.color !== b.color ||
    a.intensity !== b.intensity ||
    a.pan !== b.pan ||
    a.tilt !== b.tilt ||
    a.angle !== b.angle ||
    a.length !== b.length ||
    a.beamCount !== b.beamCount ||
    a.fanAngle !== b.fanAngle ||
    a.fanRoll !== b.fanRoll ||
    a.thickness !== b.thickness ||
    a.laserSheet !== b.laserSheet ||
    a.revision !== b.revision ||
    a.followTarget !== b.followTarget
  ) {
    return false
  }
  const ea = a.effect
  const eb = b.effect
  if (ea === eb) return true
  return (
    ea.movement === eb.movement &&
    ea.amplitude === eb.amplitude &&
    ea.freq === eb.freq &&
    ea.rotateSpeed === eb.rotateSpeed &&
    ea.colorMode === eb.colorMode &&
    ea.hsvSpeed === eb.hsvSpeed &&
    ea.phase === eb.phase &&
    ea.saturation === eb.saturation &&
    ea.value === eb.value &&
    ea.strobe === eb.strobe &&
    ea.strobeTicks === eb.strobeTicks &&
    ea.holdStrobe === eb.holdStrobe &&
    ea.breathe === eb.breathe &&
    ea.breathePeriod === eb.breathePeriod &&
    ea.flow === eb.flow &&
    ea.flowDirection === eb.flowDirection &&
    ea.flowSpeed === eb.flowSpeed &&
    ea.flowWidth === eb.flowWidth &&
    ea.flowGap === eb.flowGap &&
    ea.flowSlot === eb.flowSlot &&
    ea.flowCount === eb.flowCount &&
    ea.delayTicks === eb.delayTicks &&
    ea.carouselSlot === eb.carouselSlot &&
    ea.carouselCount === eb.carouselCount &&
    ea.carouselTicks === eb.carouselTicks &&
    ea.instantSwitch === eb.instantSwitch &&
    ea.streamSmooth === eb.streamSmooth &&
    ea.start === eb.start
  )
}

export const liveFrameBus = {
  publishUdpFrame(frame: UdpFramePayload) {
    if (frame.reset) {
      this.clearUdp()
      return
    }
    latestUdpServerTimeMs = frame.serverTimeMs
    let changed = false
    const updates = frame.updates
    for (const id in updates) {
      if (!Object.prototype.hasOwnProperty.call(updates, id)) continue
      const st = updates[id]
      const previous = latestUdpMap.get(id)
      if (previous && lightingStatesEqual(previous, st)) continue
      latestUdpMap.set(id, st)
      changed = true
    }
    if (changed) udpStateVersion++
    for (const fn of udpListeners) {
      fn(frame)
    }
  },

  clearUdp() {
    if (latestUdpMap.size === 0 && latestUdpServerTimeMs === 0) return
    latestUdpMap.clear()
    latestUdpServerTimeMs = 0
    udpStateVersion++
    const frame: UdpFramePayload = {
      serverTimeMs: 0,
      connected: false,
      updates: {},
      reset: true,
    }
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
      const changes = ev.changes
      for (const id in changes) {
        if (!Object.prototype.hasOwnProperty.call(changes, id)) continue
        latestShowStates[id] = changes[id]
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
