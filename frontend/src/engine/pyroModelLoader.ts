import * as THREE from 'three'
import { stageColors } from '../theme/tokens'
import type { PyroKind } from '../types/monokit'

export const PYRO_TRIPLE_SPACING =
  (0.68 * (8 - 2.73 + 1.34 * Math.sin((22.5 * Math.PI) / 180))) / 16
export const PYRO_TRIPLE_DROP =
  (0.68 * (14 - 11.81 - 1.34 * Math.cos((22.5 * Math.PI) / 180))) / 16

interface RawPyroModel {
  kind: PyroKind
  hasPan: boolean
  pivot: [number, number, number]
  muzzle: [number, number, number]
  parts: {
    base?: number[]
    pan?: number[]
    head?: number[]
  }
}

interface CachedPyroAssets {
  hasPan: boolean
  pivot: [number, number, number]
  muzzle: [number, number, number]
  baseGeo: THREE.BufferGeometry | null
  panGeo: THREE.BufferGeometry | null
  headGeo: THREE.BufferGeometry | null
  idleMat: THREE.MeshLambertMaterial
  activeMat: THREE.MeshLambertMaterial
}

export interface PyroPoseSpec {
  mount: 'floor' | 'wall' | 'ceiling'
  facing: string
  yaw: number
  tilt: number
}

export interface PyroArticulation {
  mountRot: THREE.Quaternion
  baseLocalYawDeg: number
  panLocalYawDeg: number
  headLocalTiltDeg: number
}

export interface PyroMuzzleWorld {
  origin: THREE.Vector3
  axis: THREE.Vector3
  side: THREE.Vector3
  wingSide: THREE.Vector3
  transverse: THREE.Vector3
}

export interface PyroRig {
  id: string
  kind: PyroKind
  root: THREE.Group
  mountGroup: THREE.Group
  basePivot: THREE.Group
  panPivot: THREE.Group
  headPivot: THREE.Group
  meshes: THREE.Mesh[]
  selectionBox: THREE.LineSegments
  assets: CachedPyroAssets
  lit: boolean
}

const DEG = Math.PI / 180
const AXIS_X = new THREE.Vector3(1, 0, 0)
const AXIS_Y = new THREE.Vector3(0, 1, 0)

const PYRO_PIVOTS: Record<PyroKind, [number, number, number]> = {
  flame_jet: [0.5, 8.05 / 16, 0.5],
  triple_flame_jet: [0.5, 8.95 / 16, 0.5],
  spark_fountain: [0.5, 8.85 / 16, 0.5],
  smoke_jet: [0.5, 14.3 / 16, 0.5],
  confetti_cannon: [0.5, 11.85 / 16, 5.55 / 16],
  firework_launcher: [0.5, 9.05 / 16, 0.5],
}

const PYRO_MUZZLES: Record<PyroKind, [number, number, number]> = {
  flame_jet: [8.18 / 16, 14.1 / 16, 0.5],
  triple_flame_jet: [0.5, 12.88 / 16, 0.5],
  spark_fountain: [0.5, 13.01 / 16, 0.5],
  smoke_jet: [0.5, 26.09 / 16, 0.5],
  confetti_cannon: [0.5, 24.43 / 16, 5.55 / 16],
  firework_launcher: [0.5, 13.24 / 16, 0.5],
}

const ASSET_CACHE = new Map<PyroKind, Promise<CachedPyroAssets>>()
let sharedSelectGeo: THREE.EdgesGeometry | null = null
let sharedSelectMat: THREE.LineBasicMaterial | null = null

export function normalizePyroMount(raw?: string): 'floor' | 'wall' | 'ceiling' {
  const m = raw?.toLowerCase()
  if (m === 'wall' || m === 'ceiling') return m
  return 'floor'
}

