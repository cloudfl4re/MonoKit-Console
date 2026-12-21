import * as THREE from 'three'
import type { EvaluatedOutput } from './effectEvaluator'

export interface OpticsSpec {
  pivot: [number, number, number]
  neutralTilt: number
  emitters: [number, number, number][]
}

export const DEFAULT_OPTICS: Record<string, OpticsSpec> = {
  profile: { pivot: [0, 0.5277777777777778, 0], neutralTilt: -90, emitters: [[0, 0.9043402777777777, 0]] },
  follow: { pivot: [0, 0.5277777777777778, 0], neutralTilt: -90, emitters: [[0, 0.906, 0]] },
  laser: { pivot: [0, 0.35, 0], neutralTilt: 0, emitters: [[0, 0.35, -0.4040625]] },
  q7: { pivot: [0, 0.375, 0.0234375], neutralTilt: 0, emitters: [[0, 0.375, -0.15]] },
  line: {
    pivot: [0, 0.14154411764705882, 0],
    neutralTilt: -90,
    emitters: [
      [-0.4154, 0.2449, 0],
      [-0.277, 0.2449, 0],
      [-0.1385, 0.2449, 0],
      [0, 0.2449, 0],
      [0.1385, 0.2449, 0],
      [0.277, 0.2449, 0],
      [0.4154, 0.2449, 0],
    ],
  },
}

export const PLACEMENT = {
  LASER_WALL_DY: 0.15,
  LASER_WALL_DZ: 0.047,
  LASER_CEILING_DY: 0.197,
  Q7_CENTER_Y: 0.2852,
  Q7_PIVOT_Y: 0.375,
  Q7_WALL_DY: 0.125,
  Q7_WALL_DZ: 0.1016,
  Q7_CEILING_DY: 0.25,
  LINE_CENTER_Y: 0.1319,
  LINE_PIVOT_Y: 0.141544,
  LINE_MIDDLE_DY: 0.3585,
  LINE_TOP_DY: 0.7426,
  LINE_WALL_DZ: 0.3649,
  LINE_CEILING_DY: 0.7233,
  LINE_VERT_SHIFT: 0.3585,
}

const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function facingBlockYawDegrees(facing: string): number {
  switch (facing) {
    case 'east':
      return -90
    case 'south':
      return 180
    case 'west':
      return 90
    default:
      return 0
  }
}

export function opticsYawDegrees(facing: string, pan: number): number {
  switch (facing) {
    case 'east':
      return pan + 90
    case 'south':
      return pan + 180
    case 'west':
      return pan + 270
    default:
      return pan
  }
}

export function beamDirection(facing: string, pan: number, tilt: number, out = new THREE.Vector3()): THREE.Vector3 {
  const yaw = opticsYawDegrees(facing, pan) * DEG2RAD
  const t = tilt * DEG2RAD
  out.set(Math.sin(yaw) * Math.cos(t), Math.sin(t), -Math.cos(yaw) * Math.cos(t)).normalize()
  return out
}

export interface ArticulationAngles {
  pan: number
  tilt: number
}

const SCRATCH_ART: ArticulationAngles = { pan: 0, tilt: 0 }

export function computeArticulationInto(
  mount: string,
  pan: number,
  tilt: number,
  neutralTilt: number,
  out: ArticulationAngles,
): void {
  if (mount === 'ceiling') {
    out.pan = -pan
    out.tilt = neutralTilt - tilt
    return
  }
  if (mount === 'wall') {
    if (Math.abs(pan) < 1e-4 && Math.abs(tilt) < 1e-4) {
      out.pan = 0
      out.tilt = 0
      return
    }
    const pr = pan * DEG2RAD
    const tr = tilt * DEG2RAD
    const dx = Math.sin(pr) * Math.cos(tr)
    const dy = Math.sin(tr)
    const dz = -Math.cos(pr) * Math.cos(tr)
    if (Math.abs(dy) < 1e-4) {
      out.pan = -90
      out.tilt = Math.atan2(dx, -dz) * RAD2DEG
      return
    }
    if (Math.abs(dx) < 1e-4) {
      out.pan = 0
      out.tilt = Math.atan2(dy, -dz) * RAD2DEG
      return
    }
    out.pan = Math.atan2(-dx, dy) * RAD2DEG
    out.tilt = Math.acos(clamp(-dz, -1, 1)) * RAD2DEG
    return
  }
  out.pan = pan
  out.tilt = neutralTilt + tilt
}

export function computeArticulation(
  mount: string,
  pan: number,
  tilt: number,
  neutralTilt: number,
): [number, number] {
  computeArticulationInto(mount, pan, tilt, neutralTilt, SCRATCH_ART)
  return [SCRATCH_ART.pan, SCRATCH_ART.tilt]
}

