import type {
  ClipKeyframe,
  CuePatch,
  LightingState,
  PyroCueState,
  PyroPatch,
  ShowProject,
  TimelineClip,
} from '../types/monokit'

export interface ShowFixtureItem {
  id: string
  name: string
  kind: string
  group: string
  stageId: string
  seq?: number
  x: number
  y: number
  z: number
  state: LightingState
}

export function makeBlackoutBaseState(src?: LightingState): LightingState {
  const eff = src?.effect
  return {
    enabled: false,
    color: src?.color ?? 0xffffff,
    intensity: src?.intensity ?? 1.0,
    pan: src?.pan ?? 0,
    tilt: src?.tilt ?? 0,
    angle: src?.angle ?? 16,
    length: src?.length ?? 28,
    beamCount: src?.beamCount ?? 7,
    fanAngle: src?.fanAngle ?? 60,
    fanRoll: src?.fanRoll ?? 0,
    thickness: src?.thickness ?? 0.0625,
    laserSheet: src?.laserSheet ?? false,
    revision: 0,
    followTarget: src?.followTarget ?? '',
    effect: {
      movement: 'STATIC',
      amplitude: eff?.amplitude ?? 35,
      freq: eff?.freq ?? 0.15,
      rotateSpeed: eff?.rotateSpeed ?? 4,
      colorMode: 'MANUAL',
      hsvSpeed: eff?.hsvSpeed ?? 3,
      phase: eff?.phase ?? 0,
      saturation: eff?.saturation ?? 1,
      value: eff?.value ?? 1,
      strobe: false,
      strobeTicks: eff?.strobeTicks ?? 4,
      holdStrobe: false,
      breathe: false,
      breathePeriod: eff?.breathePeriod ?? 3,
      flow: false,
      flowDirection: eff?.flowDirection ?? 'FORWARD',
      flowSpeed: eff?.flowSpeed ?? 6,
      flowWidth: eff?.flowWidth ?? 3,
      flowGap: eff?.flowGap ?? 2,
      flowSlot: eff?.flowSlot ?? 0,
      flowCount: eff?.flowCount ?? 0,
      delayTicks: eff?.delayTicks ?? 0,
      carouselSlot: eff?.carouselSlot ?? 0,
      carouselCount: eff?.carouselCount ?? 0,
      carouselTicks: eff?.carouselTicks ?? 5,
      instantSwitch: false,
      start: 0,
    },
  }
}

export function createDefaultDraftPatch(): CuePatch {
  return {
    enabled: true,
    color: 0xe59a3c,
    intensity: 1.0,
    pan: 0,
    tilt: 0,
    angle: 16,
    length: 28,
    beamCount: 7,
    fanAngle: 60,
    fanRoll: 0,
    thickness: 0.0625,
    laserSheet: false,
    movement: 'STATIC',
    amplitude: 35,
    freq: 0.15,
    rotateSpeed: 4,
    colorMode: 'MANUAL',
    hsvSpeed: 3,
    phase: 0,
    saturation: 1,
    value: 1,
    strobe: false,
    strobeTicks: 4,
    breathe: false,
    breathePeriod: 3,
    flow: false,
    flowDirection: 'FORWARD',
    flowSpeed: 6,
    flowWidth: 3,
    flowGap: 2,
    followTarget: '',
  }
}

export function cuePatchFromLightingState(st: LightingState): CuePatch {
  const e = st.effect
  return {
    enabled: st.enabled,
    color: st.color & 0xffffff,
    intensity: st.intensity,
    pan: st.pan,
    tilt: st.tilt,
    angle: st.angle,
    length: st.length,
    beamCount: st.beamCount,
    fanAngle: st.fanAngle,
    fanRoll: st.fanRoll,
    thickness: st.thickness,
    laserSheet: st.laserSheet,
    movement: e.movement,
    amplitude: e.amplitude,
    freq: e.freq,
    rotateSpeed: e.rotateSpeed,
    colorMode: e.colorMode,
    hsvSpeed: e.hsvSpeed,
    phase: e.phase,
    saturation: e.saturation,
    value: e.value,
    strobe: e.strobe,
    strobeTicks: e.strobeTicks,
    breathe: e.breathe,
    breathePeriod: e.breathePeriod,
    flow: e.flow,
    flowDirection: e.flowDirection,
    flowSpeed: e.flowSpeed,
    flowWidth: e.flowWidth,
    flowGap: e.flowGap,
    followTarget: st.followTarget ?? '',
  }
}

export function cloneCuePatch(p: CuePatch): CuePatch {
  return { ...p }
}

