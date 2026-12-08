import type { SceneDocument } from '../types/monokit'

const INVISIBLE_BLOCK_IDS = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:void_air',
  'minecraft:barrier',
  'minecraft:light',
  'minecraft:structure_void',
  'minecraft:moving_piston',
])

export interface VoxelTraceHit {
  dist: number
  hit: boolean
  nx: number
  ny: number
  nz: number
}

export interface VoxelCollider {
  trace: (
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
  ) => number
  traceHit: (
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
  ) => VoxelTraceHit
}

export function buildVoxelCollider(doc: SceneDocument | null): VoxelCollider {
  if (!doc || doc.blocks.length === 0) {
    return {
      trace: (_ox, _oy, _oz, _dx, _dy, _dz, maxDist) => maxDist,
      traceHit: (_ox, _oy, _oz, _dx, _dy, _dz, maxDist) => ({
        dist: maxDist,
        hit: false,
        nx: 0,
        ny: 1,
        nz: 0,
      }),
    }
  }

  const fullOpaque = new Set<string>()
  const aabbs = new Map<string, [number, number, number, number, number, number][]>()
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity

  for (const b of doc.blocks) {
    const [rx, ry, rz, pIdx] = b
    const entry = doc.palette[pIdx]
    if (!entry || !entry.occludesBeam || INVISIBLE_BLOCK_IDS.has(entry.id)) continue

    if (rx < minX) minX = rx
    if (ry < minY) minY = ry
    if (rz < minZ) minZ = rz
    if (rx > maxX) maxX = rx
    if (ry > maxY) maxY = ry
    if (rz > maxZ) maxZ = rz

    const key = `${rx},${ry},${rz}`
    if (entry.fullCube) {
      fullOpaque.add(key)
    } else if (entry.aabbs && entry.aabbs.length > 0) {
      aabbs.set(key, entry.aabbs)
    }
  }

  const intersectAabb = (
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    invX: number,
    invY: number,
    invZ: number,
    bx: number,
    by: number,
    bz: number,
    box: [number, number, number, number, number, number],
    maxDist: number,
  ): VoxelTraceHit | null => {
    const tx1 = (bx + box[0] - ox) * invX
    const tx2 = (bx + box[3] - ox) * invX
    let tmin = Math.min(tx1, tx2)
    let tmax = Math.max(tx1, tx2)
    let nx = dx >= 0 ? -1 : 1
    let ny = 0
    let nz = 0

    const ty1 = (by + box[1] - oy) * invY
    const ty2 = (by + box[4] - oy) * invY
    const tyMin = Math.min(ty1, ty2)
    if (tyMin > tmin) {
      tmin = tyMin
      nx = 0
      ny = dy >= 0 ? -1 : 1
      nz = 0
    }
    tmax = Math.min(tmax, Math.max(ty1, ty2))

    const tz1 = (bz + box[2] - oz) * invZ
    const tz2 = (bz + box[5] - oz) * invZ
    const tzMin = Math.min(tz1, tz2)
    if (tzMin > tmin) {
      tmin = tzMin
      nx = 0
      ny = 0
      nz = dz >= 0 ? -1 : 1
    }
    tmax = Math.min(tmax, Math.max(tz1, tz2))

    if (tmax >= Math.max(0.05, tmin) && tmin <= maxDist) {
      return { dist: Math.max(0.05, tmin), hit: true, nx, ny, nz }
    }
    return null
  }

  const traceHit = (
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
  ): VoxelTraceHit => {
    let dist = 0.08
    const endDist = maxDist
    let vx = Math.floor(ox + dx * dist)
    let vy = Math.floor(oy + dy * dist)
    let vz = Math.floor(oz + dz * dist)

    const stepX = dx >= 0 ? 1 : -1
    const stepY = dy >= 0 ? 1 : -1
    const stepZ = dz >= 0 ? 1 : -1

    const tDeltaX = dx === 0 ? 1e9 : Math.abs(1 / dx)
    const tDeltaY = dy === 0 ? 1e9 : Math.abs(1 / dy)
    const tDeltaZ = dz === 0 ? 1e9 : Math.abs(1 / dz)

    let tMaxX =
      dx === 0
        ? 1e9
        : dist + (dx > 0 ? vx + 1 - (ox + dx * dist) : ox + dx * dist - vx) * tDeltaX
    let tMaxY =
      dy === 0
        ? 1e9
        : dist + (dy > 0 ? vy + 1 - (oy + dy * dist) : oy + dy * dist - vy) * tDeltaY
    let tMaxZ =
      dz === 0
        ? 1e9
        : dist + (dz > 0 ? vz + 1 - (oz + dz * dist) : oz + dz * dist - vz) * tDeltaZ

    const invX = dx === 0 ? 1e12 : 1 / dx
    const invY = dy === 0 ? 1e12 : 1 / dy
    const invZ = dz === 0 ? 1e12 : 1 / dz

    let lastAxis: -1 | 0 | 1 | 2 = -1
    let iter = 0
    while (dist < endDist && iter < 256) {
      iter++
      if (vx >= minX && vx <= maxX && vy >= minY && vy <= maxY && vz >= minZ && vz <= maxZ) {
        const k = `${vx},${vy},${vz}`
        if (fullOpaque.has(k)) {
          let nx = 0
          let ny = 0
          let nz = 0
          if (lastAxis === 0) nx = -stepX
          else if (lastAxis === 1) ny = -stepY
          else if (lastAxis === 2) nz = -stepZ
          else {
            const ax = Math.abs(dx)
            const ay = Math.abs(dy)
            const az = Math.abs(dz)
            if (ax >= ay && ax >= az) nx = -stepX
            else if (ay >= az) ny = -stepY
            else nz = -stepZ
          }
          return { dist: Math.max(0.08, dist), hit: true, nx, ny, nz }
        }
        const boxes = aabbs.get(k)
        if (boxes) {
          let bestHit: VoxelTraceHit | null = null
          for (const box of boxes) {
            const h = intersectAabb(ox, oy, oz, dx, dy, dz, invX, invY, invZ, vx, vy, vz, box, endDist)
            if (h && (!bestHit || h.dist < bestHit.dist)) {
              bestHit = h
            }
          }
          if (bestHit) return bestHit
        }
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        dist = tMaxX
        tMaxX += tDeltaX
        vx += stepX
        lastAxis = 0
      } else if (tMaxY < tMaxZ) {
        dist = tMaxY
        tMaxY += tDeltaY
        vy += stepY
        lastAxis = 1
      } else {
        dist = tMaxZ
        tMaxZ += tDeltaZ
        vz += stepZ
        lastAxis = 2
      }
    }
    return { dist: maxDist, hit: false, nx: 0, ny: 1, nz: 0 }
  }

  return {
    trace: (ox, oy, oz, dx, dy, dz, maxDist) => traceHit(ox, oy, oz, dx, dy, dz, maxDist).dist,
    traceHit,
  }
}
