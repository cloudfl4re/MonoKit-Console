import type {
  ExportedSceneSummary,
  SceneDocument,
  ShowProject,
  Snapshot,
} from '../types/monokit'

export interface OfflineStageOption {
  id: string
  name: string
  fixtureCount: number
}

export interface ProjectStageIndex {
  onlineStageById: Map<string, string>
  fixtureStageById: Map<string, string>
  pyroStageById: Map<string, string>
  sceneStageByName: Map<string, string[]>
  knownStageNameById: Map<string, string>
}

export interface ResolvedProjectStage {
  stageId: string
  inferred: boolean
  stageName: string
  onlineStage: boolean
}

export function extractSceneStages(sceneDoc: SceneDocument | null): OfflineStageOption[] {
  if (!sceneDoc?.fixtures?.length) return []
  const counts = new Map<string, number>()
  const names = new Map<string, string>()
  for (const f of sceneDoc.fixtures) {
    const sid = (f.stageId || '').trim()
    if (!sid) continue
    counts.set(sid, (counts.get(sid) ?? 0) + 1)
    const name = (f.stageName || '').trim()
    if (name && !names.has(sid)) {
      names.set(sid, name)
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .map(([id, fixtureCount]) => ({
      id,
      name: names.get(id) || shortStageId(id),
      fixtureCount,
    }))
}

export function shortStageId(stageId: string): string {
  const trimmed = stageId.trim()
  if (trimmed.length <= 8) return trimmed
  return trimmed.slice(0, 8)
}

export function buildProjectStageIndex(
  snapshot: Snapshot | null,
  connected: boolean,
  scenes: ExportedSceneSummary[],
  sceneDoc: SceneDocument | null,
): ProjectStageIndex {
  const onlineStageById = new Map<string, string>()
  const fixtureStageById = new Map<string, string>()
  const pyroStageById = new Map<string, string>()
  const sceneStageByName = new Map<string, string[]>()
  const knownStageNameById = new Map<string, string>()

  if (scenes?.length) {
    for (const sc of scenes) {
      if (sc.stageIds?.length) {
        sceneStageByName.set(sc.name, sc.stageIds)
      }
      if (sc.stageNames) {
        for (const [sid, name] of Object.entries(sc.stageNames)) {
          if (sid && name && !knownStageNameById.has(sid)) {
            knownStageNameById.set(sid, name)
          }
        }
      }
    }
  }

  if (sceneDoc) {
    const docStages = extractSceneStages(sceneDoc)
    if (docStages.length > 0 && sceneDoc.name) {
      sceneStageByName.set(
        sceneDoc.name,
        docStages.map((s) => s.id),
      )
    }
    for (const f of sceneDoc.fixtures ?? []) {
      const sid = (f.stageId || '').trim()
      if (!sid) continue
      if (f.id && !fixtureStageById.has(f.id)) {
        fixtureStageById.set(f.id, sid)
      }
      const sname = (f.stageName || '').trim()
      if (sname && !knownStageNameById.has(sid)) {
        knownStageNameById.set(sid, sname)
      }
    }
  }

  if (snapshot) {
    for (const st of snapshot.stages ?? []) {
      const sid = (st.id || '').trim()
      if (!sid) continue
      if (connected) {
        onlineStageById.set(sid, st.name)
      }
      if (st.name) {
        knownStageNameById.set(sid, st.name)
      }
    }
    for (const f of snapshot.fixtures ?? []) {
      const sid = (f.stageId || '').trim()
      if (f.id && sid) {
        fixtureStageById.set(f.id, sid)
      }
    }
    for (const d of snapshot.pyroDevices ?? []) {
      const sid = (d.stageId || '').trim()
      if (d.id && sid) {
        pyroStageById.set(d.id, sid)
      }
    }
  }

  return {
    onlineStageById,
    fixtureStageById,
    pyroStageById,
    sceneStageByName,
    knownStageNameById,
  }
}

function stringArraysEqual(a: string[], b: string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function mapsEqual<K, V>(
  a: Map<K, V>,
  b: Map<K, V>,
  eq: (x: V, y: V) => boolean = (x, y) => x === y,
): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [k, v] of a) {
    if (!b.has(k) || !eq(v, b.get(k)!)) return false
  }
  return true
}

export function projectStageIndexEqual(a: ProjectStageIndex, b: ProjectStageIndex): boolean {
  if (a === b) return true
  return (
    mapsEqual(a.onlineStageById, b.onlineStageById) &&
    mapsEqual(a.fixtureStageById, b.fixtureStageById) &&
    mapsEqual(a.pyroStageById, b.pyroStageById) &&
    mapsEqual(a.sceneStageByName, b.sceneStageByName, stringArraysEqual) &&
    mapsEqual(a.knownStageNameById, b.knownStageNameById)
  )
}

const resolvedProjectStageCache = new WeakMap<
  ProjectStageIndex,
  WeakMap<ShowProject, ResolvedProjectStage>
>()

export function resolveProjectStage(
  proj: ShowProject,
  index: ProjectStageIndex,
): ResolvedProjectStage {
  let byProj = resolvedProjectStageCache.get(index)
  if (byProj) {
    const cached = byProj.get(proj)
    if (cached) return cached
  } else {
    byProj = new WeakMap<ShowProject, ResolvedProjectStage>()
    resolvedProjectStageCache.set(index, byProj)
  }

  const resolved = computeProjectStage(proj, index)
  byProj.set(proj, resolved)
  return resolved
}

function computeProjectStage(
  proj: ShowProject,
  index: ProjectStageIndex,
): ResolvedProjectStage {
  const explicit = (proj.stageId || '').trim()
  if (explicit) {
    return {
      stageId: explicit,
      inferred: false,
      stageName: index.knownStageNameById.get(explicit) ?? '',
      onlineStage: index.onlineStageById.has(explicit),
    }
  }

  const votes = new Map<string, number>()
  const seenDeviceIds = new Set<string>()
  const voteDevice = (id: string) => {
    if (!id || seenDeviceIds.has(id)) return
    seenDeviceIds.add(id)
    const sid = index.fixtureStageById.get(id) ?? index.pyroStageById.get(id)
    if (sid) {
      votes.set(sid, (votes.get(sid) ?? 0) + 1)
    }
  }

  for (const tr of proj.tracks ?? []) {
    for (const id of tr.targetIds ?? []) voteDevice(id)
  }
  for (const clip of proj.clips ?? []) {
    for (const id of clip.targetIds ?? []) voteDevice(id)
  }
  if (proj.fixtureKinds) {
    for (const id of Object.keys(proj.fixtureKinds)) voteDevice(id)
  }
  if (proj.pyroKinds) {
    for (const id of Object.keys(proj.pyroKinds)) voteDevice(id)
  }
  if (proj.baseStates) {
    for (const id of Object.keys(proj.baseStates)) voteDevice(id)
  }
  for (const item of proj.pyroLayout ?? []) {
    const sid = (item.stageId || '').trim()
    if (sid) {
      votes.set(sid, (votes.get(sid) ?? 0) + 1)
    }
  }

  if (votes.size > 0) {
    const winner = Array.from(votes.entries()).sort((a, b) =>
      b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0]),
    )[0][0]
    return {
      stageId: winner,
      inferred: true,
      stageName: index.knownStageNameById.get(winner) ?? '',
      onlineStage: index.onlineStageById.has(winner),
    }
  }

  const sceneName = (proj.sceneName || '').trim()
  if (sceneName) {
    const sceneStages = index.sceneStageByName.get(sceneName)
    if (sceneStages && sceneStages.length > 0) {
      const winner = sceneStages[0]
      return {
        stageId: winner,
        inferred: true,
        stageName: index.knownStageNameById.get(winner) ?? '',
        onlineStage: index.onlineStageById.has(winner),
      }
    }
  }

  return {
    stageId: '',
    inferred: false,
    stageName: '',
    onlineStage: false,
  }
}