function easeProgress(t: number, mode: string): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  if (mode === 'step') return 0
  if (mode === 'easeIn') return t * t * t
  if (mode === 'easeOut') {
    const inv = 1 - t
    return 1 - inv * inv * inv
  }
  if (mode === 'easeInOut') {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
  }
  return t
}

export type CuePatchKey = keyof CuePatch

export const KEYFRAME_HIT_TOLERANCE_MS = 40

const KEYFRAME_ELEMENT_GROUPS: readonly { keys: readonly CuePatchKey[]; label: string }[] = [
  { keys: ['staggerTicks'], label: '错峰延迟' },
  { keys: ['enabled'], label: '开关' },
  { keys: ['intensity'], label: '亮度' },
  { keys: ['laserSheet'], label: '激光模式' },
  { keys: ['colorMode'], label: '颜色模式' },
  { keys: ['color'], label: '颜色' },
  { keys: ['hsvSpeed'], label: '渐变速度' },
  { keys: ['phase'], label: '相位' },
  { keys: ['saturation'], label: '饱和度' },
  { keys: ['value'], label: '明度' },
  { keys: ['movement'], label: '运动' },
  { keys: ['pan'], label: '水平角' },
  { keys: ['tilt'], label: '俯仰角' },
  { keys: ['amplitude'], label: '摆幅' },
  { keys: ['freq'], label: '摆速' },
  { keys: ['rotateSpeed'], label: '转速' },
  { keys: ['length'], label: '长度' },
  { keys: ['angle'], label: '扩散角' },
  { keys: ['beamCount'], label: '光束数' },
  { keys: ['fanAngle'], label: '扇角' },
  { keys: ['fanRoll'], label: '扇面旋转' },
  { keys: ['thickness'], label: '线宽' },
  { keys: ['followTarget'], label: '玩家跟随' },
  { keys: ['strobe', 'breathe', 'flow'], label: '亮度模式' },
  { keys: ['breathePeriod'], label: '呼吸周期' },
  { keys: ['strobeTicks'], label: '频闪周期' },
  { keys: ['flowDirection'], label: '流动方向' },
  { keys: ['flowSpeed'], label: '流动速度' },
  { keys: ['flowWidth'], label: '亮段长度' },
  { keys: ['flowGap'], label: '暗段间隔' },
]

export function patchHasAnyKey(patch?: CuePatch): boolean {
  if (!patch) return false
  for (const k of Object.keys(patch) as CuePatchKey[]) {
    if (patch[k] !== undefined) return true
  }
  return false
}

export function patchHasKeys(patch: CuePatch | undefined, keys: readonly CuePatchKey[]): boolean {
  if (!patch || keys.length === 0) return false
  return keys.some((k) => patch[k] !== undefined)
}

export function pickPatchKeys(patch: CuePatch, keys: readonly CuePatchKey[]): CuePatch {
  const out: CuePatch = {}
  for (const k of keys) {
    if (patch[k] !== undefined) {
      ;(out as Record<string, unknown>)[k] = patch[k]
    }
  }
  return out
}

export function omitPatchKeys(patch: CuePatch | undefined, keys: readonly CuePatchKey[]): CuePatch {
  if (!patch) return {}
  const rm = new Set<string>(keys)
  const out: CuePatch = {}
  for (const k of Object.keys(patch) as CuePatchKey[]) {
    if (!rm.has(k) && patch[k] !== undefined) {
      ;(out as Record<string, unknown>)[k] = patch[k]
    }
  }
  return out
}

export function mergePatchFields(base: CuePatch | undefined, incoming: CuePatch | undefined): CuePatch {
  const out: CuePatch = base ? { ...base } : {}
  if (!incoming) return out
  for (const k of Object.keys(incoming) as CuePatchKey[]) {
    if (incoming[k] !== undefined) {
      ;(out as Record<string, unknown>)[k] = incoming[k]
    }
  }
  return out
}

export function collectAnimatedPatchKeys(keyframes: ClipKeyframe[] | undefined): Set<CuePatchKey> {
  const out = new Set<CuePatchKey>()
  if (!keyframes) return out
  for (const kf of keyframes) {
    if (!kf.patch) continue
    for (const k of Object.keys(kf.patch) as CuePatchKey[]) {
      if (kf.patch[k] !== undefined) out.add(k)
    }
  }
  return out
}