export function resolvePyroPose(
  kind: PyroKind,
  raw?: { mount?: string; facing?: string; yaw?: number; tilt?: number },
): PyroPoseSpec {
  const mount = normalizePyroMount(raw?.mount)
  const facing = raw?.facing?.toLowerCase() || 'south'
  const yaw = typeof raw?.yaw === 'number' && Number.isFinite(raw.yaw) ? raw.yaw : facingToYRot(facing)
  const defaultTilt =
    mount === 'wall' ? 90 : mount === 'ceiling' ? 180 : kind === 'confetti_cannon' ? 45 : 0
  const tilt = typeof raw?.tilt === 'number' && Number.isFinite(raw.tilt) ? raw.tilt : defaultTilt
  return { mount, facing, yaw, tilt }
}

export function facingToYRot(facing?: string): number {
  switch (facing?.toLowerCase()) {
    case 'west':
      return 90
    case 'north':
      return 180
    case 'east':
      return 270
    case 'south':
    default:
      return 0
  }
}

export function yawToFacingYRot(yaw: number): number {
  const norm = ((yaw % 360) + 360) % 360
  if (norm >= 45 && norm < 135) return 90
  if (norm >= 135 && norm < 225) return 180
  if (norm >= 225 && norm < 315) return 270
  return 0
}

export function articulatePyro(kind: PyroKind, pose: PyroPoseSpec): PyroArticulation {
  const baseYaw = pose.facing ? facingToYRot(pose.facing) : yawToFacingYRot(pose.yaw)
  const fixedBase = kind !== 'confetti_cannon'
  if (pose.mount === 'floor') {
    const pan = 180 - pose.yaw
    return {
      mountRot: new THREE.Quaternion(),
      baseLocalYawDeg: fixedBase ? 180 - baseYaw : pan,
      panLocalYawDeg: pan,
      headLocalTiltDeg: -pose.tilt,
    }
  }
  if (pose.mount === 'ceiling') {
    const mountRot = new THREE.Quaternion().setFromAxisAngle(AXIS_X, Math.PI)
    return {
      mountRot,
      baseLocalYawDeg: fixedBase ? baseYaw : pose.yaw,
      panLocalYawDeg: pose.yaw,
      headLocalTiltDeg: -(180 - pose.tilt),
    }
  }
  // WALL mount — exact port of MonoPyro DevicePose.articulate(WALL)
  const qY = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, (180 - baseYaw) * DEG)
  const qX = new THREE.Quaternion().setFromAxisAngle(AXIS_X, -90 * DEG)
  const mountRot = qY.multiply(qX)
  const heading = pose.yaw * DEG
  const inclination = pose.tilt * DEG
  const localDir = new THREE.Vector3(
    -Math.sin(heading) * Math.sin(inclination),
    Math.cos(inclination),
    Math.cos(heading) * Math.sin(inclination),
  ).applyQuaternion(mountRot.clone().invert())
  const localTilt = Math.acos(Math.max(-1, Math.min(1, localDir.y))) / DEG
  const horiz = Math.hypot(localDir.x, localDir.z)
  const localPan = horiz > 1e-5 ? Math.atan2(-localDir.x, -localDir.z) / DEG : 0
  return {
    mountRot,
    baseLocalYawDeg: fixedBase ? 0 : localPan,
    panLocalYawDeg: localPan,
    headLocalTiltDeg: -localTilt,
  }
}

