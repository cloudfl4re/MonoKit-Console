import * as THREE from 'three'
import { stageColors } from '../theme/tokens'
import {
  UNBOUND_PYRO_STAGE,
  type ExportedFixture,
  type Fixture,
  type LightingState,
  type PyroAction,
  type PyroPatch,
  type PyroPlacement,
  type SceneDocument,
  type ShowFrameEvent,
  type Snapshot,
  type UdpFramePayload,
} from '../types/monokit'
import { createEvaluatedOutput, evaluateEffectInto } from './effectEvaluator'
import {
  FixtureBatchManager,
  IDLE_LENS_HEX,
  MC_ADDITIVE_BLEND,
  SelectionBoxBatch,
  type FixtureBatchDescriptor,
  type FixtureBatchHandle,
} from './fixtureBatch'
import {
  DEFAULT_OPTICS,
  type ArticulationAngles,
  type OpticsSpec,
  beamDirection,
  computeArticulationInto,
  computeEmitterWorldOrigin,
} from './fixtureOptics'
import {
  computePlacementLeafMatrix,
  getFixtureTemplateKey,
  loadFixtureTemplate,
  loadOpticsMap,
  type FixtureModelTemplate,
} from './pixelModelLoader'
import { PyroMarkers } from './pyroMarkers'

export type CameraPreset = 'front' | 'top' | 'left' | 'right' | 'reset'
export type RenderMode = 'vanilla' | 'clay'

export type SelectionOverlay =
  | { kind: 'box'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'lasso'; points: Array<{ x: number; y: number }> }

export interface TelemetryStats {
  fps: number
  drawCalls: number
  activeBeams: number
  fixtureCount: number
  blockCount: number
}

interface FixtureTransition {
  from: LightingState
  target: LightingState
  startPerf: number
  durationMs: number
  settled: boolean
}

interface FixtureInstance {
  key: string
  liveId: string
  kind: string
  facing: string
  mount: string
  slot: string
  vertical: boolean
  bx: number
  by: number
  bz: number
  worldX: number
  worldY: number
  worldZ: number
  stageId: string
  group: string
  dimension: string
  followTarget: string
  followSuppressed: boolean
  followSmooth: { initialized: boolean; pan: number; tilt: number; length: number }
  fallbackState: LightingState
  selectable: boolean
  neutralTilt: number
  pickBox: THREE.Box3
  batchHandle: FixtureBatchHandle | null
  headMatrix: THREE.Matrix4
  transition: FixtureTransition | null
  fromState: LightingState
  interpState: LightingState
  lastLit: boolean
  lastLensColor: number
  lastLensHidden: boolean
  lastArtPan: number
  lastArtTilt: number
}

const DEFAULT_FALLBACK_STATE: LightingState = {
  enabled: false,
  color: 0xffffff,
  intensity: 0.85,
  pan: 0,
  tilt: 0,
  angle: 16,
  length: 22,
  beamCount: 7,
  fanAngle: 60,
  fanRoll: 0,
  thickness: 0.055,
  laserSheet: false,
  revision: 0,
  effect: {
    movement: 'STATIC',
    amplitude: 0,
    freq: 0.1,
    rotateSpeed: 4,
    colorMode: 'MANUAL',
    hsvSpeed: 3,
    phase: 0,
    saturation: 1,
    value: 1,
    strobe: false,
    strobeTicks: 5,
    holdStrobe: false,
    breathe: false,
    breathePeriod: 3,
    flow: false,
    flowDirection: 'FORWARD',
    flowSpeed: 4,
    flowWidth: 3,
    flowGap: 2,
    flowSlot: 0,
    flowCount: 0,
    delayTicks: 0,
    carouselSlot: 0,
    carouselCount: 0,
    carouselTicks: 5,
    instantSwitch: false,
    start: 0,
  },
}

const LASER_RIBBON_VERT = /* glsl */ `
attribute vec4 aColor;
varying vec2 vUv;
varying vec4 vColor;
varying float vViewDist;
void main() {
  vUv = uv;
  vColor = aColor;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewDist = length(mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`

