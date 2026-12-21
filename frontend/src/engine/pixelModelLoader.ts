import * as THREE from 'three'
import { DEFAULT_OPTICS, type OpticsSpec, PLACEMENT, facingBlockYawDegrees } from './fixtureOptics'

interface RawPart {
  body: number[]
  lens?: number[]
  emission?: number[]
}

interface RawPixelModel {
  pivot: [number, number, number]
  neutralTilt: number
  emitters: [number, number, number][]
  parts: {
    base?: RawPart
    pan?: RawPart
    head?: RawPart
  }
}

export interface PanelHaloSpec {
  localMatrix: THREE.Matrix4
  halfW: number
  halfH: number
  haloPad: number
}

export interface FixtureModelTemplate {
  renderKind: string
  templateKey: string
  fixed: boolean
  isPanel: boolean
  selectable: boolean
  pivot: [number, number, number]
  neutralTilt: number
  texture: THREE.Texture
  mergedBodyGeo: THREE.BufferGeometry | null
  mergedLensGeo: THREE.BufferGeometry | null
  mergedEmissionGeo: THREE.BufferGeometry | null
  panelHalo: PanelHaloSpec | null
  baseBodyGeo: THREE.BufferGeometry | null
  panBodyGeo: THREE.BufferGeometry | null
  headBodyGeo: THREE.BufferGeometry | null
  headLensGeo: THREE.BufferGeometry | null
  headEmissionGeo: THREE.BufferGeometry | null
  localPickBox: THREE.Box3
}

const MODEL_CACHE = new Map<string, Promise<RawPixelModel>>()
const TEXTURE_CACHE = new Map<string, Promise<THREE.Texture>>()
const TEMPLATE_CACHE = new Map<string, Promise<FixtureModelTemplate>>()
let OPTICS_PROMISE: Promise<Record<string, OpticsSpec>> | null = null

export function loadOpticsMap(): Promise<Record<string, OpticsSpec>> {
  if (!OPTICS_PROMISE) {
    OPTICS_PROMISE = fetch('./monokit/monokit-optics.json')
      .then((r) => (r.ok ? r.json() : DEFAULT_OPTICS))
      .catch(() => DEFAULT_OPTICS)
  }
  return OPTICS_PROMISE
}

function loadRawModel(kind: string): Promise<RawPixelModel> {
  const cached = MODEL_CACHE.get(kind)
  if (cached) return cached
  const p = fetch(`./monokit/pixel/${kind}.json`).then((r) => {
    if (!r.ok) throw new Error(`Failed to load model ${kind}`)
    return r.json() as Promise<RawPixelModel>
  })
  MODEL_CACHE.set(kind, p)
  return p
}