export function computeEmitterWorldOrigin(
  kind: string,
  facing: string,
  mount: string,
  bx: number,
  by: number,
  bz: number,
  state: EvaluatedOutput,
  optics: OpticsSpec,
  emitterIdx = 0,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const source = optics.emitters[emitterIdx] ?? optics.emitters[0] ?? [0, 0.5, 0]
  const pivot = optics.pivot

  if (mount === 'floor') {
    const pan = kind === 'laser' ? 0 : state.pan
    const tiltDeg = (kind === 'laser' ? 0 : state.tilt) + optics.neutralTilt
    const tiltRad = tiltDeg * DEG2RAD
    const lx = source[0]
    const ly = (source[1] - pivot[1]) * Math.cos(tiltRad) - (source[2] - pivot[2]) * Math.sin(tiltRad) + pivot[1]
    const lz = (source[1] - pivot[1]) * Math.sin(tiltRad) + (source[2] - pivot[2]) * Math.cos(tiltRad) + pivot[2]
    const yaw = -opticsYawDegrees(facing, pan) * DEG2RAD
    return out.set(
      bx + 0.5 + lx * Math.cos(yaw) + lz * Math.sin(yaw),
      by + ly,
      bz + 0.5 - lx * Math.sin(yaw) + lz * Math.cos(yaw),
    )
  }

  let fx: number, fy: number, fz: number
  if (kind === 'laser') {
    const tiltRad = optics.neutralTilt * DEG2RAD
    const lx = source[0]
    const ly = (source[1] - pivot[1]) * Math.cos(tiltRad) - (source[2] - pivot[2]) * Math.sin(tiltRad) + pivot[1]
    const lz = (source[1] - pivot[1]) * Math.sin(tiltRad) + (source[2] - pivot[2]) * Math.cos(tiltRad) + pivot[2]
    fx = lx
    if (mount === 'wall') {
      fy = ly + PLACEMENT.LASER_WALL_DY
      fz = lz + PLACEMENT.LASER_WALL_DZ
    } else {
      fy = ly + PLACEMENT.LASER_CEILING_DY
      fz = lz
    }
  } else {
    computeArticulationInto(mount, state.pan, state.tilt, optics.neutralTilt, SCRATCH_ART)
    const artPan = SCRATCH_ART.pan
    const artTilt = SCRATCH_ART.tilt
    const tiltRad = artTilt * DEG2RAD
    const lx = source[0]
    const ly = (source[1] - pivot[1]) * Math.cos(tiltRad) - (source[2] - pivot[2]) * Math.sin(tiltRad) + pivot[1]
    const lz = (source[1] - pivot[1]) * Math.sin(tiltRad) + (source[2] - pivot[2]) * Math.cos(tiltRad) + pivot[2]
    const panRad = -artPan * DEG2RAD
    const mx = lx * Math.cos(panRad) + lz * Math.sin(panRad)
    const my = ly
    const mz = -lx * Math.sin(panRad) + lz * Math.cos(panRad)
    if (mount === 'wall') {
      fx = mx
      fy = 0.5 + mz
      fz = 0.5 - my
    } else {
      fx = -mx
      fy = 1.0 - my
      fz = mz
    }
  }

  const yaw = -opticsYawDegrees(facing, 0) * DEG2RAD
  return out.set(
    bx + 0.5 + fx * Math.cos(yaw) + fz * Math.sin(yaw),
    by + fy,
    bz + 0.5 - fx * Math.sin(yaw) + fz * Math.cos(yaw),
  )
}

export function applySnapTransform(
  group: THREE.Object3D,
  kind: string,
  facing: string,
  mount: string,
  slot: string,
  vertical: boolean,
  bx: number,
  by: number,
  bz: number,
) {
  group.position.set(0, 0, 0)
  group.rotation.set(0, 0, 0)

  const DEG = Math.PI / 180

  if (kind === 'truss' || kind === 'truss_vertical') {
    if (facing === 'up' || facing === 'down' || kind === 'truss_vertical') {
      group.position.set(bx + 0.5, by + (facing === 'down' ? -3.0 : 0.0), bz + 0.5)
    } else {
      group.position.set(bx + 0.5, by, bz + 0.5)
      group.rotation.y = facingBlockYawDegrees(facing) * DEG
    }
    return
  }

  if (kind === 'truss_1' || kind === 'truss_2' || kind === 'truss_3') {
    const len = kind === 'truss_1' ? 1 : kind === 'truss_2' ? 2 : 3
    if (facing === 'up' || facing === 'down') {
      group.position.set(bx + 0.5, by + (facing === 'down' ? 0.5 - (len - 1) : 0.5), bz + 0.5)
      const inner = new THREE.Group()
      inner.rotation.z = 90 * DEG
      const shift = new THREE.Group()
      shift.position.set(0, -0.5, 0)
      return { root: group, mountNode: shift, inner, isNested: true }
    }
    group.position.set(bx + 0.5, by, bz + 0.5)
    group.rotation.y = facingBlockYawDegrees(facing) * DEG
    return
  }

  if (kind === 'truss_corner') {
    group.position.set(bx + 0.5, by, bz + 0.5)
    group.rotation.y = facingBlockYawDegrees(facing) * DEG
    return
  }

  // Standard fixture
  group.position.set(bx + 0.5, by, bz + 0.5)
  group.rotation.y = facingBlockYawDegrees(facing) * DEG
  void mount
  void slot
  void vertical
}