const LASER_RIBBON_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec4 vColor;
varying float vViewDist;
void main() {
  bool hit = vUv.x >= 1.5;
  float t = clamp(hit ? vUv.x - 2.0 : vUv.x, 0.0, 1.0);
  float across = abs(vUv.y);
  float core = exp(-(across * across) * 34.0);
  float halo = exp(-across * 5.2) * 0.44 * (1.0 - smoothstep(0.72, 1.0, across));
  float axial = hit
    ? (0.62 + 0.38 * exp(-1.0 * t))
    : ((0.58 + 0.42 * exp(-1.1 * t)) * pow(max(1.0 - t, 0.0001), 1.15));
  float nearFade = smoothstep(0.08, 0.32, vViewDist);
  vec3 hotRgb = mix(vColor.rgb, vec3(1.0), 0.78);
  vec3 rgb = (hotRgb * core * 1.50 + vColor.rgb * halo) * axial * nearFade * vColor.a * 2.0;
  float alpha = clamp(max(rgb.r, max(rgb.g, rgb.b)), 0.0, 1.0);
  if (alpha <= 0.0005) discard;
  gl_FragColor = vec4(rgb, alpha);
}
`

const LASER_SHEET_BATCH_VERT = /* glsl */ `
attribute vec4 aColor;
varying float vT;
varying vec4 vColor;
void main() {
  vT = uv.x;
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const LASER_SHEET_BATCH_FRAG = /* glsl */ `
varying float vT;
varying vec4 vColor;
void main() {
  float axial = (0.55 + 0.45 * exp(-1.3 * vT)) * (1.0 - smoothstep(0.82, 1.0, vT));
  float alpha = 0.24 * vColor.a * axial;
  if (alpha <= 0.001) discard;
  gl_FragColor = vec4(vColor.rgb * alpha * 1.4, alpha);
}
`

const UP_Y = new THREE.Vector3(0, 1, 0)
const UNIT_SCALE = new THREE.Vector3(1, 1, 1)
const SHOW_EPOCH_MS = 1_700_000_000_000.0

interface SavedCameraState {
  tx: number
  ty: number
  tz: number
  yaw: number
  pitch: number
  distance: number
}

const CAMERA_CACHE = new Map<string, SavedCameraState>()
const CAMERA_STORAGE_PREFIX = 'monokit.camera.v1:'

function flushAttrRange(attr: THREE.BufferAttribute, vertCount: number) {
  attr.clearUpdateRanges()
  attr.addUpdateRange(0, vertCount * attr.itemSize)
  attr.needsUpdate = true
}

function cloneLightingState(st: LightingState): LightingState {
  return {
    ...st,
    effect: { ...st.effect },
  }
}

function copyLightingStateInto(dst: LightingState, src: LightingState) {
  dst.enabled = src.enabled
  dst.color = src.color
  dst.intensity = src.intensity
  dst.pan = src.pan
  dst.tilt = src.tilt
  dst.angle = src.angle
  dst.length = src.length
  dst.beamCount = src.beamCount
  dst.fanAngle = src.fanAngle
  dst.fanRoll = src.fanRoll
  dst.thickness = src.thickness
  dst.laserSheet = src.laserSheet
  dst.revision = src.revision
  dst.followTarget = src.followTarget
  const de = dst.effect
  const se = src.effect
  de.movement = se.movement
  de.amplitude = se.amplitude
  de.freq = se.freq
  de.rotateSpeed = se.rotateSpeed
  de.colorMode = se.colorMode
  de.hsvSpeed = se.hsvSpeed
  de.phase = se.phase
  de.saturation = se.saturation
  de.value = se.value
  de.strobe = se.strobe
  de.strobeTicks = se.strobeTicks
  de.holdStrobe = se.holdStrobe
  de.breathe = se.breathe
  de.breathePeriod = se.breathePeriod
  de.flow = se.flow
  de.flowDirection = se.flowDirection
  de.flowSpeed = se.flowSpeed
  de.flowWidth = se.flowWidth
  de.flowGap = se.flowGap
  de.flowSlot = se.flowSlot
  de.flowCount = se.flowCount
  de.delayTicks = se.delayTicks
  de.carouselSlot = se.carouselSlot
  de.carouselCount = se.carouselCount
  de.carouselTicks = se.carouselTicks
  de.instantSwitch = se.instantSwitch
  de.streamSmooth = se.streamSmooth
  de.start = se.start
}

export class StageRenderer {
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private fixturesGroup = new THREE.Group()
  private pyro = new PyroMarkers()
  private pyroStageId = ''
  private pyroLayout?: PyroPlacement[]
  private studioOrigin = new THREE.Vector3()
  private beamsGroup = new THREE.Group()

  private fixtureBatches: FixtureBatchManager
  private selectionBatch = new SelectionBoxBatch()

  private laserBatchMesh: THREE.Mesh
  private laserPosScratch: number[] = []
  private laserUvScratch: number[] = []
  private laserColScratch: number[] = []
  private laserCapacity = 0
  private laserPosArr = new Float32Array(0)
  private laserUvArr = new Float32Array(0)
  private laserColArr = new Float32Array(0)

  private laserSheetBatchMesh: THREE.Mesh
  private laserSheetPosScratch: number[] = []
  private laserSheetUvScratch: number[] = []
  private laserSheetColScratch: number[] = []
  private laserSheetCapacity = 0
  private laserSheetPosArr = new Float32Array(0)
  private laserSheetUvArr = new Float32Array(0)
  private laserSheetColArr = new Float32Array(0)

  private opticsMap: Record<string, OpticsSpec> = DEFAULT_OPTICS
  private currentDoc: SceneDocument | null = null
  private sceneBoundsCenter = new THREE.Vector3(0, 2, 0)
  private sceneRadius = 18

  private snapshot: Snapshot | null = null
  private snapshotById = new Map<string, Fixture>()
  private prevSnapshotById = new Map<string, Fixture>()
  private udpStates = new Map<string, LightingState>()
  private showOverrides = new Map<string, LightingState>()
  private optimisticOverrides = new Map<string, LightingState>()
  private flowOrder = new Map<string, { slot: number; count: number }>()
  private serverOffsetMs = 0

  private showClockMs = 0
  private showClockPlaying = false
  private showClockSyncPerf = 0

  private instances = new Map<string, FixtureInstance>()
  private instancesList: FixtureInstance[] = []
  private selectedIds = new Set<string>()
  private selectedPositionsScratch: FixtureInstance[] = []
  private beamsVisible = true
  private showModeActive = false

  private tmpOrigin = new THREE.Vector3()
  private tmpDir = new THREE.Vector3()
  private tmpQuat = new THREE.Quaternion()
  private tmpBeamMat = new THREE.Matrix4()
  private tmpMid = new THREE.Vector3()
  private tmpFwd = new THREE.Vector3()
  private tmpRight = new THREE.Vector3()
  private tmpUp = new THREE.Vector3()
  private tmpSpanAxis = new THREE.Vector3()
  private tmpRayDir = new THREE.Vector3()
  private tmpCamFwd = new THREE.Vector3()
  private tmpCamRight = new THREE.Vector3()
  private tmpCamUp = new THREE.Vector3()
  private tmpHitPt = new THREE.Vector3()
  private tmpNdc = new THREE.Vector2()
  private tmpProj = new THREE.Vector3()
  private tmpColor = new THREE.Color()
  private scratchEval = createEvaluatedOutput()
  private scratchArt: ArticulationAngles = { pan: 0, tilt: 0 }
  private rayEndpointsScratch: THREE.Vector3[] = []
  private rayDirsScratch: THREE.Vector3[] = []

  private target = new THREE.Vector3(0, 2, 0)
  private desiredTarget = new THREE.Vector3(0, 2, 0)
  private yaw = 0.65
  private desiredYaw = 0.65
  private pitch = 0.35
  private desiredPitch = 0.35
  private distance = 22
  private desiredDistance = 22
  private currentSceneKey = '__studio__'
  private cameraDirty = false
  private lastCameraSaveAt = 0

  private dragging: 'orbit' | 'pan' | 'box' | 'lasso' | null = null
  private dragStart = { x: 0, y: 0 }
  private selectOriginLocal = { x: 0, y: 0 }
  private selectAdditive = false
  private lassoPoints: Array<{ x: number; y: number }> = []
  private multiSelectMode = false
  private lassoMode = false
  private movedDist = 0
  private keys = new Set<string>()

  private raycaster = new THREE.Raycaster()
  private rafId = 0
  private disposed = false
  private paused = false
  private sceneLoadSeq = 0
  private lastTickT = performance.now()
  private fpsFrames = 0
  private fpsAccum = 0
  private currentFps = 60

  private baseMaxDpr = Math.min(window.devicePixelRatio || 1, 1.5)
  private currentDpr = this.baseMaxDpr
  private lowFpsStreak = 0
  private highFpsStreak = 0

  private onSelectCb?: (id: string, additive: boolean) => void
  private onSelectPyro?: (id: string, additive: boolean) => void
  private onSelectManyCb?: (ids: string[], additive: boolean) => void
  private onSelectionOverlayCb?: (overlay: SelectionOverlay | null) => void
  private onTelemetryCb?: (stats: TelemetryStats) => void
  private telemetryTimer = 0
  private generation = 0

  constructor(
    container: HTMLElement,
    opts?: {
      onSelectFixture?: (id: string, additive: boolean) => void
      onSelectPyro?: (id: string, additive: boolean) => void
      onSelectFixtures?: (ids: string[], additive: boolean) => void
      onSelectionOverlay?: (overlay: SelectionOverlay | null) => void
      onTelemetry?: (stats: TelemetryStats) => void
    },
  ) {
    this.container = container
    this.onSelectCb = opts?.onSelectFixture
    this.onSelectPyro = opts?.onSelectPyro
    this.onSelectManyCb = opts?.onSelectFixtures
    this.onSelectionOverlayCb = opts?.onSelectionOverlay
    this.onTelemetryCb = opts?.onTelemetry

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color(stageColors.background)

    const w = Math.max(container.clientWidth, 320)
    const h = Math.max(container.clientHeight, 240)
    this.camera = new THREE.PerspectiveCamera(54, w / h, 0.1, 420)

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.setPixelRatio(this.currentDpr)
    this.renderer.setSize(w, h)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    container.appendChild(this.renderer.domElement)

    const amb = new THREE.AmbientLight(0xd8dde8, 0.65)
    const dir = new THREE.DirectionalLight(0xfff4e0, 0.72)
    dir.position.set(16, 28, 14)
    const fill = new THREE.DirectionalLight(0x88a2cc, 0.25)
    fill.position.set(-18, 10, -14)
    this.scene.add(amb, dir, fill)

    const laserGeo = new THREE.BufferGeometry()
    const laserMat = new THREE.ShaderMaterial({
      vertexShader: LASER_RIBBON_VERT,
      fragmentShader: LASER_RIBBON_FRAG,
      transparent: true,
      ...MC_ADDITIVE_BLEND,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.laserBatchMesh = new THREE.Mesh(laserGeo, laserMat)
    this.laserBatchMesh.frustumCulled = false
    this.laserBatchMesh.visible = false
    this.laserBatchMesh.renderOrder = 6
    this.beamsGroup.add(this.laserBatchMesh)

    const sheetGeo = new THREE.BufferGeometry()
    const sheetMat = new THREE.ShaderMaterial({
      vertexShader: LASER_SHEET_BATCH_VERT,
      fragmentShader: LASER_SHEET_BATCH_FRAG,
      transparent: true,
      ...MC_ADDITIVE_BLEND,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.laserSheetBatchMesh = new THREE.Mesh(sheetGeo, sheetMat)
    this.laserSheetBatchMesh.frustumCulled = false
    this.laserSheetBatchMesh.visible = false
    this.laserSheetBatchMesh.renderOrder = 5
    this.beamsGroup.add(this.laserSheetBatchMesh)

    this.fixtureBatches = new FixtureBatchManager(this.fixturesGroup, this.beamsGroup)
    this.scene.add(this.fixturesGroup, this.beamsGroup, this.selectionBatch.mesh, this.pyro.group)

    loadOpticsMap().then((m) => {
      this.opticsMap = m
    })

    this.bindEvents()
    this.restoreCameraState(this.currentSceneKey)
    this.updateCameraTransform(true)
    this.loop()
  }

  private saveCameraState(force = false) {
    const now = performance.now()
    if (!force && (!this.cameraDirty || now - this.lastCameraSaveAt < 250)) {
      return
    }
    const st: SavedCameraState = {
      tx: this.desiredTarget.x,
      ty: this.desiredTarget.y,
      tz: this.desiredTarget.z,
      yaw: this.desiredYaw,
      pitch: this.desiredPitch,
      distance: this.desiredDistance,
    }
    CAMERA_CACHE.set(this.currentSceneKey, st)
    try {
      window.localStorage.setItem(CAMERA_STORAGE_PREFIX + this.currentSceneKey, JSON.stringify(st))
    } catch {
      // Ignore storage quota errors
    }
    this.cameraDirty = false
    this.lastCameraSaveAt = now
  }

  private restoreCameraState(sceneKey: string): boolean {
    let st = CAMERA_CACHE.get(sceneKey)
    if (!st) {
      try {
        const raw = window.localStorage.getItem(CAMERA_STORAGE_PREFIX + sceneKey)
        if (raw) {
          st = JSON.parse(raw) as SavedCameraState
          CAMERA_CACHE.set(sceneKey, st)
        }
      } catch {
        st = undefined
      }
    }
    if (
      !st ||
      !Number.isFinite(st.tx) ||
      !Number.isFinite(st.ty) ||
      !Number.isFinite(st.tz) ||
      !Number.isFinite(st.yaw) ||
      !Number.isFinite(st.pitch) ||
      !Number.isFinite(st.distance) ||
      st.distance < 1 ||
      st.distance > 300
    ) {
      return false
    }
    this.target.set(st.tx, st.ty, st.tz)
    this.desiredTarget.set(st.tx, st.ty, st.tz)
    this.yaw = st.yaw
    this.desiredYaw = st.yaw
    this.pitch = st.pitch
    this.desiredPitch = st.pitch
    this.distance = st.distance
    this.desiredDistance = st.distance
    this.cameraDirty = false
    this.updateCameraTransform(true)
    return true
  }

  syncSize() {
    if (this.disposed) return
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    if (w <= 0 || h <= 0) return
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  setPaused(paused: boolean) {
    if (this.disposed || this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.saveCameraState(true)
      this.keys.clear()
      if (this.dragging === 'box' || this.dragging === 'lasso') {
        this.onSelectionOverlayCb?.(null)
      }
      this.dragging = null
      this.lassoPoints = []
      this.updateCursor()
      if (this.rafId) {
        cancelAnimationFrame(this.rafId)
        this.rafId = 0
      }
    } else {
      this.restoreCameraState(this.currentSceneKey)
      this.syncSize()
      this.lastTickT = performance.now()
      this.fpsFrames = 0
      this.fpsAccum = 0
      this.lowFpsStreak = 0
      this.highFpsStreak = 0
      if (!this.rafId) {
        this.loop()
      }
    }
  }

  setRenderMode(_mode: RenderMode) {
    if (this.disposed) return
  }

  setBeamsVisible(visible: boolean) {
    this.beamsVisible = visible
    this.beamsGroup.visible = visible
  }

  private refreshSelectionBatch() {
    if (this.selectedIds.size === 0 || this.instancesList.length === 0) {
      this.selectionBatch.clear()
      return
    }
    const list = this.selectedPositionsScratch
    list.length = 0
    for (let i = 0; i < this.instancesList.length; i++) {
      const inst = this.instancesList[i]
      if (this.selectedIds.has(inst.liveId)) {
        list.push(inst)
      }
    }
    this.selectionBatch.update(list)
  }

  setSelectedIds(ids: string[]) {
    this.selectedIds = new Set(ids)
    this.refreshSelectionBatch()
  }

  setMultiSelectMode(enabled: boolean) {
    this.multiSelectMode = enabled
  }

  setLassoMode(enabled: boolean) {
    this.lassoMode = enabled
    this.updateCursor()
  }

  private updateCursor() {
    const el = this.renderer.domElement
    if (this.dragging === 'orbit' || this.dragging === 'pan') {
      el.style.cursor = 'grabbing'
    } else if (this.dragging === 'box' || this.dragging === 'lasso' || this.lassoMode) {
      el.style.cursor = 'crosshair'
    } else {
      el.style.cursor = ''
    }
  }

  setCameraPreset(preset: CameraPreset) {
    const c = this.sceneBoundsCenter
    const r = Math.max(8, this.sceneRadius * 1.45)
    this.desiredTarget.copy(c)
    if (preset === 'front') {
      this.desiredYaw = 0
      this.desiredPitch = 0.22
      this.desiredDistance = r
    } else if (preset === 'top') {
      this.desiredYaw = 0
      this.desiredPitch = 1.42
      this.desiredDistance = r * 1.15
    } else if (preset === 'left') {
      this.desiredYaw = -Math.PI / 2
      this.desiredPitch = 0.22
      this.desiredDistance = r
    } else if (preset === 'right') {
      this.desiredYaw = Math.PI / 2
      this.desiredPitch = 0.22
      this.desiredDistance = r
    } else {
      this.desiredYaw = 0.65
      this.desiredPitch = 0.35
      this.desiredDistance = r
    }
    this.cameraDirty = true
    this.saveCameraState(true)
  }

  async loadScene(doc: SceneDocument | null, _atlasUrl?: string) {
    const seq = ++this.sceneLoadSeq
    if (this.cameraDirty) {
      this.saveCameraState(true)
    }
    this.currentSceneKey = doc ? doc.name : '__studio__'
    this.currentDoc = doc

    if (!doc) {
      this.restoreCameraState(this.currentSceneKey)
      await this.rebuildFixtures()
      return
    }

    if (this.disposed || seq !== this.sceneLoadSeq) return
    const min = doc.bounds.min
    const max = doc.bounds.max
    this.sceneBoundsCenter.set(
      (min[0] + max[0] + 1) * 0.5,
      (min[1] + max[1] + 1) * 0.5,
      (min[2] + max[2] + 1) * 0.5,
    )
    const dx = max[0] - min[0] + 1
    const dy = max[1] - min[1] + 1
    const dz = max[2] - min[2] + 1
    this.sceneRadius = Math.max(8, Math.hypot(dx, dy, dz) * 0.65)
    if (!this.restoreCameraState(this.currentSceneKey)) {
      this.setCameraPreset('reset')
    }
    await this.rebuildFixtures()
  }

  private recomputeFlowOrder() {
    this.flowOrder.clear()
    const buckets = new Map<string, FixtureInstance[]>()
    for (let i = 0; i < this.instancesList.length; i++) {
      const inst = this.instancesList[i]
      if (
        inst.kind !== 'profile' &&
        inst.kind !== 'follow' &&
        inst.kind !== 'laser' &&
        inst.kind !== 'q7' &&
        inst.kind !== 'line'
      ) {
        continue
      }
      const st = this.resolveBaseState(inst)
      if (!st.effect.flow) continue
      const sid = inst.stageId || ''
      if (!sid) continue
      const dim = inst.dimension || this.currentDoc?.dimension || ''
      const grp = inst.group || ''
      const key = `${sid}\0${inst.kind}\0${dim}\0${grp}`
      const arr = buckets.get(key)
      if (arr) arr.push(inst)
      else buckets.set(key, [inst])
    }

    for (const members of buckets.values()) {
      const n = members.length
      if (n === 1) {
        this.flowOrder.set(members[0].liveId, { slot: 0, count: 1 })
        continue
      }
      let cx = 0
      let cy = 0
      let cz = 0
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      let minZ = Infinity
      let maxZ = -Infinity
      for (const r of members) {
        cx += r.worldX
        cy += r.worldY
        cz += r.worldZ
        if (r.worldX < minX) minX = r.worldX
        if (r.worldX > maxX) maxX = r.worldX
        if (r.worldY < minY) minY = r.worldY
        if (r.worldY > maxY) maxY = r.worldY
        if (r.worldZ < minZ) minZ = r.worldZ
        if (r.worldZ > maxZ) maxZ = r.worldZ
      }
      cx /= n
      cy /= n
      cz /= n
      let sxx = 0
      let sxy = 0
      let sxz = 0
      let syy = 0
      let syz = 0
      let szz = 0
      for (const r of members) {
        const dx = r.worldX - cx
        const dy = r.worldY - cy
        const dz = r.worldZ - cz
        sxx += dx * dx
        sxy += dx * dy
        sxz += dx * dz
        syy += dy * dy
        syz += dy * dz
        szz += dz * dz
      }
      const spanX = maxX - minX
      const spanY = maxY - minY
      const spanZ = maxZ - minZ
      let ax = 0
      let ay = 0
      let az = 0
      if (spanX >= spanY && spanX >= spanZ) ax = 1
      else if (spanZ >= spanY) az = 1
      else ay = 1
      for (let iter = 0; iter < 8; iter++) {
        const nx = sxx * ax + sxy * ay + sxz * az
        const ny = sxy * ax + syy * ay + syz * az
        const nz = sxz * ax + syz * ay + szz * az
        const len = Math.hypot(nx, ny, nz)
        if (len < 1e-9) break
        ax = nx / len
        ay = ny / len
        az = nz / len
      }
      if (Math.abs(ax) >= Math.abs(ay) && Math.abs(ax) >= Math.abs(az)) {
        if (ax < 0) {
          ax = -ax
          ay = -ay
          az = -az
        }
        if (ax >= 0.82) {
          ax = 1
          ay = 0
          az = 0
        }
      } else if (Math.abs(az) >= Math.abs(ay)) {
        if (az < 0) {
          ax = -ax
          ay = -ay
          az = -az
        }
        if (az >= 0.82) {
          ax = 0
          ay = 0
          az = 1
        }
      } else {
        if (ay < 0) {
          ax = -ax
          ay = -ay
          az = -az
        }
        if (ay >= 0.82) {
          ax = 0
          ay = 1
          az = 0
        }
      }

      const proj = new Array<number>(n)
      let minP = Infinity
      let maxP = -Infinity
      for (let i = 0; i < n; i++) {
        const r = members[i]
        const p = r.worldX * ax + r.worldY * ay + r.worldZ * az
        proj[i] = p
        if (p < minP) minP = p
        if (p > maxP) maxP = p
      }
      const totalSpan = maxP - minP
      if (totalSpan < 1e-4) {
        for (const r of members) this.flowOrder.set(r.liveId, { slot: 0, count: 1 })
        continue
      }
      const sorted = [...proj].sort((a, b) => a - b)
      const gaps: number[] = []
      let prevUnique = sorted[0]
      for (let i = 1; i < n; i++) {
        const diff = sorted[i] - prevUnique
        if (diff > 0.25) {
          gaps.push(diff)
          prevUnique = sorted[i]
        }
      }
      let step = 1.0
      if (gaps.length > 0) {
        gaps.sort((a, b) => a - b)
        step = Math.max(0.5, gaps[Math.floor(gaps.length / 2)])
      }
      const count = Math.max(2, Math.min(2047, Math.round(totalSpan / step) + 1))
      const normStep = totalSpan / (count - 1)
      for (let i = 0; i < n; i++) {
        const slot = Math.max(0, Math.min(count - 1, Math.round((proj[i] - minP) / normStep)))
        this.flowOrder.set(members[i].liveId, { slot, count })
      }
    }
  }

  setSelectedPyroIds(ids: string[]) {
    this.pyro.select(ids)
  }

  triggerLivePyro(ids: string[], mode: PyroAction, active: boolean, patch?: PyroPatch) {
    this.pyro.triggerLocal(ids, mode, active, patch)
  }

  private syncPyroMarkers() {
    const doc = this.currentDoc
    const devices = (this.snapshot?.pyroDevices ?? this.pyroLayout ?? []).filter((d) => {
      if (doc?.dimension && d.dimension && d.dimension !== doc.dimension) return false
      if (this.pyroStageId === UNBOUND_PYRO_STAGE) return !d.stageId
      return !this.pyroStageId || d.stageId === this.pyroStageId || !d.stageId
    })
    if (!doc && !this.snapshot?.fixtures?.length && devices.length) {
      const bounds = new THREE.Box3()
      for (const d of devices) bounds.expandByPoint(new THREE.Vector3(d.x, d.y, d.z))
      bounds.getCenter(this.studioOrigin).round()
      this.studioOrigin.y = bounds.min.y
      this.sceneBoundsCenter.set(0, (bounds.max.y - bounds.min.y) / 2 + 1, 0)
      this.sceneRadius = Math.max(8, bounds.getSize(new THREE.Vector3()).length() * 0.75)
    }
    this.pyro.update(devices, doc?.origin ?? this.studioOrigin)
  }

  updateSnapshot(snap: Snapshot | null, pyroStageId = '', pyroLayout?: PyroPlacement[]) {
    const prevCount = this.snapshot?.fixtures?.length ?? 0
    const prevPyroCount = (this.snapshot?.pyroDevices?.length ?? 0) + (this.pyroLayout?.length ?? 0)
    const nextPyroCount = (snap?.pyroDevices?.length ?? 0) + (pyroLayout?.length ?? 0)
    const prevStage = this.pyroStageId
    this.pyroStageId = pyroStageId
    this.pyroLayout = pyroLayout
    this.snapshot = snap

    const prevMap = this.snapshotById
    const nextMap = this.prevSnapshotById
    nextMap.clear()
    let flowChanged = false
    const fixtures = snap?.fixtures
    if (fixtures) {
      for (let i = 0; i < fixtures.length; i++) {
        const f = fixtures[i]
        nextMap.set(f.id, f)
        if (!flowChanged) {
          const prevF = prevMap.get(f.id)
          if (!prevF || prevF.state.effect.flow !== f.state.effect.flow) {
            flowChanged = true
          }
        }
      }
    }
    if (nextMap.size !== prevMap.size) {
      flowChanged = true
    }
    prevMap.clear()
    this.snapshotById = nextMap
    this.prevSnapshotById = prevMap

    if (!this.currentDoc && ((fixtures?.length ?? 0) !== prevCount || prevStage !== pyroStageId)) {
      void this.rebuildFixtures()
    } else {
      if (prevPyroCount > 0 || nextPyroCount > 0 || prevStage !== pyroStageId) {
        this.syncPyroMarkers()
      }
      const flowMetaChanged = this.rebindLiveIds()
      if (flowChanged || flowMetaChanged) {
        this.recomputeFlowOrder()
      }
    }
  }

  clearUdpStates() {
    if (this.udpStates.size === 0) return
    this.udpStates.clear()
    this.recomputeFlowOrder()
  }

  seedUdpStates(map: Map<string, LightingState>, serverTimeMs: number) {
    if (serverTimeMs > 0) {
      this.setServerTimeMs(serverTimeMs)
    }
    let flowSigChanged = false
    for (const [id, st] of map) {
      const prev = this.udpStates.get(id)
      if (!prev || prev.effect.flow !== st.effect.flow) {
        flowSigChanged = true
      }
      this.udpStates.set(id, st)
    }
    if (flowSigChanged) {
      this.recomputeFlowOrder()
    }
  }

  applyUdpFrame(frame: UdpFramePayload) {
    if (frame.serverTimeMs > 0) {
      this.serverOffsetMs = frame.serverTimeMs - performance.timeOrigin - performance.now()
    }
    let flowSigChanged = false
    if (frame.reset) {
      if (this.udpStates.size > 0) {
        this.udpStates.clear()
        flowSigChanged = true
      }
    }
    const updates = frame.updates
    for (const id in updates) {
      if (!Object.prototype.hasOwnProperty.call(updates, id)) continue
      const st = updates[id]
      const prev = this.udpStates.get(id)
      if (!prev || prev.effect.flow !== st.effect.flow) {
        flowSigChanged = true
      }
      this.udpStates.set(id, st)
    }
    if (flowSigChanged) {
      this.recomputeFlowOrder()
    }
  }

  setServerTimeMs(serverTimeMs: number) {
    if (serverTimeMs > 0) {
      this.serverOffsetMs = serverTimeMs - (performance.timeOrigin + performance.now())
    }
  }

  setShowClock(timeMs: number, playing: boolean) {
    this.showClockMs = timeMs
    this.showClockPlaying = playing
    this.showClockSyncPerf = performance.now()
  }

  private clearAllTransitions() {
    for (let i = 0; i < this.instancesList.length; i++) {
      this.instancesList[i].transition = null
    }
  }

  applyShowFrameEvent(ev: ShowFrameEvent) {
    const hasChanges = ev.changes !== undefined && hasAnyKey(ev.changes)
    const hasPyroActive = ev.pyroActive !== undefined && hasAnyKey(ev.pyroActive)
    const hasPyroCues = ev.pyroCues !== undefined && hasAnyKey(ev.pyroCues)
    const emptyMirror = ev.reset && !hasChanges && !hasPyroActive && !hasPyroCues
    if (emptyMirror) {
      this.pyro.show()
      if (this.showModeActive) {
        this.showOverrides.clear()
        this.showModeActive = false
        this.showClockPlaying = false
        this.recomputeFlowOrder()
      }
      return
    }
    this.pyro.show(ev.pyroActive, ev.pyroCues, ev.reset)
    this.showModeActive = true
    this.setShowClock(ev.timeMs, ev.playing)
    if (ev.reset && !ev.playing) {
      this.clearAllTransitions()
    }
    let flowSigChanged = false
    if (ev.reset) {
      const next = ev.changes ?? {}
      let nextCount = 0
      for (const id in next) {
        if (!Object.prototype.hasOwnProperty.call(next, id)) continue
        nextCount++
        if (!flowSigChanged) {
          const prev = this.showOverrides.get(id)
          if (!prev || prev.effect.flow !== next[id].effect.flow) {
            flowSigChanged = true
          }
        }
      }
      if (nextCount !== this.showOverrides.size) {
        flowSigChanged = true
      }
      this.showOverrides.clear()
      for (const id in next) {
        if (!Object.prototype.hasOwnProperty.call(next, id)) continue
        this.showOverrides.set(id, next[id])
      }
    } else if (ev.changes) {
      const changes = ev.changes
      for (const id in changes) {
        if (!Object.prototype.hasOwnProperty.call(changes, id)) continue
        const st = changes[id]
        const prev = this.showOverrides.get(id)
        if (!prev || prev.effect.flow !== st.effect.flow) {
          flowSigChanged = true
        }
        this.showOverrides.set(id, st)
      }
    }
    if (flowSigChanged) {
      this.recomputeFlowOrder()
    }
  }

  setShowOverrides(overrides: Record<string, LightingState> | null) {
    this.pyro.show()
    if (!overrides) {
      if (this.showModeActive) {
        this.showOverrides.clear()
        this.clearAllTransitions()
        this.showModeActive = false
        this.showClockPlaying = false
        this.recomputeFlowOrder()
      }
      return
    }
    let flowSigChanged = !this.showModeActive
    let nextCount = 0
    for (const id in overrides) {
      if (!Object.prototype.hasOwnProperty.call(overrides, id)) continue
      nextCount++
      if (!flowSigChanged) {
        const prev = this.showOverrides.get(id)
        if (!prev || prev.effect.flow !== overrides[id].effect.flow) {
          flowSigChanged = true
        }
      }
    }
    if (nextCount !== this.showOverrides.size) {
      flowSigChanged = true
    }
    this.showOverrides.clear()
    this.showModeActive = true
    for (const id in overrides) {
      if (!Object.prototype.hasOwnProperty.call(overrides, id)) continue
      this.showOverrides.set(id, overrides[id])
    }
    if (flowSigChanged) {
      this.recomputeFlowOrder()
    }
  }

  setOptimisticOverrides(overrides: Record<string, LightingState> | null) {
    this.optimisticOverrides.clear()
    if (overrides) {
      for (const id in overrides) {
        if (!Object.prototype.hasOwnProperty.call(overrides, id)) continue
        this.optimisticOverrides.set(id, overrides[id])
      }
    }
    this.recomputeFlowOrder()
  }

  private clearFixtures() {
    this.fixtureBatches.dispose()
    this.selectionBatch.clear()
    this.instances.clear()
    this.instancesList = []
    this.selectedPositionsScratch.length = 0
    this.flowOrder.clear()
    this.laserBatchMesh.visible = false
    this.laserBatchMesh.geometry.setDrawRange(0, 0)
    this.laserSheetBatchMesh.visible = false
    this.laserSheetBatchMesh.geometry.setDrawRange(0, 0)
  }

  private async rebuildFixtures() {
    const gen = ++this.generation
    this.clearFixtures()

    type PendingItem =
      | { kind: 'exported'; data: ExportedFixture }
      | { kind: 'studio'; data: Fixture; ox: number; oy: number; oz: number }

    const pending: PendingItem[] = []

    if (this.currentDoc) {
      this.syncPyroMarkers()
      const list = this.currentDoc.fixtures
      for (let i = 0; i < list.length; i++) {
        pending.push({ kind: 'exported', data: list[i] })
      }
    } else if (this.snapshot?.fixtures?.length) {
      const list =
        this.pyroStageId && this.pyroStageId !== UNBOUND_PYRO_STAGE
          ? this.snapshot.fixtures.filter((f) => f.stageId === this.pyroStageId)
          : this.snapshot.fixtures
      if (list.length === 0) {
        this.syncPyroMarkers()
        return
      }
      let cx = 0
      let minY = Infinity
      let cz = 0
      for (let i = 0; i < list.length; i++) {
        const f = list[i]
        cx += f.x
        if (f.y < minY) minY = f.y
        cz += f.z
      }
      cx = Math.round(cx / list.length)
      const cy = Math.round(minY)
      cz = Math.round(cz / list.length)
      this.sceneBoundsCenter.set(0, 2, 0)
      this.sceneRadius = 18
      this.studioOrigin.set(cx, cy, cz)
      this.syncPyroMarkers()
      for (let i = 0; i < list.length; i++) {
        pending.push({ kind: 'studio', data: list[i], ox: cx, oy: cy, oz: cz })
      }
    } else {
      this.syncPyroMarkers()
      return
    }

    if (pending.length === 0) return

    // Load only the distinct (renderKind, templateKey) templates in parallel
    const templateLoads = new Map<string, Promise<FixtureModelTemplate>>()
    const itemTemplateKeys: string[] = new Array(pending.length)
    for (let i = 0; i < pending.length; i++) {
      const f = pending[i].data
      const { templateKey } = getFixtureTemplateKey(f.kind, f.facing, f.mount)
      itemTemplateKeys[i] = templateKey
      if (!templateLoads.has(templateKey)) {
        templateLoads.set(
          templateKey,
          loadFixtureTemplate(f.kind, f.facing, f.mount).catch(() => {
            throw new Error(`Failed to load template ${templateKey}`)
          }),
        )
      }
    }

    const loadedTemplates = new Map<string, FixtureModelTemplate>()
    await Promise.all(
      Array.from(templateLoads.entries()).map(async ([key, promise]) => {
        try {
          loadedTemplates.set(key, await promise)
        } catch {
          // Skip unavailable model templates cleanly
        }
      }),
    )

    if (this.disposed || gen !== this.generation) return

    const descriptors: FixtureBatchDescriptor[] = []
    const descInstances: FixtureInstance[] = []
    const instancesList: FixtureInstance[] = []

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]
      const f = item.data
      const template = loadedTemplates.get(itemTemplateKeys[i])
      const key =
        item.kind === 'exported'
          ? `${item.data.x},${item.data.y},${item.data.z}`
          : item.data.id
      const liveId =
        item.kind === 'exported'
          ? item.data.id || `${item.data.worldX},${item.data.worldY},${item.data.worldZ}`
          : item.data.id
      const bx = item.kind === 'exported' ? item.data.x : item.data.x - item.ox
      const by = item.kind === 'exported' ? item.data.y : item.data.y - item.oy
      const bz = item.kind === 'exported' ? item.data.z : item.data.z - item.oz
      const worldX = item.kind === 'exported' ? item.data.worldX : item.data.x
      const worldY = item.kind === 'exported' ? item.data.worldY : item.data.y
      const worldZ = item.kind === 'exported' ? item.data.worldZ : item.data.z
      const dimension =
        item.kind === 'exported' ? this.currentDoc?.dimension ?? '' : item.data.dimension ?? ''
      const fallbackState =
        (item.kind === 'exported' ? item.data.initialState : item.data.state) ??
        DEFAULT_FALLBACK_STATE
      const followSuppressed = item.kind === 'studio' ? item.data.followSuppressed : false

      const leafMatrix = new THREE.Matrix4()
      computePlacementLeafMatrix(f.kind, f.facing, f.mount, f.slot, f.vertical, bx, by, bz, leafMatrix)

      const pickBox = template
        ? template.localPickBox.clone().applyMatrix4(leafMatrix)
        : new THREE.Box3(
            new THREE.Vector3(bx, by, bz),
            new THREE.Vector3(bx + 1, by + 1, bz + 1),
          )

      const inst: FixtureInstance = {
        key,
        liveId,
        kind: f.kind,
        facing: f.facing,
        mount: f.mount,
        slot: f.slot,
        vertical: f.vertical,
        bx,
        by,
        bz,
        worldX,
        worldY,
        worldZ,
        stageId: f.stageId ?? '',
        group: f.group ?? '',
        dimension,
        followTarget: fallbackState.followTarget ?? '',
        followSuppressed,
        followSmooth: { initialized: false, pan: 0, tilt: 0, length: 24 },
        fallbackState,
        selectable: template ? template.selectable : !f.kind.startsWith('truss'),
        neutralTilt: template?.neutralTilt ?? 0,
        pickBox,
        batchHandle: null,
        headMatrix: leafMatrix.clone(),
        transition: null,
        fromState: cloneLightingState(fallbackState),
        interpState: cloneLightingState(fallbackState),
        lastLit: false,
        lastLensColor: IDLE_LENS_HEX,
        lastLensHidden: false,
        lastArtPan: NaN,
        lastArtTilt: NaN,
      }
      this.instances.set(inst.key, inst)
      instancesList.push(inst)

      if (template) {
        const haloWorldMatrix = template.panelHalo
          ? new THREE.Matrix4().multiplyMatrices(leafMatrix, template.panelHalo.localMatrix)
          : null
        descriptors.push({ template, leafMatrix, haloWorldMatrix })
        descInstances.push(inst)
      }
    }

    this.instancesList = instancesList
    const handles = this.fixtureBatches.build(descriptors)
    for (let i = 0; i < handles.length; i++) {
      descInstances[i].batchHandle = handles[i]
    }

    if (this.currentDoc) {
      this.rebindLiveIds()
    }
    this.refreshSelectionBatch()
    this.recomputeFlowOrder()
  }

  private rebindLiveIds(): boolean {
    if (!this.snapshot) return false
    let byWorldPos: Map<string, Fixture> | null = null
    let liveIdChanged = false
    let flowMetaChanged = false
    for (let i = 0; i < this.instancesList.length; i++) {
      const inst = this.instancesList[i]
      let matched = this.snapshotById.get(inst.liveId)
      if (!matched) {
        if (!byWorldPos) {
          byWorldPos = new Map<string, Fixture>()
          const fixtures = this.snapshot.fixtures ?? []
          for (let j = 0; j < fixtures.length; j++) {
            const f = fixtures[j]
            byWorldPos.set(`${f.x},${f.y},${f.z}`, f)
          }
        }
        matched = byWorldPos.get(`${inst.worldX},${inst.worldY},${inst.worldZ}`)
      }
      if (matched) {
        const nextStageId = matched.stageId ?? inst.stageId
        const nextGroup = matched.group ?? ''
        const nextDimension = matched.dimension ?? inst.dimension
        if (inst.liveId !== matched.id) {
          liveIdChanged = true
          flowMetaChanged = true
        } else if (
          inst.stageId !== nextStageId ||
          inst.group !== nextGroup ||
          inst.dimension !== nextDimension
        ) {
          flowMetaChanged = true
        }
        inst.liveId = matched.id
        inst.stageId = nextStageId
        inst.group = nextGroup
        inst.dimension = nextDimension
        inst.followTarget = matched.state?.followTarget ?? inst.followTarget
        inst.followSuppressed = matched.followSuppressed
      }
    }
    if (liveIdChanged) {
      this.refreshSelectionBatch()
    }
    return flowMetaChanged
  }

  private resolveBaseState(inst: FixtureInstance): LightingState {
    if (this.showModeActive) {
      const sh = this.showOverrides.get(inst.liveId)
      if (sh) return sh
    }
    const opt = this.optimisticOverrides.get(inst.liveId)
    if (opt) return opt
    const udp = this.udpStates.get(inst.liveId)
    const snap = this.snapshotById.get(inst.liveId)?.state
    if (udp && snap) {
      return udp.revision >= snap.revision ? udp : snap
    }
    return udp ?? snap ?? inst.fallbackState
  }

  private emitLaserRibbon(
    origin: THREE.Vector3,
    end: THREE.Vector3,
    dir: THREE.Vector3,
    halfWidth: number,
    hit: boolean,
    r: number,
    g: number,
    b: number,
    a: number,
  ) {
    const midX = (origin.x + end.x) * 0.5
    const midY = (origin.y + end.y) * 0.5
    const midZ = (origin.z + end.z) * 0.5
    const vx = this.camera.position.x - midX
    const vy = this.camera.position.y - midY
    const vz = this.camera.position.z - midZ
    let sx = dir.y * vz - dir.z * vy
    let sy = dir.z * vx - dir.x * vz
    let sz = dir.x * vy - dir.y * vx
    let len = Math.hypot(sx, sy, sz)
    if (len < 1e-5) {
      if (Math.abs(dir.y) > 0.98) {
        sx = dir.z
        sy = 0
        sz = -dir.x
      } else {
        sx = -dir.z
        sy = 0
        sz = dir.x
      }
      len = Math.hypot(sx, sy, sz) || 1
    }
    const scale = halfWidth / len
    const wx = sx * scale
    const wy = sy * scale
    const wz = sz * scale
    const u0 = hit ? 2.0 : 0.0
    const u1 = u0 + 1.0

    const ax = origin.x - wx, ay = origin.y - wy, az = origin.z - wz
    const bx = origin.x + wx, by = origin.y + wy, bz = origin.z + wz
    const cx = end.x + wx, cy = end.y + wy, cz = end.z + wz
    const dx = end.x - wx, dy = end.y - wy, dz = end.z - wz

    this.laserPosScratch.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz)
    this.laserUvScratch.push(u0, -1, u0, 1, u1, 1, u0, -1, u1, 1, u1, -1)
    for (let k = 0; k < 6; k++) {
      this.laserColScratch.push(r, g, b, a)
    }
  }

  private sampleSmoothedState(inst: FixtureInstance, raw: LightingState, nowPerf: number): LightingState {
    let tr = inst.transition
    if (!tr) {
      inst.transition = { from: raw, target: raw, startPerf: nowPerf, durationMs: 0, settled: true }
      return raw
    }
    if (tr.target === raw && tr.settled) {
      return raw
    }
    if (tr.target !== raw && lightingVisualChanged(tr.target, raw)) {
      const current = tr.settled
        ? tr.target
        : interpolateLightingInto(tr, nowPerf, inst.interpState)
      const snap =
        tr.target.effect.holdStrobe !== raw.effect.holdStrobe ||
        raw.effect.instantSwitch ||
        (this.showModeActive && !this.showClockPlaying)
      const durationMs = snap
        ? 0
        : raw.effect.streamSmooth || (this.showModeActive && this.showClockPlaying)
          ? 65
          : 120
      if (snap) {
        tr.from = raw
      } else {
        copyLightingStateInto(inst.fromState, current)
        tr.from = inst.fromState
      }
      tr.target = raw
      tr.startPerf = nowPerf
      tr.durationMs = durationMs
      tr.settled = durationMs <= 0
      if (tr.settled) return raw
    }
    if (tr.settled || tr.durationMs <= 0 || tr.from === tr.target) {
      tr.settled = true
      return tr.target
    }
    const elapsed = nowPerf - tr.startPerf
    if (elapsed >= tr.durationMs) {
      tr.settled = true
      return tr.target
    }
    return interpolateLightingInto(tr, nowPerf, inst.interpState)
  }

  private updateFixturesAndBeams(nowServerMs: number, _dtSec: number): number {
    let activeBeams = 0
    const nowPerf = performance.now()
    const tmpOrigin = this.tmpOrigin
    const tmpDir = this.tmpDir
    const tmpQuat = this.tmpQuat
    const tmpBeamMat = this.tmpBeamMat
    const tmpMid = this.tmpMid
    const tmpFwd = this.tmpFwd
    const tmpRight = this.tmpRight
    const tmpUp = this.tmpUp
    const tmpSpanAxis = this.tmpSpanAxis
    const tmpRayDir = this.tmpRayDir
    const c = this.tmpColor
    const out = this.scratchEval
    const art = this.scratchArt
    const batches = this.fixtureBatches
    const beamsVisible = this.beamsVisible

    this.laserPosScratch.length = 0
    this.laserUvScratch.length = 0
    this.laserColScratch.length = 0
    this.laserSheetPosScratch.length = 0
    this.laserSheetUvScratch.length = 0
    this.laserSheetColScratch.length = 0

    batches.beginFrame()

    const list = this.instancesList
    for (let i = 0; i < list.length; i++) {
      const inst = list[i]
      const rawSt = this.resolveBaseState(inst)
      const st = this.sampleSmoothedState(inst, rawSt, nowPerf)

      let flowSlotOverride: number | undefined
      let flowCountOverride: number | undefined
      if (st.effect.flow && st.effect.flowCount <= 1) {
        const udp = this.udpStates.get(inst.liveId)
        if (udp && udp.effect.flow && udp.effect.flowCount > 1) {
          flowSlotOverride = udp.effect.flowSlot
          flowCountOverride = udp.effect.flowCount
        } else {
          const fo = this.flowOrder.get(inst.liveId)
          if (fo && fo.count > 1) {
            flowSlotOverride = fo.slot
            flowCountOverride = fo.count
          }
        }
      }

      evaluateEffectInto(st, nowServerMs, out, flowSlotOverride, flowCountOverride)
      const lit = out.brightness > 0.005
      const handle = inst.batchHandle

      if (handle) {
        if (handle.fixed) {
          if (lit || inst.lastLit) {
            if (handle.isPanel) {
              if (lit) {
                if (!inst.lastLensHidden) {
                  batches.setFixedLens(handle, 0, true)
                  inst.lastLensHidden = true
                }
                batches.pushFixedEmission(handle, out.color, out.brightness)
                if (beamsVisible) {
                  batches.pushPanelHalo(handle, out.color, Math.min(1, out.brightness))
                }
              } else {
                batches.setFixedLens(handle, IDLE_LENS_HEX, false)
                inst.lastLensHidden = false
                inst.lastLensColor = IDLE_LENS_HEX
              }
            } else {
              const targetLensColor = lit ? out.color : IDLE_LENS_HEX
              if (inst.lastLensHidden || inst.lastLensColor !== targetLensColor) {
                batches.setFixedLens(handle, targetLensColor, false)
                inst.lastLensHidden = false
                inst.lastLensColor = targetLensColor
              }
              if (lit) {
                batches.pushFixedEmission(handle, out.color, out.brightness)
              }
            }
            inst.lastLit = lit
          }
        } else {
          computeArticulationInto(inst.mount, out.pan, out.tilt, inst.neutralTilt, art)
          if (
            Number.isNaN(inst.lastArtPan) ||
            Math.abs(art.pan - inst.lastArtPan) > 1e-4 ||
            Math.abs(art.tilt - inst.lastArtTilt) > 1e-4
          ) {
            batches.updateArticulatedPose(handle, art.pan, art.tilt, inst.headMatrix)
            inst.lastArtPan = art.pan
            inst.lastArtTilt = art.tilt
          }
          const targetLensColor = lit ? out.color : IDLE_LENS_HEX
          if (inst.lastLensColor !== targetLensColor) {
            batches.setArticulatedLensColor(handle, targetLensColor)
            inst.lastLensColor = targetLensColor
          }
          if (lit) {
            batches.pushArticulatedEmission(handle, inst.headMatrix, out.color, out.brightness)
          }
          inst.lastLit = lit
        }
      }

      if (!beamsVisible || !lit) {
        continue
      }

      const kind = inst.kind
      if (kind === 'profile' || kind === 'follow') {
        activeBeams++
        const optics = this.opticsMap[kind] ?? DEFAULT_OPTICS.profile
        c.setHex(out.color)
        computeEmitterWorldOrigin(
          kind,
          inst.facing,
          inst.mount,
          inst.bx,
          inst.by,
          inst.bz,
          out,
          optics,
          0,
          tmpOrigin,
        )
        beamDirection(inst.facing, out.pan, out.tilt, tmpDir)
        const maxLen = Math.max(1, out.length)
        const halfRad = (Math.max(0.5, Math.min(89, out.angle)) * 0.5 * Math.PI) / 180
        const aperture = 0.09
        const farRadius = Math.max(aperture, aperture + maxLen * Math.tan(halfRad))
        const beamBright = out.flow
          ? Math.min(1.0, Math.pow(Math.min(1, out.brightness), 0.76) * 1.14)
          : out.brightness

        tmpQuat.setFromUnitVectors(UP_Y, tmpDir)
        tmpBeamMat.compose(tmpOrigin, tmpQuat, UNIT_SCALE)
        batches.pushSpotBeam(
          tmpBeamMat,
          c.r,
          c.g,
          c.b,
          beamBright,
          aperture,
          farRadius,
          maxLen,
          maxLen,
          Math.cos(halfRad),
          Math.sin(halfRad),
          0,
        )
      } else if (kind === 'laser') {
        activeBeams++
        const optics = this.opticsMap.laser ?? DEFAULT_OPTICS.profile
        c.setHex(out.color)
        computeEmitterWorldOrigin(
          kind,
          inst.facing,
          inst.mount,
          inst.bx,
          inst.by,
          inst.bz,
          out,
          optics,
          0,
          tmpOrigin,
        )
        beamDirection(inst.facing, out.pan, out.tilt, tmpDir)
        tmpFwd.copy(tmpDir).normalize()
        tmpRight.set(0, 1, 0).cross(tmpFwd)
        if (tmpRight.lengthSq() < 1e-6) tmpRight.set(1, 0, 0)
        else tmpRight.normalize()
        tmpUp.crossVectors(tmpFwd, tmpRight).normalize()

        const rollRad = (out.fanRoll * Math.PI) / 180
        tmpSpanAxis
          .copy(tmpRight)
          .multiplyScalar(Math.cos(rollRad))
          .addScaledVector(tmpUp, Math.sin(rollRad))
          .normalize()

        const count = Math.max(1, Math.min(32, out.beamCount))
        const isSheet = out.laserSheet && out.fanAngle >= 0.5
        const sheetSegPoints = isSheet ? Math.max(2, count) : count
        const halfFan = (out.fanAngle * 0.5 * Math.PI) / 180
        const maxLen = Math.max(1, out.length)
        const bright = Math.min(1, out.brightness)

        while (this.rayEndpointsScratch.length < sheetSegPoints) {
          this.rayEndpointsScratch.push(new THREE.Vector3())
          this.rayDirsScratch.push(new THREE.Vector3())
        }

        if (isSheet && count === 1) {
          for (let j = 0; j < 2; j++) {
            const theta = (j === 0 ? -1 : 1) * halfFan
            tmpRayDir
              .copy(tmpFwd)
              .multiplyScalar(Math.cos(theta))
              .addScaledVector(tmpSpanAxis, Math.sin(theta))
              .normalize()
            this.rayEndpointsScratch[j].copy(tmpOrigin).addScaledVector(tmpRayDir, maxLen)
            this.rayDirsScratch[j].copy(tmpRayDir)
          }
          const centerEnd = tmpMid.copy(tmpOrigin).addScaledVector(tmpFwd, maxLen)
          const camDist = this.camera.position.distanceTo(tmpRayDir.copy(tmpOrigin).lerp(centerEnd, 0.5))
          const baseHalfW = Math.max(0.012, Math.min(0.35, out.thickness * 0.55))
          const halfW = Math.max(baseHalfW, Math.min(0.22, camDist * 0.002))
          this.emitLaserRibbon(tmpOrigin, centerEnd, tmpFwd, halfW, false, c.r, c.g, c.b, bright * 0.82)
        } else {
          for (let j = 0; j < count; j++) {
            const frac = count === 1 ? 0 : (j / (count - 1)) * 2 - 1
            const theta = frac * halfFan
            tmpRayDir
              .copy(tmpFwd)
              .multiplyScalar(Math.cos(theta))
              .addScaledVector(tmpSpanAxis, Math.sin(theta))
              .normalize()
            const end = this.rayEndpointsScratch[j]
            end.copy(tmpOrigin).addScaledVector(tmpRayDir, maxLen)
            this.rayDirsScratch[j].copy(tmpRayDir)

            tmpMid.copy(tmpOrigin).lerp(end, 0.5)
            const camDist = this.camera.position.distanceTo(tmpMid)
            if (!isSheet) {
              const baseHalfW = Math.max(0.014, Math.min(0.55, out.thickness * 0.75))
              const halfW = Math.max(baseHalfW, Math.min(0.28, camDist * 0.0024))
              this.emitLaserRibbon(tmpOrigin, end, tmpRayDir, halfW, false, c.r, c.g, c.b, bright)
            } else {
              const isEdge = j === 0 || j === count - 1
              const baseHalfW = isEdge
                ? Math.max(0.012, Math.min(0.35, out.thickness * 0.55))
                : Math.max(0.01, Math.min(0.30, out.thickness * 0.45))
              const halfW = Math.max(
                baseHalfW,
                Math.min(isEdge ? 0.22 : 0.18, camDist * (isEdge ? 0.002 : 0.0017)),
              )
              this.emitLaserRibbon(
                tmpOrigin,
                end,
                tmpRayDir,
                halfW,
                false,
                c.r,
                c.g,
                c.b,
                bright * (isEdge ? 0.82 : 0.68),
              )
            }
          }
        }

        if (isSheet) {
          for (let j = 0; j < sheetSegPoints - 1; j++) {
            const p1 = this.rayEndpointsScratch[j]
            const p2 = this.rayEndpointsScratch[j + 1]
            this.laserSheetPosScratch.push(
              tmpOrigin.x,
              tmpOrigin.y,
              tmpOrigin.z,
              p1.x,
              p1.y,
              p1.z,
              p2.x,
              p2.y,
              p2.z,
            )
            this.laserSheetUvScratch.push(0, 0, 1, 0, 1, 1)
            this.laserSheetColScratch.push(
              c.r,
              c.g,
              c.b,
              bright,
              c.r,
              c.g,
              c.b,
              bright,
              c.r,
              c.g,
              c.b,
              bright,
            )
          }
        }
      }
    }

    batches.endFrame()

    if (beamsVisible && this.laserPosScratch.length > 0) {
      const vertCount = this.laserPosScratch.length / 3
      const geo = this.laserBatchMesh.geometry
      if (vertCount > this.laserCapacity) {
        this.laserCapacity = Math.max(512, Math.ceil(vertCount * 1.5))
        this.laserPosArr = new Float32Array(this.laserCapacity * 3)
        this.laserUvArr = new Float32Array(this.laserCapacity * 2)
        this.laserColArr = new Float32Array(this.laserCapacity * 4)
        const pAttr = new THREE.BufferAttribute(this.laserPosArr, 3).setUsage(THREE.DynamicDrawUsage)
        const uAttr = new THREE.BufferAttribute(this.laserUvArr, 2).setUsage(THREE.DynamicDrawUsage)
        const cAttr = new THREE.BufferAttribute(this.laserColArr, 4).setUsage(THREE.DynamicDrawUsage)
        geo.setAttribute('position', pAttr)
        geo.setAttribute('uv', uAttr)
        geo.setAttribute('aColor', cAttr)
      }
      this.laserPosArr.set(this.laserPosScratch)
      this.laserUvArr.set(this.laserUvScratch)
      this.laserColArr.set(this.laserColScratch)
      flushAttrRange(geo.getAttribute('position') as THREE.BufferAttribute, vertCount)
      flushAttrRange(geo.getAttribute('uv') as THREE.BufferAttribute, vertCount)
      flushAttrRange(geo.getAttribute('aColor') as THREE.BufferAttribute, vertCount)
      geo.setDrawRange(0, vertCount)
      this.laserBatchMesh.visible = true
    } else {
      this.laserBatchMesh.visible = false
    }

    if (beamsVisible && this.laserSheetPosScratch.length > 0) {
      const vertCount = this.laserSheetPosScratch.length / 3
      const geo = this.laserSheetBatchMesh.geometry
      if (vertCount > this.laserSheetCapacity) {
        this.laserSheetCapacity = Math.max(512, Math.ceil(vertCount * 1.5))
        this.laserSheetPosArr = new Float32Array(this.laserSheetCapacity * 3)
        this.laserSheetUvArr = new Float32Array(this.laserSheetCapacity * 2)
        this.laserSheetColArr = new Float32Array(this.laserSheetCapacity * 4)
        const pAttr = new THREE.BufferAttribute(this.laserSheetPosArr, 3).setUsage(
          THREE.DynamicDrawUsage,
        )
        const uAttr = new THREE.BufferAttribute(this.laserSheetUvArr, 2).setUsage(
          THREE.DynamicDrawUsage,
        )
        const cAttr = new THREE.BufferAttribute(this.laserSheetColArr, 4).setUsage(
          THREE.DynamicDrawUsage,
        )
        geo.setAttribute('position', pAttr)
        geo.setAttribute('uv', uAttr)
        geo.setAttribute('aColor', cAttr)
      }
      this.laserSheetPosArr.set(this.laserSheetPosScratch)
      this.laserSheetUvArr.set(this.laserSheetUvScratch)
      this.laserSheetColArr.set(this.laserSheetColScratch)
      flushAttrRange(geo.getAttribute('position') as THREE.BufferAttribute, vertCount)
      flushAttrRange(geo.getAttribute('uv') as THREE.BufferAttribute, vertCount)
      flushAttrRange(geo.getAttribute('aColor') as THREE.BufferAttribute, vertCount)
      geo.setDrawRange(0, vertCount)
      this.laserSheetBatchMesh.visible = true
    } else {
      this.laserSheetBatchMesh.visible = false
    }

    return activeBeams
  }

  private updateCameraTransform(instant = false) {
    const k = instant ? 1 : 0.18
    this.target.lerp(this.desiredTarget, k)
    this.yaw += (this.desiredYaw - this.yaw) * k
    this.pitch += (this.desiredPitch - this.pitch) * k
    this.distance += (this.desiredDistance - this.distance) * k

    const cp = Math.cos(this.pitch)
    const sp = Math.sin(this.pitch)
    const sy = Math.sin(this.yaw)
    const cy = Math.cos(this.yaw)
    this.camera.position.set(
      this.target.x + this.distance * cp * sy,
      this.target.y + this.distance * sp,
      this.target.z + this.distance * cp * cy,
    )
    this.camera.lookAt(this.target)
  }

  private handleKeyboardMove(dtSec: number) {
    if (this.keys.size === 0) return
    const allowShiftDescent = this.dragging !== 'pan' && this.dragging !== 'box' && this.dragging !== 'lasso'
    const hasW = this.keys.has('KeyW')
    const hasS = this.keys.has('KeyS')
    const hasD = this.keys.has('KeyD')
    const hasA = this.keys.has('KeyA')
    const hasE = this.keys.has('KeyE')
    const hasDown = this.keys.has('KeyQ') || (allowShiftDescent && this.keys.has('ShiftLeft'))
    if (!hasW && !hasS && !hasD && !hasA && !hasE && !hasDown) return

    const speed = Math.max(6, this.distance * 0.65) * dtSec
    const forward = this.tmpCamFwd
    this.camera.getWorldDirection(forward)
    forward.y = 0
    if (forward.lengthSq() > 1e-6) forward.normalize()
    const right = this.tmpCamRight.crossVectors(forward, UP_Y).normalize()

    if (hasW) this.desiredTarget.addScaledVector(forward, speed)
    if (hasS) this.desiredTarget.addScaledVector(forward, -speed)
    if (hasD) this.desiredTarget.addScaledVector(right, speed)
    if (hasA) this.desiredTarget.addScaledVector(right, -speed)
    if (hasE) this.desiredTarget.y += speed
    if (hasDown) this.desiredTarget.y -= speed
    this.cameraDirty = true
  }

  private adjustAdaptiveDpr(activeBeams: number) {
    if (this.currentFps < 38) {
      this.lowFpsStreak++
      this.highFpsStreak = 0
      if (this.lowFpsStreak >= 2) {
        this.lowFpsStreak = 0
        let next = this.currentDpr
        if (this.currentDpr > 1.25) next = 1.25
        else if (this.currentDpr > 1.0) next = 1.0
        else if (this.currentDpr > 0.85 && this.currentFps < 24 && activeBeams > 60) next = 0.85
        if (next < this.currentDpr) {
          this.currentDpr = next
          this.renderer.setPixelRatio(this.currentDpr)
          this.syncSize()
        }
      }
    } else if (this.currentFps >= 55 && this.currentDpr < this.baseMaxDpr) {
      this.highFpsStreak++
      this.lowFpsStreak = 0
      if (this.highFpsStreak >= 6) {
        this.highFpsStreak = 0
        let next = this.baseMaxDpr
        if (this.currentDpr < 1.0) next = 1.0
        else if (this.currentDpr < 1.25) next = Math.min(this.baseMaxDpr, 1.25)
        if (next > this.currentDpr) {
          this.currentDpr = next
          this.renderer.setPixelRatio(this.currentDpr)
          this.syncSize()
        }
      }
    } else {
      this.lowFpsStreak = 0
      this.highFpsStreak = 0
    }
  }

  private loop = () => {
    if (this.disposed || this.paused) {
      this.rafId = 0
      return
    }
    this.rafId = requestAnimationFrame(this.loop)

    const now = performance.now()
    const dt = Math.min(0.05, (now - this.lastTickT) / 1000)
    this.lastTickT = now

    this.handleKeyboardMove(dt)
    this.updateCameraTransform(false)
    this.saveCameraState(false)

    const evalTimeMs = this.showModeActive
      ? SHOW_EPOCH_MS +
        (this.showClockPlaying ? this.showClockMs + (now - this.showClockSyncPerf) : this.showClockMs)
      : performance.timeOrigin + now + this.serverOffsetMs
    const activeBeams = this.updateFixturesAndBeams(evalTimeMs, dt)
    this.pyro.tick(dt)
    this.renderer.render(this.scene, this.camera)

    this.fpsFrames++
    this.fpsAccum += dt
    if (now - this.telemetryTimer >= 350) {
      if (this.fpsAccum > 0) {
        this.currentFps = Math.round(this.fpsFrames / this.fpsAccum)
      }
      this.fpsFrames = 0
      this.fpsAccum = 0
      this.telemetryTimer = now
      this.adjustAdaptiveDpr(activeBeams)
      this.onTelemetryCb?.({
        fps: this.currentFps,
        drawCalls: this.renderer.info.render.calls,
        activeBeams,
        fixtureCount: this.instancesList.length,
        blockCount: 0,
      })
    }
  }

  private bindEvents() {
    const el = this.renderer.domElement
    el.tabIndex = 0
    el.style.outline = 'none'

    const toLocalPoint = (clientX: number, clientY: number) => {
      const rect = el.getBoundingClientRect()
      return {
        x: Math.max(0, Math.min(rect.width, clientX - rect.left)),
        y: Math.max(0, Math.min(rect.height, clientY - rect.top)),
      }
    }

    const cancelInteraction = () => {
      if (this.dragging === 'box' || this.dragging === 'lasso') {
        this.onSelectionOverlayCb?.(null)
      }
      this.dragging = null
      this.lassoPoints = []
      this.keys.clear()
      this.updateCursor()
    }

    const onPointerDown = (e: PointerEvent) => {
      el.focus()
      this.dragStart = { x: e.clientX, y: e.clientY }
      this.movedDist = 0
      if (e.button === 1 || (e.button === 2 && e.shiftKey)) {
        this.dragging = 'pan'
      } else if (e.button === 2) {
        this.dragging = 'orbit'
      } else if (e.button === 0) {
        e.preventDefault()
        const local = toLocalPoint(e.clientX, e.clientY)
        this.selectOriginLocal = local
        this.selectAdditive = this.multiSelectMode || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey
        if (this.lassoMode) {
          this.dragging = 'lasso'
          this.lassoPoints = [local]
        } else {
          this.dragging = 'box'
          this.lassoPoints = []
        }
      } else {
        return
      }
      el.setPointerCapture(e.pointerId)
      this.updateCursor()
    }

    const onPointerMove = (e: PointerEvent) => {
      if (!this.dragging) return
      const dx = e.clientX - this.dragStart.x
      const dy = e.clientY - this.dragStart.y
      this.dragStart = { x: e.clientX, y: e.clientY }
      this.movedDist += Math.hypot(dx, dy)

      if (this.dragging === 'orbit') {
        this.desiredYaw -= dx * 0.0065
        this.desiredPitch = Math.max(-1.42, Math.min(1.48, this.desiredPitch + dy * 0.0065))
        this.cameraDirty = true
      } else if (this.dragging === 'pan') {
        const panScale = this.distance * 0.0014
        const fwd = this.tmpCamFwd
        this.camera.getWorldDirection(fwd)
        const right = this.tmpCamRight.crossVectors(fwd, UP_Y).normalize()
        const camUp = this.tmpCamUp.crossVectors(right, fwd).normalize()
        this.desiredTarget.addScaledVector(right, -dx * panScale)
        this.desiredTarget.addScaledVector(camUp, dy * panScale)
        this.cameraDirty = true
      } else if (this.dragging === 'box') {
        if (this.movedDist >= 5) {
          const cur = toLocalPoint(e.clientX, e.clientY)
          this.onSelectionOverlayCb?.({
            kind: 'box',
            x1: this.selectOriginLocal.x,
            y1: this.selectOriginLocal.y,
            x2: cur.x,
            y2: cur.y,
          })
        }
      } else if (this.dragging === 'lasso') {
        if (this.movedDist >= 5) {
          const cur = toLocalPoint(e.clientX, e.clientY)
          const last = this.lassoPoints[this.lassoPoints.length - 1]
          if (!last || Math.hypot(cur.x - last.x, cur.y - last.y) >= 4) {
            this.lassoPoints.push(cur)
            this.onSelectionOverlayCb?.({
              kind: 'lasso',
              points: [...this.lassoPoints],
            })
          }
        }
      }
    }

    const onPointerUp = (e: PointerEvent) => {
      const mode = this.dragging
      if ((mode === 'box' || mode === 'lasso') && e.button === 0) {
        this.onSelectionOverlayCb?.(null)
        const additive =
          this.selectAdditive || this.multiSelectMode || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey
        if (this.movedDist < 5) {
          this.pickFixtureAt(e.clientX, e.clientY, additive)
        } else if (mode === 'box') {
          const end = toLocalPoint(e.clientX, e.clientY)
          this.selectFixturesInBox(this.selectOriginLocal.x, this.selectOriginLocal.y, end.x, end.y, additive)
        } else {
          const end = toLocalPoint(e.clientX, e.clientY)
          const last = this.lassoPoints[this.lassoPoints.length - 1]
          if (!last || Math.hypot(end.x - last.x, end.y - last.y) >= 2) {
            this.lassoPoints.push(end)
          }
          if (this.lassoPoints.length >= 3) {
            this.selectFixturesInLasso(this.lassoPoints, additive)
          } else {
            this.pickFixtureAt(e.clientX, e.clientY, additive)
          }
        }
      }
      this.dragging = null
      this.lassoPoints = []
      this.updateCursor()
      if (mode === 'orbit' || mode === 'pan') {
        this.saveCameraState(true)
      }
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId)
      }
    }

    const onPointerCancel = (e: PointerEvent) => {
      cancelInteraction()
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId)
      }
    }

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) return
      const factor = Math.exp(e.deltaY * 0.0011)
      this.desiredDistance = Math.max(2.5, Math.min(140, this.desiredDistance * factor))
      this.cameraDirty = true
    }

    const onContextMenu = (e: MouseEvent) => e.preventDefault()
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') return
      if (e.key === 'Alt') {
        e.preventDefault()
        return
      }
      this.keys.add(e.code)
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') return
      this.keys.delete(e.code)
      this.saveCameraState(true)
    }

    el.addEventListener('pointerdown', onPointerDown)
    el.addEventListener('pointermove', onPointerMove)
    el.addEventListener('pointerup', onPointerUp)
    el.addEventListener('pointercancel', onPointerCancel)
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('contextmenu', onContextMenu)
    el.addEventListener('keydown', onKeyDown)
    el.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', cancelInteraction)

    const ro = new ResizeObserver(() => {
      this.syncSize()
    })
    ro.observe(this.container)

    this.cleanupListeners = () => {
      el.removeEventListener('pointerdown', onPointerDown)
      el.removeEventListener('pointermove', onPointerMove)
      el.removeEventListener('pointerup', onPointerUp)
      el.removeEventListener('pointercancel', onPointerCancel)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('contextmenu', onContextMenu)
      el.removeEventListener('keydown', onKeyDown)
      el.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', cancelInteraction)
      ro.disconnect()
    }
  }

  private cleanupListeners = () => {}

  private pickFixtureAt(clientX: number, clientY: number, additive: boolean) {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.tmpNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(this.tmpNdc, this.camera)
    const ray = this.raycaster.ray

    let bestPyroId = ''
    let bestPyroDistSq = Infinity
    const markers = this.pyro.pickTargets
    if (markers.length > 0) {
      const pyroHits = this.raycaster.intersectObjects(markers, false)
      if (pyroHits.length > 0) {
        const id = pyroHits[0].object.userData.pyroId as string | undefined
        if (id) {
          bestPyroId = id
          bestPyroDistSq = pyroHits[0].distance * pyroHits[0].distance
        }
      }
    }

    let bestFixtureId = ''
    let bestFixtureDistSq = bestPyroDistSq
    const list = this.instancesList
    for (let i = 0; i < list.length; i++) {
      const inst = list[i]
      if (!inst.selectable || !inst.liveId) continue
      const hit = ray.intersectBox(inst.pickBox, this.tmpHitPt)
      if (!hit) continue
      const distSq = hit.distanceToSquared(ray.origin)
      if (distSq < bestFixtureDistSq) {
        bestFixtureDistSq = distSq
        bestFixtureId = inst.liveId
      }
    }

    if (bestFixtureId) {
      this.onSelectCb?.(bestFixtureId, additive)
    } else if (bestPyroId) {
      this.onSelectPyro?.(bestPyroId, additive)
    } else if (!additive) {
      this.onSelectCb?.('', false)
    }
  }

  private collectFixturesByScreenPredicate(predicate: (sx: number, sy: number) => boolean): string[] {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return []
    this.camera.updateMatrixWorld()
    const proj = this.tmpProj
    const hits = new Set<string>()
    const list = this.instancesList
    for (let i = 0; i < list.length; i++) {
      const inst = list[i]
      if (!inst.liveId || !inst.selectable) continue
      proj.set(inst.bx + 0.5, inst.by + 0.5, inst.bz + 0.5).project(this.camera)
      if (proj.z < -1 || proj.z > 1) continue
      const sx = (proj.x * 0.5 + 0.5) * rect.width
      const sy = (-proj.y * 0.5 + 0.5) * rect.height
      if (predicate(sx, sy)) {
        hits.add(inst.liveId)
      }
    }
    return Array.from(hits)
  }

  private emitBatchSelection(ids: string[], additive: boolean) {
    if (this.onSelectManyCb) {
      this.onSelectManyCb(ids, additive)
      return
    }
    if (ids.length === 0) {
      if (!additive) this.onSelectCb?.('', false)
      return
    }
    if (!additive) {
      this.onSelectCb?.(ids[0], false)
      for (let i = 1; i < ids.length; i++) {
        this.onSelectCb?.(ids[i], true)
      }
    } else {
      for (const id of ids) {
        this.onSelectCb?.(id, true)
      }
    }
  }

  private selectFixturesInBox(x1: number, y1: number, x2: number, y2: number, additive: boolean) {
    const minX = Math.min(x1, x2)
    const maxX = Math.max(x1, x2)
    const minY = Math.min(y1, y2)
    const maxY = Math.max(y1, y2)
    const ids = this.collectFixturesByScreenPredicate(
      (sx, sy) => sx >= minX && sx <= maxX && sy >= minY && sy <= maxY,
    )
    this.emitBatchSelection(ids, additive)
  }

  private selectFixturesInLasso(points: ReadonlyArray<{ x: number; y: number }>, additive: boolean) {
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const pt of points) {
      if (pt.x < minX) minX = pt.x
      if (pt.x > maxX) maxX = pt.x
      if (pt.y < minY) minY = pt.y
      if (pt.y > maxY) maxY = pt.y
    }
    const ids = this.collectFixturesByScreenPredicate((sx, sy) => {
      if (sx < minX || sx > maxX || sy < minY || sy > maxY) return false
      let inside = false
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const xi = points[i].x
        const yi = points[i].y
        const xj = points[j].x
        const yj = points[j].y
        const intersect = yi > sy !== yj > sy && sx < ((xj - xi) * (sy - yi)) / (yj - yi) + xi
        if (intersect) inside = !inside
      }
      return inside
    })
    this.emitBatchSelection(ids, additive)
  }

  dispose() {
    this.saveCameraState(true)
    this.disposed = true
    cancelAnimationFrame(this.rafId)
    this.cleanupListeners()
    this.pyro.dispose()
    this.clearFixtures()
    this.selectionBatch.dispose()
    this.laserBatchMesh.geometry.dispose()
    ;(this.laserBatchMesh.material as THREE.Material).dispose()
    this.laserSheetBatchMesh.geometry.dispose()
    ;(this.laserSheetBatchMesh.material as THREE.Material).dispose()
    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
  }
}