export function mergeKeyframesAtSameFrame(
  keyframes: ClipKeyframe[] | undefined,
  toleranceMs = 0,
  preferredId?: string,
): ClipKeyframe[] {
  const sorted = sortKeyframes(keyframes)
  if (sorted.length === 0) return []
  const merged: ClipKeyframe[] = []
  for (const kf of sorted) {
    if (!patchHasAnyKey(kf.patch)) continue
    const prev = merged[merged.length - 1]
    if (prev && Math.abs(kf.offsetMs - prev.offsetMs) <= toleranceMs) {
      const kfWins = preferredId ? kf.id === preferredId : true
      const prevWins = preferredId ? prev.id === preferredId : false
      if (prevWins && !kfWins) {
        merged[merged.length - 1] = {
          ...prev,
          patch: mergePatchFields(kf.patch, prev.patch),
        }
      } else {
        merged[merged.length - 1] = {
          ...prev,
          easing: kf.easing ?? prev.easing,
          patch: mergePatchFields(prev.patch, kf.patch),
        }
      }
    } else {
      merged.push({
        ...kf,
        patch: kf.patch ? cloneCuePatch(kf.patch) : undefined,
      })
    }
  }
  return merged
}

export function summarizeKeyframeElements(patch?: CuePatch): string {
  if (!patch) return '空关键帧'
  const labels: string[] = []
  for (const g of KEYFRAME_ELEMENT_GROUPS) {
    if (g.keys.some((k) => patch[k] !== undefined)) {
      labels.push(g.label)
    }
  }
  if (labels.length === 0) return '空关键帧'
  if (labels.length >= 16) return '全部参数'
  if (labels.length <= 4) return labels.join('、')
  return `${labels.slice(0, 3).join('、')} 等 ${labels.length} 项`
}

export function sortKeyframes(keyframes: ClipKeyframe[] | undefined): ClipKeyframe[] {
  if (!keyframes || keyframes.length === 0) return []
  return [...keyframes].sort((a, b) => a.offsetMs - b.offsetMs)
}

function evalChannel<T>(
  cur: T,
  kfs: ClipKeyframe[],
  localMs: number,
  defaultEasing: string,
  getter: (p: CuePatch) => T | undefined,
  interp: (a: T, b: T, t: number) => T,
): T {
  let firstVal: T | undefined
  let prevVal: T | undefined
  let prevMs = 0
  let prevEasing = ''
  let nextVal: T | undefined
  let nextMs = 0

  for (let i = 0; i < kfs.length; i++) {
    const kf = kfs[i]
    const v = kf.patch ? getter(kf.patch) : undefined
    if (v === undefined) continue
    if (firstVal === undefined) {
      firstVal = v
    }
    if (kf.offsetMs <= localMs) {
      prevVal = v
      prevMs = kf.offsetMs
      prevEasing = kf.easing ?? ''
    } else {
      nextVal = v
      nextMs = kf.offsetMs
      break
    }
  }

  if (firstVal === undefined) return cur
  if (prevVal === undefined) return firstVal
  if (nextVal === undefined) return prevVal
  const span = nextMs - prevMs
  if (span <= 0) return nextVal
  const segT = (localMs - prevMs) / span
  const t = easeProgress(segT, prevEasing || defaultEasing)
  return interp(prevVal, nextVal, t)
}

function evalChannelOpt<T>(
  kfs: ClipKeyframe[],
  localMs: number,
  defaultEasing: string,
  getter: (p: CuePatch) => T | undefined,
  interp: (a: T, b: T, t: number) => T,
): T | undefined {
  let firstVal: T | undefined
  let prevVal: T | undefined
  let prevMs = 0
  let prevEasing = ''
  let nextVal: T | undefined
  let nextMs = 0

  for (let i = 0; i < kfs.length; i++) {
    const kf = kfs[i]
    const v = kf.patch ? getter(kf.patch) : undefined
    if (v === undefined) continue
    if (firstVal === undefined) {
      firstVal = v
    }
    if (kf.offsetMs <= localMs) {
      prevVal = v
      prevMs = kf.offsetMs
      prevEasing = kf.easing ?? ''
    } else {
      nextVal = v
      nextMs = kf.offsetMs
      break
    }
  }

  if (firstVal === undefined) return undefined
  if (prevVal === undefined) return firstVal
  if (nextVal === undefined) return prevVal
  const span = nextMs - prevMs
  if (span <= 0) return nextVal
  const segT = (localMs - prevMs) / span
  const t = easeProgress(segT, prevEasing || defaultEasing)
  return interp(prevVal, nextVal, t)
}

const interpBool = (a: boolean, b: boolean, t: number): boolean => (t >= 1 ? b : t < 0.5 ? a : b)
const interpStr = (a: string, b: string, t: number): string => (t >= 0.5 ? b : a)
const interpInt = (a: number, b: number, t: number): number => Math.round(lerp(a, b, t))