export function computePyroMuzzleWorld(
  kind: PyroKind,
  pose: PyroPoseSpec,
  blockX: number,
  blockY: number,
  blockZ: number,
): PyroMuzzleWorld {
  const art = articulatePyro(kind, pose)
  const pv = PYRO_PIVOTS[kind] ?? [0.5, 0.5, 0.5]
  const mz = PYRO_MUZZLES[kind] ?? [0.5, 0.85, 0.5]
  const qTilt = new THREE.Quaternion().setFromAxisAngle(AXIS_X, art.headLocalTiltDeg * DEG)
  const qPan = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, art.panLocalYawDeg * DEG)

  const v = new THREE.Vector3(mz[0] - pv[0], mz[1] - pv[1], mz[2] - pv[2])
  v.applyQuaternion(qTilt)
  v.add(new THREE.Vector3(pv[0] - 0.5, pv[1], pv[2] - 0.5))
  v.applyQuaternion(qPan)
  v.add(new THREE.Vector3(0, -0.5, 0))
  v.applyQuaternion(art.mountRot)
  v.add(new THREE.Vector3(blockX + 0.5, blockY + 0.5, blockZ + 0.5))

  const yawRad = pose.yaw * DEG
  const tiltRad = pose.tilt * DEG
  const axis = new THREE.Vector3(
    -Math.sin(yawRad) * Math.sin(tiltRad),
    Math.cos(tiltRad),
    Math.cos(yawRad) * Math.sin(tiltRad),
  ).normalize()
  const side = new THREE.Vector3(Math.cos(yawRad), 0, Math.sin(yawRad)).normalize()
  const wingSide = new THREE.Vector3(1, 0, 0)
    .applyQuaternion(qTilt)
    .applyQuaternion(qPan)
    .applyQuaternion(art.mountRot)
    .normalize()
  const transverse = new THREE.Vector3()
    .crossVectors(kind === 'triple_flame_jet' ? wingSide : side, axis)
    .normalize()
  if (transverse.lengthSq() < 1e-6) {
    transverse.set(0, 0, 1)
  }
  return { origin: v, axis, side, wingSide, transverse }
}

function buildQuadGeometry(flat: number[] | undefined): THREE.BufferGeometry | null {
  if (!flat || flat.length < 32) return null
  const vertCount = Math.floor(flat.length / 8)
  const quadCount = Math.floor(vertCount / 4)
  if (quadCount === 0) return null

  const positions = new Float32Array(quadCount * 4 * 3)
  const uvs = new Float32Array(quadCount * 4 * 2)
  const normals = new Float32Array(quadCount * 4 * 3)
  const indices: number[] = []

  for (let q = 0; q < quadCount; q++) {
    const vBase = q * 4
    for (let i = 0; i < 4; i++) {
      const src = (vBase + i) * 8
      const pDst = (vBase + i) * 3
      const uDst = (vBase + i) * 2
      positions[pDst] = flat[src]
      positions[pDst + 1] = flat[src + 1]
      positions[pDst + 2] = flat[src + 2]
      uvs[uDst] = flat[src + 3]
      uvs[uDst + 1] = flat[src + 4]
      normals[pDst] = flat[src + 5]
      normals[pDst + 1] = flat[src + 6]
      normals[pDst + 2] = flat[src + 7]
    }
    indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3)
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geom.setIndex(indices)
  geom.computeBoundingSphere()
  return geom
}

function loadPixelTexture(url: string): Promise<THREE.Texture> {
  const loader = new THREE.TextureLoader()
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.magFilter = THREE.NearestFilter
        tex.minFilter = THREE.NearestFilter
        tex.generateMipmaps = false
        tex.flipY = false
        tex.needsUpdate = true
        resolve(tex)
      },
      undefined,
      reject,
    )
  })
}

export function loadPyroAssets(kind: PyroKind): Promise<CachedPyroAssets> {
  const cached = ASSET_CACHE.get(kind)
  if (cached) return cached
  const promise = Promise.all([
    fetch(`./monopyro/models/${kind}.json`).then((r) => {
      if (!r.ok) throw new Error(`Failed to load pyro model ${kind}`)
      return r.json() as Promise<RawPyroModel>
    }),
    loadPixelTexture(`./monopyro/textures/block/${kind}.png`),
    loadPixelTexture(`./monopyro/textures/block/${kind}_on.png`),
  ]).then(([raw, idleTex, activeTex]) => {
    const idleMat = new THREE.MeshLambertMaterial({
      map: idleTex,
      alphaTest: 0.1,
      side: THREE.FrontSide,
    })
    const activeMat = new THREE.MeshLambertMaterial({
      map: activeTex,
      emissive: new THREE.Color(0x3a2614),
      emissiveMap: activeTex,
      emissiveIntensity: 0.45,
      alphaTest: 0.1,
      side: THREE.FrontSide,
    })
    return {
      hasPan: raw.hasPan,
      pivot: raw.pivot,
      muzzle: raw.muzzle,
      baseGeo: buildQuadGeometry(raw.parts.base),
      panGeo: buildQuadGeometry(raw.parts.pan),
      headGeo: buildQuadGeometry(raw.parts.head),
      idleMat,
      activeMat,
    }
  })
  ASSET_CACHE.set(kind, promise)
  return promise
}

