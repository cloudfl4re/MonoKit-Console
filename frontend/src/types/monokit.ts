export interface EffectSpec {
  movement: string
  amplitude: number
  freq: number
  rotateSpeed: number
  colorMode: string
  hsvSpeed: number
  phase: number
  saturation: number
  value: number
  strobe: boolean
  strobeTicks: number
  holdStrobe: boolean
  breathe: boolean
  breathePeriod: number
  flow: boolean
  flowDirection: string
  flowSpeed: number
  flowWidth: number
  flowGap: number
  flowSlot: number
  flowCount: number
  delayTicks: number
  carouselSlot: number
  carouselCount: number
  carouselTicks: number
  instantSwitch: boolean
  streamSmooth?: boolean
  start: number
}

export interface LightingState {
  enabled: boolean
  color: number
  intensity: number
  pan: number
  tilt: number
  angle: number
  length: number
  beamCount: number
  fanAngle: number
  fanRoll: number
  thickness: number
  laserSheet: boolean
  effect: EffectSpec
  revision: number
  followTarget?: string
}

export type FixtureKind = 'profile' | 'follow' | 'laser' | 'q7' | 'line'
export const PYRO_KINDS = [
  'flame_jet', 'triple_flame_jet', 'spark_fountain', 'smoke_jet', 'firework_launcher', 'confetti_cannon',
] as const
export const UNBOUND_PYRO_STAGE = '__unbound__'
export type PyroKind = typeof PYRO_KINDS[number]
export type PyroShape = 'random' | 'sphere' | 'willow' | 'ring'
export type PyroMode = 'idle' | 'hold' | 'forward' | 'reverse' | 'center_out' | 'center_in'
export type PyroAction = 'fire' | 'hold'

export interface PyroCueState {
  active: boolean
  mode: PyroAction
  triggerId?: number
  patch?: PyroPatch
}

export interface PyroSettings {
  length: number
  duration: number
  diameter: number
  color: string
  shape: PyroShape
  width: number
  dissipation: number
  light: number
  density: number
  spread: number
  fall: number
  linger: number
}

export type PyroPatch = Partial<PyroSettings>

export interface PyroDevice {
  id: string
  name: string
  kind: PyroKind
  stageId: string
  groups: string[]
  dimension: string
  x: number
  y: number
  z: number
  mount?: MountMode | string
  facing?: string
  yaw?: number
  tilt?: number
  loaded: boolean
  active: boolean
  settings: PyroSettings
}

export type PyroPlacement = Omit<PyroDevice, 'settings' | 'loaded' | 'active'> & {
  settings?: PyroSettings
}

export interface PyroChannelTiming {
  speed: number
  gap: number
  repeat: number
}

export interface PyroChannelState {
  mode: PyroMode
  loop: boolean
  step: number
  steps: number
  timing: PyroChannelTiming
}

export type TrussKind =
  | 'truss'
  | 'truss_1'
  | 'truss_2'
  | 'truss_3'
  | 'truss_corner'
  | 'truss_vertical'
export type MountMode = 'floor' | 'wall' | 'ceiling'
export type LineSlot = 'bottom' | 'middle' | 'top'

export interface Fixture {
  id: string
  name: string
  group: string
  stageId: string
  dimension: string
  x: number
  y: number
  z: number
  kind: FixtureKind | string
  facing: string
  vertical: boolean
  mount: MountMode | string
  slot: LineSlot | string
  state: LightingState
  entityPlacement: boolean
  loaded: boolean
  seq: number
  holdStrobe: boolean
  followActive: boolean
  followSuppressed: boolean
}

export interface StageInfo {
  id: string
  name: string
  createdAt: number
  fixtures: number
  pyroDevices?: number
}

export interface GroupInfo {
  id: string
  name: string
  fixtures: string[]
}

export interface SceneSummary {
  id: string
  name: string
  stageId: string
  savedAt: number
  fixtures: number
}

export interface ControllerState {
  groupDelay: number
  carouselEnabled: boolean
  carouselTicks: number
  carouselMembers: string[]
}

export interface ClientInfo {
  id: string
  name: string
  connected: boolean
  fixtures: number
}