function resolveKeyframePatch(
  kfs: ClipKeyframe[],
  localMs: number,
  defaultEasing: string,
): CuePatch | null {
  if (kfs.length === 0) return null
  const out: CuePatch = {}
  let hasAny = false
  const set = <K extends keyof CuePatch>(key: K, val: CuePatch[K]) => {
    if (val !== undefined) {
      out[key] = val
      hasAny = true
    }
  }
  set('enabled', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.enabled, interpBool))
  set('color', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.color, lerpColor))
  set('intensity', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.intensity, lerp))
  set('pan', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.pan, lerpAngle))
  set('tilt', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.tilt, lerp))
  set('angle', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.angle, lerp))
  set('length', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.length, lerp))
  set('beamCount', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.beamCount, interpInt))
  set('fanAngle', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.fanAngle, lerp))
  set('fanRoll', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.fanRoll, lerp))
  set('thickness', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.thickness, lerp))
  set('laserSheet', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.laserSheet, interpBool))
  set('followTarget', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.followTarget, interpStr))
  set('movement', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.movement, interpStr))
  set('amplitude', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.amplitude, lerp))
  set('freq', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.freq, lerp))
  set('rotateSpeed', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.rotateSpeed, lerp))
  set('colorMode', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.colorMode, interpStr))
  set('hsvSpeed', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.hsvSpeed, lerp))
  set('phase', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.phase, lerp))
  set('saturation', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.saturation, lerp))
  set('value', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.value, lerp))
  set('strobe', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.strobe, interpBool))
  set('strobeTicks', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.strobeTicks, interpInt))
  set('breathe', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.breathe, interpBool))
  set('breathePeriod', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.breathePeriod, lerp))
  set('flow', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.flow, interpBool))
  set('flowDirection', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.flowDirection, interpStr))
  set('flowSpeed', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.flowSpeed, lerp))
  set('flowWidth', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.flowWidth, lerp))
  set('flowGap', evalChannelOpt(kfs, localMs, defaultEasing, (p) => p.flowGap, lerp))
  return hasAny ? out : null
}

function applyResolvedPatch(base: LightingState, p: CuePatch): LightingState {
  return {
    ...base,
    enabled: p.enabled !== undefined ? p.enabled : base.enabled,
    color: p.color !== undefined ? p.color : base.color,
    intensity: p.intensity !== undefined ? p.intensity : base.intensity,
    pan: p.pan !== undefined ? p.pan : base.pan,
    tilt: p.tilt !== undefined ? p.tilt : base.tilt,
    angle: p.angle !== undefined ? p.angle : base.angle,
    length: p.length !== undefined ? p.length : base.length,
    beamCount: p.beamCount !== undefined ? p.beamCount : base.beamCount,
    fanAngle: p.fanAngle !== undefined ? p.fanAngle : base.fanAngle,
    fanRoll: p.fanRoll !== undefined ? p.fanRoll : base.fanRoll,
    thickness: p.thickness !== undefined ? p.thickness : base.thickness,
    laserSheet: p.laserSheet !== undefined ? p.laserSheet : base.laserSheet,
    followTarget: p.followTarget !== undefined ? p.followTarget : base.followTarget,
    effect: {
      ...base.effect,
      movement: p.movement !== undefined ? p.movement : base.effect.movement,
      amplitude: p.amplitude !== undefined ? p.amplitude : base.effect.amplitude,
      freq: p.freq !== undefined ? p.freq : base.effect.freq,
      rotateSpeed: p.rotateSpeed !== undefined ? p.rotateSpeed : base.effect.rotateSpeed,
      colorMode: p.colorMode !== undefined ? p.colorMode : base.effect.colorMode,
      hsvSpeed: p.hsvSpeed !== undefined ? p.hsvSpeed : base.effect.hsvSpeed,
      phase: p.phase !== undefined ? p.phase : base.effect.phase,
      saturation: p.saturation !== undefined ? p.saturation : base.effect.saturation,
      value: p.value !== undefined ? p.value : base.effect.value,
      strobe: p.strobe !== undefined ? p.strobe : base.effect.strobe,
      strobeTicks: p.strobeTicks !== undefined ? p.strobeTicks : base.effect.strobeTicks,
      breathe: p.breathe !== undefined ? p.breathe : base.effect.breathe,
      breathePeriod: p.breathePeriod !== undefined ? p.breathePeriod : base.effect.breathePeriod,
      flow: p.flow !== undefined ? p.flow : base.effect.flow,
      flowDirection: p.flowDirection !== undefined ? p.flowDirection : base.effect.flowDirection,
      flowSpeed: p.flowSpeed !== undefined ? p.flowSpeed : base.effect.flowSpeed,
      flowWidth: p.flowWidth !== undefined ? p.flowWidth : base.effect.flowWidth,
      flowGap: p.flowGap !== undefined ? p.flowGap : base.effect.flowGap,
    },
  }
}

