import * as THREE from 'three'
import type { PaletteEntry, QuadSample, SceneDocument } from '../types/monokit'

export interface RenderableChunk {
  opaqueMesh: THREE.Mesh | null
  cutoutMesh: THREE.Mesh | null
  translucentMesh: THREE.Mesh | null
  uniforms: {
    uDarkClay: { value: number }
    uSunDir: { value: THREE.Vector3 }
  }
  dispose: () => void
}

const VERT_SHADER = /* glsl */ `
attribute vec2 aTile;
attribute vec2 aLocalUv;
attribute vec3 aTint;
attribute float aTiled;

varying vec2 vTile;
varying vec2 vLocalUv;
varying vec3 vTint;
varying vec3 vNormal;
varying float vAo;
varying float vTiled;

void main() {
  vTile = aTile;
  vLocalUv = aLocalUv;
  vTint = aTint;
  vNormal = normal;
  vAo = color.r;
  vTiled = aTiled;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const FRAG_SHADER = /* glsl */ `
uniform sampler2D uAtlas;
uniform vec2 uGridSize;
uniform float uTilePx;
uniform float uDarkClay;
uniform float uAlphaCutoff;
uniform vec3 uSunDir;

varying vec2 vTile;
varying vec2 vLocalUv;
varying vec3 vTint;
varying vec3 vNormal;
varying float vAo;
varying float vTiled;

