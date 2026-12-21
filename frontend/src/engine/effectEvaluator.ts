import type { LightingState } from '../types/monokit'

export interface EvaluatedOutput {
  color: number
  brightness: number
  pan: number
  tilt: number
  angle: number
  length: number
  beamCount: number
  fanAngle: number
  fanRoll: number
  thickness: number
  laserSheet: boolean
  flow: boolean
}

const EPOCH_MS = 1_700_000_000_000.0
const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function floorDiv(a: number, b: number): number {
  return Math.floor(a / b)
}

function floorMod(a: number, b: number): number {
  return ((a % b) + b) % b
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function wrap180(deg: number): number {
  const wrapped = (((deg + 180) % 360) + 360) % 360 - 180
  return wrapped === -180 && deg > 0 ? 180 : wrapped
}

export function hsvToRgb(hDeg: number, s: number, v: number): number {
  const h = (((hDeg % 360) + 360) % 360) / 60
  const c = v * s
  const x = c * (1 - Math.abs((h % 2) - 1))
  let r = 0
  let g = 0
  let b = 0
  if (h < 1) {
    r = c
    g = x
  } else if (h < 2) {
    r = x
    g = c
  } else if (h < 3) {
    g = c
    b = x
  } else if (h < 4) {
    g = x
    b = c
  } else if (h < 5) {
    r = x
    b = c
  } else {
    r = c
    b = x
  }
  const m = v - c
  const ri = clamp(Math.round((r + m) * 255), 0, 255)
  const gi = clamp(Math.round((g + m) * 255), 0, 255)
  const bi = clamp(Math.round((b + m) * 255), 0, 255)
  return (ri << 16) | (gi << 8) | bi
}

export function createEvaluatedOutput(): EvaluatedOutput {
  return {
    color: 0xffffff,
    brightness: 0,
    pan: 0,
    tilt: 0,
    angle: 16,
    length: 22,
    beamCount: 7,
    fanAngle: 60,
    fanRoll: 0,
    thickness: 0.055,
    laserSheet: false,
    flow: false,
  }
}

export function isEffectTimeVarying(state: LightingState): boolean {
  const e = state.effect
  return Boolean(
    e.strobe ||
      e.holdStrobe ||
      e.carouselCount > 0 ||
      e.breathe ||
      e.flow ||
      e.colorMode === 'HSV_GRADIENT' ||
      (e.movement && e.movement !== 'STATIC'),
  )
}

export function evaluateEffectInto(
  state: LightingState,
  timeMs: number,
  out: EvaluatedOutput,
  flowSlotOverride?: number,
  flowCountOverride?: number,
): EvaluatedOutput {
  const effect = state.effect
  const ticks = (timeMs - EPOCH_MS) / 50.0
  const effTick = ticks + (effect.delayTicks || 0)

  let visible = state.enabled || effect.holdStrobe
  if (visible && (effect.strobe || effect.holdStrobe)) {
    const st = effect.holdStrobe ? 1 : Math.max(1, effect.strobeTicks || 1)
    const step = Math.floor(effTick)
    if (floorMod(step, 2 * st) >= st) visible = false
  }
  if (visible && !effect.holdStrobe && effect.carouselCount > 0) {
    const ct = Math.max(1, effect.carouselTicks || 1)
    const slot = floorMod(floorDiv(Math.floor(ticks), ct), effect.carouselCount)
    if (slot !== effect.carouselSlot) visible = false
  }

  const baseIntensity = effect.holdStrobe && state.intensity <= 0.001 ? 1.0 : state.intensity
  let brightness = visible ? baseIntensity : 0

  if (visible && effect.breathe && !effect.holdStrobe) {
    const periodTicks = Math.max(0.3, effect.breathePeriod) * 20.0
    const wave = 0.5 - 0.5 * Math.cos((effTick / periodTicks) * Math.PI * 2)
    const smooth = wave * wave * (3 - 2 * wave)
    brightness *= 0.06 + 0.94 * smooth
  }

  const useFlowOverride =
    effect.flow &&
    effect.flowCount <= 1 &&
    flowSlotOverride !== undefined &&
    flowCountOverride !== undefined
  const flowCount = useFlowOverride ? flowCountOverride : effect.flowCount
  const flowSlot = useFlowOverride ? flowSlotOverride : effect.flowSlot

  let flowPos = 0
  let flowPeriod = 5.0
  const hasFlowRow = effect.flow && flowCount > 1
  if (hasFlowRow) {
    const n = flowCount
    const slot = clamp(flowSlot, 0, n - 1)
    const lit = clamp(effect.flowWidth, 1.0, 12.0)
    const gap = clamp(effect.flowGap, 0.5, 12.0)
    flowPeriod = lit + gap
    const half = (n - 1) * 0.5
    const dir = effect.flowDirection || 'FORWARD'
    if (dir === 'REVERSE') flowPos = n - 1 - slot
    else if (dir === 'CENTER_OUT') flowPos = Math.abs(slot - half)
    else if (dir === 'CENTER_IN') flowPos = half - Math.abs(slot - half)
    else flowPos = slot
  }

  const flowing = visible && effect.flow && !effect.holdStrobe
  if (flowing) {
    const tSec = ticks / 20.0
    const speed = clamp(effect.flowSpeed, 0.5, 20.0)
    if (!hasFlowRow) {
      const pulse = 0.5 - 0.5 * Math.cos(tSec * speed * Math.PI)
      const shaped = Math.pow(pulse * pulse * (3 - 2 * pulse), 0.72)
      brightness *= 0.14 + 0.86 * shaped
    } else {
      const lit = clamp(effect.flowWidth, 1.0, 12.0)
      const gap = clamp(effect.flowGap, 0.5, 12.0)
      const period = lit + gap
      const head = tSec * speed
      const behind = (((head - flowPos) % period) + period) % period
      const ahead = period - behind
      const leadSpan = Math.min(0.55, gap * 0.5)
      const lead = ahead < leadSpan ? Math.pow(smoothstep(leadSpan, 0, ahead), 0.72) : 0
      const tailSpan = Math.min(Math.max(0.55, lit * 0.32), 1.8)
      const core = Math.max(0, lit - tailSpan)
      let tail = 0
      if (behind <= core) {
        tail = 1
      } else if (behind < lit) {
        const u = (behind - core) / Math.max(1e-4, lit - core)
        tail = Math.pow(1 - u * u, 1.35)
      }
      brightness *= Math.max(lead, tail)
    }
  }

  let color = state.color
  if (effect.colorMode === 'HSV_GRADIENT') {
    let spatialOffset = 0
    if (hasFlowRow) {
      const span = Math.max(4.0, Math.min(flowCount, flowPeriod * 2.0))
      spatialOffset = flowPos * (360.0 / span)
    }
    const hue = (((effTick * effect.hsvSpeed - spatialOffset + effect.phase) % 360) + 360) % 360
    color = hsvToRgb(hue, effect.saturation, effect.value)
  }

  let pan = state.pan
  let tilt = state.tilt
  const movement = effect.movement
  if (movement === 'SWING_YAW') {
    pan = wrap180(pan + effect.amplitude * Math.sin(effTick * effect.freq))
  } else if (movement === 'SWING_PITCH') {
    tilt = clamp(tilt + effect.amplitude * Math.sin(effTick * effect.freq), -90, 90)
  } else if (movement === 'ROTATE') {
    const yawRad = pan * DEG2RAD
    const tiltRad = tilt * DEG2RAD
    const ax = Math.sin(yawRad) * Math.cos(tiltRad)
    const ay = Math.sin(tiltRad)
    const az = -Math.cos(yawRad) * Math.cos(tiltRad)

    let ux: number, uy: number, uz: number
    if (Math.abs(ay) < 0.99) {
      ux = az
      uy = 0
      uz = -ax
    } else {
      ux = -ay
      uy = ax
      uz = 0
    }
    const uLen = Math.hypot(ux, uy, uz)
    ux /= uLen
    uy /= uLen
    uz /= uLen
    const vx = ay * uz - az * uy
    const vy = az * ux - ax * uz
    const vz = ax * uy - ay * ux

    const phi = (((effTick * effect.rotateSpeed) % 360 + 360) % 360) * DEG2RAD
    const theta = effect.amplitude * DEG2RAD
    const ct = Math.cos(theta)
    const st = Math.sin(theta)
    const cp = Math.cos(phi)
    const sp = Math.sin(phi)
    let dx = ct * ax + st * (cp * ux + sp * vx)
    let dy = ct * ay + st * (cp * uy + sp * vy)
    let dz = ct * az + st * (cp * uz + sp * vz)
    const dLen = Math.hypot(dx, dy, dz)
    if (dLen > 1e-6) {
      dx /= dLen
      dy /= dLen
      dz /= dLen
      tilt = Math.asin(clamp(dy, -1, 1)) * RAD2DEG
      pan = Math.atan2(dx, -dz) * RAD2DEG
    }
  }

  out.color = color
  out.brightness = brightness
  out.pan = pan
  out.tilt = tilt
  out.angle = state.angle
  out.length = state.length
  out.beamCount = state.beamCount
  out.fanAngle = state.fanAngle
  out.fanRoll = state.fanRoll
  out.thickness = state.thickness
  out.laserSheet = state.laserSheet
  out.flow = flowing
  return out
}

export function evaluateEffect(state: LightingState, timeMs: number): EvaluatedOutput {
  return evaluateEffectInto(state, timeMs, createEvaluatedOutput())
}