function applyClipAt(
  base: LightingState,
  clip: TimelineClip,
  localMs: number,
  rawT: number,
  preSortedKfs?: ClipKeyframe[],
): LightingState {
  const out = applyCuePatch(base, clip.startPatch, clip.endPatch, rawT, clip.easing)
  const kfs = preSortedKfs ?? sortKeyframes(clip.keyframes)
  if (kfs.length === 0) {
    return out
  }
  const kp = resolveKeyframePatch(kfs, localMs, clip.easing || 'easeInOut')
  return kp ? applyResolvedPatch(out, kp) : out
}

export function evaluateClipPatchAt(clip: TimelineClip, localMs: number): CuePatch {
  const rawT =
    clip.durationMs <= 0 ? 1 : Math.max(0, Math.min(1, localMs / clip.durationMs))
  const state = applyClipAt(makeBlackoutBaseState(), clip, localMs, rawT)
  return cuePatchFromLightingState(state)
}

export function evaluateClipStaggerAt(
  clip: TimelineClip,
  localMs: number,
  preSortedKfs?: ClipKeyframe[],
): number {
  const base = Math.max(0, Math.min(40, Math.round(clip.staggerTicks ?? 0)))
  const kfs = preSortedKfs ?? sortKeyframes(clip.keyframes)
  if (kfs.length === 0) return base
  const defEasing = clip.easing || 'easeInOut'
  const val = evalChannel(base, kfs, localMs, defEasing, (p) => p.staggerTicks, interpInt)
  return Math.max(0, Math.min(40, Math.round(val)))
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a
  while (d > 180) d -= 360
  while (d < -180) d += 360
  return a + d * t
}

function lerpColor(c1: number, c2: number, t: number): number {
  const r1 = (c1 >> 16) & 255
  const g1 = (c1 >> 8) & 255
  const b1 = c1 & 255
  const r2 = (c2 >> 16) & 255
  const g2 = (c2 >> 8) & 255
  const b2 = c2 & 255
  const r = Math.max(0, Math.min(255, Math.round(lerp(r1, r2, t))))
  const g = Math.max(0, Math.min(255, Math.round(lerp(g1, g2, t))))
  const b = Math.max(0, Math.min(255, Math.round(lerp(b1, b2, t))))
  return (r << 16) | (g << 8) | b
}

export function applyCuePatch(
  base: LightingState,
  start?: CuePatch,
  end?: CuePatch,
  rawT = 1,
  easing = 'easeInOut',
): LightingState {
  if (!start && !end) return base
  const s = start ?? end!
  const e = end ?? start!
  const t = easeProgress(rawT, easing)

  const pickBool = (cur: boolean, a?: boolean, b?: boolean): boolean => {
    if (b !== undefined && t >= 1) return b
    if (a !== undefined && b !== undefined) return t < 0.5 ? a : b
    if (a !== undefined) return a
    if (b !== undefined) return b
    return cur
  }
  const pickStr = (cur: string, a?: string, b?: string): string => {
    if (b !== undefined && t >= 0.5) return b
    if (a !== undefined) return a
    if (b !== undefined) return b
    return cur
  }
  const interpN = (cur: number, a?: number, b?: number): number => {
    const va = a !== undefined ? a : cur
    const vb = b !== undefined ? b : va
    return lerp(va, vb, t)
  }
  const interpI = (cur: number, a?: number, b?: number): number => Math.round(interpN(cur, a, b))

  const nextColor =
    s.color !== undefined || e.color !== undefined
      ? lerpColor(s.color ?? base.color, e.color ?? s.color ?? base.color, t)
      : base.color
  const nextPan =
    s.pan !== undefined || e.pan !== undefined
      ? lerpAngle(s.pan ?? base.pan, e.pan ?? s.pan ?? base.pan, t)
      : base.pan

  return {
    ...base,
    enabled: pickBool(base.enabled, s.enabled, e.enabled),
    color: nextColor,
    intensity: interpN(base.intensity, s.intensity, e.intensity),
    pan: nextPan,
    tilt: interpN(base.tilt, s.tilt, e.tilt),
    angle: interpN(base.angle, s.angle, e.angle),
    length: interpN(base.length, s.length, e.length),
    beamCount: interpI(base.beamCount, s.beamCount, e.beamCount),
    fanAngle: interpN(base.fanAngle, s.fanAngle, e.fanAngle),
    fanRoll: interpN(base.fanRoll, s.fanRoll, e.fanRoll),
    thickness: interpN(base.thickness, s.thickness, e.thickness),
    laserSheet: pickBool(base.laserSheet, s.laserSheet, e.laserSheet),
    followTarget: pickStr(base.followTarget ?? '', s.followTarget, e.followTarget),
    effect: {
      ...base.effect,
      movement: pickStr(base.effect.movement, s.movement, e.movement),
      amplitude: interpN(base.effect.amplitude, s.amplitude, e.amplitude),
      freq: interpN(base.effect.freq, s.freq, e.freq),
      rotateSpeed: interpN(base.effect.rotateSpeed, s.rotateSpeed, e.rotateSpeed),
      colorMode: pickStr(base.effect.colorMode, s.colorMode, e.colorMode),
      hsvSpeed: interpN(base.effect.hsvSpeed, s.hsvSpeed, e.hsvSpeed),
      phase: interpN(base.effect.phase, s.phase, e.phase),
      saturation: interpN(base.effect.saturation, s.saturation, e.saturation),
      value: interpN(base.effect.value, s.value, e.value),
      strobe: pickBool(base.effect.strobe, s.strobe, e.strobe),
      strobeTicks: interpI(base.effect.strobeTicks, s.strobeTicks, e.strobeTicks),
      breathe: pickBool(base.effect.breathe, s.breathe, e.breathe),
      breathePeriod: interpN(base.effect.breathePeriod, s.breathePeriod, e.breathePeriod),
      flow: pickBool(base.effect.flow, s.flow, e.flow),
      flowDirection: pickStr(base.effect.flowDirection, s.flowDirection, e.flowDirection),
      flowSpeed: interpN(base.effect.flowSpeed, s.flowSpeed, e.flowSpeed),
      flowWidth: interpN(base.effect.flowWidth, s.flowWidth, e.flowWidth),
      flowGap: interpN(base.effect.flowGap, s.flowGap, e.flowGap),
    },
  }
}

