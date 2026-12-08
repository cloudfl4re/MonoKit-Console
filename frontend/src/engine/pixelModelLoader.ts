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

export interface PanelHaloUniforms {
  [uniform: string]: THREE.IUniform
  uColor: { value: THREE.Color }
  uPower: { value: number }
  uHalfSize: { value: THREE.Vector2 }
  uHaloPad: { value: number }
}

export interface FixtureRig {
  root: THREE.Group
  panPivot: THREE.Group | null
  headPivot: THREE.Group | null
  pivot: [number, number, number]
  neutralTilt: number
  fixed: boolean
  emissionMaterials: THREE.MeshBasicMaterial[]
  lensMaterials: THREE.MeshLambertMaterial[]
  emissionMeshes: THREE.Mesh[]
  lensMeshes: THREE.Mesh[]
  panelHaloMesh: THREE.Mesh | null
  panelHaloUniforms: PanelHaloUniforms | null
  selectBoxes: THREE.Mesh[]
}

const MODEL_CACHE = new Map<string, Promise<RawPixelModel>>()
const TEXTURE_CACHE = new Map<string, Promise<THREE.Texture>>()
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

const PANEL_HALO_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vViewPos;
varying vec3 vViewNormal;

void main() {
  vUv = uv;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mvPos.xyz;
  vViewNormal = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));
  gl_Position = projectionMatrix * mvPos;
}
`

const PANEL_HALO_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uPower;
uniform vec2 uHalfSize;
uniform float uHaloPad;

varying vec2 vUv;
varying vec3 vViewPos;
varying vec3 vViewNormal;

void main() {
  float viewLen = length(vViewPos);
  if (viewLen <= 1e-4) discard;
  float facingDot = dot(normalize(vViewNormal), normalize(-vViewPos));
  float frontVis = smoothstep(0.02, 0.28, facingDot);
  if (frontVis <= 0.005) discard;

  vec2 localCoord = (vUv * 2.0 - 1.0) * (uHalfSize + vec2(uHaloPad));
  vec2 q = abs(localCoord) - uHalfSize;
  float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
  float outside = max(d, 0.0);
  if (outside >= uHaloPad) discard;

  float inner = exp(-outside * 7.5);
  float outer = exp(-outside * 3.0) * 0.36;
  float edgeMask = 1.0 - smoothstep(uHaloPad * 0.52, uHaloPad, outside);
  float interiorSoft = mix(0.52, 1.0, smoothstep(-0.04, 0.02, d));
  float glow = (inner * 0.68 + outer) * edgeMask * interiorSoft;
  if (glow <= 0.001) discard;

  float power = clamp(uPower, 0.0, 1.0) * frontVis;
  float rimHot = smoothstep(0.50, 1.0, power) * exp(-outside * 14.0) * 0.28;
  vec3 haloRgb = mix(uColor, vec3(1.0), rimHot);
  float nearFade = smoothstep(0.10, 0.50, viewLen);
  float intensity = power * glow * nearFade * 0.72;
  if (intensity <= 0.001) discard;

  gl_FragColor = vec4(haloRgb * intensity, intensity);
}
`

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

function attachPartMeshes(
  parent: THREE.Object3D,
  part: RawPart | undefined,
  tex: THREE.Texture,
  bodyMat: THREE.MeshLambertMaterial,
  emissionMaterials: THREE.MeshBasicMaterial[],
  lensMaterials: THREE.MeshLambertMaterial[],
  emissionMeshes: THREE.Mesh[],
  lensMeshes: THREE.Mesh[],
  selectBoxes: THREE.Mesh[],
  selectable: boolean,
  isPanel: boolean,
) {
  if (!part) return
  const bodyGeo = buildQuadGeometry(part.body)
  if (bodyGeo) {
    const m = new THREE.Mesh(bodyGeo, bodyMat)
    parent.add(m)
    if (selectable) selectBoxes.push(m)
  }
  if (part.lens && part.lens.length >= 32) {
    const lensGeo = buildQuadGeometry(part.lens)
    if (lensGeo) {
      const lMat = new THREE.MeshLambertMaterial({
        map: tex,
        color: new THREE.Color(0x55595d),
        side: THREE.DoubleSide,
      })
      lensMaterials.push(lMat)
      const lm = new THREE.Mesh(lensGeo, lMat)
      lensMeshes.push(lm)
      parent.add(lm)
    }
  }
  if (part.emission && part.emission.length >= 32) {
    const emGeo = buildQuadGeometry(part.emission)
    if (emGeo) {
      const eMat = new THREE.MeshBasicMaterial(
        isPanel
          ? {
              color: new THREE.Color(0xffffff),
              transparent: true,
              opacity: 0,
              depthWrite: false,
              side: THREE.DoubleSide,
              polygonOffset: true,
              polygonOffsetFactor: -1,
              polygonOffsetUnits: -1,
            }
          : {
              map: tex,
              color: new THREE.Color(0xffffff),
              transparent: true,
              opacity: 0,
              depthWrite: false,
              side: THREE.DoubleSide,
            },
      )
      emissionMaterials.push(eMat)
      const em = new THREE.Mesh(emGeo, eMat)
      em.visible = false
      emissionMeshes.push(em)
      parent.add(em)
    }
  }
}

