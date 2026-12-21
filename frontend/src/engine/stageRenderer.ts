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
import { evaluateEffect } from './effectEvaluator'
import { PyroMarkers } from './pyroMarkers'
import {
  DEFAULT_OPTICS,
  type OpticsSpec,
  beamDirection,
  computeArticulation,
  computeEmitterWorldOrigin,
} from './fixtureOptics'
import { createPlacementNode, loadOpticsMap, type FixtureRig } from './pixelModelLoader'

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

interface SpotBeamUniforms {
  [uniform: string]: THREE.IUniform
  uColor: { value: THREE.Color }
  uBrightness: { value: number }
  uAperture: { value: number }
  uFarRadius: { value: number }
  uHitDist: { value: number }
  uMaxLength: { value: number }
  uCosHalf: { value: number }
  uSinHalf: { value: number }
  uHasHit: { value: number }
}

interface HitSpotUniforms {
  [uniform: string]: THREE.IUniform
  uColor: { value: THREE.Color }
  uBrightness: { value: number }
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
  rig: FixtureRig | null
  beamGroup: THREE.Group
  selectionBox: THREE.LineSegments | null
  spotBeam: THREE.Mesh | null
  spotUniforms: SpotBeamUniforms | null
  hitDisc: THREE.Mesh | null
  hitUniforms: HitSpotUniforms | null
  laserSheetMesh: THREE.Mesh | null
  laserSheetUniforms: HitSpotUniforms | null
  sheetCap: number
  sheetPos: Float32Array
  sheetUv: Float32Array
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

const SPOT_VERT = /* glsl */ `
attribute float aT;
attribute vec3 aRadDir;

uniform float uAperture;
uniform float uFarRadius;
uniform float uHitDist;
uniform float uMaxLength;
uniform float uCosHalf;
uniform float uSinHalf;

varying float vZNorm;
varying float vT;
varying float vRadius;
varying vec3 vViewPos;
varying vec3 vViewNormal;

void main() {
  float r = mix(uAperture, uFarRadius, aT);
  vec3 localPos = vec3(aRadDir.x * r, aT * uHitDist, aRadDir.z * r);
  vec3 localNormal = normalize(vec3(aRadDir.x * uCosHalf, -uSinHalf, aRadDir.z * uCosHalf));
  vec4 mvPos = modelViewMatrix * vec4(localPos, 1.0);
  vViewPos = mvPos.xyz;
  vViewNormal = normalMatrix * localNormal;
  vT = aT;
  vRadius = r;
  vZNorm = clamp((aT * uHitDist) / max(uMaxLength, 0.01), 0.0, 1.0);
  gl_Position = projectionMatrix * mvPos;
}
`

const SPOT_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uBrightness;
uniform float uAperture;
uniform float uHasHit;

varying float vZNorm;
varying float vT;
varying float vRadius;
varying vec3 vViewPos;
varying vec3 vViewNormal;

void main() {
  float airDecay = 0.65 + 0.35 * exp(-1.4 * vZNorm);
  float rangeFade = 1.0 - smoothstep(0.75, 1.0, vZNorm);
  float hitFade = uHasHit > 0.5 ? (1.0 - smoothstep(0.84, 1.0, vT)) : 1.0;

  float refRadius = max(uAperture, 0.15);
  float spread = max(1.0, vRadius / refRadius);
  float spreadAtten = 1.0 / (1.0 + 0.44 * (spread - 1.0));

  float nLen = length(vViewNormal);
  float vLen = length(vViewPos);
  if (nLen <= 1e-4 || vLen <= 1e-4) discard;
  float ndotv = abs(dot(vViewNormal / nLen, -vViewPos / vLen));
  if (ndotv <= 1e-4) discard;
  float edge = pow(ndotv, 2.2);

  float nearFade = smoothstep(0.35, 1.35, vLen);
  float alpha = 0.26 * uBrightness * spreadAtten * airDecay * rangeFade * hitFade * edge * nearFade;
  if (alpha <= 0.0005) discard;

  vec3 col = mix(uColor, vec3(1.0), 0.22 * pow(ndotv, 3.0) * (1.0 - vZNorm * 0.6));
  gl_FragColor = vec4(col * alpha * 2.0, alpha);
}
`

const HIT_SPOT_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const HIT_SPOT_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uBrightness;
varying vec2 vUv;
void main() {
  float r = length((vUv - vec2(0.5)) * 2.0) * 1.38;
  if (r >= 1.38) discard;
  float radialFade = exp(-1.55 * r * r) * (1.0 - smoothstep(0.92, 1.38, r));
  float alpha = 0.46 * uBrightness * radialFade;
  if (alpha <= 0.0005) discard;
  vec3 col = mix(uColor, vec3(1.0), 0.28 * radialFade);
  gl_FragColor = vec4(col * alpha * 1.85, alpha);
}
`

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

const LASER_SHEET_VERT = /* glsl */ `
varying float vT;
void main() {
  vT = uv.x;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const LASER_SHEET_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uBrightness;
varying float vT;
void main() {
  float axial = (0.55 + 0.45 * exp(-1.3 * vT)) * (1.0 - smoothstep(0.82, 1.0, vT));
  float alpha = 0.24 * uBrightness * axial;
  if (alpha <= 0.001) discard;
  gl_FragColor = vec4(uColor * alpha * 1.4, alpha);
}
`

const MC_ADDITIVE_BLEND = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.SrcAlphaFactor,
  blendDstAlpha: THREE.OneFactor,
} as const