export function supportsMotion(kind?: string): boolean {
  return kind === 'profile' || kind === 'follow' || kind === 'laser'
}

interface IndexedPyroCue {
  id: string
  startMs: number
  endMs: number
  hold: boolean
  patch?: PyroPatch
}

interface IndexedEvalClip {
  clip: TimelineClip
  endMs: number
  targets: string[]
  sortedKfs: ClipKeyframe[]
}

interface ProjectEvalIndex {
  durationMs: number
  buckets: IndexedEvalClip[][]
  extraTargetIds: string[]
  pyroCues: IndexedPyroCue[]
}

const projectEvalIndexCache = new WeakMap<ShowProject, ProjectEvalIndex>()

function getProjectEvalIndex(project: ShowProject): ProjectEvalIndex {
  const cached = projectEvalIndexCache.get(project)
  if (cached) return cached

  let dur = Math.max(1000, project.durationMs || 60000)
  const trackOrder = new Map<string, number>()
  const trackMap = new Map<string, ShowProject['tracks'][number]>()
  const extraSet = new Set<string>()
  for (let i = 0; i < project.tracks.length; i++) {
    const tr = project.tracks[i]
    trackOrder.set(tr.id, i)
    trackMap.set(tr.id, tr)
    if (tr.kind === 'fixture' && tr.targetIds) {
      for (const id of tr.targetIds) extraSet.add(id)
    }
  }

  const patchClips: IndexedEvalClip[] = []
  const pyroCues: IndexedPyroCue[] = []
  for (let i = 0; i < project.clips.length; i++) {
    const c = project.clips[i]
    const tr = trackMap.get(c.trackId)
    if (c.kind === 'pyro') {
      if (c.muted || tr?.kind !== 'pyro' || tr.muted) continue
      const ids = c.targetIds?.length ? c.targetIds : tr.targetIds ?? []
      const stagger = Math.max(0, c.staggerTicks ?? 0) * 50
      const hold = c.pyroAction === 'hold' && c.durationMs > 0
      ids.forEach((id, index) => {
        const startMs = Math.min(project.durationMs, Math.max(0, c.startMs + index * stagger))
        const endMs = Math.min(project.durationMs, startMs + c.durationMs)
        if (!hold || endMs > startMs) pyroCues.push({ id, startMs, endMs, hold, patch: c.pyroPatch })
      })
      continue
    }
    if (c.kind !== 'patch' || tr?.kind === 'pyro') continue
    if (c.targetIds) {
      for (const id of c.targetIds) extraSet.add(id)
    }
    if (tr?.muted || c.muted) continue
    const endMs = c.startMs + Math.max(10, c.durationMs)
    if (endMs > dur) dur = endMs
    const targets = c.targetIds && c.targetIds.length > 0 ? c.targetIds : tr?.targetIds ?? []
    if (targets.length === 0) continue
    patchClips.push({
      clip: c,
      endMs,
      targets,
      sortedKfs: sortKeyframes(c.keyframes),
    })
  }

  patchClips.sort((a, b) => {
    const ta = trackOrder.get(a.clip.trackId) ?? 0
    const tb = trackOrder.get(b.clip.trackId) ?? 0
    if (ta !== tb) return ta - tb
    if (a.clip.startMs !== b.clip.startMs) return a.clip.startMs - b.clip.startMs
    return a.clip.id < b.clip.id ? -1 : a.clip.id > b.clip.id ? 1 : 0
  })

  const bucketCount = Math.floor(dur / 1000) + 2
  const buckets: IndexedEvalClip[][] = Array.from({ length: bucketCount }, () => [])
  for (let i = 0; i < patchClips.length; i++) {
    const item = patchClips[i]
    const s = Math.max(0, Math.floor(item.clip.startMs / 1000))
    const e = Math.min(bucketCount - 1, Math.floor(item.endMs / 1000))
    for (let b = s; b <= e; b++) {
      buckets[b].push(item)
    }
  }

  const idx: ProjectEvalIndex = {
    durationMs: dur,
    buckets,
    pyroCues: pyroCues.sort((a, b) => a.startMs - b.startMs),
    extraTargetIds: Array.from(extraSet),
  }
  projectEvalIndexCache.set(project, idx)
  return idx
}