export interface PlayerPos {
  id: string
}

export interface ServerShow {
  id: string
  stageId: string
  name: string
  durationMs: number
  timeMs: number
  status: 'stopped' | 'playing' | 'paused' | 'ended'
}

export interface Snapshot {
  pyroAvailable?: boolean
  pyroDevices?: PyroDevice[]
  pyroChannels?: Record<string, Record<string, PyroChannelState>>
  shows?: ServerShow[] | null
  type: string
  version: number
  revision: number
  webStatus: string
  udpPort: number
  fixtures: Fixture[]
  stages: StageInfo[]
  controllers: Record<string, ControllerState>
  stageControllers: Record<string, Record<string, ControllerState>>
  groups: GroupInfo[]
  scenes: SceneSummary[]
  clients: ClientInfo[]
  players: PlayerPos[]
}

export interface ConnectionSettings {
  wsUrl: string
  token: string
  udpHost: string
  udpPort: number
  stageId: string
  dimension: string
  label: string
  autoConnect: boolean
}

export interface ConnectionStatus {
  wsState: 'disconnected' | 'connecting' | 'connected' | 'error'
  wsError: string
  sessionId: string
  udpState: 'idle' | 'connecting' | 'active' | 'ws_fallback' | 'error'
  udpEndpoint: string
  udpExtended: boolean
  udpRttMs: number
  serverTimeMs: number
  lastSnapshotAt: number
  lastUdpAt: number
  snapshotRev: number
}

export interface UdpFramePayload {
  serverTimeMs: number
  connected: boolean
  updates: Record<string, LightingState>
  reset?: boolean
}

export interface CommandResult {
  ok: boolean
  message: string
  revision: number
  data?: unknown
}

export interface FaceSample {
  tile: number
  tint: number
  avgColor: number
}

export interface QuadSample {
  v: number[]
  n: [number, number, number]
  tile: number
  tint: number
  cull: number
}

export interface PaletteEntry {
  id: string
  props: Record<string, string>
  layer?: 'solid' | 'cutout' | 'translucent'
  fullCube: boolean
  transparent: boolean
  lightLevel: number
  occludesBeam: boolean
  aabbs: [number, number, number, number, number, number][]
  faces: FaceSample[]
  quads?: QuadSample[]
}

export interface TrussEntry {
  x: number
  y: number
  z: number
  worldX: number
  worldY: number
  worldZ: number
  kind: TrussKind | string
  facing: string
  mount: string
}

export interface ExportedFixture {
  id: string
  name: string
  group: string
  stageId: string
  stageName: string
  initialState?: LightingState
  kind: FixtureKind | string
  x: number
  y: number
  z: number
  worldX: number
  worldY: number
  worldZ: number
  facing: string
  mount: string
  slot: string
  vertical: boolean
}

export interface SceneDocument {
  version: number
  name: string
  exportedAt: number
  dimension: string
  origin: { x: number; y: number; z: number }
  bounds: { min: [number, number, number]; max: [number, number, number] }
  atlas: {
    file: string
    tileSize: number
    cols: number
    rows: number
    tileCount: number
  }
  palette: PaletteEntry[]
  blocks: [number, number, number, number][]
  trusses: TrussEntry[]
  fixtures: ExportedFixture[]
}

export interface ExportedSceneSummary {
  name: string
  fileName: string
  atlasFile: string
  dimension: string
  exportedAt: number
  modifiedAt: number
  origin: { x: number; y: number; z: number }
  size: { x: number; y: number; z: number }
  blockCount: number
  trussCount: number
  fixtureCount: number
  stageIds?: string[]
  stageNames?: Record<string, string>
}

export interface CuePatch {
  enabled?: boolean
  color?: number
  intensity?: number
  pan?: number
  tilt?: number
  angle?: number
  length?: number
  beamCount?: number
  fanAngle?: number
  fanRoll?: number
  thickness?: number
  laserSheet?: boolean
  movement?: string
  amplitude?: number
  freq?: number
  rotateSpeed?: number
  colorMode?: string
  hsvSpeed?: number
  phase?: number
  saturation?: number
  value?: number
  strobe?: boolean
  strobeTicks?: number
  breathe?: boolean
  breathePeriod?: number
  flow?: boolean
  flowDirection?: string
  flowSpeed?: number
  flowWidth?: number
  flowGap?: number
  followTarget?: string
  staggerTicks?: number
}

