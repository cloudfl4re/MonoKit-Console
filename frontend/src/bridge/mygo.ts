import type {
  AppDirs,
  AudioTrackMeta,
  CommandResult,
  CompiledShow,
  CompileSummary,
  ConnectionSettings,
  ConnectionStatus,
  ExportedSceneSummary,
  McpSettings,
  McpStatus,
  PlaybackState,
  PreviewSyncPayload,
  SceneDocument,
  ShowFrameEvent,
  ShowProject,
  ShowProjectSyncEvent,
  Snapshot,
  UdpFramePayload,
} from '../types/monokit'

interface MygoRuntime {
  call<T = unknown>(method: string, ...args: unknown[]): Promise<T>
  on<T = unknown>(event: string, listener: (payload: T) => void): () => void
  once<T = unknown>(event: string, listener: (payload: T) => void): () => void
  platform: string
  preferences?: {
    accent?: string
    reduceMotion?: boolean
    highContrast?: boolean
  }
}

declare global {
  interface Window {
    mygo?: MygoRuntime
  }
}

function bridge(): MygoRuntime {
  if (!window.mygo) {
    throw new Error('window.mygo bridge is unavailable')
  }
  return window.mygo
}

export function hasBridge(): boolean {
  return typeof window !== 'undefined' && typeof window.mygo?.call === 'function'
}

export function schemeUrl(scheme: string, relPath: string): string {
  const clean = relPath.replace(/^\/+/, '')
  const isWin =
    window.mygo?.platform === 'windows' ||
    window.location.hostname.endsWith('.localhost') ||
    navigator.userAgent.includes('Windows')
  return isWin ? `http://${scheme}.localhost/${clean}` : `${scheme}://localhost/${clean}`
}

export const ConsoleAPI = {
  getSettings: () => bridge().call<ConnectionSettings>('Console.GetSettings'),
  saveSettings: (s: ConnectionSettings) => bridge().call<void>('Console.SaveSettings', s),
  connect: (s: ConnectionSettings) => bridge().call<void>('Console.Connect', s),
  disconnect: () => bridge().call<void>('Console.Disconnect'),
  getStatus: () => bridge().call<ConnectionStatus>('Console.GetStatus'),
  getSnapshot: () => bridge().call<Snapshot | null>('Console.GetSnapshot'),
  getUdpSnapshot: () => bridge().call<UdpFramePayload | null>('Console.GetUdpSnapshot'),
  sendOp: (op: string, data: unknown) => bridge().call<CommandResult>('Console.SendOp', op, data),
  updateUdpScope: (stageId: string, dimension: string) =>
    bridge().call<void>('Console.UpdateUdpScope', stageId, dimension),
}

export const SceneAPI = {
  getPaths: () => bridge().call<AppDirs>('Scene.GetPaths'),
  listScenes: () => bridge().call<ExportedSceneSummary[]>('Scene.ListScenes'),
  loadScene: (name: string) => bridge().call<SceneDocument>('Scene.LoadScene', name),
  deleteScene: (name: string) => bridge().call<void>('Scene.DeleteScene', name),
  openScenesDir: () => bridge().call<void>('Scene.OpenScenesDir'),
}

export const ShowAPI = {
  upload: (proj: ShowProject) => bridge().call<void>('Show.Upload', proj),
  listProjects: () => bridge().call<ShowProject[]>('Show.ListProjects'),
  saveProject: (proj: ShowProject) => bridge().call<ShowProject>('Show.SaveProject', proj),
  loadProject: (id: string) => bridge().call<ShowProject>('Show.LoadProject', id),
  deleteProject: (id: string) => bridge().call<void>('Show.DeleteProject', id),
  exportProject: (proj: ShowProject) => bridge().call<string>('Show.ExportProject', proj),
  importProject: () => bridge().call<ShowProject | null>('Show.ImportProject'),
  importProjectFile: (path: string) => bridge().call<ShowProject>('Show.ImportProjectFile', path),
  syncProject: (proj: ShowProject) => bridge().call<CompileSummary>('Show.SyncProject', proj),
  compile: (proj: ShowProject) => bridge().call<CompileSummary>('Show.Compile', proj),
  loadCompiled: (id: string) => bridge().call<CompiledShow>('Show.LoadCompiled', id),
  play: () => bridge().call<void>('Show.Play'),
  pause: () => bridge().call<void>('Show.Pause'),
  stop: () => bridge().call<void>('Show.Stop'),
  seek: (ms: number) => bridge().call<void>('Show.Seek', ms),
  nudge: (deltaMs: number) => bridge().call<number>('Show.Nudge', deltaMs),
  setLiveSync: (enabled: boolean) => bridge().call<void>('Show.SetLiveSync', enabled),
  getPlayback: () => bridge().call<PlaybackState>('Show.GetPlayback'),
  pickAudio: () => bridge().call<AudioTrackMeta | null>('Show.PickAudio'),
  blackoutFixtures: (ids: string[]) => bridge().call<void>('Show.BlackoutFixtures', ids),
}

export const WindowAPI = {
  openPreviewWindow: () => bridge().call<void>('Window.OpenPreviewWindow'),
  syncPreview: (payload: PreviewSyncPayload) => bridge().call<void>('Window.SyncPreview', payload),
  getPreviewSync: () => bridge().call<PreviewSyncPayload>('Window.GetPreviewSync'),
}

export const McpAPI = {
  getSettings: () => bridge().call<McpSettings>('Mcp.GetSettings'),
  saveSettings: (s: McpSettings) => bridge().call<McpSettings>('Mcp.SaveSettings', s),
  start: () => bridge().call<void>('Mcp.Start'),
  stop: () => bridge().call<void>('Mcp.Stop'),
  restart: () => bridge().call<void>('Mcp.Restart'),
  getStatus: () => bridge().call<McpStatus>('Mcp.GetStatus'),
  generateToken: () => bridge().call<string>('Mcp.GenerateToken'),
}

export const AppEvents = {
  onStatus: (cb: (s: ConnectionStatus) => void) => bridge().on('console:status', cb),
  onSnapshot: (cb: (snap: Snapshot) => void) => bridge().on('console:snapshot', cb),
  onUdpFrame: (cb: (frame: UdpFramePayload) => void) => bridge().on('console:udpFrame', cb),
  onScenesUpdated: (cb: (list: ExportedSceneSummary[]) => void) =>
    bridge().on('scenes:updated', cb),
  onSceneNotice: (cb: (name: string) => void) => bridge().on('scenes:notice', cb),
  onShowPlayback: (cb: (st: PlaybackState) => void) => bridge().on('show:playback', cb),
  onShowFrame: (cb: (ev: ShowFrameEvent) => void) =>
    bridge().on('show:frame', cb),
  onShowError: (cb: (msg: string) => void) => bridge().on('show:error', cb),
  onShowProjectUpdated: (cb: (ev: ShowProjectSyncEvent) => void) =>
    bridge().on('show:projectUpdated', cb),
  onShowProjectDeleted: (cb: (id: string) => void) => bridge().on('show:projectDeleted', cb),
  onMcpStatus: (cb: (st: McpStatus) => void) => bridge().on('mcp:status', cb),
  onPreviewSync: (cb: (payload: PreviewSyncPayload) => void) => bridge().on('preview:sync', cb),
  onFileDrop: (cb: (payload: { paths: string[]; x: number; y: number }) => void) =>
    bridge().on('mygo:file-drop', cb),
}