function createBeamConeGeometry(radialSegs = 32, axialRings = 8): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry()
  const positions: number[] = []
  const aT: number[] = []
  const aRadDir: number[] = []
  const indices: number[] = []
  const cols = radialSegs + 1
  const nodes = [0.0, 0.05, 0.12, 0.22, 0.36, 0.54, 0.72, 0.88, 1.0]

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

const BEAM_CONE_GEO = createBeamConeGeometry(32, 8)

const UNIT_RING_DISC = new THREE.PlaneGeometry(2, 2)
UNIT_RING_DISC.rotateX(-Math.PI / 2)

const UNIT_BOX_EDGES = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.04, 1.04, 1.04))

const UP_Y = new THREE.Vector3(0, 1, 0)
const WHITE_COLOR = new THREE.Color(0xffffff)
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
  private laserBatchMesh: THREE.Mesh
  private laserPosScratch: number[] = []
  private laserUvScratch: number[] = []
  private laserColScratch: number[] = []
  private laserCapacity = 0
  private laserPosArr = new Float32Array(0)
  private laserUvArr = new Float32Array(0)
  private laserColArr = new Float32Array(0)

  private opticsMap: Record<string, OpticsSpec> = DEFAULT_OPTICS
  private currentDoc: SceneDocument | null = null
  private sceneBoundsCenter = new THREE.Vector3(0, 2, 0)
  private sceneRadius = 18

  private snapshot: Snapshot | null = null
  private snapshotById = new Map<string, Fixture>()
  private udpStates = new Map<string, LightingState>()
  private showOverrides = new Map<string, LightingState>()
  private optimisticOverrides = new Map<string, LightingState>()
  private fixtureTransitions = new Map<
    string,
    { from: LightingState; target: LightingState; startPerf: number; durationMs: number }
  >()
  private flowOrder = new Map<string, { slot: number; count: number }>()
  private serverOffsetMs = 0

  private showClockMs = 0
  private showClockPlaying = false
  private showClockSyncPerf = 0

  private instances = new Map<string, FixtureInstance>()
  private selectedIds = new Set<string>()
  private beamsVisible = true
  private showModeActive = false

  private tmpOrigin = new THREE.Vector3()
  private tmpDir = new THREE.Vector3()
  private tmpQuat = new THREE.Quaternion()
  private tmpMid = new THREE.Vector3()
  private tmpFwd = new THREE.Vector3()
  private tmpRight = new THREE.Vector3()
  private tmpUp = new THREE.Vector3()
  private tmpSpanAxis = new THREE.Vector3()
  private tmpRayDir = new THREE.Vector3()
  private tmpColor = new THREE.Color()
  private rayEndpointsScratch: THREE.Vector3[] = []
  private rayDirsScratch: THREE.Vector3[] = []
  private sheetVertsScratch: number[] = []
  private sheetUvsScratch: number[] = []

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
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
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

    this.scene.add(this.fixturesGroup, this.beamsGroup, this.pyro.group)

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

  setSelectedIds(ids: string[]) {
    this.selectedIds = new Set(ids)
    for (const inst of this.instances.values()) {
      if (inst.selectionBox) {
        inst.selectionBox.visible = this.selectedIds.has(inst.liveId)
      }
    }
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
    for (const inst of this.instances.values()) {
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
    this.pyroStageId = pyroStageId
    this.pyroLayout = pyroLayout
    this.snapshot = snap
    this.snapshotById.clear()
    if (snap?.fixtures) {
      for (const f of snap.fixtures) {
        this.snapshotById.set(f.id, f)
      }
    }
    if (!this.currentDoc && (snap?.fixtures?.length ?? 0) !== prevCount) {
      void this.rebuildFixtures()
    } else {
      this.syncPyroMarkers()
      this.rebindLiveIds()
      this.recomputeFlowOrder()
    }
  }

  applyUdpFrame(frame: UdpFramePayload) {
    this.serverOffsetMs = frame.serverTimeMs - performance.timeOrigin - performance.now()
    let flowSigChanged = false
    for (const [id, st] of Object.entries(frame.updates)) {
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

  applyShowFrameEvent(ev: ShowFrameEvent) {
    const emptyMirror =
      ev.reset &&
      (!ev.changes || Object.keys(ev.changes).length === 0) &&
      (!ev.pyroActive || Object.keys(ev.pyroActive).length === 0) &&
      (!ev.pyroCues || Object.keys(ev.pyroCues).length === 0)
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
      this.fixtureTransitions.clear()
    }
    let flowSigChanged = false
    if (ev.reset) {
      const next = ev.changes ?? {}
      if (Object.keys(next).length !== this.showOverrides.size) {
        flowSigChanged = true
      } else {
        for (const [id, st] of Object.entries(next)) {
          const prev = this.showOverrides.get(id)
          if (!prev || prev.effect.flow !== st.effect.flow) {
            flowSigChanged = true
            break
          }
        }
      }
      this.showOverrides.clear()
      for (const [id, st] of Object.entries(next)) {
        this.showOverrides.set(id, st)
      }
    } else if (ev.changes) {
      for (const [id, st] of Object.entries(ev.changes)) {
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
        this.fixtureTransitions.clear()
        this.showModeActive = false
        this.showClockPlaying = false
        this.recomputeFlowOrder()
      }
      return
    }
    let flowSigChanged = !this.showModeActive || Object.keys(overrides).length !== this.showOverrides.size
    if (!flowSigChanged) {
      for (const [id, st] of Object.entries(overrides)) {
        const prev = this.showOverrides.get(id)
        if (!prev || prev.effect.flow !== st.effect.flow) {
          flowSigChanged = true
          break
        }
      }
    }
    this.showOverrides.clear()
    this.showModeActive = true
    for (const [id, st] of Object.entries(overrides)) {
      this.showOverrides.set(id, st)
    }
    if (flowSigChanged) {
      this.recomputeFlowOrder()
    }
  }

  setOptimisticOverrides(overrides: Record<string, LightingState> | null) {
    this.optimisticOverrides.clear()
    if (overrides) {
      for (const [id, st] of Object.entries(overrides)) {
        this.optimisticOverrides.set(id, st)
      }
    }
    this.recomputeFlowOrder()
  }

  private clearFixtures() {
    for (const inst of this.instances.values()) {
      this.beamsGroup.remove(inst.beamGroup)
      if (inst.spotBeam) (inst.spotBeam.material as THREE.Material).dispose()
      if (inst.hitDisc) (inst.hitDisc.material as THREE.Material).dispose()
      if (inst.laserSheetMesh) {
        inst.laserSheetMesh.geometry.dispose()
        ;(inst.laserSheetMesh.material as THREE.Material).dispose()
      }
      if (inst.rig) {
        if (inst.rig.panelHaloMesh) {
          inst.rig.panelHaloMesh.geometry.dispose()
          ;(inst.rig.panelHaloMesh.material as THREE.Material).dispose()
        }
        for (const m of inst.rig.emissionMaterials) m.dispose()
        for (const m of inst.rig.lensMaterials) m.dispose()
        this.fixturesGroup.remove(inst.rig.root)
      }
      if (inst.selectionBox) {
        this.fixturesGroup.remove(inst.selectionBox)
        ;(inst.selectionBox.material as THREE.Material).dispose()
      }
    }
    this.instances.clear()
    this.flowOrder.clear()
    while (this.fixturesGroup.children.length > 0) {
      this.fixturesGroup.remove(this.fixturesGroup.children[0])
    }
    while (this.beamsGroup.children.length > 0) {
      this.beamsGroup.remove(this.beamsGroup.children[0])
    }
    this.beamsGroup.add(this.laserBatchMesh)
    this.laserBatchMesh.visible = false
  }

  private async rebuildFixtures() {
    const gen = ++this.generation
    this.clearFixtures()

    if (this.currentDoc) {
      this.syncPyroMarkers()
      const tasks: Promise<void>[] = []
      for (const f of this.currentDoc.fixtures) {
        tasks.push(this.spawnExportedFixture(f, gen))
      }
      await Promise.all(tasks)
      this.rebindLiveIds()
      this.recomputeFlowOrder()
      return
    }

    if (this.snapshot?.fixtures?.length) {
      const list = this.snapshot.fixtures
      let cx = 0, cy = 0, cz = 0
      for (const f of list) {
        cx += f.x
        cy += f.y
        cz += f.z
      }
      cx = Math.round(cx / list.length)
      cy = Math.round(Math.min(...list.map((f) => f.y)))
      cz = Math.round(cz / list.length)
      this.sceneBoundsCenter.set(0, 2, 0)
      this.sceneRadius = 18
      this.studioOrigin.set(cx, cy, cz)
      this.syncPyroMarkers()
      await Promise.all(list.map((f) => this.spawnStudioFixture(f, cx, cy, cz, gen)))
      this.recomputeFlowOrder()
    } else {
      this.syncPyroMarkers()
    }
  }

  private async spawnExportedFixture(f: ExportedFixture, gen: number) {
    const liveId = f.id || `${f.worldX},${f.worldY},${f.worldZ}`
    const inst = this.makeInstance(
      `${f.x},${f.y},${f.z}`,
      liveId,
      f.kind,
      f.facing,
      f.mount,
      f.slot,
      f.vertical,
      f.x,
      f.y,
      f.z,
      f.worldX,
      f.worldY,
      f.worldZ,
      f.stageId ?? '',
      f.group ?? '',
      this.currentDoc?.dimension ?? '',
      f.initialState ?? DEFAULT_FALLBACK_STATE,
    )
    this.instances.set(inst.key, inst)
    try {
      const rig = await createPlacementNode(
        f.kind,
        f.facing,
        f.mount,
        f.slot,
        f.vertical,
        f.x,
        f.y,
        f.z,
        liveId,
      )
      if (gen !== this.generation) return
      inst.rig = rig
      this.fixturesGroup.add(rig.root)
      if (inst.selectionBox) {
        inst.selectionBox.position.set(f.x + 0.5, f.y + 0.5, f.z + 0.5)
      }
    } catch {
      // Ignore
    }
  }

  private async spawnStudioFixture(f: Fixture, ox: number, oy: number, oz: number, gen: number) {
    const rx = f.x - ox
    const ry = f.y - oy
    const rz = f.z - oz
    const inst = this.makeInstance(
      f.id,
      f.id,
      f.kind,
      f.facing,
      f.mount,
      f.slot,
      f.vertical,
      rx,
      ry,
      rz,
      f.x,
      f.y,
      f.z,
      f.stageId ?? '',
      f.group ?? '',
      f.dimension ?? '',
      f.state ?? DEFAULT_FALLBACK_STATE,
      f.followSuppressed,
    )
    this.instances.set(inst.key, inst)
    try {
      const rig = await createPlacementNode(
        f.kind,
        f.facing,
        f.mount,
        f.slot,
        f.vertical,
        rx,
        ry,
        rz,
        f.id,
      )
      if (gen !== this.generation) return
      inst.rig = rig
      this.fixturesGroup.add(rig.root)
      if (inst.selectionBox) {
        inst.selectionBox.position.set(rx + 0.5, ry + 0.5, rz + 0.5)
      }
    } catch {
      // Ignore
    }
  }

  private makeInstance(
    key: string,
    liveId: string,
    kind: string,
    facing: string,
    mount: string,
    slot: string,
    vertical: boolean,
    bx: number,
    by: number,
    bz: number,
    worldX: number,
    worldY: number,
    worldZ: number,
    stageId: string,
    group: string,
    dimension: string,
    fallbackState: LightingState | null | undefined,
    followSuppressed = false,
  ): FixtureInstance {
    const safeFallback = fallbackState ?? DEFAULT_FALLBACK_STATE
    const beamGroup = new THREE.Group()
    this.beamsGroup.add(beamGroup)

    const selMat = new THREE.LineBasicMaterial({ color: stageColors.selection })
    const selectionBox = new THREE.LineSegments(UNIT_BOX_EDGES, selMat)
    selectionBox.position.set(bx + 0.5, by + 0.5, bz + 0.5)
    selectionBox.visible = this.selectedIds.has(liveId)
    this.fixturesGroup.add(selectionBox)

    let spotBeam: THREE.Mesh | null = null
    let spotUniforms: SpotBeamUniforms | null = null
    let hitDisc: THREE.Mesh | null = null
    let hitUniforms: HitSpotUniforms | null = null
    let laserSheetMesh: THREE.Mesh | null = null
    let laserSheetUniforms: HitSpotUniforms | null = null

    if (kind === 'profile' || kind === 'follow') {
      spotUniforms = {
        uColor: { value: new THREE.Color(0xffffff) },
        uBrightness: { value: 0 },
        uAperture: { value: 0.09 },
        uFarRadius: { value: 2.0 },
        uHitDist: { value: 20.0 },
        uMaxLength: { value: 24.0 },
        uCosHalf: { value: 0.98 },
        uSinHalf: { value: 0.14 },
        uHasHit: { value: 0 },
      }
      const spotMat = new THREE.ShaderMaterial({
        vertexShader: SPOT_VERT,
        fragmentShader: SPOT_FRAG,
        uniforms: spotUniforms,
        transparent: true,
        ...MC_ADDITIVE_BLEND,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      spotBeam = new THREE.Mesh(BEAM_CONE_GEO, spotMat)
      spotBeam.frustumCulled = false
      spotBeam.visible = false
      spotBeam.renderOrder = 5
      beamGroup.add(spotBeam)

      hitUniforms = {
        uColor: { value: new THREE.Color(0xffffff) },
        uBrightness: { value: 0 },
      }
      const dMat = new THREE.ShaderMaterial({
        vertexShader: HIT_SPOT_VERT,
        fragmentShader: HIT_SPOT_FRAG,
        uniforms: hitUniforms,
        transparent: true,
        ...MC_ADDITIVE_BLEND,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
        side: THREE.DoubleSide,
      })
      hitDisc = new THREE.Mesh(UNIT_RING_DISC, dMat)
      hitDisc.visible = false
      hitDisc.renderOrder = 6
      beamGroup.add(hitDisc)
    } else if (kind === 'laser') {
      laserSheetUniforms = {
        uColor: { value: new THREE.Color(0x00ff44) },
        uBrightness: { value: 0 },
      }
      const sGeo = new THREE.BufferGeometry()
      const sMat = new THREE.ShaderMaterial({
        vertexShader: LASER_SHEET_VERT,
        fragmentShader: LASER_SHEET_FRAG,
        uniforms: laserSheetUniforms,
        transparent: true,
        ...MC_ADDITIVE_BLEND,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
      laserSheetMesh = new THREE.Mesh(sGeo, sMat)
      laserSheetMesh.frustumCulled = false
      laserSheetMesh.visible = false
      laserSheetMesh.renderOrder = 5
      beamGroup.add(laserSheetMesh)
    }

    return {
      key,
      liveId,
      kind,
      facing,
      mount,
      slot,
      vertical,
      bx,
      by,
      bz,
      worldX,
      worldY,
      worldZ,
      stageId,
      group,
      dimension,
      followTarget: safeFallback.followTarget ?? '',
      followSuppressed,
      followSmooth: { initialized: false, pan: 0, tilt: 0, length: 24 },
      fallbackState: safeFallback,
      rig: null,
      beamGroup,
      selectionBox,
      spotBeam,
      spotUniforms,
      hitDisc,
      hitUniforms,
      laserSheetMesh,
      laserSheetUniforms,
      sheetCap: 0,
      sheetPos: new Float32Array(0),
      sheetUv: new Float32Array(0),
    }
  }

  private rebindLiveIds() {
    if (!this.snapshot) return
    const byWorldPos = new Map<string, Fixture>()
    for (const f of this.snapshot.fixtures ?? []) {
      byWorldPos.set(`${f.x},${f.y},${f.z}`, f)
    }
    for (const inst of this.instances.values()) {
      const matched =
        this.snapshotById.get(inst.liveId) ?? byWorldPos.get(`${inst.worldX},${inst.worldY},${inst.worldZ}`)
      if (matched) {
        inst.liveId = matched.id
        inst.stageId = matched.stageId ?? inst.stageId
        inst.group = matched.group ?? ''
        inst.dimension = matched.dimension ?? inst.dimension
        inst.followTarget = matched.state?.followTarget ?? inst.followTarget
        inst.followSuppressed = matched.followSuppressed
        if (inst.rig) {
          for (const m of inst.rig.selectBoxes) {
            m.userData.fixtureId = matched.id
          }
        }
        if (inst.selectionBox) {
          inst.selectionBox.visible = this.selectedIds.has(matched.id)
        }
      }
    }
  }

  private resolveBaseState(inst: FixtureInstance): LightingState {
    if (this.showModeActive && this.showOverrides.has(inst.liveId)) {
      return this.showOverrides.get(inst.liveId)!
    }
    const opt = this.optimisticOverrides.get(inst.liveId)
    if (opt) {
      return opt
    }
    const udp = this.udpStates.get(inst.liveId)
    const snap = this.snapshotById.get(inst.liveId)?.state
    if (udp && snap) {
      return udp.revision >= snap.revision ? udp : snap
    }
    return udp ?? snap ?? inst.fallbackState
  }

  private resolveState(inst: FixtureInstance): LightingState {
    const base = this.resolveBaseState(inst)
    const snapFixture = this.snapshotById.get(inst.liveId)
    const snap = snapFixture?.state
    const followTarget = base.followTarget ?? snap?.followTarget ?? inst.followTarget

    let effect = base.effect
    if (effect.flow && effect.flowCount <= 1) {
      const udp = this.udpStates.get(inst.liveId)
      if (udp && udp.effect.flow && udp.effect.flowCount > 1) {
        effect = { ...effect, flowSlot: udp.effect.flowSlot, flowCount: udp.effect.flowCount }
      } else {
        const fo = this.flowOrder.get(inst.liveId)
        if (fo && fo.count > 1) {
          effect = { ...effect, flowSlot: fo.slot, flowCount: fo.count }
        }
      }
    }

    if (effect === base.effect && followTarget === base.followTarget) {
      return base
    }
    return { ...base, followTarget, effect }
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

  private sampleSmoothedState(id: string, raw: LightingState, nowPerf: number): LightingState {
    let tr = this.fixtureTransitions.get(id)
    if (!tr) {
      tr = { from: raw, target: raw, startPerf: nowPerf, durationMs: 0 }
      this.fixtureTransitions.set(id, tr)
      return raw
    }
    if (tr.target !== raw && lightingVisualChanged(tr.target, raw)) {
      const current = interpolateLighting(tr, nowPerf)
      const snap =
        tr.target.effect.holdStrobe !== raw.effect.holdStrobe ||
        raw.effect.instantSwitch ||
        (this.showModeActive && !this.showClockPlaying)
      const durationMs = snap
        ? 0
        : raw.effect.streamSmooth || (this.showModeActive && this.showClockPlaying)
          ? 65
          : 120
      tr = { from: snap ? raw : current, target: raw, startPerf: nowPerf, durationMs }
      this.fixtureTransitions.set(id, tr)
    }
    return interpolateLighting(tr, nowPerf)
  }

  private updateFixturesAndBeams(nowServerMs: number, _dtSec: number): number {
    let activeBeams = 0
    const nowPerf = performance.now()
    const tmpOrigin = this.tmpOrigin
    const tmpDir = this.tmpDir
    const tmpQuat = this.tmpQuat
    const tmpMid = this.tmpMid
    const tmpFwd = this.tmpFwd
    const tmpRight = this.tmpRight
    const tmpUp = this.tmpUp
    const tmpSpanAxis = this.tmpSpanAxis
    const tmpRayDir = this.tmpRayDir
    const c = this.tmpColor

    this.laserPosScratch.length = 0
    this.laserUvScratch.length = 0
    this.laserColScratch.length = 0

    for (const inst of this.instances.values()) {
      const rawSt = this.resolveState(inst)
      const st = this.sampleSmoothedState(inst.liveId, rawSt, nowPerf)
      const out = evaluateEffect(st, nowServerMs)
      const optics = this.opticsMap[inst.kind] ?? DEFAULT_OPTICS.profile

      if (inst.rig) {
        if (!inst.rig.fixed && inst.rig.panPivot && inst.rig.headPivot) {
          const [artPan, artTilt] = computeArticulation(
            inst.mount,
            out.pan,
            out.tilt,
            inst.rig.neutralTilt,
          )
          inst.rig.panPivot.rotation.y = -artPan * (Math.PI / 180)
          inst.rig.headPivot.rotation.x = artTilt * (Math.PI / 180)
        }
        const lit = out.brightness > 0.005
        const isPanel = inst.kind === 'q7' || inst.kind === 'line'
        for (const lMat of inst.rig.lensMaterials) {
          lMat.color.setHex(lit ? out.color : 0x55595d)
        }
        for (const lm of inst.rig.lensMeshes) {
          lm.visible = !isPanel || !lit
        }
        for (const eMat of inst.rig.emissionMaterials) {
          if (!lit) {
            eMat.opacity = 0
          } else {
            eMat.color.setHex(out.color)
            if (isPanel) {
              eMat.color.lerp(WHITE_COLOR, Math.min(0.45, out.brightness * 0.42))
              eMat.opacity = Math.min(1, 0.25 + out.brightness * 0.75)
            } else {
              eMat.opacity = Math.min(1, 0.35 + out.brightness * 0.65)
            }
          }
        }
        for (const em of inst.rig.emissionMeshes) {
          em.visible = lit
        }
        if (inst.rig.panelHaloMesh && inst.rig.panelHaloUniforms) {
          if (lit && this.beamsVisible) {
            inst.rig.panelHaloMesh.visible = true
            inst.rig.panelHaloUniforms.uColor.value.setHex(out.color)
            inst.rig.panelHaloUniforms.uPower.value = Math.min(1, out.brightness)
          } else {
            inst.rig.panelHaloMesh.visible = false
          }
        }
      }

      if (!this.beamsVisible || out.brightness <= 0.005) {
        if (inst.spotBeam) inst.spotBeam.visible = false
        if (inst.hitDisc) inst.hitDisc.visible = false
        if (inst.laserSheetMesh) inst.laserSheetMesh.visible = false
        continue
      }

      c.setHex(out.color)

      if ((inst.kind === 'profile' || inst.kind === 'follow') && inst.spotBeam && inst.spotUniforms) {
        activeBeams++
        computeEmitterWorldOrigin(
          inst.kind,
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
        inst.spotBeam.visible = true
        inst.spotBeam.position.copy(tmpOrigin)
        inst.spotBeam.quaternion.copy(tmpQuat)

        const u = inst.spotUniforms
        u.uColor.value.copy(c)
        u.uBrightness.value = beamBright
        u.uAperture.value = aperture
        u.uFarRadius.value = farRadius
        u.uHitDist.value = maxLen
        u.uMaxLength.value = maxLen
        u.uCosHalf.value = Math.cos(halfRad)
        u.uSinHalf.value = Math.sin(halfRad)
        u.uHasHit.value = 0

        if (inst.hitDisc) {
          inst.hitDisc.visible = false
        }
      } else if (inst.kind === 'laser') {
        activeBeams++
        computeEmitterWorldOrigin(
          inst.kind,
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
          for (let i = 0; i < 2; i++) {
            const theta = (i === 0 ? -1 : 1) * halfFan
            tmpRayDir
              .copy(tmpFwd)
              .multiplyScalar(Math.cos(theta))
              .addScaledVector(tmpSpanAxis, Math.sin(theta))
              .normalize()
            this.rayEndpointsScratch[i].copy(tmpOrigin).addScaledVector(tmpRayDir, maxLen)
            this.rayDirsScratch[i].copy(tmpRayDir)
          }
          const centerEnd = tmpMid.copy(tmpOrigin).addScaledVector(tmpFwd, maxLen)
          const camDist = this.camera.position.distanceTo(tmpRayDir.copy(tmpOrigin).lerp(centerEnd, 0.5))
          const baseHalfW = Math.max(0.012, Math.min(0.35, out.thickness * 0.55))
          const halfW = Math.max(baseHalfW, Math.min(0.22, camDist * 0.002))
          this.emitLaserRibbon(tmpOrigin, centerEnd, tmpFwd, halfW, false, c.r, c.g, c.b, bright * 0.82)
        } else {
          for (let i = 0; i < count; i++) {
            const frac = count === 1 ? 0 : (i / (count - 1)) * 2 - 1
            const theta = frac * halfFan
            tmpRayDir
              .copy(tmpFwd)
              .multiplyScalar(Math.cos(theta))
              .addScaledVector(tmpSpanAxis, Math.sin(theta))
              .normalize()
            const end = this.rayEndpointsScratch[i]
            end.copy(tmpOrigin).addScaledVector(tmpRayDir, maxLen)
            this.rayDirsScratch[i].copy(tmpRayDir)

            tmpMid.copy(tmpOrigin).lerp(end, 0.5)
            const camDist = this.camera.position.distanceTo(tmpMid)
            if (!isSheet) {
              const baseHalfW = Math.max(0.014, Math.min(0.55, out.thickness * 0.75))
              const halfW = Math.max(baseHalfW, Math.min(0.28, camDist * 0.0024))
              this.emitLaserRibbon(tmpOrigin, end, tmpRayDir, halfW, false, c.r, c.g, c.b, bright)
            } else {
              const isEdge = i === 0 || i === count - 1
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

        if (inst.laserSheetMesh && inst.laserSheetUniforms) {
          if (isSheet) {
            this.sheetVertsScratch.length = 0
            this.sheetUvsScratch.length = 0
            for (let i = 0; i < sheetSegPoints - 1; i++) {
              const p1 = this.rayEndpointsScratch[i]
              const p2 = this.rayEndpointsScratch[i + 1]
              this.sheetVertsScratch.push(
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
              this.sheetUvsScratch.push(0, 0, 1, 0, 1, 1)
            }
            const vertCount = this.sheetVertsScratch.length / 3
            const geo = inst.laserSheetMesh.geometry
            if (vertCount > inst.sheetCap) {
              inst.sheetCap = Math.max(96, vertCount)
              inst.sheetPos = new Float32Array(inst.sheetCap * 3)
              inst.sheetUv = new Float32Array(inst.sheetCap * 2)
              geo.setAttribute('position', new THREE.BufferAttribute(inst.sheetPos, 3))
              geo.setAttribute('uv', new THREE.BufferAttribute(inst.sheetUv, 2))
            }
            inst.sheetPos.set(this.sheetVertsScratch)
            inst.sheetUv.set(this.sheetUvsScratch)
            ;(geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
            ;(geo.getAttribute('uv') as THREE.BufferAttribute).needsUpdate = true
            geo.setDrawRange(0, vertCount)
            inst.laserSheetMesh.visible = true
            inst.laserSheetUniforms.uColor.value.copy(c)
            inst.laserSheetUniforms.uBrightness.value = bright
          } else {
            inst.laserSheetMesh.visible = false
          }
        }
      }
    }

    if (this.beamsVisible && this.laserPosScratch.length > 0) {
      const vertCount = this.laserPosScratch.length / 3
      const geo = this.laserBatchMesh.geometry
      if (vertCount > this.laserCapacity) {
        this.laserCapacity = Math.max(512, Math.ceil(vertCount * 1.5))
        this.laserPosArr = new Float32Array(this.laserCapacity * 3)
        this.laserUvArr = new Float32Array(this.laserCapacity * 2)
        this.laserColArr = new Float32Array(this.laserCapacity * 4)
        geo.setAttribute('position', new THREE.BufferAttribute(this.laserPosArr, 3))
        geo.setAttribute('uv', new THREE.BufferAttribute(this.laserUvArr, 2))
        geo.setAttribute('aColor', new THREE.BufferAttribute(this.laserColArr, 4))
      }
      this.laserPosArr.set(this.laserPosScratch)
      this.laserUvArr.set(this.laserUvScratch)
      this.laserColArr.set(this.laserColScratch)
      ;(geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
      ;(geo.getAttribute('uv') as THREE.BufferAttribute).needsUpdate = true
      ;(geo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true
      geo.setDrawRange(0, vertCount)
      this.laserBatchMesh.visible = true
    } else {
      this.laserBatchMesh.visible = false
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
    const forward = new THREE.Vector3()
    this.camera.getWorldDirection(forward)
    forward.y = 0
    if (forward.lengthSq() > 1e-6) forward.normalize()
    const right = new THREE.Vector3().crossVectors(forward, UP_Y).normalize()

    if (hasW) this.desiredTarget.addScaledVector(forward, speed)
    if (hasS) this.desiredTarget.addScaledVector(forward, -speed)
    if (hasD) this.desiredTarget.addScaledVector(right, speed)
    if (hasA) this.desiredTarget.addScaledVector(right, -speed)
    if (hasE) this.desiredTarget.y += speed
    if (hasDown) this.desiredTarget.y -= speed
    this.cameraDirty = true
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
      this.onTelemetryCb?.({
        fps: this.currentFps,
        drawCalls: this.renderer.info.render.calls,
        activeBeams,
        fixtureCount: this.instances.size,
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
        const fwd = new THREE.Vector3()
        this.camera.getWorldDirection(fwd)
        const right = new THREE.Vector3().crossVectors(fwd, UP_Y).normalize()
        const camUp = new THREE.Vector3().crossVectors(right, fwd).normalize()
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
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    this.raycaster.setFromCamera(ndc, this.camera)
    const targets: THREE.Object3D[] = []
    for (const inst of this.instances.values()) {
      if (inst.rig) targets.push(...inst.rig.selectBoxes)
    }
    const markers = this.pyro.pickTargets
    targets.push(...markers)
    const hits = this.raycaster.intersectObjects(targets, false)
    if (hits.length > 0) {
      const hit = hits[0]
      const pyroId = hit.object.userData.pyroId as string | undefined
      if (pyroId) {
        this.onSelectPyro?.(pyroId, additive)
        return
      }
      const id = hits[0].object.userData.fixtureId as string | undefined
      if (id) {
        this.onSelectCb?.(id, additive)
      }
    } else if (!additive) {
      this.onSelectCb?.('', false)
    }
  }

  private collectFixturesByScreenPredicate(predicate: (sx: number, sy: number) => boolean): string[] {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return []
    this.camera.updateMatrixWorld()
    const proj = new THREE.Vector3()
    const hits = new Set<string>()
    for (const inst of this.instances.values()) {
      if (!inst.liveId) continue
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
    this.laserBatchMesh.geometry.dispose()
    ;(this.laserBatchMesh.material as THREE.Material).dispose()
    this.renderer.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
  }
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

function interpolateLighting(
  tr: { from: LightingState; target: LightingState; startPerf: number; durationMs: number },
  nowPerf: number,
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
    const r = Math.max(0, Math.min(255, Math.round(((from.color >> 16) & 255) + (((to.color >> 16) & 255) - ((from.color >> 16) & 255)) * t)))
    const g = Math.max(0, Math.min(255, Math.round(((from.color >> 8) & 255) + (((to.color >> 8) & 255) - ((from.color >> 8) & 255)) * t)))
    const b = Math.max(0, Math.min(255, Math.round((from.color & 255) + ((to.color & 255) - (from.color & 255)) * t)))
    color = (r << 16) | (g << 8) | b
  }
  const intensity = fromI + (toI - fromI) * t
  const enabled = (from.enabled || to.enabled) && (intensity > 0.0005 || to.effect.holdStrobe)
  return {
    ...to,
    enabled,
    color,
    intensity,
    pan: lerpAngle180(from.pan, to.pan, t),
    tilt: from.tilt + (to.tilt - from.tilt) * t,
    angle: from.angle + (to.angle - from.angle) * t,
    length: from.length + (to.length - from.length) * t,
    fanAngle: from.fanAngle + (to.fanAngle - from.fanAngle) * t,
    fanRoll: from.fanRoll + (to.fanRoll - from.fanRoll) * t,
    thickness: from.thickness + (to.thickness - from.thickness) * t,
  }
}