function hasAnyKey(obj: object): boolean {
  for (const k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) return true
  }
  return false
}

function wrap180Deg(deg: number): number {
  if (!Number.isFinite(deg)) return 0
  const wrapped = (((deg + 180) % 360) + 360) % 360 - 180
  return wrapped === -180 && deg > 0 ? 180 : wrapped
}

function lerpAngle180(from: number, to: number, t: number): number {
  return wrap180Deg(from + wrap180Deg(to - from) * t)
}

function lightingVisualChanged(a: LightingState, b: LightingState): boolean {
  if (a.revision !== b.revision && (a.revision > 0 || b.revision > 0)) return true
  if (
    a.enabled !== b.enabled ||
    a.color !== b.color ||
    Math.abs(a.intensity - b.intensity) > 1e-4 ||
    Math.abs(a.pan - b.pan) > 1e-3 ||
    Math.abs(a.tilt - b.tilt) > 1e-3 ||
    Math.abs(a.angle - b.angle) > 1e-3 ||
    Math.abs(a.length - b.length) > 1e-3 ||
    a.beamCount !== b.beamCount ||
    Math.abs(a.fanAngle - b.fanAngle) > 1e-3 ||
    Math.abs(a.fanRoll - b.fanRoll) > 1e-3 ||
    Math.abs(a.thickness - b.thickness) > 1e-4 ||
    a.laserSheet !== b.laserSheet ||
    a.effect.holdStrobe !== b.effect.holdStrobe ||
    a.effect.strobe !== b.effect.strobe ||
    a.effect.instantSwitch !== b.effect.instantSwitch ||
    a.effect.streamSmooth !== b.effect.streamSmooth ||
    a.effect.movement !== b.effect.movement ||
    a.effect.colorMode !== b.effect.colorMode ||
    a.effect.breathe !== b.effect.breathe ||
    a.effect.flow !== b.effect.flow
  ) {
    return true
  }
  return false
}