void main() {
  vec2 cell = vec2(1.0) / uGridSize;
  float inset = 0.25 / uTilePx;
  vec2 tileUv = vTiled > 0.5 ? fract(vLocalUv) : vLocalUv;
  tileUv = clamp(tileUv, vec2(inset), vec2(1.0 - inset));
  vec2 uv = (vTile + tileUv) * cell;
  vec4 tex = texture2D(uAtlas, uv);

  if (tex.a < uAlphaCutoff) discard;

  vec3 n = normalize(vNormal);
  float hemi = 0.72 + 0.16 * clamp(n.y, -1.0, 1.0) + 0.12 * max(dot(n, normalize(uSunDir)), 0.0);
  vec3 albedo = mix(tex.rgb * vTint, vec3(0.115, 0.120, 0.135), uDarkClay);
  vec3 lit = albedo * hemi * vAo;
  gl_FragColor = vec4(lit, tex.a);
}
`

const INVISIBLE_BLOCK_IDS = new Set([
  'minecraft:air',
  'minecraft:cave_air',
  'minecraft:void_air',
  'minecraft:barrier',
  'minecraft:light',
  'minecraft:structure_void',
  'minecraft:moving_piston',
])

type RenderLayer = 'solid' | 'cutout' | 'translucent'

interface FaceConfig {
  dir: [number, number, number]
  uAxis: 0 | 1 | 2
  vAxis: 0 | 1 | 2
  dAxis: 0 | 1 | 2
  dOffset: number
  shade: number
}

// 0=EAST(+X), 1=WEST(-X), 2=UP(+Y), 3=DOWN(-Y), 4=SOUTH(+Z), 5=NORTH(-Z)
const FACES: FaceConfig[] = [
  { dir: [1, 0, 0], dAxis: 0, uAxis: 2, vAxis: 1, dOffset: 1, shade: 0.84 },
  { dir: [-1, 0, 0], dAxis: 0, uAxis: 2, vAxis: 1, dOffset: 0, shade: 0.84 },
  { dir: [0, 1, 0], dAxis: 1, uAxis: 0, vAxis: 2, dOffset: 1, shade: 1.0 },
  { dir: [0, -1, 0], dAxis: 1, uAxis: 0, vAxis: 2, dOffset: 0, shade: 0.72 },
  { dir: [0, 0, 1], dAxis: 2, uAxis: 0, vAxis: 1, dOffset: 1, shade: 0.90 },
  { dir: [0, 0, -1], dAxis: 2, uAxis: 0, vAxis: 1, dOffset: 0, shade: 0.90 },
]

function keyOf(x: number, y: number, z: number): string {
  return `${x},${y},${z}`
}

function rgbFromInt(rgb: number): [number, number, number] {
  return [((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255]
}

function resolveLayer(entry: PaletteEntry): RenderLayer {
  if (entry.layer === 'solid' || entry.layer === 'cutout' || entry.layer === 'translucent') {
    return entry.layer
  }
  const id = entry.id
  if (
    /stained_glass|water|ice|slime_block|honey_block|tinted_glass|nether_portal/.test(id)
  ) {
    return 'translucent'
  }
  if (
    /iron_bars|glass|leaves|chain|vine|ladder|trapdoor|door|pane|banner|torch|lantern|rod|flower|grass|fern|sapling|rail|bars|scaffolding|spawner|copper_grate/.test(
      id,
    )
  ) {
    return 'cutout'
  }
  return 'solid'
}

interface MeshAccumulator {
  positions: number[]
  normals: number[]
  colors: number[]
  tiles: number[]
  localUvs: number[]
  tints: number[]
  tiled: number[]
  indices: number[]
}

function createAccum(): MeshAccumulator {
  return {
    positions: [],
    normals: [],
    colors: [],
    tiles: [],
    localUvs: [],
    tints: [],
    tiled: [],
    indices: [],
  }
}

function pushQuad(
  acc: MeshAccumulator,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  normal: [number, number, number],
  ao: number,
  tileIndex: number,
  cols: number,
  tintInt: number,
  uv0: [number, number],
  uv1: [number, number],
  uv2: [number, number],
  uv3: [number, number],
  tiled: number,
) {
  const base = acc.positions.length / 3
  const tx = tileIndex % cols
  const ty = Math.floor(tileIndex / cols)
  const tint = rgbFromInt(tintInt)
  const corners = [p0, p1, p2, p3]
  const uvs = [uv0, uv1, uv2, uv3]
  for (let i = 0; i < 4; i++) {
    acc.positions.push(corners[i][0], corners[i][1], corners[i][2])
    acc.normals.push(normal[0], normal[1], normal[2])
    acc.colors.push(ao, ao, ao)
    acc.tiles.push(tx, ty)
    acc.localUvs.push(uvs[i][0], uvs[i][1])
    acc.tints.push(tint[0], tint[1], tint[2])
    acc.tiled.push(tiled)
  }
  acc.indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
}

function buildGeometry(acc: MeshAccumulator): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null
  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3))
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3))
  geom.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3))
  geom.setAttribute('aTile', new THREE.Float32BufferAttribute(acc.tiles, 2))
  geom.setAttribute('aLocalUv', new THREE.Float32BufferAttribute(acc.localUvs, 2))
  geom.setAttribute('aTint', new THREE.Float32BufferAttribute(acc.tints, 3))
  geom.setAttribute('aTiled', new THREE.Float32BufferAttribute(acc.tiled, 1))
  geom.setIndex(acc.indices)
  geom.computeBoundingSphere()
  return geom
}

function shadeFromNormal(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx)
  const ay = Math.abs(ny)
  const az = Math.abs(nz)
  if (ay >= ax && ay >= az) {
    return ny >= 0 ? 1.0 : 0.72
  }
  if (az >= ax) return 0.90
  return 0.84
}

function pushBakedQuad(
  acc: MeshAccumulator,
  bx: number,
  by: number,
  bz: number,
  q: QuadSample,
  cols: number,
) {
  const v = q.v
  if (!v || v.length < 20 || q.tile < 0) return
  let p0: [number, number, number] = [bx + v[0], by + v[1], bz + v[2]]
  let p1: [number, number, number] = [bx + v[5], by + v[6], bz + v[7]]
  let p2: [number, number, number] = [bx + v[10], by + v[11], bz + v[12]]
  let p3: [number, number, number] = [bx + v[15], by + v[16], bz + v[17]]
  let uv0: [number, number] = [v[3], v[4]]
  let uv1: [number, number] = [v[8], v[9]]
  let uv2: [number, number] = [v[13], v[14]]
  let uv3: [number, number] = [v[18], v[19]]

  // Ensure CCW winding matches q.n
  const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2]
  const cx = p2[0] - p0[0], cy = p2[1] - p0[1], cz = p2[2] - p0[2]
  const dot = (ay * cz - az * cy) * q.n[0] + (az * cx - ax * cz) * q.n[1] + (ax * cy - ay * cx) * q.n[2]
  if (dot < 0) {
    const tp1 = p1; p1 = p3; p3 = tp1
    const tuv1 = uv1; uv1 = uv3; uv3 = tuv1
  }

  const ao = shadeFromNormal(q.n[0], q.n[1], q.n[2])
  pushQuad(acc, p0, p1, p2, p3, q.n, ao, q.tile, cols, q.tint, uv0, uv1, uv2, uv3, 0)
}

function pushBox(
  acc: MeshAccumulator,
  bx: number,
  by: number,
  bz: number,
  b: [number, number, number, number, number, number],
  entry: PaletteEntry,
  cols: number,
  faceCulled: [boolean, boolean, boolean, boolean, boolean, boolean],
) {
  const [lx0, ly0, lz0, lx1, ly1, lz1] = b
  const [x0, y0, z0, x1, y1, z1] = [bx + lx0, by + ly0, bz + lz0, bx + lx1, by + ly1, bz + lz1]
  const f = entry.faces

  // 0: EAST (+X) - looking from +X: +Z is left (1-lz1), -Z is right (1-lz0)
  if (!faceCulled[0] && f[0] && f[0].tile >= 0) {
    const u0 = 1 - lz1, u1 = 1 - lz0, v0 = 1 - ly1, v1 = 1 - ly0
    pushQuad(
      acc,
      [x1, y1, z1],
      [x1, y0, z1],
      [x1, y0, z0],
      [x1, y1, z0],
      [1, 0, 0],
      0.84,
      f[0].tile,
      cols,
      f[0].tint,
      [u0, v0],
      [u0, v1],
      [u1, v1],
      [u1, v0],
      0,
    )
  }
  // 1: WEST (-X)
  if (!faceCulled[1] && f[1] && f[1].tile >= 0) {
    const u0 = lz0, u1 = lz1, v0 = 1 - ly1, v1 = 1 - ly0
    pushQuad(
      acc,
      [x0, y1, z0],
      [x0, y0, z0],
      [x0, y0, z1],
      [x0, y1, z1],
      [-1, 0, 0],
      0.84,
      f[1].tile,
      cols,
      f[1].tint,
      [u0, v0],
      [u0, v1],
      [u1, v1],
      [u1, v0],
      0,
    )
  }
  // 2: UP (+Y)
  if (!faceCulled[2] && f[2] && f[2].tile >= 0) {
    const u0 = lx0, u1 = lx1, v0 = lz0, v1 = lz1
    pushQuad(
      acc,
      [x0, y1, z0],
      [x0, y1, z1],
      [x1, y1, z1],
      [x1, y1, z0],
      [0, 1, 0],
      1.0,
      f[2].tile,
      cols,
      f[2].tint,
      [u0, v0],
      [u0, v1],
      [u1, v1],
      [u1, v0],
      0,
    )
  }
  // 3: DOWN (-Y)
  if (!faceCulled[3] && f[3] && f[3].tile >= 0) {
    const u0 = lx0, u1 = lx1, v0 = 1 - lz1, v1 = 1 - lz0
    pushQuad(
      acc,
      [x0, y0, z1],
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [0, -1, 0],
      0.72,
      f[3].tile,
      cols,
      f[3].tint,
      [u0, v0],
      [u0, v1],
      [u1, v1],
      [u1, v0],
      0,
    )
  }
  // 4: SOUTH (+Z)
  if (!faceCulled[4] && f[4] && f[4].tile >= 0) {
    const u0 = lx0, u1 = lx1, v0 = 1 - ly1, v1 = 1 - ly0
    pushQuad(
      acc,
      [x0, y1, z1],
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [0, 0, 1],
      0.90,
      f[4].tile,
      cols,
      f[4].tint,
      [u0, v0],
      [u0, v1],
      [u1, v1],
      [u1, v0],
      0,
    )
  }
  // 5: NORTH (-Z)
  if (!faceCulled[5] && f[5] && f[5].tile >= 0) {
    const u0 = 1 - lx1, u1 = 1 - lx0, v0 = 1 - ly1, v1 = 1 - ly0
    pushQuad(
      acc,
      [x1, y1, z0],
      [x1, y0, z0],
      [x0, y0, z0],
      [x0, y1, z0],
      [0, 0, -1],
      0.90,
      f[5].tile,
      cols,
      f[5].tint,
      [u0, v0],
      [u0, v1],
      [u1, v1],
      [u1, v0],
      0,
    )
  }
}

export function buildSceneMesh(
  doc: SceneDocument,
  atlasTexture: THREE.Texture,
  initialDarkClay = false,
): RenderableChunk {
  const cols = Math.max(1, doc.atlas.cols)
  const rows = Math.max(1, doc.atlas.rows)
  const tilePx = Math.max(1, doc.atlas.tileSize || 16)

  atlasTexture.magFilter = THREE.NearestFilter
  atlasTexture.minFilter = THREE.NearestFilter
  atlasTexture.wrapS = THREE.ClampToEdgeWrapping
  atlasTexture.wrapT = THREE.ClampToEdgeWrapping
  atlasTexture.generateMipmaps = false
  atlasTexture.flipY = false
  atlasTexture.needsUpdate = true

  const solidMap = new Map<string, PaletteEntry>()
  const blockMap = new Map<string, PaletteEntry>()
  const otherBlocks: { x: number; y: number; z: number; entry: PaletteEntry; layer: RenderLayer }[] = []

  let minX = doc.bounds.min[0]
  let minY = doc.bounds.min[1]
  let minZ = doc.bounds.min[2]
  let maxX = doc.bounds.max[0]
  let maxY = doc.bounds.max[1]
  let maxZ = doc.bounds.max[2]

  for (const b of doc.blocks) {
    const [rx, ry, rz, pIdx] = b
    const entry = doc.palette[pIdx]
    if (!entry) continue
    if (INVISIBLE_BLOCK_IDS.has(entry.id)) continue
    const layer = resolveLayer(entry)
    const k = keyOf(rx, ry, rz)
    blockMap.set(k, entry)
    if (entry.fullCube && layer === 'solid') {
      solidMap.set(k, entry)
    } else {
      otherBlocks.push({ x: rx, y: ry, z: rz, entry, layer })
    }
    if (rx < minX) minX = rx
    if (ry < minY) minY = ry
    if (rz < minZ) minZ = rz
    if (rx > maxX) maxX = rx
    if (ry > maxY) maxY = ry
    if (rz > maxZ) maxZ = rz
  }

  const opaqueAccum = createAccum()
  const cutoutAccum = createAccum()
  const translucentAccum = createAccum()

  const mins = [minX, minY, minZ]
  const maxs = [maxX, maxY, maxZ]

  for (let fIdx = 0; fIdx < 6; fIdx++) {
    const f = FACES[fIdx]
    const dMin = mins[f.dAxis]
    const dMax = maxs[f.dAxis]
    const uMin = mins[f.uAxis]
    const uMax = maxs[f.uAxis]
    const vMin = mins[f.vAxis]
    const vMax = maxs[f.vAxis]
    const uLen = uMax - uMin + 1
    const vLen = vMax - vMin + 1

    const maskTile = new Int32Array(uLen * vLen)
    const maskTint = new Int32Array(uLen * vLen)

    for (let d = dMin; d <= dMax; d++) {
      maskTile.fill(-1)
      for (let v = vMin; v <= vMax; v++) {
        for (let u = uMin; u <= uMax; u++) {
          const coord: [number, number, number] = [0, 0, 0]
          coord[f.dAxis] = d
          coord[f.uAxis] = u
          coord[f.vAxis] = v
          const entry = solidMap.get(keyOf(coord[0], coord[1], coord[2]))
          if (!entry) continue
          const face = entry.faces[fIdx]
          if (!face || face.tile < 0) continue

          const nCoord: [number, number, number] = [
            coord[0] + f.dir[0],
            coord[1] + f.dir[1],
            coord[2] + f.dir[2],
          ]
          if (solidMap.has(keyOf(nCoord[0], nCoord[1], nCoord[2]))) continue

          const idx = (v - vMin) * uLen + (u - uMin)
          maskTile[idx] = face.tile
          maskTint[idx] = face.tint ?? 0xffffff
        }
      }

      for (let vv = 0; vv < vLen; vv++) {
        for (let uu = 0; uu < uLen; uu++) {
          const idx = vv * uLen + uu
          const tile = maskTile[idx]
          if (tile < 0) continue
          const tintInt = maskTint[idx]

          let w = 1
          while (
            uu + w < uLen &&
            maskTile[vv * uLen + uu + w] === tile &&
            maskTint[vv * uLen + uu + w] === tintInt
          ) {
            w++
          }

          let h = 1
          outer: while (vv + h < vLen) {
            for (let k = 0; k < w; k++) {
              const j = (vv + h) * uLen + uu + k
              if (maskTile[j] !== tile || maskTint[j] !== tintInt) break outer
            }
            h++
          }

          for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
              maskTile[(vv + dy) * uLen + uu + dx] = -1
            }
          }

          const planeD = d + f.dOffset
          const u0 = uMin + uu
          const u1 = u0 + w
          const v0 = vMin + vv
          const v1 = v0 + h

          const makePt = (ua: number, va: number): [number, number, number] => {
            const pt: [number, number, number] = [0, 0, 0]
            pt[f.dAxis] = planeD
            pt[f.uAxis] = ua
            pt[f.vAxis] = va
            return pt
          }

          let p0: [number, number, number]
          let p1: [number, number, number]
          let p2: [number, number, number]
          let p3: [number, number, number]

          switch (fIdx) {
            case 0: // EAST (+X)
              p0 = makePt(u1, v1)
              p1 = makePt(u1, v0)
              p2 = makePt(u0, v0)
              p3 = makePt(u0, v1)
              break
            case 1: // WEST (-X)
              p0 = makePt(u0, v1)
              p1 = makePt(u0, v0)
              p2 = makePt(u1, v0)
              p3 = makePt(u1, v1)
              break
            case 2: // UP (+Y)
              p0 = makePt(u0, v0)
              p1 = makePt(u0, v1)
              p2 = makePt(u1, v1)
              p3 = makePt(u1, v0)
              break
            case 3: // DOWN (-Y)
              p0 = makePt(u0, v1)
              p1 = makePt(u0, v0)
              p2 = makePt(u1, v0)
              p3 = makePt(u1, v1)
              break
            case 4: // SOUTH (+Z)
              p0 = makePt(u0, v1)
              p1 = makePt(u0, v0)
              p2 = makePt(u1, v0)
              p3 = makePt(u1, v1)
              break
            default: // NORTH (-Z)
              p0 = makePt(u1, v1)
              p1 = makePt(u1, v0)
              p2 = makePt(u0, v0)
              p3 = makePt(u0, v1)
              break
          }

          pushQuad(
            opaqueAccum,
            p0,
            p1,
            p2,
            p3,
            f.dir,
            f.shade,
            tile,
            cols,
            tintInt,
            [0, 0],
            [0, h],
            [w, h],
            [w, 0],
            1,
          )
        }
      }
    }
  }

  const isFaceOccluded = (
    rx: number,
    ry: number,
    rz: number,
    fIdx: number,
    self: PaletteEntry,
    layer: RenderLayer,
  ): boolean => {
    const d = FACES[fIdx].dir
    const nk = keyOf(rx + d[0], ry + d[1], rz + d[2])
    if (solidMap.has(nk)) return true
    if (layer === 'translucent') {
      const nb = blockMap.get(nk)
      if (nb && nb.id === self.id) return true
    }
    return false
  }

  for (const blk of otherBlocks) {
    const target =
      blk.layer === 'translucent'
        ? translucentAccum
        : blk.layer === 'cutout'
          ? cutoutAccum
          : opaqueAccum

    if (blk.entry.quads && blk.entry.quads.length > 0) {
      for (const q of blk.entry.quads) {
        if (q.cull >= 0 && q.cull < 6 && isFaceOccluded(blk.x, blk.y, blk.z, q.cull, blk.entry, blk.layer)) {
          continue
        }
        pushBakedQuad(target, blk.x, blk.y, blk.z, q, cols)
      }
      continue
    }

    const boxes =
      blk.entry.aabbs && blk.entry.aabbs.length > 0
        ? blk.entry.aabbs
        : ([[0, 0, 0, 1, 1, 1]] as [number, number, number, number, number, number][])
    for (const box of boxes) {
      const culled: [boolean, boolean, boolean, boolean, boolean, boolean] = [
        box[3] >= 0.999 && isFaceOccluded(blk.x, blk.y, blk.z, 0, blk.entry, blk.layer),
        box[0] <= 0.001 && isFaceOccluded(blk.x, blk.y, blk.z, 1, blk.entry, blk.layer),
        box[4] >= 0.999 && isFaceOccluded(blk.x, blk.y, blk.z, 2, blk.entry, blk.layer),
        box[1] <= 0.001 && isFaceOccluded(blk.x, blk.y, blk.z, 3, blk.entry, blk.layer),
        box[5] >= 0.999 && isFaceOccluded(blk.x, blk.y, blk.z, 4, blk.entry, blk.layer),
        box[2] <= 0.001 && isFaceOccluded(blk.x, blk.y, blk.z, 5, blk.entry, blk.layer),
      ]
      pushBox(target, blk.x, blk.y, blk.z, box, blk.entry, cols, culled)
    }
  }

  const uniforms = {
    uDarkClay: { value: initialDarkClay ? 1 : 0 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.85, 0.35).normalize() },
  }

  const makeMaterial = (transparent: boolean, depthWrite: boolean, side: THREE.Side, cutoff: number) =>
    new THREE.ShaderMaterial({
      vertexShader: VERT_SHADER,
      fragmentShader: FRAG_SHADER,
      vertexColors: true,
      transparent,
      depthWrite,
      side,
      uniforms: {
        uAtlas: { value: atlasTexture },
        uGridSize: { value: new THREE.Vector2(cols, rows) },
        uTilePx: { value: tilePx },
        uDarkClay: uniforms.uDarkClay,
        uAlphaCutoff: { value: cutoff },
        uSunDir: uniforms.uSunDir,
      },
    })

  const opaqueGeo = buildGeometry(opaqueAccum)
  let opaqueMesh: THREE.Mesh | null = null
  let opaqueMat: THREE.ShaderMaterial | null = null
  if (opaqueGeo) {
    opaqueMat = makeMaterial(false, true, THREE.FrontSide, 0.0)
    opaqueMesh = new THREE.Mesh(opaqueGeo, opaqueMat)
  }

  const cutoutGeo = buildGeometry(cutoutAccum)
  let cutoutMesh: THREE.Mesh | null = null
  let cutoutMat: THREE.ShaderMaterial | null = null
  if (cutoutGeo) {
    cutoutMat = makeMaterial(false, true, THREE.DoubleSide, 0.5)
    cutoutMesh = new THREE.Mesh(cutoutGeo, cutoutMat)
  }

  const translucentGeo = buildGeometry(translucentAccum)
  let translucentMesh: THREE.Mesh | null = null
  let translucentMat: THREE.ShaderMaterial | null = null
  if (translucentGeo) {
    translucentMat = makeMaterial(true, false, THREE.FrontSide, 0.02)
    translucentMesh = new THREE.Mesh(translucentGeo, translucentMat)
    translucentMesh.renderOrder = 2
  }

  return {
    opaqueMesh,
    cutoutMesh,
    translucentMesh,
    uniforms,
    dispose: () => {
      opaqueGeo?.dispose()
      opaqueMat?.dispose()
      cutoutGeo?.dispose()
      cutoutMat?.dispose()
      translucentGeo?.dispose()
      translucentMat?.dispose()
    },
  }
}