export async function createPlacementNode(
  kind: string,
  facing: string,
  mount: string,
  slot: string,
  vertical: boolean,
  bx: number,
  by: number,
  bz: number,
  fixtureId?: string,
): Promise<FixtureRig> {
  const renderKind =
    kind === 'truss' && (facing === 'up' || facing === 'down') ? 'truss_vertical' : kind

  const [raw, tex] = await Promise.all([loadRawModel(renderKind), loadFixtureTexture(renderKind)])

  const root = new THREE.Group()
  const modelMount = new THREE.Group()
  root.add(modelMount)

  const DEG = Math.PI / 180
  if (renderKind === 'truss_vertical') {
    root.position.set(bx + 0.5, by + (facing === 'down' ? -3.0 : 0.0), bz + 0.5)
  } else if (renderKind === 'truss') {
    root.position.set(bx + 0.5, by, bz + 0.5)
    root.rotation.y = facingBlockYawDegrees(facing) * DEG
  } else if (renderKind === 'truss_1' || renderKind === 'truss_2' || renderKind === 'truss_3') {
    const len = renderKind === 'truss_1' ? 1 : renderKind === 'truss_2' ? 2 : 3
    if (facing === 'up' || facing === 'down') {
      root.position.set(bx + 0.5, by + (facing === 'down' ? 0.5 - (len - 1) : 0.5), bz + 0.5)
      modelMount.rotation.z = 90 * DEG
      const shift = new THREE.Group()
      shift.position.set(0, -0.5, 0)
      modelMount.add(shift)
    } else {
      root.position.set(bx + 0.5, by, bz + 0.5)
      root.rotation.y = facingBlockYawDegrees(facing) * DEG
    }
  } else if (renderKind === 'truss_corner') {
    root.position.set(bx + 0.5, by, bz + 0.5)
    root.rotation.y = facingBlockYawDegrees(facing) * DEG
    if (mount === 'ceiling') {
      modelMount.position.set(0, 1.0, 0)
      modelMount.rotation.z = 180 * DEG
    } else if (mount === 'wall') {
      modelMount.position.set(0, 0.5, 0)
      modelMount.rotation.z = -90 * DEG
      const unshift = new THREE.Group()
      unshift.position.set(0, -0.5, 0)
      modelMount.add(unshift)
    }
  } else {
    root.position.set(bx + 0.5, by, bz + 0.5)
    root.rotation.y = facingBlockYawDegrees(facing) * DEG
    if (renderKind === 'profile' || renderKind === 'follow') {
      if (mount === 'wall') {
        modelMount.position.set(0, 0.5, 0.5)
        modelMount.rotation.x = -90 * DEG
      } else if (mount === 'ceiling') {
        modelMount.position.set(0, 1.0, 0)
        modelMount.rotation.z = 180 * DEG
      }
    } else if (renderKind === 'laser') {
      if (mount === 'wall') {
        modelMount.position.set(0, PLACEMENT.LASER_WALL_DY, PLACEMENT.LASER_WALL_DZ)
      } else if (mount === 'ceiling') {
        modelMount.position.set(0, PLACEMENT.LASER_CEILING_DY, 0)
      }
    } else if (renderKind === 'q7') {
      const dz = mount === 'wall' ? PLACEMENT.Q7_WALL_DZ : 0
      if (vertical) {
        const pivotY = mount === 'floor' ? PLACEMENT.Q7_CENTER_Y : PLACEMENT.Q7_PIVOT_Y
        modelMount.position.set(0, 0.5, dz)
        modelMount.rotation.z = 90 * DEG
        const sub = new THREE.Group()
        sub.position.set(0, -pivotY, 0)
        modelMount.add(sub)
      } else {
        const dy = mount === 'wall' ? PLACEMENT.Q7_WALL_DY : mount === 'ceiling' ? PLACEMENT.Q7_CEILING_DY : 0
        if (dy !== 0 || dz !== 0) modelMount.position.set(0, dy, dz)
      }
    } else if (renderKind === 'line') {
      const dz = mount === 'wall' ? PLACEMENT.LINE_WALL_DZ : 0
      if (vertical) {
        const dx =
          slot === 'bottom'
            ? -PLACEMENT.LINE_VERT_SHIFT
            : slot === 'top'
              ? PLACEMENT.LINE_VERT_SHIFT
              : 0
        const pivotY = mount === 'floor' ? PLACEMENT.LINE_CENTER_Y : PLACEMENT.LINE_PIVOT_Y
        modelMount.position.set(dx, 0.5, dz)
        modelMount.rotation.z = 90 * DEG
        const sub = new THREE.Group()
        sub.position.set(0, -pivotY, 0)
        modelMount.add(sub)
      } else if (mount === 'ceiling') {
        modelMount.position.set(0, PLACEMENT.LINE_CEILING_DY, 0)
      } else {
        const dy =
          slot === 'middle'
            ? PLACEMENT.LINE_MIDDLE_DY
            : slot === 'top'
              ? PLACEMENT.LINE_TOP_DY
              : 0
        if (dy !== 0 || dz !== 0) modelMount.position.set(0, dy, dz)
      }
    }
  }

  let leafParent: THREE.Object3D = modelMount
  while (leafParent.children.length === 1 && leafParent.children[0] instanceof THREE.Group) {
    leafParent = leafParent.children[0]
  }

  const bodyMat = new THREE.MeshLambertMaterial({
    map: tex,
    side: renderKind.startsWith('truss') ? THREE.DoubleSide : THREE.FrontSide,
  })
  const emissionMaterials: THREE.MeshBasicMaterial[] = []
  const lensMaterials: THREE.MeshLambertMaterial[] = []
  const emissionMeshes: THREE.Mesh[] = []
  const lensMeshes: THREE.Mesh[] = []
  const selectBoxes: THREE.Mesh[] = []
  const selectable = !renderKind.startsWith('truss')

  const fixed =
    renderKind.startsWith('truss') ||
    renderKind === 'laser' ||
    renderKind === 'q7' ||
    renderKind === 'line'
  const isPanel = renderKind === 'q7' || renderKind === 'line'
  const pivot: [number, number, number] = raw.pivot || [0, 0.5, 0]
  const neutralTilt = raw.neutralTilt ?? 0
  let panPivot: THREE.Group | null = null
  let headPivot: THREE.Group | null = null
  let panelHaloMesh: THREE.Mesh | null = null
  let panelHaloUniforms: PanelHaloUniforms | null = null

  if (fixed) {
    const bracketAngle = bracketRotationDegrees(renderKind, mount)
    const basePart: RawPart | undefined = raw.parts.base
      ? {
          body: rotateXVertices(raw.parts.base.body, pivot, bracketAngle),
          lens: raw.parts.base.lens,
          emission: raw.parts.base.emission,
        }
      : undefined
    const panPart: RawPart | undefined = raw.parts.pan
      ? {
          body: rotateXVertices(raw.parts.pan.body, pivot, bracketAngle),
          lens: raw.parts.pan.lens,
          emission: raw.parts.pan.emission,
        }
      : undefined
    const headPart: RawPart | undefined = raw.parts.head
      ? {
          body: rotateXVertices(raw.parts.head.body, pivot, neutralTilt),
          lens: rotateXVertices(raw.parts.head.lens, pivot, neutralTilt),
          emission: rotateXVertices(raw.parts.head.emission, pivot, neutralTilt),
        }
      : undefined

    attachPartMeshes(
      leafParent,
      basePart,
      tex,
      bodyMat,
      emissionMaterials,
      lensMaterials,
      emissionMeshes,
      lensMeshes,
      selectBoxes,
      selectable,
      isPanel,
    )
    attachPartMeshes(
      leafParent,
      panPart,
      tex,
      bodyMat,
      emissionMaterials,
      lensMaterials,
      emissionMeshes,
      lensMeshes,
      selectBoxes,
      selectable,
      isPanel,
    )
    attachPartMeshes(
      leafParent,
      headPart,
      tex,
      bodyMat,
      emissionMaterials,
      lensMaterials,
      emissionMeshes,
      lensMeshes,
      selectBoxes,
      selectable,
      isPanel,
    )

    if (isPanel) {
      const mergedEmission = [
        ...(basePart?.emission ?? []),
        ...(panPart?.emission ?? []),
        ...(headPart?.emission ?? []),
      ]
      if (mergedEmission.length >= 32) {
        const pb = measurePanelBounds(mergedEmission)
        const haloPad = renderKind === 'q7' ? 0.56 : 0.46
        const haloGeo = new THREE.PlaneGeometry(2 * (pb.halfW + haloPad), 2 * (pb.halfH + haloPad))
        panelHaloUniforms = {
          uColor: { value: new THREE.Color(0xffffff) },
          uPower: { value: 0 },
          uHalfSize: { value: new THREE.Vector2(pb.halfW, pb.halfH) },
          uHaloPad: { value: haloPad },
        }
        const haloMat = new THREE.ShaderMaterial({
          vertexShader: PANEL_HALO_VERT,
          fragmentShader: PANEL_HALO_FRAG,
          uniforms: panelHaloUniforms,
          transparent: true,
          blending: THREE.CustomBlending,
          blendEquation: THREE.AddEquation,
          blendSrc: THREE.OneFactor,
          blendDst: THREE.OneFactor,
          blendSrcAlpha: THREE.SrcAlphaFactor,
          blendDstAlpha: THREE.OneFactor,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
        panelHaloMesh = new THREE.Mesh(haloGeo, haloMat)
        panelHaloMesh.position.set(
          pb.cx + pb.nx * 0.016,
          pb.cy + pb.ny * 0.016,
          pb.cz + pb.nz * 0.016,
        )
        if (pb.nz < -0.999 && Math.abs(pb.nx) < 1e-3 && Math.abs(pb.ny) < 1e-3) {
          panelHaloMesh.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
        } else {
          panelHaloMesh.quaternion.setFromUnitVectors(
            new THREE.Vector3(0, 0, 1),
            new THREE.Vector3(pb.nx, pb.ny, pb.nz),
          )
        }
        panelHaloMesh.visible = false
        panelHaloMesh.renderOrder = 6
        leafParent.add(panelHaloMesh)
      }
    }
  } else {
    attachPartMeshes(
      leafParent,
      raw.parts.base,
      tex,
      bodyMat,
      emissionMaterials,
      lensMaterials,
      emissionMeshes,
      lensMeshes,
      selectBoxes,
      selectable,
      false,
    )
    panPivot = new THREE.Group()
    leafParent.add(panPivot)
    attachPartMeshes(
      panPivot,
      raw.parts.pan,
      tex,
      bodyMat,
      emissionMaterials,
      lensMaterials,
      emissionMeshes,
      lensMeshes,
      selectBoxes,
      selectable,
      false,
    )

    headPivot = new THREE.Group()
    headPivot.position.set(pivot[0], pivot[1], pivot[2])
    panPivot.add(headPivot)
    const headOffset = new THREE.Group()
    headOffset.position.set(-pivot[0], -pivot[1], -pivot[2])
    headPivot.add(headOffset)
    attachPartMeshes(
      headOffset,
      raw.parts.head,
      tex,
      bodyMat,
      emissionMaterials,
      lensMaterials,
      emissionMeshes,
      lensMeshes,
      selectBoxes,
      selectable,
      false,
    )
  }

  if (fixtureId) {
    for (const m of selectBoxes) {
      m.userData.fixtureId = fixtureId
    }
  }

  return {
    root,
    panPivot,
    headPivot,
    pivot,
    neutralTilt,
    fixed,
    emissionMaterials,
    lensMaterials,
    emissionMeshes,
    lensMeshes,
    panelHaloMesh,
    panelHaloUniforms,
    selectBoxes,
  }
}