export async function createPyroRig(
  id: string,
  kind: PyroKind,
  blockX: number,
  blockY: number,
  blockZ: number,
  pose: PyroPoseSpec,
): Promise<PyroRig> {
  const assets = await loadPyroAssets(kind)

  const root = new THREE.Group()
  root.position.set(blockX, blockY, blockZ)

  const mountGroup = new THREE.Group()
  mountGroup.position.set(0.5, 0.5, 0.5)
  root.add(mountGroup)

  const mountInner = new THREE.Group()
  mountInner.position.set(-0.5, -0.5, -0.5)
  mountGroup.add(mountInner)

  const meshes: THREE.Mesh[] = []

  const basePivot = new THREE.Group()
  basePivot.position.set(0.5, 0, 0.5)
  mountInner.add(basePivot)
  const baseOffset = new THREE.Group()
  baseOffset.position.set(-0.5, 0, -0.5)
  basePivot.add(baseOffset)
  if (assets.baseGeo) {
    const m = new THREE.Mesh(assets.baseGeo, assets.idleMat)
    m.userData.pyroId = id
    baseOffset.add(m)
    meshes.push(m)
  }

  const panPivot = new THREE.Group()
  panPivot.position.set(0.5, 0, 0.5)
  mountInner.add(panPivot)
  const panOffset = new THREE.Group()
  panOffset.position.set(-0.5, 0, -0.5)
  panPivot.add(panOffset)
  if (assets.hasPan && assets.panGeo) {
    const m = new THREE.Mesh(assets.panGeo, assets.idleMat)
    m.userData.pyroId = id
    panOffset.add(m)
    meshes.push(m)
  }

  const [px, py, pz] = assets.pivot
  const headPivot = new THREE.Group()
  headPivot.position.set(px, py, pz)
  panOffset.add(headPivot)
  const headOffset = new THREE.Group()
  headOffset.position.set(-px, -py, -pz)
  headPivot.add(headOffset)
  if (assets.headGeo) {
    const m = new THREE.Mesh(assets.headGeo, assets.idleMat)
    m.userData.pyroId = id
    headOffset.add(m)
    meshes.push(m)
  }

  if (!sharedSelectGeo) {
    sharedSelectGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.98, 0.98, 0.98))
  }
  if (!sharedSelectMat) {
    sharedSelectMat = new THREE.LineBasicMaterial({ color: stageColors.selection })
  }
  const selectionBox = new THREE.LineSegments(sharedSelectGeo, sharedSelectMat)
  selectionBox.position.set(0.5, 0.5, 0.5)
  selectionBox.visible = false
  root.add(selectionBox)

  const rig: PyroRig = {
    id,
    kind,
    root,
    mountGroup,
    basePivot,
    panPivot,
    headPivot,
    meshes,
    selectionBox,
    assets,
    lit: false,
  }
  applyPyroRigPose(rig, pose)
  return rig
}

export function applyPyroRigPose(rig: PyroRig, pose: PyroPoseSpec) {
  const art = articulatePyro(rig.kind, pose)
  rig.mountGroup.quaternion.copy(art.mountRot)
  rig.basePivot.rotation.set(0, art.baseLocalYawDeg * DEG, 0)
  rig.panPivot.rotation.set(0, art.panLocalYawDeg * DEG, 0)
  rig.headPivot.rotation.set(art.headLocalTiltDeg * DEG, 0, 0)
}

export function setPyroRigLit(rig: PyroRig, lit: boolean) {
  if (rig.lit === lit) return
  rig.lit = lit
  const mat = lit ? rig.assets.activeMat : rig.assets.idleMat
  for (const m of rig.meshes) {
    m.material = mat
  }
}