export function evaluatePyroCuesAt(
  project: ShowProject,
  timeMs: number,
  kinds = project.pyroKinds,
): Record<string, PyroCueState> {
  const cues: Record<string, PyroCueState> = {}
  const holds = new Map<string, { startMs: number; patch?: PyroPatch }>()
  const holdStops = new Map<string, number>()
  for (const { id, startMs, endMs, hold, patch } of getProjectEvalIndex(project).pyroCues) {
    if (startMs > timeMs) break
    if (!hold) {
      if (timeMs <= startMs + 350) {
        cues[id] = { active: true, mode: 'fire', triggerId: startMs, patch }
      }
    } else if ((kinds?.[id] ?? project.pyroKinds?.[id]) === 'firework_launcher') {
      const pulseMs = startMs + Math.floor((timeMs - startMs) / 1000) * 1000
      if (pulseMs < endMs && timeMs <= pulseMs + 350) {
        cues[id] = { active: true, mode: 'fire', triggerId: pulseMs, patch }
      }
    } else {
      holds.set(id, { startMs, patch })
      if (endMs <= timeMs) holdStops.set(id, Math.max(endMs, holdStops.get(id) ?? -1))
    }
  }
  for (const [id, info] of holds) {
    if (info.startMs >= (holdStops.get(id) ?? -1)) {
      cues[id] = { active: true, mode: 'hold', patch: info.patch }
    }
  }
  return cues
}

export function evaluatePyroActiveAt(
  project: ShowProject,
  timeMs: number,
  kinds = project.pyroKinds,
): Record<string, boolean> {
  const cues = evaluatePyroCuesAt(project, timeMs, kinds)
  const active: Record<string, boolean> = {}
  for (const [id, cue] of Object.entries(cues)) {
    if (cue.active) active[id] = true
  }
  return active
}

interface FixtureEvalCache {
  kindById: Map<string, string>
  seqById: Map<string, number>
  blackoutById: Map<string, LightingState>
}

const fixtureEvalCache = new WeakMap<ShowFixtureItem[], FixtureEvalCache>()
const baseStatesBlackoutCache = new WeakMap<Record<string, LightingState>, Map<string, LightingState>>()
const DEFAULT_BLACKOUT_STATE: LightingState = makeBlackoutBaseState()

function getFixtureEvalCache(fixtures: ShowFixtureItem[]): FixtureEvalCache {
  const cached = fixtureEvalCache.get(fixtures)
  if (cached) return cached
  const kindById = new Map<string, string>()
  const seqById = new Map<string, number>()
  const blackoutById = new Map<string, LightingState>()
  for (let i = 0; i < fixtures.length; i++) {
    const f = fixtures[i]
    kindById.set(f.id, f.kind)
    if (f.seq !== undefined) seqById.set(f.id, f.seq)
    blackoutById.set(f.id, makeBlackoutBaseState(f.state))
  }
  const entry: FixtureEvalCache = { kindById, seqById, blackoutById }
  fixtureEvalCache.set(fixtures, entry)
  return entry
}

function getBaseStatesBlackout(baseStates: Record<string, LightingState>): Map<string, LightingState> {
  const cached = baseStatesBlackoutCache.get(baseStates)
  if (cached) return cached
  const map = new Map<string, LightingState>()
  for (const id in baseStates) {
    if (!Object.prototype.hasOwnProperty.call(baseStates, id)) continue
    map.set(id, makeBlackoutBaseState(baseStates[id]))
  }
  baseStatesBlackoutCache.set(baseStates, map)
  return map
}

