import * as THREE from 'three'
import { stageColors } from '../theme/tokens'
import type { FixtureModelTemplate } from './pixelModelLoader'

export const MC_ADDITIVE_BLEND = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.SrcAlphaFactor,
  blendDstAlpha: THREE.OneFactor,
} as const

export const IDLE_LENS_HEX = 0x55595d
const IDLE_LENS_COLOR = new THREE.Color(IDLE_LENS_HEX)
const WHITE_COLOR = new THREE.Color(0xffffff)
const ZERO_MAT4 = new THREE.Matrix4().makeScale(0, 0, 0)
const UNIT_HALO_PLANE = new THREE.PlaneGeometry(1, 1)
const UNIT_BOX_EDGES = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.04, 1.04, 1.04))
const BOX_EDGE_VERTS = (UNIT_BOX_EDGES.getAttribute('position') as THREE.BufferAttribute)
  .array as Float32Array
const BOX_EDGE_VERT_COUNT = BOX_EDGE_VERTS.length / 3

function createBeamConeGeometry(radialSegs = 20, axialRings = 5): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry()
  const positions: number[] = []
  const aT: number[] = []
  const aRadDir: number[] = []
  const indices: number[] = []
  const cols = radialSegs + 1
  const nodes = [0.0, 0.08, 0.22, 0.45, 0.72, 1.0]

  for (let s = 0; s <= axialRings; s++) {
    const t = nodes[s] ?? s / axialRings
    for (let i = 0; i <= radialSegs; i++) {
      const a = (i / radialSegs) * Math.PI * 2
      const cx = Math.cos(a)
      const sz = Math.sin(a)
      positions.push(cx, t, sz)
      aT.push(t)
      aRadDir.push(cx, 0, sz)
    }
  }
  for (let s = 0; s < axialRings; s++) {
    for (let i = 0; i < radialSegs; i++) {
      const a = s * cols + i
      const b = a + cols
      const c = b + 1
      const d = a + 1
      indices.push(a, b, c, a, c, d)
    }
  }
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geom.setAttribute('aT', new THREE.Float32BufferAttribute(aT, 1))
  geom.setAttribute('aRadDir', new THREE.Float32BufferAttribute(aRadDir, 3))
  geom.setIndex(indices)
  return geom
}

const BEAM_CONE_GEO = createBeamConeGeometry(20, 5)

const EMISSION_PANEL_VERT = /* glsl */ `
attribute vec4 aEmColor;
varying vec4 vColor;

void main() {
  vColor = aEmColor;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`

const EMISSION_PANEL_FRAG = /* glsl */ `
varying vec4 vColor;

void main() {
  gl_FragColor = vColor;
  #include <colorspace_fragment>
}
`

const EMISSION_TEX_VERT = /* glsl */ `
attribute vec4 aEmColor;
varying vec2 vUv;
varying vec4 vColor;

void main() {
  vUv = uv;
  vColor = aEmColor;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`

const EMISSION_TEX_FRAG = /* glsl */ `
uniform sampler2D uMap;
varying vec2 vUv;
varying vec4 vColor;

void main() {
  vec4 texel = texture2D(uMap, vUv);
  gl_FragColor = vec4(texel.rgb * vColor.rgb, texel.a * vColor.a);
  #include <colorspace_fragment>
}
`

const PANEL_HALO_INSTANCED_VERT = /* glsl */ `
attribute vec4 aColorPower;
attribute vec3 aHaloParams;

varying vec2 vUv;
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec4 vColorPower;
varying vec3 vHaloParams;

void main() {
  vUv = uv;
  vColorPower = aColorPower;
  vHaloParams = aHaloParams;
  vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  vViewPos = mvPos.xyz;
  vViewNormal = normalize(normalMatrix * (mat3(instanceMatrix) * vec3(0.0, 0.0, 1.0)));
  gl_Position = projectionMatrix * mvPos;
}
`

const PANEL_HALO_INSTANCED_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec4 vColorPower;
varying vec3 vHaloParams;

void main() {
  float viewLen = length(vViewPos);
  if (viewLen <= 1e-4) discard;
  float facingDot = dot(normalize(vViewNormal), normalize(-vViewPos));
  float frontVis = smoothstep(0.02, 0.28, facingDot);
  if (frontVis <= 0.005) discard;

  vec2 halfSize = vHaloParams.xy;
  float haloPad = vHaloParams.z;
  vec2 localCoord = (vUv * 2.0 - 1.0) * (halfSize + vec2(haloPad));
  vec2 q = abs(localCoord) - halfSize;
  float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
  float outside = max(d, 0.0);
  if (outside >= haloPad) discard;

  float inner = exp(-outside * 7.5);
  float outer = exp(-outside * 3.0) * 0.36;
  float edgeMask = 1.0 - smoothstep(haloPad * 0.52, haloPad, outside);
  float interiorSoft = mix(0.52, 1.0, smoothstep(-0.04, 0.02, d));
  float glow = (inner * 0.68 + outer) * edgeMask * interiorSoft;
  if (glow <= 0.001) discard;

  float power = clamp(vColorPower.a, 0.0, 1.0) * frontVis;
  float rimHot = smoothstep(0.50, 1.0, power) * exp(-outside * 14.0) * 0.28;
  vec3 haloRgb = mix(vColorPower.rgb, vec3(1.0), rimHot);
  float nearFade = smoothstep(0.10, 0.50, viewLen);
  float intensity = power * glow * nearFade * 0.72;
  if (intensity <= 0.001) discard;

  gl_FragColor = vec4(haloRgb * intensity, intensity);
}
`

const SPOT_INSTANCED_VERT = /* glsl */ `
attribute float aT;
attribute vec3 aRadDir;
attribute vec4 aBeamColor;
attribute vec4 aBeamShape;
attribute vec3 aBeamTrig;

