import type { ClipKeyframe, CuePatch, LightingState, ShowProject, TimelineClip } from '../types/monokit'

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

export function sortKeyframes(keyframes: ClipKeyframe[] | undefined): ClipKeyframe[] {
  if (!keyframes || keyframes.length === 0) return []
  return [...keyframes].sort((a, b) => a.offsetMs - b.offsetMs)
}

function applyClipAt(
  base: LightingState,
  clip: TimelineClip,
  localMs: number,
  rawT: number,
): LightingState {
  const kfs = sortKeyframes(clip.keyframes)
  if (kfs.length === 0) {
    return applyCuePatch(base, clip.startPatch, clip.endPatch, rawT, clip.easing)
  }
  if (kfs.length === 1 || localMs <= kfs[0].offsetMs) {
    return applyCuePatch(base, kfs[0].patch, kfs[0].patch, 1, 'linear')
  }
  const last = kfs[kfs.length - 1]
  if (localMs >= last.offsetMs) {
    return applyCuePatch(base, last.patch, last.patch, 1, 'linear')
  }
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i]
    const b = kfs[i + 1]
    if (localMs >= a.offsetMs && localMs <= b.offsetMs) {
      const span = b.offsetMs - a.offsetMs
      if (span <= 0) {
        return applyCuePatch(base, b.patch, b.patch, 1, 'linear')
      }
      const segT = (localMs - a.offsetMs) / span
      const mode = a.easing ?? clip.easing ?? 'easeInOut'
      return applyCuePatch(base, a.patch, b.patch, segT, mode)
    }
  }
  return applyCuePatch(base, last.patch, last.patch, 1, 'linear')
}

export function evaluateClipPatchAt(clip: TimelineClip, localMs: number): CuePatch {
  const rawT =
    clip.durationMs <= 0 ? 1 : Math.max(0, Math.min(1, localMs / clip.durationMs))
  const state = applyClipAt(makeBlackoutBaseState(), clip, localMs, rawT)
  return cuePatchFromLightingState(state)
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

export function isPanelFixtureKind(kind?: string): boolean {
  return kind === 'q7' || kind === 'line'
}

export function evaluateShowProjectAt(
  project: ShowProject,
  timeMs: number,
  fixtures: ShowFixtureItem[],
): Record<string, LightingState> {
  const out: Record<string, LightingState> = {}
  const kindById = new Map<string, string>()
  const seqById = new Map<string, number>()
  for (const [id, kind] of Object.entries(project.fixtureKinds ?? {})) {
    kindById.set(id, kind)
  }
  for (const f of fixtures) {
    kindById.set(f.id, f.kind)
    if (f.seq !== undefined) seqById.set(f.id, f.seq)
    out[f.id] = makeBlackoutBaseState(f.state)
  }
  for (const [id, st] of Object.entries(project.baseStates)) {
    if (!out[id]) out[id] = makeBlackoutBaseState(st)
  }
  for (const tr of project.tracks) {
    for (const id of tr.targetIds ?? []) {
      if (!out[id]) out[id] = makeBlackoutBaseState()
    }
  }
  for (const c of project.clips) {
    for (const id of c.targetIds ?? []) {
      if (!out[id]) out[id] = makeBlackoutBaseState()
    }
  }

  const trackOrder = new Map<string, number>()
  const trackMap = new Map<string, ShowProject['tracks'][number]>()
  project.tracks.forEach((tr, idx) => {
    trackOrder.set(tr.id, idx)
    trackMap.set(tr.id, tr)
  })

  const clips = [...project.clips].sort((a, b) => {
    const ta = trackOrder.get(a.trackId) ?? 0
    const tb = trackOrder.get(b.trackId) ?? 0
    if (ta !== tb) return ta - tb
    if (a.startMs !== b.startMs) return a.startMs - b.startMs
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })

  for (const c of clips) {
    const tr = trackMap.get(c.trackId)
    if (tr?.muted) continue
    if (c.kind !== 'patch') continue
    const endMs = c.startMs + Math.max(10, c.durationMs)
    const atEndEdge = timeMs >= project.durationMs && endMs >= project.durationMs
    if (timeMs < c.startMs || (timeMs >= endMs && !atEndEdge)) continue

    const localMs = timeMs - c.startMs
    const targets = c.targetIds && c.targetIds.length > 0 ? c.targetIds : tr?.targetIds ?? []
    const staggerTicks = c.staggerTicks ?? 0
    const rawT = c.durationMs <= 0 ? 1 : Math.max(0, Math.min(1, localMs / c.durationMs))
    for (let idx = 0; idx < targets.length; idx++) {
      const id = targets[idx]
      const base = out[id] ?? makeBlackoutBaseState()
      const next = applyClipAt(base, c, localMs, rawT)
      const seq = seqById.get(id) ?? idx
      next.effect = {
        ...next.effect,
        delayTicks: staggerTicks > 0 ? seq * staggerTicks : 0,
        ...(isPanelFixtureKind(kindById.get(id)) ? { movement: 'STATIC' } : {}),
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
      ...(isPanelFixtureKind(f.kind) ? { movement: 'STATIC' } : {}),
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