function loadFixtureTexture(kind: string): Promise<THREE.Texture> {
  const texName = kind.startsWith('truss') ? 'truss' : kind
  const cached = TEXTURE_CACHE.get(texName)
  if (cached) return cached
  const loader = new THREE.TextureLoader()
  const p = new Promise<THREE.Texture>((resolve, reject) => {
    loader.load(
      `./monokit/textures/fixture/${texName}.png`,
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
  TEXTURE_CACHE.set(texName, p)
  return p
}

function buildQuadGeometry(flat: number[]): THREE.BufferGeometry | null {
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

function bracketRotationDegrees(kind: string, mount: string): number {
  if (mount === 'floor') return 0
  if (kind === 'laser') return mount === 'wall' ? 90 : 0
  if (kind === 'q7' || kind === 'line') return mount === 'wall' ? -90 : 180
  return 0
}

function rotateXVertices(
  flat: number[] | undefined,
  pivot: [number, number, number],
  degrees: number,
): number[] {
  if (!flat || flat.length === 0 || Math.abs(degrees) < 1e-4) return flat ?? []
  const rad = (degrees * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const py = pivot[1]
  const pz = pivot[2]
  const out = new Array<number>(flat.length)
  for (let i = 0; i < flat.length; i += 8) {
    const dy = flat[i + 1] - py
    const dz = flat[i + 2] - pz
    const ny = flat[i + 6]
    const nz = flat[i + 7]
    out[i] = flat[i]
    out[i + 1] = py + dy * cos - dz * sin
    out[i + 2] = pz + dy * sin + dz * cos
    out[i + 3] = flat[i + 3]
    out[i + 4] = flat[i + 4]
    out[i + 5] = flat[i + 5]
    out[i + 6] = ny * cos - nz * sin
    out[i + 7] = ny * sin + nz * cos
  }
  return out
}

function measurePanelBounds(emission: number[]): {
  cx: number
  cy: number
  cz: number
  halfW: number
  halfH: number
  nx: number
  ny: number
  nz: number
} {
  let minX = emission[0]
  let minY = emission[1]
  let minZ = emission[2]
  let maxX = minX
  let maxY = minY
  let maxZ = minZ
  for (let i = 8; i < emission.length; i += 8) {
    const x = emission[i]
    const y = emission[i + 1]
    const z = emission[i + 2]
    if (x < minX) minX = x
    else if (x > maxX) maxX = x
    if (y < minY) minY = y
    else if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    else if (z > maxZ) maxZ = z
  }
  let nx = emission[5] ?? 0
  let ny = emission[6] ?? 0
  let nz = emission[7] ?? -1
  const len = Math.hypot(nx, ny, nz)
  if (len > 1e-4) {
    nx /= len
    ny /= len
    nz /= len
  } else {
    nx = 0
    ny = 0
    nz = -1
  }
  return {
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    cz: (minZ + maxZ) * 0.5,
    halfW: Math.max(0.01, (maxX - minX) * 0.5),
    halfH: Math.max(0.01, (maxY - minY) * 0.5),
    nx,
    ny,
    nz,
  }
}

function mergeFlatQuads(arrays: (number[] | undefined)[]): number[] {
  let total = 0
  for (let i = 0; i < arrays.length; i++) {
    const arr = arrays[i]
    if (arr && arr.length >= 32) total += arr.length
  }
  if (total === 0) return []
  const out = new Array<number>(total)
  let offset = 0
  for (let i = 0; i < arrays.length; i++) {
    const arr = arrays[i]
    if (!arr || arr.length < 32) continue
    for (let j = 0; j < arr.length; j++) {
      out[offset++] = arr[j]
    }
  }
  return out
}

function expandBoxWithGeo(box: THREE.Box3, geo: THREE.BufferGeometry | null) {
  if (!geo) return
  if (!geo.boundingBox) geo.computeBoundingBox()
  if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
    box.union(geo.boundingBox)
  }
}

function finalizeLocalPickBox(box: THREE.Box3): THREE.Box3 {
  if (box.isEmpty()) {
    box.set(new THREE.Vector3(-0.25, 0, -0.25), new THREE.Vector3(0.25, 0.5, 0.25))
    return box
  }
  const minSpan = 0.24
  const dx = box.max.x - box.min.x
  if (dx < minSpan) {
    const pad = (minSpan - dx) * 0.5
    box.min.x -= pad
    box.max.x += pad
  }
  const dy = box.max.y - box.min.y
  if (dy < minSpan) {
    const pad = (minSpan - dy) * 0.5
    box.min.y -= pad
    box.max.y += pad
  }
  const dz = box.max.z - box.min.z
  if (dz < minSpan) {
    const pad = (minSpan - dz) * 0.5
    box.min.z -= pad
    box.max.z += pad
  }
  return box
}

export function getFixtureTemplateKey(
  kind: string,
  facing: string,
  mount: string,
): { renderKind: string; templateKey: string } {
  const renderKind =
    kind === 'truss' && (facing === 'up' || facing === 'down') ? 'truss_vertical' : kind
  const articulated = renderKind === 'profile' || renderKind === 'follow'
  if (articulated) {
    return { renderKind, templateKey: renderKind }
  }
  const bracketAngle = bracketRotationDegrees(renderKind, mount)
  return { renderKind, templateKey: `${renderKind}:${bracketAngle}` }
}

export function loadFixtureTemplate(
  kind: string,
  facing: string,
  mount: string,
): Promise<FixtureModelTemplate> {
  const { renderKind, templateKey } = getFixtureTemplateKey(kind, facing, mount)
  const cached = TEMPLATE_CACHE.get(templateKey)
  if (cached) return cached

  const p = Promise.all([loadRawModel(renderKind), loadFixtureTexture(renderKind)]).then(
    ([raw, texture]): FixtureModelTemplate => {
      const articulated = renderKind === 'profile' || renderKind === 'follow'
      const fixed = !articulated
      const isPanel = renderKind === 'q7' || renderKind === 'line'
      const selectable = !renderKind.startsWith('truss')
      const pivot: [number, number, number] = raw.pivot || [0, 0.5, 0]
      const neutralTilt = raw.neutralTilt ?? 0
      const localPickBox = new THREE.Box3()

      if (fixed) {
        const bracketAngle = bracketRotationDegrees(renderKind, mount)
        const baseBody = raw.parts.base?.body
          ? rotateXVertices(raw.parts.base.body, pivot, bracketAngle)
          : undefined
        const panBody = raw.parts.pan?.body
          ? rotateXVertices(raw.parts.pan.body, pivot, bracketAngle)
          : undefined
        const headBody = raw.parts.head?.body
          ? rotateXVertices(raw.parts.head.body, pivot, neutralTilt)
          : undefined
        const headLens = raw.parts.head?.lens
          ? rotateXVertices(raw.parts.head.lens, pivot, neutralTilt)
          : undefined
        const headEmission = raw.parts.head?.emission
          ? rotateXVertices(raw.parts.head.emission, pivot, neutralTilt)
          : undefined

        const mergedBodyGeo = buildQuadGeometry(mergeFlatQuads([baseBody, panBody, headBody]))
        const mergedLensGeo = buildQuadGeometry(
          mergeFlatQuads([raw.parts.base?.lens, raw.parts.pan?.lens, headLens]),
        )
        const mergedEmission = mergeFlatQuads([
          raw.parts.base?.emission,
          raw.parts.pan?.emission,
          headEmission,
        ])
        const mergedEmissionGeo = buildQuadGeometry(mergedEmission)

        let panelHalo: PanelHaloSpec | null = null
        if (isPanel && mergedEmission.length >= 32) {
          const pb = measurePanelBounds(mergedEmission)
          const haloPad = renderKind === 'q7' ? 0.56 : 0.46
          const pos = new THREE.Vector3(
            pb.cx + pb.nx * 0.016,
            pb.cy + pb.ny * 0.016,
            pb.cz + pb.nz * 0.016,
          )
          const quat = new THREE.Quaternion()
          if (pb.nz < -0.999 && Math.abs(pb.nx) < 1e-3 && Math.abs(pb.ny) < 1e-3) {
            quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
          } else {
            quat.setFromUnitVectors(
              new THREE.Vector3(0, 0, 1),
              new THREE.Vector3(pb.nx, pb.ny, pb.nz),
            )
          }
          const scale = new THREE.Vector3(2 * (pb.halfW + haloPad), 2 * (pb.halfH + haloPad), 1)
          const localMatrix = new THREE.Matrix4().compose(pos, quat, scale)
          panelHalo = { localMatrix, halfW: pb.halfW, halfH: pb.halfH, haloPad }
        }

        expandBoxWithGeo(localPickBox, mergedBodyGeo)
        expandBoxWithGeo(localPickBox, mergedLensGeo)
        finalizeLocalPickBox(localPickBox)

        return {
          renderKind,
          templateKey,
          fixed: true,
          isPanel,
          selectable,
          pivot,
          neutralTilt,
          texture,
          mergedBodyGeo,
          mergedLensGeo,
          mergedEmissionGeo,
          panelHalo,
          baseBodyGeo: null,
          panBodyGeo: null,
          headBodyGeo: null,
          headLensGeo: null,
          headEmissionGeo: null,
          localPickBox,
        }
      }

      const baseBodyGeo = raw.parts.base ? buildQuadGeometry(raw.parts.base.body) : null
      const panBodyGeo = raw.parts.pan ? buildQuadGeometry(raw.parts.pan.body) : null
      const headBodyGeo = raw.parts.head ? buildQuadGeometry(raw.parts.head.body) : null
      const headLensGeo =
        raw.parts.head?.lens && raw.parts.head.lens.length >= 32
          ? buildQuadGeometry(raw.parts.head.lens)
          : null
      const headEmissionGeo =
        raw.parts.head?.emission && raw.parts.head.emission.length >= 32
          ? buildQuadGeometry(raw.parts.head.emission)
          : null

      expandBoxWithGeo(localPickBox, baseBodyGeo)
      expandBoxWithGeo(localPickBox, panBodyGeo)
      expandBoxWithGeo(localPickBox, headBodyGeo)
      expandBoxWithGeo(localPickBox, headLensGeo)
      finalizeLocalPickBox(localPickBox)

      return {
        renderKind,
        templateKey,
        fixed: false,
        isPanel: false,
        selectable,
        pivot,
        neutralTilt,
        texture,
        mergedBodyGeo: null,
        mergedLensGeo: null,
        mergedEmissionGeo: null,
        panelHalo: null,
        baseBodyGeo,
        panBodyGeo,
        headBodyGeo,
        headLensGeo,
        headEmissionGeo,
        localPickBox,
      }
    },
  )

  TEMPLATE_CACHE.set(templateKey, p)
  return p
}

const SCRATCH_M1 = new THREE.Matrix4()
const SCRATCH_M2 = new THREE.Matrix4()
const SCRATCH_M3 = new THREE.Matrix4()
const SCRATCH_M4 = new THREE.Matrix4()
const DEG = Math.PI / 180

export function computePlacementLeafMatrix(
  kind: string,
  facing: string,
  mount: string,
  slot: string,
  vertical: boolean,
  bx: number,
  by: number,
  bz: number,
  out: THREE.Matrix4,
): THREE.Matrix4 {
  const renderKind =
    kind === 'truss' && (facing === 'up' || facing === 'down') ? 'truss_vertical' : kind

  if (renderKind === 'truss_vertical') {
    return out.makeTranslation(bx + 0.5, by + (facing === 'down' ? -3.0 : 0.0), bz + 0.5)
  }

  if (renderKind === 'truss') {
    out.makeTranslation(bx + 0.5, by, bz + 0.5)
    SCRATCH_M1.makeRotationY(facingBlockYawDegrees(facing) * DEG)
    return out.multiply(SCRATCH_M1)
  }

  if (renderKind === 'truss_1' || renderKind === 'truss_2' || renderKind === 'truss_3') {
    const len = renderKind === 'truss_1' ? 1 : renderKind === 'truss_2' ? 2 : 3
    if (facing === 'up' || facing === 'down') {
      out.makeTranslation(bx + 0.5, by + (facing === 'down' ? 0.5 - (len - 1) : 0.5), bz + 0.5)
      SCRATCH_M1.makeRotationZ(90 * DEG)
      SCRATCH_M2.makeTranslation(0, -0.5, 0)
      return out.multiply(SCRATCH_M1).multiply(SCRATCH_M2)
    }
    out.makeTranslation(bx + 0.5, by, bz + 0.5)
    SCRATCH_M1.makeRotationY(facingBlockYawDegrees(facing) * DEG)
    return out.multiply(SCRATCH_M1)
  }

  if (renderKind === 'truss_corner') {
    out.makeTranslation(bx + 0.5, by, bz + 0.5)
    SCRATCH_M1.makeRotationY(facingBlockYawDegrees(facing) * DEG)
    out.multiply(SCRATCH_M1)
    if (mount === 'ceiling') {
      SCRATCH_M2.makeTranslation(0, 1.0, 0)
      SCRATCH_M3.makeRotationZ(180 * DEG)
      return out.multiply(SCRATCH_M2).multiply(SCRATCH_M3)
    }
    if (mount === 'wall') {
      SCRATCH_M2.makeTranslation(0, 0.5, 0)
      SCRATCH_M3.makeRotationZ(-90 * DEG)
      SCRATCH_M4.makeTranslation(0, -0.5, 0)
      return out.multiply(SCRATCH_M2).multiply(SCRATCH_M3).multiply(SCRATCH_M4)
    }
    return out
  }

  out.makeTranslation(bx + 0.5, by, bz + 0.5)
  SCRATCH_M1.makeRotationY(facingBlockYawDegrees(facing) * DEG)
  out.multiply(SCRATCH_M1)

  if (renderKind === 'profile' || renderKind === 'follow') {
    if (mount === 'wall') {
      SCRATCH_M2.makeTranslation(0, 0.5, 0.5)
      SCRATCH_M3.makeRotationX(-90 * DEG)
      return out.multiply(SCRATCH_M2).multiply(SCRATCH_M3)
    }
    if (mount === 'ceiling') {
      SCRATCH_M2.makeTranslation(0, 1.0, 0)
      SCRATCH_M3.makeRotationZ(180 * DEG)
      return out.multiply(SCRATCH_M2).multiply(SCRATCH_M3)
    }
    return out
  }

  if (renderKind === 'laser') {
    if (mount === 'wall') {
      SCRATCH_M2.makeTranslation(0, PLACEMENT.LASER_WALL_DY, PLACEMENT.LASER_WALL_DZ)
      return out.multiply(SCRATCH_M2)
    }
    if (mount === 'ceiling') {
      SCRATCH_M2.makeTranslation(0, PLACEMENT.LASER_CEILING_DY, 0)
      return out.multiply(SCRATCH_M2)
    }
    return out
  }

  if (renderKind === 'q7') {
    const dz = mount === 'wall' ? PLACEMENT.Q7_WALL_DZ : 0
    if (vertical) {
      const pivotY = mount === 'floor' ? PLACEMENT.Q7_CENTER_Y : PLACEMENT.Q7_PIVOT_Y
      SCRATCH_M2.makeTranslation(0, 0.5, dz)
      SCRATCH_M3.makeRotationZ(90 * DEG)
      SCRATCH_M4.makeTranslation(0, -pivotY, 0)
      return out.multiply(SCRATCH_M2).multiply(SCRATCH_M3).multiply(SCRATCH_M4)
    }
    const dy =
      mount === 'wall' ? PLACEMENT.Q7_WALL_DY : mount === 'ceiling' ? PLACEMENT.Q7_CEILING_DY : 0
    if (dy !== 0 || dz !== 0) {
      SCRATCH_M2.makeTranslation(0, dy, dz)
      return out.multiply(SCRATCH_M2)
    }
    return out
  }

  if (renderKind === 'line') {
    const dz = mount === 'wall' ? PLACEMENT.LINE_WALL_DZ : 0
    if (vertical) {
      const dx =
        slot === 'bottom'
          ? -PLACEMENT.LINE_VERT_SHIFT
          : slot === 'top'
            ? PLACEMENT.LINE_VERT_SHIFT
            : 0
      const pivotY = mount === 'floor' ? PLACEMENT.LINE_CENTER_Y : PLACEMENT.LINE_PIVOT_Y
      SCRATCH_M2.makeTranslation(dx, 0.5, dz)
      SCRATCH_M3.makeRotationZ(90 * DEG)
      SCRATCH_M4.makeTranslation(0, -pivotY, 0)
      return out.multiply(SCRATCH_M2).multiply(SCRATCH_M3).multiply(SCRATCH_M4)
    }
    if (mount === 'ceiling') {
      SCRATCH_M2.makeTranslation(0, PLACEMENT.LINE_CEILING_DY, 0)
      return out.multiply(SCRATCH_M2)
    }
    const dy = slot === 'middle' ? PLACEMENT.LINE_MIDDLE_DY : slot === 'top' ? PLACEMENT.LINE_TOP_DY : 0
    if (dy !== 0 || dz !== 0) {
      SCRATCH_M2.makeTranslation(0, dy, dz)
      return out.multiply(SCRATCH_M2)
    }
    return out
  }

  return out
}