varying float vZNorm;
varying float vT;
varying float vRadius;
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec4 vBeamColor;
varying float vAperture;
varying float vHasHit;

void main() {
  float aperture = aBeamShape.x;
  float farRadius = aBeamShape.y;
  float hitDist = aBeamShape.z;
  float maxLength = aBeamShape.w;
  float cosHalf = aBeamTrig.x;
  float sinHalf = aBeamTrig.y;

  float r = mix(aperture, farRadius, aT);
  vec3 localPos = vec3(aRadDir.x * r, aT * hitDist, aRadDir.z * r);
  vec3 localNormal = normalize(vec3(aRadDir.x * cosHalf, -sinHalf, aRadDir.z * cosHalf));
  vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(localPos, 1.0);
  vViewPos = mvPos.xyz;
  vViewNormal = normalMatrix * (mat3(instanceMatrix) * localNormal);
  vT = aT;
  vRadius = r;
  vZNorm = clamp((aT * hitDist) / max(maxLength, 0.01), 0.0, 1.0);
  vBeamColor = aBeamColor;
  vAperture = aperture;
  vHasHit = aBeamTrig.z;
  gl_Position = projectionMatrix * mvPos;
}
`

const SPOT_INSTANCED_FRAG = /* glsl */ `
varying float vZNorm;
varying float vT;
varying float vRadius;
varying vec3 vViewPos;
varying vec3 vViewNormal;
varying vec4 vBeamColor;
varying float vAperture;
varying float vHasHit;