export function evaluateShowProjectAt(
  project: ShowProject,
  timeMs: number,
  fixtures: ShowFixtureItem[],
): Record<string, LightingState> {
  const index = getProjectEvalIndex(project)
  const fxCache = getFixtureEvalCache(fixtures)
  const out: Record<string, LightingState> = {}
  const projKinds = project.fixtureKinds

  for (const [id, st] of fxCache.blackoutById) {
    out[id] = st
  }
  if (project.baseStates) {
    const baseBlackout = getBaseStatesBlackout(project.baseStates)
    for (const [id, st] of baseBlackout) {
      if (!out[id]) out[id] = st
    }
  }
  for (let i = 0; i < index.extraTargetIds.length; i++) {
    const id = index.extraTargetIds[i]
    if (!out[id]) out[id] = DEFAULT_BLACKOUT_STATE
  }

  const bIdx = Math.max(0, Math.min(index.buckets.length - 1, Math.floor(timeMs / 1000)))
  const bucket = index.buckets[bIdx]
  for (let bi = 0; bi < bucket.length; bi++) {
    const { clip: c, endMs, targets, sortedKfs } = bucket[bi]
    const atEndEdge = timeMs >= project.durationMs && endMs >= project.durationMs
    if (timeMs < c.startMs || (timeMs >= endMs && !atEndEdge)) continue

    const localMs = timeMs - c.startMs
    const staggerTicks = evaluateClipStaggerAt(c, localMs, sortedKfs)
    const rawT = c.durationMs <= 0 ? 1 : Math.max(0, Math.min(1, localMs / c.durationMs))
    const kfPatch = sortedKfs.length > 0 ? resolveKeyframePatch(sortedKfs, localMs, c.easing || 'easeInOut') : null
    for (let idx = 0; idx < targets.length; idx++) {
      const id = targets[idx]
      const base = out[id] ?? DEFAULT_BLACKOUT_STATE
      let next = applyCuePatch(base, c.startPatch, c.endPatch, rawT, c.easing)
      if (kfPatch) {
        next = applyResolvedPatch(next, kfPatch)
      }
      const seq = fxCache.seqById.get(id) ?? idx
      const kind = fxCache.kindById.get(id) ?? projKinds?.[id]
      next.effect = {
        ...next.effect,
        delayTicks: staggerTicks > 0 ? seq * staggerTicks : 0,
        ...(kind && !supportsMotion(kind) ? { movement: 'STATIC' } : {}),
      }
      out[id] = next
    }
  }
  return out
}

export function evaluateStagingDraft(
  draft: CuePatch,
  selectedIds: string[],
  fixtures: ShowFixtureItem[],
  staggerTicks = 0,
): Record<string, LightingState> {
  const out: Record<string, LightingState> = {}
  const sel = new Set(selectedIds)
  let selIdx = 0
  for (const f of fixtures) {
    const base = makeBlackoutBaseState(f.state)
    if (!sel.has(f.id)) {
      out[f.id] = base
      continue
    }
    const next = applyCuePatch(base, draft, draft, 1, 'linear')
    const seq = f.seq ?? selIdx
    selIdx++
    next.effect = {
      ...next.effect,
      delayTicks: staggerTicks > 0 ? seq * staggerTicks : 0,
      ...(f.kind && !supportsMotion(f.kind) ? { movement: 'STATIC' } : {}),
    }
    out[f.id] = next
  }
  return out
}

const AUTO_SUMMARY_LABEL_RE =
  /^\d+盏(?:\s*·\s*(?:熄灭|常亮|左右扫|上下扫|旋转|光幕|HSV渐变|流动|呼吸|频闪))+$/

export function isAutoSummaryLabel(label: string): boolean {
  return AUTO_SUMMARY_LABEL_RE.test(label.trim())
}

export function summarizePatchLabel(patch: CuePatch, count: number, includeMotion = true): string {
  if (patch.enabled === false) return `${count}盏 · 熄灭`
  const parts: string[] = [`${count}盏`]
  if (includeMotion) {
    if (patch.movement === 'SWING_YAW') parts.push('左右扫')
    else if (patch.movement === 'SWING_PITCH') parts.push('上下扫')
    else if (patch.movement === 'ROTATE') parts.push('旋转')
  }
  if (patch.laserSheet) parts.push('光幕')
  if (patch.colorMode === 'HSV_GRADIENT') parts.push('HSV渐变')
  if (patch.flow) parts.push('流动')
  else if (patch.breathe) parts.push('呼吸')
  else if (patch.strobe) parts.push('频闪')
  if (parts.length === 1) parts.push('常亮')
  return parts.join(' · ')
}