export type KeyframeEasing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'step'

export interface ClipKeyframe {
  id: string
  offsetMs: number
  easing?: KeyframeEasing
  patch?: CuePatch
}

export interface TimelineClip {
  id: string
  trackId: string
  kind: 'scene' | 'patch' | 'pyro'
  muted?: boolean
  pyroAction?: PyroAction
  pyroPatch?: PyroPatch
  label: string
  startMs: number
  durationMs: number
  easing: KeyframeEasing
  locked?: boolean
  sceneId?: string
  targetIds?: string[]
  startPatch?: CuePatch
  endPatch?: CuePatch
  keyframes?: ClipKeyframe[]
  staggerTicks?: number
  colorTag?: string
}

export interface TimelineTrack {
  id: string
  name: string
  kind: 'scene' | 'fixture' | 'pyro'
  muted: boolean
  targetIds?: string[]
}

export type BeatSource = 'auto' | 'manual' | 'mixed'
export type BeatGear = 1 | 2 | 4

export interface TimelineMarker {
  id: string
  timeMs: number
  color?: 'default' | 'alt'
  label?: string
}

export interface AudioTrackMeta {
  fileName: string
  mediaKey: string
  durationMs: number
  offsetMs: number
  volume?: number
  beats?: number[]
  rawBeats?: number[]
  manualBeats?: number[]
  beatSource?: BeatSource
  beatGear?: BeatGear
  beatPhase?: number
  detectedBpm?: number
}

export interface ShowProject {
  format: string
  version: number
  id: string
  name: string
  stageId: string
  sceneName: string
  durationMs: number
  bpm: number
  stepMs: number
  updatedAt: number
  audio?: AudioTrackMeta
  markers?: TimelineMarker[]
  fixtureKinds?: Record<string, string>
  pyroKinds?: Record<string, PyroKind>
  pyroLayout?: PyroPlacement[]
  baseStates: Record<string, LightingState>
  tracks: TimelineTrack[]
  clips: TimelineClip[]
}

export interface CompileSummary {
  projectId: string
  durationMs: number
  frameCount: number
  compiledAt: number
}

export interface ShowFrameEvent {
  pyroActive?: Record<string, boolean>
  pyroCues?: Record<string, PyroCueState>
  reset: boolean
  playing: boolean
  timeMs: number
  changes?: Record<string, LightingState>
}

export interface CompiledShow {
  pyroEvents?: { timeMs: number; deviceId: string; action: 'fire' | 'hold_on' | 'hold_off'; patch?: PyroPatch }[]
  format: string
  version: number
  projectId: string
  name: string
  stageId: string
  sceneName: string
  compiledAt: number
  durationMs: number
  stepMs: number
  bpm: number
  audio?: AudioTrackMeta
  initial: Record<string, LightingState>
}

export interface PlaybackState {
  playing: boolean
  liveSync: boolean
  projectId: string
  compiled: boolean
  timeMs: number
  durationMs: number
  stepIndex: number
  dispatchedCount: number
}

export interface PreviewSyncPayload {
  source?: 'main' | 'preview'
  activeScene: string
  selectedIds: string[]
  stageId: string
  fixtureOverrides?: Record<string, LightingState>
  cameraPreset?: string
  renderMode?: 'vanilla' | 'clay'
}

export interface AppDirs {
  ExeDir: string
  ScenesDir: string
  ShowsDir: string
  ConfigDir: string
}

export interface McpSettings {
  enabled: boolean
  host: string
  port: number
  token: string
  autoStart: boolean
}

export interface McpStatus {
  running: boolean
  endpoint: string
  host: string
  port: number
  authEnabled: boolean
  activeSessions: number
  requestCount: number
  toolCount: number
  lastError: string
}

export interface ShowProjectSyncEvent {
  project: ShowProject
  activate: boolean
}