export function formatStageDisplayName(
  stageId: string,
  stageName: string,
): string {
  if (!stageId) return '未归属舞台'
  if (stageName) return stageName
  return `舞台 ${shortStageId(stageId)}`
}

export function sceneMatchesStage(
  scene: ExportedSceneSummary,
  stageId: string,
): boolean {
  const sid = stageId.trim()
  if (!sid) return false
  return Boolean(scene.stageIds?.includes(sid))
}

export function getSceneStageLabel(
  scene: ExportedSceneSummary,
  onlineStageById?: Map<string, string>,
): string {
  const ids = scene.stageIds ?? []
  if (ids.length === 0) return '未绑定舞台'
  const labels = ids.map((sid) => {
    const liveName = onlineStageById?.get(sid)?.trim()
    if (liveName) return liveName
    const exportedName = scene.stageNames?.[sid]?.trim()
    if (exportedName) return exportedName
    return `舞台 ${shortStageId(sid)}`
  })
  return labels.join(' / ')
}

export function formatSceneOptionLabel(
  scene: ExportedSceneSummary,
  onlineStageById?: Map<string, string>,
): string {
  const stageLabel = getSceneStageLabel(scene, onlineStageById)
  return `${stageLabel} · ${scene.name} (${scene.fixtureCount} 盏)`
}