function interpolateLightingInto(
  tr: FixtureTransition,
  nowPerf: number,
  out: LightingState,
): LightingState {
  const { from, target: to, startPerf, durationMs } = tr
  if (durationMs <= 0 || from === to) return to
  const t = Math.max(0, Math.min(1, (nowPerf - startPerf) / durationMs))
  if (t >= 1) return to
  const fromI = from.enabled
    ? from.intensity
    : from.effect.holdStrobe
      ? from.intensity > 0.001
        ? from.intensity
        : 1
      : 0
  const toI = to.enabled
    ? to.intensity
    : to.effect.holdStrobe
      ? to.intensity > 0.001
        ? to.intensity
        : 1
      : 0
  let color: number
  if (fromI <= 0.001 && toI > 0.001) {
    color = to.color
  } else if (toI <= 0.001 && fromI > 0.001) {
    color = from.color
  } else {
    const r = Math.max(
      0,
      Math.min(
        255,
        Math.round(((from.color >> 16) & 255) + (((to.color >> 16) & 255) - ((from.color >> 16) & 255)) * t),
      ),
    )
    const g = Math.max(
      0,
      Math.min(
        255,
        Math.round(((from.color >> 8) & 255) + (((to.color >> 8) & 255) - ((from.color >> 8) & 255)) * t),
      ),
    )
    const b = Math.max(
      0,
      Math.min(255, Math.round((from.color & 255) + ((to.color & 255) - (from.color & 255)) * t)),
    )
    color = (r << 16) | (g << 8) | b
  }
  const intensity = fromI + (toI - fromI) * t
  const enabled = (from.enabled || to.enabled) && (intensity > 0.0005 || to.effect.holdStrobe)

  out.enabled = enabled
  out.color = color
  out.intensity = intensity
  out.pan = lerpAngle180(from.pan, to.pan, t)
  out.tilt = from.tilt + (to.tilt - from.tilt) * t
  out.angle = from.angle + (to.angle - from.angle) * t
  out.length = from.length + (to.length - from.length) * t
  out.beamCount = to.beamCount
  out.fanAngle = from.fanAngle + (to.fanAngle - from.fanAngle) * t
  out.fanRoll = from.fanRoll + (to.fanRoll - from.fanRoll) * t
  out.thickness = from.thickness + (to.thickness - from.thickness) * t
  out.laserSheet = to.laserSheet
  out.effect = to.effect
  out.revision = to.revision
  out.followTarget = to.followTarget
  return out
}