void main() {
  float airDecay = 0.65 + 0.35 * exp(-1.4 * vZNorm);
  float rangeFade = 1.0 - smoothstep(0.75, 1.0, vZNorm);
  float hitFade = vHasHit > 0.5 ? (1.0 - smoothstep(0.84, 1.0, vT)) : 1.0;

  float refRadius = max(vAperture, 0.15);
  float spread = max(1.0, vRadius / refRadius);
  float spreadAtten = 1.0 / (1.0 + 0.44 * (spread - 1.0));

  float nLen = length(vViewNormal);
  float vLen = length(vViewPos);
  if (nLen <= 1e-4 || vLen <= 1e-4) discard;
  float ndotv = abs(dot(vViewNormal / nLen, -vViewPos / vLen));
  if (ndotv <= 1e-4) discard;
  float edge = pow(ndotv, 2.2);

  float nearFade = smoothstep(0.35, 1.35, vLen);
  float alpha = 0.26 * vBeamColor.a * spreadAtten * airDecay * rangeFade * hitFade * edge * nearFade;
  if (alpha <= 0.0005) discard;

  vec3 col = mix(vBeamColor.rgb, vec3(1.0), 0.22 * pow(ndotv, 3.0) * (1.0 - vZNorm * 0.6));
  gl_FragColor = vec4(col * alpha * 2.0, alpha);
}
`

function flushUpdateRange(attr: THREE.BufferAttribute | THREE.InstancedBufferAttribute, count: number) {
  if (count <= 0) return
  attr.clearUpdateRanges()
  attr.addUpdateRange(0, count * attr.itemSize)
  attr.needsUpdate = true
}

export interface FixtureBatchDescriptor {
  template: FixtureModelTemplate
  leafMatrix: THREE.Matrix4
  haloWorldMatrix: THREE.Matrix4 | null
}

export interface FixtureBatchHandle {
  fixed: boolean
  isPanel: boolean
  lensBucket: LensBatch | null
  lensSlot: number
  emissionBucket: EmissionBatch | null
  artBucket: ArticulatedBatch | null
  artSlot: number
  haloHalfW: number
  haloHalfH: number
  haloPad: number
  haloWorldMatrix: THREE.Matrix4 | null
  leafMatrix: THREE.Matrix4
}

interface LensBatch {
  mesh: THREE.InstancedMesh
  dirtyMatrix: boolean
  dirtyColor: boolean
}

interface EmissionBatch {
  mesh: THREE.InstancedMesh
  colorArr: Float32Array
  colorAttr: THREE.InstancedBufferAttribute
  count: number
}

interface ArticulatedBatch {
  baseBodyMesh: THREE.InstancedMesh | null
  panBodyMesh: THREE.InstancedMesh | null
  headBodyMesh: THREE.InstancedMesh | null
  headLensMesh: THREE.InstancedMesh | null
  headEmission: EmissionBatch | null
  pivotX: number
  pivotY: number
  pivotZ: number
  dirtyPanMatrix: boolean
  dirtyHeadMatrix: boolean
  dirtyLensColor: boolean
}

const SCRATCH_M_PAN = new THREE.Matrix4()
const SCRATCH_M_HEAD = new THREE.Matrix4()
const SCRATCH_M_PIVOT_FWD = new THREE.Matrix4()
const SCRATCH_M_PIVOT_BACK = new THREE.Matrix4()
const SCRATCH_M_TILT = new THREE.Matrix4()
const SCRATCH_COLOR = new THREE.Color()
const DEG2RAD = Math.PI / 180

export class SelectionBoxBatch {
  readonly mesh: THREE.LineSegments
  private geo: THREE.BufferGeometry
  private mat: THREE.LineBasicMaterial
  private posArr = new Float32Array(0)
  private capacity = 0

  constructor() {
    this.geo = new THREE.BufferGeometry()
    this.mat = new THREE.LineBasicMaterial({ color: stageColors.selection })
    this.mesh = new THREE.LineSegments(this.geo, this.mat)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.renderOrder = 7
  }

  update(positions: ReadonlyArray<{ bx: number; by: number; bz: number }>) {
    const count = positions.length
    if (count === 0) {
      this.mesh.visible = false
      this.geo.setDrawRange(0, 0)
      return
    }
    const neededVerts = count * BOX_EDGE_VERT_COUNT
    if (neededVerts > this.capacity) {
      this.capacity = Math.max(256, Math.ceil(neededVerts * 1.5))
      this.posArr = new Float32Array(this.capacity * 3)
      const attr = new THREE.BufferAttribute(this.posArr, 3)
      attr.setUsage(THREE.DynamicDrawUsage)
      this.geo.setAttribute('position', attr)
    }
    const tpl = BOX_EDGE_VERTS
    const tplLen = tpl.length
    let dst = 0
    for (let i = 0; i < count; i++) {
      const p = positions[i]
      const ox = p.bx + 0.5
      const oy = p.by + 0.5
      const oz = p.bz + 0.5
      for (let k = 0; k < tplLen; k += 3) {
        this.posArr[dst++] = tpl[k] + ox
        this.posArr[dst++] = tpl[k + 1] + oy
        this.posArr[dst++] = tpl[k + 2] + oz
      }
    }
    const attr = this.geo.getAttribute('position') as THREE.BufferAttribute
    flushUpdateRange(attr, neededVerts)
    this.geo.setDrawRange(0, neededVerts)
    this.mesh.visible = true
  }

  clear() {
    this.mesh.visible = false
    this.geo.setDrawRange(0, 0)
  }

  dispose() {
    this.geo.dispose()
    this.mat.dispose()
  }
}

export class FixtureBatchManager {
  private fixedBodyMeshes: THREE.InstancedMesh[] = []
  private lensBatches: LensBatch[] = []
  private emissionBatches: EmissionBatch[] = []
  private artBatches: ArticulatedBatch[] = []
  private disposables: THREE.Material[] = []

  private panelHaloMesh: THREE.InstancedMesh | null = null
  private panelHaloColorArr = new Float32Array(0)
  private panelHaloColorAttr: THREE.InstancedBufferAttribute | null = null
  private panelHaloParamsArr = new Float32Array(0)
  private panelHaloParamsAttr: THREE.InstancedBufferAttribute | null = null
  private panelHaloCount = 0

  private spotBeamMesh: THREE.InstancedMesh | null = null
  private spotColorArr = new Float32Array(0)
  private spotColorAttr: THREE.InstancedBufferAttribute | null = null
  private spotShapeArr = new Float32Array(0)
  private spotShapeAttr: THREE.InstancedBufferAttribute | null = null
  private spotTrigArr = new Float32Array(0)
  private spotTrigAttr: THREE.InstancedBufferAttribute | null = null
  private spotCount = 0

  private parentFixtures: THREE.Group
  private parentBeams: THREE.Group

  constructor(fixturesGroup: THREE.Group, beamsGroup: THREE.Group) {
    this.parentFixtures = fixturesGroup
    this.parentBeams = beamsGroup
  }

  private createEmissionBatch(
    geo: THREE.BufferGeometry,
    capacity: number,
    isPanel: boolean,
    texture: THREE.Texture,
  ): EmissionBatch {
    const colorArr = new Float32Array(capacity * 4)
    const colorAttr = new THREE.InstancedBufferAttribute(colorArr, 4)
    colorAttr.setUsage(THREE.DynamicDrawUsage)

    const mat = isPanel
      ? new THREE.ShaderMaterial({
          vertexShader: EMISSION_PANEL_VERT,
          fragmentShader: EMISSION_PANEL_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        })
      : new THREE.ShaderMaterial({
          uniforms: { uMap: { value: texture } },
          vertexShader: EMISSION_TEX_VERT,
          fragmentShader: EMISSION_TEX_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
    this.disposables.push(mat)

    const instGeo = geo.clone()
    instGeo.setAttribute('aEmColor', colorAttr)
    const mesh = new THREE.InstancedMesh(instGeo, mat, capacity)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    mesh.count = 0
    mesh.visible = false
    this.parentFixtures.add(mesh)
    return { mesh, colorArr, colorAttr, count: 0 }
  }

  build(descriptors: FixtureBatchDescriptor[]): FixtureBatchHandle[] {
    this.dispose()
    const handles: FixtureBatchHandle[] = new Array(descriptors.length)
    if (descriptors.length === 0) return handles

    // Group indices by fixed body (templateKey), fixed lens/emission (renderKind), and articulated (renderKind)
    const fixedBodyGroups = new Map<
      string,
      { template: FixtureModelTemplate; indices: number[] }
    >()
    const fixedLensGroups = new Map<
      string,
      { template: FixtureModelTemplate; indices: number[] }
    >()
    const fixedEmGroups = new Map<
      string,
      { template: FixtureModelTemplate; indices: number[] }
    >()
    const artGroups = new Map<string, { template: FixtureModelTemplate; indices: number[] }>()
    let panelHaloCap = 0
    let spotCap = 0

    for (let i = 0; i < descriptors.length; i++) {
      const d = descriptors[i]
      const t = d.template
      if (t.fixed) {
        if (t.mergedBodyGeo) {
          let g = fixedBodyGroups.get(t.templateKey)
          if (!g) {
            g = { template: t, indices: [] }
            fixedBodyGroups.set(t.templateKey, g)
          }
          g.indices.push(i)
        }
        if (t.mergedLensGeo) {
          let g = fixedLensGroups.get(t.renderKind)
          if (!g) {
            g = { template: t, indices: [] }
            fixedLensGroups.set(t.renderKind, g)
          }
          g.indices.push(i)
        }
        if (t.mergedEmissionGeo) {
          let g = fixedEmGroups.get(t.renderKind)
          if (!g) {
            g = { template: t, indices: [] }
            fixedEmGroups.set(t.renderKind, g)
          }
          g.indices.push(i)
        }
        if (t.panelHalo && d.haloWorldMatrix) {
          panelHaloCap++
        }
      } else {
        let g = artGroups.get(t.renderKind)
        if (!g) {
          g = { template: t, indices: [] }
          artGroups.set(t.renderKind, g)
        }
        g.indices.push(i)
        spotCap++
      }
    }

    // 1. Static fixed body InstancedMeshes (written once)
    for (const g of fixedBodyGroups.values()) {
      const mat = new THREE.MeshLambertMaterial({
        map: g.template.texture,
        side: g.template.renderKind.startsWith('truss') ? THREE.DoubleSide : THREE.FrontSide,
      })
      this.disposables.push(mat)
      const mesh = new THREE.InstancedMesh(g.template.mergedBodyGeo!, mat, g.indices.length)
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      for (let slot = 0; slot < g.indices.length; slot++) {
        mesh.setMatrixAt(slot, descriptors[g.indices[slot]].leafMatrix)
      }
      mesh.instanceMatrix.needsUpdate = true
      this.parentFixtures.add(mesh)
      this.fixedBodyMeshes.push(mesh)
    }

    // 2. Fixed lens InstancedMeshes (one per renderKind)
    const lensBatchByDesc = new Array<LensBatch | null>(descriptors.length).fill(null)
    const lensSlotByDesc = new Int32Array(descriptors.length).fill(-1)
    for (const g of fixedLensGroups.values()) {
      const mat = new THREE.MeshLambertMaterial({
        map: g.template.texture,
        color: new THREE.Color(0xffffff),
        side: THREE.DoubleSide,
      })
      this.disposables.push(mat)
      const mesh = new THREE.InstancedMesh(g.template.mergedLensGeo!, mat, g.indices.length)
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      const batch: LensBatch = { mesh, dirtyMatrix: false, dirtyColor: false }
      for (let slot = 0; slot < g.indices.length; slot++) {
        const di = g.indices[slot]
        mesh.setMatrixAt(slot, descriptors[di].leafMatrix)
        mesh.setColorAt(slot, IDLE_LENS_COLOR)
        lensBatchByDesc[di] = batch
        lensSlotByDesc[di] = slot
      }
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      this.parentFixtures.add(mesh)
      this.lensBatches.push(batch)
    }

    // 3. Fixed emission InstancedMeshes (dynamic active-only packing, one per renderKind)
    const emBatchByDesc = new Array<EmissionBatch | null>(descriptors.length).fill(null)
    for (const g of fixedEmGroups.values()) {
      const batch = this.createEmissionBatch(
        g.template.mergedEmissionGeo!,
        g.indices.length,
        g.template.isPanel,
        g.template.texture,
      )
      for (let i = 0; i < g.indices.length; i++) {
        emBatchByDesc[g.indices[i]] = batch
      }
      this.emissionBatches.push(batch)
    }

    // 4. Articulated fixture batches (profile, follow)
    const artBatchByDesc = new Array<ArticulatedBatch | null>(descriptors.length).fill(null)
    const artSlotByDesc = new Int32Array(descriptors.length).fill(-1)
    for (const g of artGroups.values()) {
      const count = g.indices.length
      const bodyMat = new THREE.MeshLambertMaterial({
        map: g.template.texture,
        side: THREE.FrontSide,
      })
      this.disposables.push(bodyMat)

      let baseBodyMesh: THREE.InstancedMesh | null = null
      if (g.template.baseBodyGeo) {
        baseBodyMesh = new THREE.InstancedMesh(g.template.baseBodyGeo, bodyMat, count)
        baseBodyMesh.frustumCulled = false
        baseBodyMesh.matrixAutoUpdate = false
        for (let slot = 0; slot < count; slot++) {
          baseBodyMesh.setMatrixAt(slot, descriptors[g.indices[slot]].leafMatrix)
        }
        baseBodyMesh.instanceMatrix.needsUpdate = true
        this.parentFixtures.add(baseBodyMesh)
      }

      let panBodyMesh: THREE.InstancedMesh | null = null
      if (g.template.panBodyGeo) {
        panBodyMesh = new THREE.InstancedMesh(g.template.panBodyGeo, bodyMat, count)
        panBodyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        panBodyMesh.frustumCulled = false
        panBodyMesh.matrixAutoUpdate = false
        for (let slot = 0; slot < count; slot++) {
          panBodyMesh.setMatrixAt(slot, descriptors[g.indices[slot]].leafMatrix)
        }
        panBodyMesh.instanceMatrix.needsUpdate = true
        this.parentFixtures.add(panBodyMesh)
      }

      let headBodyMesh: THREE.InstancedMesh | null = null
      if (g.template.headBodyGeo) {
        headBodyMesh = new THREE.InstancedMesh(g.template.headBodyGeo, bodyMat, count)
        headBodyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        headBodyMesh.frustumCulled = false
        headBodyMesh.matrixAutoUpdate = false
        for (let slot = 0; slot < count; slot++) {
          headBodyMesh.setMatrixAt(slot, descriptors[g.indices[slot]].leafMatrix)
        }
        headBodyMesh.instanceMatrix.needsUpdate = true
        this.parentFixtures.add(headBodyMesh)
      }

      let headLensMesh: THREE.InstancedMesh | null = null
      if (g.template.headLensGeo) {
        const lensMat = new THREE.MeshLambertMaterial({
          map: g.template.texture,
          color: new THREE.Color(0xffffff),
          side: THREE.DoubleSide,
        })
        this.disposables.push(lensMat)
        headLensMesh = new THREE.InstancedMesh(g.template.headLensGeo, lensMat, count)
        headLensMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        headLensMesh.frustumCulled = false
        headLensMesh.matrixAutoUpdate = false
        for (let slot = 0; slot < count; slot++) {
          headLensMesh.setMatrixAt(slot, descriptors[g.indices[slot]].leafMatrix)
          headLensMesh.setColorAt(slot, IDLE_LENS_COLOR)
        }
        headLensMesh.instanceMatrix.needsUpdate = true
        if (headLensMesh.instanceColor) headLensMesh.instanceColor.needsUpdate = true
        this.parentFixtures.add(headLensMesh)
      }

      let headEmission: EmissionBatch | null = null
      if (g.template.headEmissionGeo) {
        headEmission = this.createEmissionBatch(
          g.template.headEmissionGeo,
          count,
          false,
          g.template.texture,
        )
        this.emissionBatches.push(headEmission)
      }

      const batch: ArticulatedBatch = {
        baseBodyMesh,
        panBodyMesh,
        headBodyMesh,
        headLensMesh,
        headEmission,
        pivotX: g.template.pivot[0],
        pivotY: g.template.pivot[1],
        pivotZ: g.template.pivot[2],
        dirtyPanMatrix: false,
        dirtyHeadMatrix: false,
        dirtyLensColor: false,
      }
      for (let slot = 0; slot < count; slot++) {
        const di = g.indices[slot]
        artBatchByDesc[di] = batch
        artSlotByDesc[di] = slot
      }
      this.artBatches.push(batch)
    }

    // 5. Single instanced PanelHaloBatch across all q7/line fixtures
    if (panelHaloCap > 0) {
      const geo = UNIT_HALO_PLANE.clone()
      this.panelHaloColorArr = new Float32Array(panelHaloCap * 4)
      this.panelHaloColorAttr = new THREE.InstancedBufferAttribute(this.panelHaloColorArr, 4)
      this.panelHaloColorAttr.setUsage(THREE.DynamicDrawUsage)
      this.panelHaloParamsArr = new Float32Array(panelHaloCap * 3)
      this.panelHaloParamsAttr = new THREE.InstancedBufferAttribute(this.panelHaloParamsArr, 3)
      this.panelHaloParamsAttr.setUsage(THREE.DynamicDrawUsage)
      geo.setAttribute('aColorPower', this.panelHaloColorAttr)
      geo.setAttribute('aHaloParams', this.panelHaloParamsAttr)

      const haloMat = new THREE.ShaderMaterial({
        vertexShader: PANEL_HALO_INSTANCED_VERT,
        fragmentShader: PANEL_HALO_INSTANCED_FRAG,
        transparent: true,
        ...MC_ADDITIVE_BLEND,
        depthWrite: false,
        side: THREE.FrontSide,
      })
      this.disposables.push(haloMat)
      const mesh = new THREE.InstancedMesh(geo, haloMat, panelHaloCap)
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.count = 0
      mesh.visible = false
      mesh.renderOrder = 6
      this.parentBeams.add(mesh)
      this.panelHaloMesh = mesh
    }

    // 6. Single instanced SpotBeamBatch across all profile/follow fixtures
    if (spotCap > 0) {
      const geo = BEAM_CONE_GEO.clone()
      this.spotColorArr = new Float32Array(spotCap * 4)
      this.spotColorAttr = new THREE.InstancedBufferAttribute(this.spotColorArr, 4)
      this.spotColorAttr.setUsage(THREE.DynamicDrawUsage)
      this.spotShapeArr = new Float32Array(spotCap * 4)
      this.spotShapeAttr = new THREE.InstancedBufferAttribute(this.spotShapeArr, 4)
      this.spotShapeAttr.setUsage(THREE.DynamicDrawUsage)
      this.spotTrigArr = new Float32Array(spotCap * 3)
      this.spotTrigAttr = new THREE.InstancedBufferAttribute(this.spotTrigArr, 3)
      this.spotTrigAttr.setUsage(THREE.DynamicDrawUsage)
      geo.setAttribute('aBeamColor', this.spotColorAttr)
      geo.setAttribute('aBeamShape', this.spotShapeAttr)
      geo.setAttribute('aBeamTrig', this.spotTrigAttr)

      const spotMat = new THREE.ShaderMaterial({
        vertexShader: SPOT_INSTANCED_VERT,
        fragmentShader: SPOT_INSTANCED_FRAG,
        transparent: true,
        ...MC_ADDITIVE_BLEND,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      this.disposables.push(spotMat)
      const mesh = new THREE.InstancedMesh(geo, spotMat, spotCap)
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.count = 0
      mesh.visible = false
      mesh.renderOrder = 5
      this.parentBeams.add(mesh)
      this.spotBeamMesh = mesh
    }

    for (let i = 0; i < descriptors.length; i++) {
      const d = descriptors[i]
      const halo = d.template.panelHalo
      handles[i] = {
        fixed: d.template.fixed,
        isPanel: d.template.isPanel,
        lensBucket: lensBatchByDesc[i],
        lensSlot: lensSlotByDesc[i],
        emissionBucket: emBatchByDesc[i],
        artBucket: artBatchByDesc[i],
        artSlot: artSlotByDesc[i],
        haloHalfW: halo?.halfW ?? 0,
        haloHalfH: halo?.halfH ?? 0,
        haloPad: halo?.haloPad ?? 0,
        haloWorldMatrix: d.haloWorldMatrix,
        leafMatrix: d.leafMatrix,
      }
    }

    return handles
  }

  beginFrame() {
    for (let i = 0; i < this.emissionBatches.length; i++) {
      this.emissionBatches[i].count = 0
    }
    this.panelHaloCount = 0
    this.spotCount = 0
  }

  setFixedLens(handle: FixtureBatchHandle, colorHex: number, hidden: boolean) {
    const b = handle.lensBucket
    if (!b || handle.lensSlot < 0) return
    if (hidden) {
      b.mesh.setMatrixAt(handle.lensSlot, ZERO_MAT4)
      b.dirtyMatrix = true
      return
    }
    b.mesh.setMatrixAt(handle.lensSlot, handle.leafMatrix)
    b.dirtyMatrix = true
    SCRATCH_COLOR.setHex(colorHex)
    b.mesh.setColorAt(handle.lensSlot, SCRATCH_COLOR)
    b.dirtyColor = true
  }

  pushFixedEmission(handle: FixtureBatchHandle, colorHex: number, brightness: number) {
    const b = handle.emissionBucket
    if (!b) return
    const idx = b.count++
    b.mesh.setMatrixAt(idx, handle.leafMatrix)
    SCRATCH_COLOR.setHex(colorHex)
    let alpha: number
    if (handle.isPanel) {
      SCRATCH_COLOR.lerp(WHITE_COLOR, Math.min(0.45, brightness * 0.42))
      alpha = Math.min(1, 0.25 + brightness * 0.75)
    } else {
      alpha = Math.min(1, 0.35 + brightness * 0.65)
    }
    const i4 = idx * 4
    b.colorArr[i4] = SCRATCH_COLOR.r
    b.colorArr[i4 + 1] = SCRATCH_COLOR.g
    b.colorArr[i4 + 2] = SCRATCH_COLOR.b
    b.colorArr[i4 + 3] = alpha
  }

  updateArticulatedPose(
    handle: FixtureBatchHandle,
    artPanDeg: number,
    artTiltDeg: number,
    outHeadMatrix: THREE.Matrix4,
  ) {
    const b = handle.artBucket
    if (!b || handle.artSlot < 0) return
    SCRATCH_M_PAN.makeRotationY(-artPanDeg * DEG2RAD)
    SCRATCH_M_PAN.premultiply(handle.leafMatrix)
    if (b.panBodyMesh) {
      b.panBodyMesh.setMatrixAt(handle.artSlot, SCRATCH_M_PAN)
      b.dirtyPanMatrix = true
    }
    SCRATCH_M_PIVOT_FWD.makeTranslation(b.pivotX, b.pivotY, b.pivotZ)
    SCRATCH_M_TILT.makeRotationX(artTiltDeg * DEG2RAD)
    SCRATCH_M_PIVOT_BACK.makeTranslation(-b.pivotX, -b.pivotY, -b.pivotZ)
    SCRATCH_M_HEAD.copy(SCRATCH_M_PAN)
      .multiply(SCRATCH_M_PIVOT_FWD)
      .multiply(SCRATCH_M_TILT)
      .multiply(SCRATCH_M_PIVOT_BACK)
    outHeadMatrix.copy(SCRATCH_M_HEAD)
    if (b.headBodyMesh) {
      b.headBodyMesh.setMatrixAt(handle.artSlot, SCRATCH_M_HEAD)
      b.dirtyHeadMatrix = true
    }
    if (b.headLensMesh) {
      b.headLensMesh.setMatrixAt(handle.artSlot, SCRATCH_M_HEAD)
      b.dirtyHeadMatrix = true
    }
  }

  setArticulatedLensColor(handle: FixtureBatchHandle, colorHex: number) {
    const b = handle.artBucket
    if (!b || !b.headLensMesh || handle.artSlot < 0) return
    SCRATCH_COLOR.setHex(colorHex)
    b.headLensMesh.setColorAt(handle.artSlot, SCRATCH_COLOR)
    b.dirtyLensColor = true
  }

  pushArticulatedEmission(
    handle: FixtureBatchHandle,
    headMatrix: THREE.Matrix4,
    colorHex: number,
    brightness: number,
  ) {
    const b = handle.artBucket?.headEmission
    if (!b) return
    const idx = b.count++
    b.mesh.setMatrixAt(idx, headMatrix)
    SCRATCH_COLOR.setHex(colorHex)
    const i4 = idx * 4
    b.colorArr[i4] = SCRATCH_COLOR.r
    b.colorArr[i4 + 1] = SCRATCH_COLOR.g
    b.colorArr[i4 + 2] = SCRATCH_COLOR.b
    b.colorArr[i4 + 3] = Math.min(1, 0.35 + brightness * 0.65)
  }

  pushPanelHalo(handle: FixtureBatchHandle, colorHex: number, power: number) {
    const mesh = this.panelHaloMesh
    if (!mesh || !handle.haloWorldMatrix) return
    const idx = this.panelHaloCount++
    mesh.setMatrixAt(idx, handle.haloWorldMatrix)
    SCRATCH_COLOR.setHex(colorHex)
    const i4 = idx * 4
    this.panelHaloColorArr[i4] = SCRATCH_COLOR.r
    this.panelHaloColorArr[i4 + 1] = SCRATCH_COLOR.g
    this.panelHaloColorArr[i4 + 2] = SCRATCH_COLOR.b
    this.panelHaloColorArr[i4 + 3] = power
    const i3 = idx * 3
    this.panelHaloParamsArr[i3] = handle.haloHalfW
    this.panelHaloParamsArr[i3 + 1] = handle.haloHalfH
    this.panelHaloParamsArr[i3 + 2] = handle.haloPad
  }

  pushSpotBeam(
    beamMatrix: THREE.Matrix4,
    r: number,
    g: number,
    b: number,
    brightness: number,
    aperture: number,
    farRadius: number,
    hitDist: number,
    maxLength: number,
    cosHalf: number,
    sinHalf: number,
    hasHit: number,
  ) {
    const mesh = this.spotBeamMesh
    if (!mesh) return
    const idx = this.spotCount++
    mesh.setMatrixAt(idx, beamMatrix)
    const i4 = idx * 4
    this.spotColorArr[i4] = r
    this.spotColorArr[i4 + 1] = g
    this.spotColorArr[i4 + 2] = b
    this.spotColorArr[i4 + 3] = brightness
    this.spotShapeArr[i4] = aperture
    this.spotShapeArr[i4 + 1] = farRadius
    this.spotShapeArr[i4 + 2] = hitDist
    this.spotShapeArr[i4 + 3] = maxLength
    const i3 = idx * 3
    this.spotTrigArr[i3] = cosHalf
    this.spotTrigArr[i3 + 1] = sinHalf
    this.spotTrigArr[i3 + 2] = hasHit
  }

  endFrame() {
    for (let i = 0; i < this.lensBatches.length; i++) {
      const b = this.lensBatches[i]
      if (b.dirtyMatrix) {
        b.mesh.instanceMatrix.needsUpdate = true
        b.dirtyMatrix = false
      }
      if (b.dirtyColor && b.mesh.instanceColor) {
        b.mesh.instanceColor.needsUpdate = true
        b.dirtyColor = false
      }
    }

    for (let i = 0; i < this.artBatches.length; i++) {
      const b = this.artBatches[i]
      if (b.dirtyPanMatrix) {
        if (b.panBodyMesh) b.panBodyMesh.instanceMatrix.needsUpdate = true
        b.dirtyPanMatrix = false
      }
      if (b.dirtyHeadMatrix) {
        if (b.headBodyMesh) b.headBodyMesh.instanceMatrix.needsUpdate = true
        if (b.headLensMesh) b.headLensMesh.instanceMatrix.needsUpdate = true
        b.dirtyHeadMatrix = false
      }
      if (b.dirtyLensColor && b.headLensMesh?.instanceColor) {
        b.headLensMesh.instanceColor.needsUpdate = true
        b.dirtyLensColor = false
      }
    }

    for (let i = 0; i < this.emissionBatches.length; i++) {
      const b = this.emissionBatches[i]
      b.mesh.count = b.count
      b.mesh.visible = b.count > 0
      if (b.count > 0) {
        flushUpdateRange(b.mesh.instanceMatrix, b.count)
        flushUpdateRange(b.colorAttr, b.count)
      }
    }

    if (this.panelHaloMesh && this.panelHaloColorAttr && this.panelHaloParamsAttr) {
      this.panelHaloMesh.count = this.panelHaloCount
      this.panelHaloMesh.visible = this.panelHaloCount > 0
      if (this.panelHaloCount > 0) {
        flushUpdateRange(this.panelHaloMesh.instanceMatrix, this.panelHaloCount)
        flushUpdateRange(this.panelHaloColorAttr, this.panelHaloCount)
        flushUpdateRange(this.panelHaloParamsAttr, this.panelHaloCount)
      }
    }

    if (this.spotBeamMesh && this.spotColorAttr && this.spotShapeAttr && this.spotTrigAttr) {
      this.spotBeamMesh.count = this.spotCount
      this.spotBeamMesh.visible = this.spotCount > 0
      if (this.spotCount > 0) {
        flushUpdateRange(this.spotBeamMesh.instanceMatrix, this.spotCount)
        flushUpdateRange(this.spotColorAttr, this.spotCount)
        flushUpdateRange(this.spotShapeAttr, this.spotCount)
        flushUpdateRange(this.spotTrigAttr, this.spotCount)
      }
    }
  }

  dispose() {
    for (const m of this.fixedBodyMeshes) {
      this.parentFixtures.remove(m)
      m.dispose()
    }
    this.fixedBodyMeshes = []

    for (const b of this.lensBatches) {
      this.parentFixtures.remove(b.mesh)
      b.mesh.dispose()
    }
    this.lensBatches = []

    for (const b of this.artBatches) {
      if (b.baseBodyMesh) {
        this.parentFixtures.remove(b.baseBodyMesh)
        b.baseBodyMesh.dispose()
      }
      if (b.panBodyMesh) {
        this.parentFixtures.remove(b.panBodyMesh)
        b.panBodyMesh.dispose()
      }
      if (b.headBodyMesh) {
        this.parentFixtures.remove(b.headBodyMesh)
        b.headBodyMesh.dispose()
      }
      if (b.headLensMesh) {
        this.parentFixtures.remove(b.headLensMesh)
        b.headLensMesh.dispose()
      }
    }
    this.artBatches = []

    for (const b of this.emissionBatches) {
      this.parentFixtures.remove(b.mesh)
      b.mesh.geometry.dispose()
      b.mesh.dispose()
    }
    this.emissionBatches = []

    if (this.panelHaloMesh) {
      this.parentBeams.remove(this.panelHaloMesh)
      this.panelHaloMesh.geometry.dispose()
      this.panelHaloMesh.dispose()
      this.panelHaloMesh = null
      this.panelHaloColorAttr = null
      this.panelHaloParamsAttr = null
    }

    if (this.spotBeamMesh) {
      this.parentBeams.remove(this.spotBeamMesh)
      this.spotBeamMesh.geometry.dispose()
      this.spotBeamMesh.dispose()
      this.spotBeamMesh = null
      this.spotColorAttr = null
      this.spotShapeAttr = null
      this.spotTrigAttr = null
    }

    for (const mat of this.disposables) {
      mat.dispose()
    }
    this.disposables = []
  }
}
