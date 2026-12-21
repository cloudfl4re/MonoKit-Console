import * as THREE from 'three'
import type { PyroKind, PyroPatch, PyroSettings, PyroShape } from '../types/monokit'
import { normalizePyroShape } from '../ui/PyroParameters'
import { PYRO_TRIPLE_DROP, PYRO_TRIPLE_SPACING, type PyroMuzzleWorld } from './pyroModelLoader'

const MAX_BILLBOARDS = 4500
const MAX_CONFETTI = 2400
const GRAVITY_PER_TICK_SQ = 0.024525002
const TICK_SEC = 0.05

const CONFETTI_PALETTE = [
  0xff385e, 0xff872c, 0xffd523, 0x85ed38, 0x18e59b, 0x24d9ff, 0x426aff, 0xb55aff, 0xff47bf,
]
const FIREWORK_PALETTE = [
  0xffbe53, 0xffdc8c, 0xffebce, 0xffcb68, 0xfffaf0, 0xffbf66, 0xff5669, 0x72bdff, 0xdb9fff,
]

type PassKind = 0 | 1 | 2 // 0 = smoke (alpha), 1 = flame (additive), 2 = glow/spark (additive)

interface BillboardParticle {
  pass: PassKind
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  size: number
  sizeStart: number
  sizeMid: number
  sizeEnd: number
  age: number
  maxAge: number
  r: number
  g: number
  b: number
  alpha: number
  friction: number
  gravity: number
  stretch: number
  rot: number
  spin: number
  twinkle: boolean
  seed: number
  trailTimer: number
  emitTrail: boolean
  trailColor: number
}

interface ConfettiParticle {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  floorY: number
  width: number
  aspect: number
  age: number
  maxAge: number
  lingerTicks: number
  settled: boolean
  r: number
  g: number
  b: number
  rx: number
  ry: number
  rz: number
  vrx: number
  vry: number
  vrz: number
  friction: number
  flutterAmp: number
  seed: number
}

interface ActiveSequence {
  id: string
  kind: PyroKind
  held: boolean
  stillHeld: boolean
  pose: PyroMuzzleWorld
  floorY: number
  settings: ResolvedPyroSettings
  ageTicks: number
  tickAccum: number
  phase: number
  spin: number
  streamAcc: number
  fleckAcc: number
  glintAcc: number
  ribbonAcc: number
  pieceAcc: number
  // Firework specific
  fwFlight: number
  fwVel: THREE.Vector3
  fwApex: THREE.Vector3
  fwPrimary: number
  fwSecondary: number
  fwShape: Exclude<PyroShape, 'random'>
  fwRadius: number
  fwRingAngle: number
  fwRingX: THREE.Vector3
  fwRingY: THREE.Vector3
}

interface ResolvedPyroSettings {
  length: number
  durationTicks: number
  diameter: number
  color: number // -1 = random/default
  shape: PyroShape
  width: number
  dissipationTicks: number
  light: number
  density: number
  spread: number
  fallTicks: number
  lingerTicks: number
}

const BILLBOARD_VERT = /* glsl */ `
attribute vec3 aPos;
attribute vec3 aVel;
attribute vec4 aColor;
attribute vec4 aParams; // x = size, y = rot, z = stretch, w = ageFrac

varying vec2 vUv;
varying vec4 vColor;
varying float vAge;
varying float vStretch;

void main() {
  vUv = uv;
  vColor = aColor;
  vAge = aParams.w;
  vStretch = aParams.z;

  vec4 mvCenter = modelViewMatrix * vec4(aPos, 1.0);
  float sz = aParams.x;
  vec2 offset;
  if (aParams.z > 0.01) {
    vec3 mvVel = mat3(modelViewMatrix) * aVel;
    vec2 dir2 = mvVel.xy;
    float spd = length(dir2);
    vec2 fwd = spd > 1e-4 ? (dir2 / spd) : vec2(0.0, 1.0);
    vec2 right = vec2(-fwd.y, fwd.x);
    float len = max(sz, sz * aParams.z * clamp(spd * 4.2, 0.8, 4.5));
    offset = right * (position.x * sz) + fwd * (position.y * len);
  } else {
    float c = cos(aParams.y);
    float s = sin(aParams.y);
    vec2 rPos = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
    offset = rPos * sz;
  }

  mvCenter.xy += offset;
  gl_Position = projectionMatrix * mvCenter;
}
`

const SMOKE_FRAG = /* glsl */ `
uniform sampler2D uMap;
varying vec2 vUv;
varying vec4 vColor;
varying float vAge;

void main() {
  vec4 tex = texture2D(uMap, vUv);
  vec2 c = vUv - 0.5;
  float radial = smoothstep(0.5, 0.08, length(c));
  float mask = mix(radial, tex.a, 0.78);
  float alpha = mask * vColor.a;
  if (alpha < 0.004) discard;
  float shade = mix(0.84, 1.06, clamp(vUv.y * 0.65 + tex.r * 0.35, 0.0, 1.0));
  gl_FragColor = vec4(vColor.rgb * shade, clamp(alpha, 0.0, 0.92));
}
`

const FLAME_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uTime;
varying vec2 vUv;
varying vec4 vColor;
varying float vAge;

void main() {
  vec2 c = vUv - 0.5;
  float r = length(c) * 2.0;
  if (r > 1.0) discard;
  float wobble = sin(vUv.y * 9.0 - uTime * 14.0 + vAge * 6.0) * 0.045 * (1.0 - r);
  vec2 wuv = clamp(vUv + vec2(wobble, 0.0), 0.0, 1.0);
  float texA = texture2D(uMap, wuv).a;
  float core = exp(-11.0 * dot(c, c));
  float shape = mix(core, texA, 0.58);
  float alpha = shape * vColor.a;
  if (alpha < 0.005) discard;
  float hot = smoothstep(0.45, 0.95, shape);
  vec3 col = mix(vColor.rgb, mix(vColor.rgb, vec3(1.0, 0.96, 0.78), 0.48), hot);
  gl_FragColor = vec4(col * alpha * 0.85, clamp(alpha, 0.0, 1.0));
}
`

const GLOW_FRAG = /* glsl */ `
uniform sampler2D uMap;
varying vec2 vUv;
varying vec4 vColor;
varying float vStretch;

void main() {
  vec2 c = vUv - 0.5;
  float r = length(c) * 2.0;
  if (r > 1.0) discard;
  float texA = texture2D(uMap, vUv).a;
  float falloff = vStretch > 0.01
    ? exp(-9.5 * (c.x * c.x * 2.4 + c.y * c.y * 0.65))
    : exp(-8.0 * dot(c, c));
  float shape = mix(falloff, texA, 0.45);
  float alpha = shape * vColor.a;
  if (alpha < 0.004) discard;
  vec3 col = mix(vColor.rgb, vec3(1.0), smoothstep(0.55, 0.98, shape) * 0.45);
  gl_FragColor = vec4(col * alpha, clamp(alpha, 0.0, 1.0));
}
`

const CONFETTI_VERT = /* glsl */ `
attribute vec3 aPos;
attribute vec3 aRot;
attribute vec4 aColor;
attribute vec2 aSize; // x = width, y = height

varying vec4 vColor;
varying float vShade;

mat3 eulerMat(vec3 r) {
  float cx = cos(r.x), sx = sin(r.x);
  float cy = cos(r.y), sy = sin(r.y);
  float cz = cos(r.z), sz = sin(r.z);
  mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cx, -sx, 0.0, sx, cx);
  mat3 ry = mat3(cy, 0.0, sy, 0.0, 1.0, 0.0, -sy, 0.0, cy);
  mat3 rz = mat3(cz, -sz, 0.0, sz, cz, 0.0, 0.0, 0.0, 1.0);
  return ry * rx * rz;
}

void main() {
  vColor = aColor;
  mat3 rot = eulerMat(aRot);
  vec3 local = vec3(position.x * aSize.x, position.y * aSize.y, 0.0);
  vec3 world = aPos + rot * local;
  vec3 normal = normalize(rot * vec3(0.0, 0.0, 1.0));
  vShade = 0.78 + 0.28 * abs(normal.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 1.0);
}
`

const CONFETTI_FRAG = /* glsl */ `
varying vec4 vColor;
varying float vShade;

void main() {
  if (vColor.a < 0.01) discard;
  gl_FragColor = vec4(vColor.rgb * vShade, vColor.a);
}
`

function makeFallbackRadialTexture(power: number): THREE.DataTexture {
  const size = 64
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5
      const dy = (y + 0.5) / size - 0.5
      const d = Math.min(1, Math.hypot(dx, dy) * 2)
      const a = Math.round(Math.pow(1 - d, power) * 255)
      const idx = (y * size + x) * 4
      data[idx] = 255
      data[idx + 1] = 255
      data[idx + 2] = 255
      data[idx + 3] = a
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat)
  tex.needsUpdate = true
  return tex
}

function loadFxTexture(url: string, fallback: THREE.Texture): THREE.Texture {
  const loader = new THREE.TextureLoader()
  const tex = loader.load(url, (loaded) => {
    loaded.magFilter = THREE.LinearFilter
    loaded.minFilter = THREE.LinearFilter
    loaded.generateMipmaps = false
    loaded.needsUpdate = true
  })
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  return tex || fallback
}

function mixHex(a: number, b: number, amount: number): number {
  const t = Math.max(0, Math.min(1, amount))
  const r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * t)
  const g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * t)
  const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * t)
  return (r << 16) | (g << 8) | bl
}

function parseColorString(raw?: string): number {
  if (!raw) return -1
  const clean = raw.trim().toLowerCase()
  if (!clean || clean === 'random') return -1
  const hex = clean.startsWith('#') ? clean.slice(1) : clean
  if (!/^[0-9a-f]{6}$/.test(hex)) return -1
  return Number.parseInt(hex, 16)
}

function resolveSettings(
  kind: PyroKind,
  base?: Partial<PyroSettings>,
  patch?: PyroPatch,
): ResolvedPyroSettings {
  const merged = { ...base, ...patch }
  const defaultLen =
    kind === 'firework_launcher'
      ? 32
      : kind === 'confetti_cannon'
        ? 12
        : kind === 'smoke_jet'
          ? 10
          : kind === 'spark_fountain'
            ? 5
            : 6
  const defaultDur =
    kind === 'smoke_jet'
      ? 0.6
      : kind === 'confetti_cannon'
        ? 0.35
        : kind === 'spark_fountain'
          ? 1.0
          : 0.4
  const isFlame = kind === 'flame_jet' || kind === 'triple_flame_jet'
  const parsedColor = parseColorString(merged.color)
  const color = parsedColor >= 0 ? parsedColor : isFlame ? 0xff881e : -1
  return {
    length: Math.max(1, merged.length ?? defaultLen),
    durationTicks: Math.max(2, Math.round((merged.duration ?? defaultDur) * 20)),
    diameter: Math.max(4, merged.diameter ?? 20),
    color,
    shape: normalizePyroShape(merged.shape),
    width: Math.max(0.8, merged.width ?? 2.4),
    dissipationTicks: Math.max(4, Math.round((merged.dissipation ?? 1.5) * 20)),
    light: Math.max(0, Math.min(200, merged.light ?? (kind === 'spark_fountain' ? 80 : 100))),
    density: Math.max(0, Math.min(200, merged.density ?? 100)),
    spread: Math.max(10, Math.min(60, merged.spread ?? (kind === 'triple_flame_jet' ? 32 : 28))),
    fallTicks: Math.max(20, Math.round((merged.fall ?? 7.0) * 20)),
    lingerTicks: Math.max(0, Math.round((merged.linger ?? 8.0) * 20)),
  }
}

function randRange(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo)
}

interface BillboardPassMesh {
  mesh: THREE.Mesh
  pos: Float32Array
  vel: Float32Array
  col: Float32Array
  params: Float32Array
  posAttr: THREE.InstancedBufferAttribute
  velAttr: THREE.InstancedBufferAttribute
  colAttr: THREE.InstancedBufferAttribute
  paramsAttr: THREE.InstancedBufferAttribute
  geo: THREE.InstancedBufferGeometry
  mat: THREE.ShaderMaterial
}

function createBillboardPass(
  maxCount: number,
  fragmentShader: string,
  tex: THREE.Texture,
  additive: boolean,
  renderOrder: number,
): BillboardPassMesh {
  const baseQuad = new THREE.PlaneGeometry(1, 1)
  const geo = new THREE.InstancedBufferGeometry()
  geo.index = baseQuad.index
  geo.attributes.position = baseQuad.attributes.position
  geo.attributes.uv = baseQuad.attributes.uv
  baseQuad.dispose()

  const pos = new Float32Array(maxCount * 3)
  const vel = new Float32Array(maxCount * 3)
  const col = new Float32Array(maxCount * 4)
  const params = new Float32Array(maxCount * 4)

  const posAttr = new THREE.InstancedBufferAttribute(pos, 3)
  const velAttr = new THREE.InstancedBufferAttribute(vel, 3)
  const colAttr = new THREE.InstancedBufferAttribute(col, 4)
  const paramsAttr = new THREE.InstancedBufferAttribute(params, 4)
  posAttr.setUsage(THREE.DynamicDrawUsage)
  velAttr.setUsage(THREE.DynamicDrawUsage)
  colAttr.setUsage(THREE.DynamicDrawUsage)
  paramsAttr.setUsage(THREE.DynamicDrawUsage)

  geo.setAttribute('aPos', posAttr)
  geo.setAttribute('aVel', velAttr)
  geo.setAttribute('aColor', colAttr)
  geo.setAttribute('aParams', paramsAttr)
  geo.instanceCount = 0

  const mat = new THREE.ShaderMaterial({
    vertexShader: BILLBOARD_VERT,
    fragmentShader,
    uniforms: {
      uMap: { value: tex },
      uTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.DoubleSide,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.renderOrder = renderOrder
  return { mesh, pos, vel, col, params, posAttr, velAttr, colAttr, paramsAttr, geo, mat }
}

export class PyroVfxSystem {
  readonly group = new THREE.Group()
  private readonly particles: BillboardParticle[] = []
  private readonly confetti: ConfettiParticle[] = []
  private readonly sequences: ActiveSequence[] = []
  private readonly heldById = new Map<string, ActiveSequence>()

  private readonly smokePass: BillboardPassMesh
  private readonly flamePass: BillboardPassMesh
  private readonly glowPass: BillboardPassMesh

  private readonly confettiGeo: THREE.InstancedBufferGeometry
  private readonly confettiMat: THREE.ShaderMaterial
  private readonly confettiMesh: THREE.Mesh
  private readonly cPos: Float32Array
  private readonly cRot: Float32Array
  private readonly cCol: Float32Array
  private readonly cSize: Float32Array
  private readonly cPosAttr: THREE.InstancedBufferAttribute
  private readonly cRotAttr: THREE.InstancedBufferAttribute
  private readonly cColAttr: THREE.InstancedBufferAttribute
  private readonly cSizeAttr: THREE.InstancedBufferAttribute

  private readonly textures: THREE.Texture[] = []
  private elapsedSec = 0
  private idleCleared = true

  constructor() {
    const fbSmoke = makeFallbackRadialTexture(1.6)
    const fbFlame = makeFallbackRadialTexture(2.2)
    const fbGlow = makeFallbackRadialTexture(2.8)
    const vaporTex = loadFxTexture('./monopyro/textures/fx/vapor.png', fbSmoke)
    const flameTex = loadFxTexture('./monopyro/textures/fx/flame.png', fbFlame)
    const glowTex = loadFxTexture('./monopyro/textures/fx/glow.png', fbGlow)
    this.textures.push(fbSmoke, fbFlame, fbGlow, vaporTex, flameTex, glowTex)

    this.smokePass = createBillboardPass(MAX_BILLBOARDS, SMOKE_FRAG, vaporTex, false, 14)
    this.flamePass = createBillboardPass(MAX_BILLBOARDS, FLAME_FRAG, flameTex, true, 16)
    this.glowPass = createBillboardPass(MAX_BILLBOARDS, GLOW_FRAG, glowTex, true, 17)
    this.group.add(this.smokePass.mesh, this.flamePass.mesh, this.glowPass.mesh)

    const baseCard = new THREE.PlaneGeometry(1, 1)
    this.confettiGeo = new THREE.InstancedBufferGeometry()
    this.confettiGeo.index = baseCard.index
    this.confettiGeo.attributes.position = baseCard.attributes.position
    baseCard.dispose()

    this.cPos = new Float32Array(MAX_CONFETTI * 3)
    this.cRot = new Float32Array(MAX_CONFETTI * 3)
    this.cCol = new Float32Array(MAX_CONFETTI * 4)
    this.cSize = new Float32Array(MAX_CONFETTI * 2)
    this.cPosAttr = new THREE.InstancedBufferAttribute(this.cPos, 3)
    this.cRotAttr = new THREE.InstancedBufferAttribute(this.cRot, 3)
    this.cColAttr = new THREE.InstancedBufferAttribute(this.cCol, 4)
    this.cSizeAttr = new THREE.InstancedBufferAttribute(this.cSize, 2)
    this.cPosAttr.setUsage(THREE.DynamicDrawUsage)
    this.cRotAttr.setUsage(THREE.DynamicDrawUsage)
    this.cColAttr.setUsage(THREE.DynamicDrawUsage)
    this.cSizeAttr.setUsage(THREE.DynamicDrawUsage)
    this.confettiGeo.setAttribute('aPos', this.cPosAttr)
    this.confettiGeo.setAttribute('aRot', this.cRotAttr)
    this.confettiGeo.setAttribute('aColor', this.cColAttr)
    this.confettiGeo.setAttribute('aSize', this.cSizeAttr)
    this.confettiGeo.instanceCount = 0

    this.confettiMat = new THREE.ShaderMaterial({
      vertexShader: CONFETTI_VERT,
      fragmentShader: CONFETTI_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.confettiMesh = new THREE.Mesh(this.confettiGeo, this.confettiMat)
    this.confettiMesh.frustumCulled = false
    this.confettiMesh.visible = false
    this.confettiMesh.renderOrder = 15
    this.group.add(this.confettiMesh)
    this.smokePass.mesh.visible = false
    this.flamePass.mesh.visible = false
    this.glowPass.mesh.visible = false
  }

  hasActiveVisuals(): boolean {
    return this.sequences.length > 0 || this.particles.length > 0 || this.confetti.length > 0
  }

  clear() {
    this.particles.length = 0
    this.confetti.length = 0
    this.sequences.length = 0
    this.heldById.clear()
    this.smokePass.geo.instanceCount = 0
    this.flamePass.geo.instanceCount = 0
    this.glowPass.geo.instanceCount = 0
    this.confettiGeo.instanceCount = 0
    this.smokePass.mesh.visible = false
    this.flamePass.mesh.visible = false
    this.glowPass.mesh.visible = false
    this.confettiMesh.visible = false
    this.idleCleared = true
  }

  triggerFire(
    id: string,
    kind: PyroKind,
    pose: PyroMuzzleWorld,
    floorY: number,
    baseSettings?: Partial<PyroSettings>,
    patch?: PyroPatch,
  ) {
    const settings = resolveSettings(kind, baseSettings, patch)
    const seq = this.createSequence(id, kind, false, pose, floorY, settings)
    this.sequences.push(seq)
    this.stepSequence(seq)
    seq.ageTicks++
  }

  beginHoldSync() {
    for (const seq of this.heldById.values()) {
      seq.stillHeld = false
    }
  }

  syncHold(
    id: string,
    kind: PyroKind,
    pose: PyroMuzzleWorld,
    floorY: number,
    baseSettings?: Partial<PyroSettings>,
    patch?: PyroPatch,
  ) {
    const settings = resolveSettings(kind, baseSettings, patch)
    if (kind === 'firework_launcher') {
      const existing = this.heldById.get(id)
      if (existing) {
        existing.stillHeld = true
        existing.pose = pose
        existing.floorY = floorY
        existing.settings = settings
      } else {
        const seq = this.createSequence(id, kind, true, pose, floorY, settings)
        this.heldById.set(id, seq)
        this.sequences.push(seq)
        this.triggerFire(id, kind, pose, floorY, baseSettings, patch)
      }
      return
    }
    const existing = this.heldById.get(id)
    if (existing && existing.kind === kind) {
      existing.stillHeld = true
      existing.pose = pose
      existing.floorY = floorY
      existing.settings = settings
      return
    }
    const seq = this.createSequence(id, kind, true, pose, floorY, settings)
    this.heldById.set(id, seq)
    this.sequences.push(seq)
    this.stepSequence(seq)
    seq.ageTicks++
  }

  endHoldSync() {
    for (const [id, seq] of this.heldById) {
      if (!seq.stillHeld) {
        seq.held = false
        this.heldById.delete(id)
      }
    }
  }

  private createSequence(
    id: string,
    kind: PyroKind,
    held: boolean,
    pose: PyroMuzzleWorld,
    floorY: number,
    settings: ResolvedPyroSettings,
  ): ActiveSequence {
    const distance = settings.length * randRange(0.96, 1.04)
    const fwFlight = Math.max(6, Math.round((10 + Math.sqrt(distance) * 2.9) * randRange(0.95, 1.05)))
    const drag = 0.976
    const randAng = Math.random() * Math.PI * 2
    const scatter = pose.side
      .clone()
      .multiplyScalar(Math.cos(randAng))
      .addScaledVector(pose.transverse, Math.sin(randAng))
      .multiplyScalar(distance * randRange(0.004, 0.033))
    const fwApex = pose.axis.clone().multiplyScalar(distance).add(scatter)
    const fwVel = fwApex.clone().multiplyScalar((1 - drag) / (1 - Math.pow(drag, fwFlight)))
    const fwPrimary =
      settings.color < 0
        ? FIREWORK_PALETTE[Math.floor(Math.random() * FIREWORK_PALETTE.length)]
        : settings.color
    const fwSecondary = mixHex(fwPrimary, 0xfffaed, randRange(0.34, 0.83))
    const shapes: Exclude<PyroShape, 'random'>[] = ['sphere', 'willow', 'ring']
    const fwShape =
      settings.shape === 'random' ? shapes[Math.floor(Math.random() * shapes.length)] : settings.shape
    const az = Math.random() * Math.PI * 2
    const tilt = randRange(0.31, 0.7)
    const fwRingX = new THREE.Vector3(Math.cos(az), 0, Math.sin(az))
    const fwRingY = new THREE.Vector3(-Math.sin(az) * Math.sin(tilt), Math.cos(tilt), Math.cos(az) * Math.sin(tilt))

    return {
      id,
      kind,
      held,
      stillHeld: held,
      pose,
      floorY,
      settings,
      ageTicks: 0,
      tickAccum: 0,
      phase: Math.random() * Math.PI * 2,
      spin: randRange(0.41, 0.71) * (Math.random() < 0.5 ? 1 : -1),
      streamAcc: 0.5,
      fleckAcc: 0.5,
      glintAcc: 0.5,
      ribbonAcc: 0.5,
      pieceAcc: 0.5,
      fwFlight,
      fwVel,
      fwApex,
      fwPrimary,
      fwSecondary,
      fwShape,
      fwRadius: settings.diameter * randRange(0.46, 0.54),
      fwRingAngle: Math.random() * Math.PI * 2,
      fwRingX,
      fwRingY,
    }
  }

  update(dtSec: number) {
    if (dtSec <= 0) return
    if (this.sequences.length === 0 && this.particles.length === 0 && this.confetti.length === 0) {
      if (this.idleCleared) return
      this.smokePass.geo.instanceCount = 0
      this.flamePass.geo.instanceCount = 0
      this.glowPass.geo.instanceCount = 0
      this.confettiGeo.instanceCount = 0
      this.smokePass.mesh.visible = false
      this.flamePass.mesh.visible = false
      this.glowPass.mesh.visible = false
      this.confettiMesh.visible = false
      this.idleCleared = true
      return
    }
    this.idleCleared = false
    const clampedDt = Math.min(0.05, dtSec)
    this.elapsedSec += clampedDt
    this.flamePass.mat.uniforms.uTime.value = this.elapsedSec

    // 1. Advance active sequences on 20Hz simulation clock
    for (let i = this.sequences.length - 1; i >= 0; i--) {
      const seq = this.sequences[i]
      seq.tickAccum += clampedDt
      let alive = true
      while (seq.tickAccum >= TICK_SEC && alive) {
        seq.tickAccum -= TICK_SEC
        alive = this.stepSequence(seq)
        seq.ageTicks++
      }
      if (!alive) {
        if (this.heldById.get(seq.id) === seq) this.heldById.delete(seq.id)
        this.sequences.splice(i, 1)
      }
    }

    // 2. Integrate billboard particles smoothly at render FPS
    const dtTicks = clampedDt / TICK_SEC
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]
      p.age += dtTicks
      if (p.age >= p.maxAge) {
        this.particles[i] = this.particles[this.particles.length - 1]
        this.particles.pop()
        continue
      }
      const dragPow = Math.pow(p.friction, dtTicks)
      p.vx *= dragPow
      p.vy = p.vy * dragPow - p.gravity * dtTicks
      p.vz *= dragPow
      p.x += p.vx * dtTicks
      p.y += p.vy * dtTicks
      p.z += p.vz * dtTicks
      p.rot += p.spin * dtTicks
      if (p.emitTrail) {
        p.trailTimer += dtTicks
        if (p.trailTimer >= 0.45) {
          p.trailTimer = 0
          const lifeFrac = p.age / p.maxAge
          this.emitBillboard(
            2,
            p.x,
            p.y,
            p.z,
            p.vx * 0.08,
            p.vy * 0.08 - 0.008,
            p.vz * 0.08,
            p.size * (0.52 * (1 - lifeFrac * 0.4)),
            0.9,
            0.65,
            0.15,
            randRange(3.5, 7.5),
            p.trailColor,
            0.65 * (1 - lifeFrac * 0.7),
            0.92,
            0.004,
            0,
            false,
          )
        }
      }
    }

    // 3. Integrate confetti particles smoothly at render FPS
    for (let i = this.confetti.length - 1; i >= 0; i--) {
      const c = this.confetti[i]
      c.age += dtTicks
      if (c.age >= c.maxAge) {
        this.confetti[i] = this.confetti[this.confetti.length - 1]
        this.confetti.pop()
        continue
      }
      if (!c.settled) {
        const dragPow = Math.pow(c.friction, dtTicks)
        c.vx *= dragPow
        c.vy *= dragPow
        c.vz *= dragPow
        const speedSq = c.vx * c.vx + c.vy * c.vy + c.vz * c.vz
        if (speedSq < 0.04) {
          const flutter = this.elapsedSec * 4.5 + c.seed * 19.0
          c.vx += Math.sin(flutter) * c.flutterAmp * 0.03 * dtTicks
          c.vz += Math.cos(flutter * 0.87) * c.flutterAmp * 0.03 * dtTicks
          c.vy -= 0.009 * dtTicks
          if (c.vy < -0.075) c.vy = -0.075
        } else {
          c.vy -= GRAVITY_PER_TICK_SQ * 0.65 * dtTicks
        }
        c.x += c.vx * dtTicks
        c.y += c.vy * dtTicks
        c.z += c.vz * dtTicks
        c.rx += c.vrx * dtTicks
        c.ry += c.vry * dtTicks
        c.rz += c.vrz * dtTicks
        if (c.y <= c.floorY + 0.025 && c.vy < 0) {
          c.y = c.floorY + 0.025
          c.settled = true
          c.rx = Math.PI * 0.5
          c.rz = 0
          c.vx = 0
          c.vy = 0
          c.vz = 0
          c.age = 0
          c.maxAge = Math.max(4, c.lingerTicks)
        }
      }
    }

    this.uploadBuffers()
  }

  private stepSequence(seq: ActiveSequence): boolean {
    switch (seq.kind) {
      case 'flame_jet':
        return this.stepFlame(seq, false)
      case 'triple_flame_jet':
        return this.stepFlame(seq, true)
      case 'spark_fountain':
        return this.stepSpark(seq)
      case 'smoke_jet':
        return this.stepSmoke(seq)
      case 'confetti_cannon':
        return this.stepConfetti(seq)
      case 'firework_launcher':
        return this.stepFirework(seq)
      default:
        return false
    }
  }

  private stepFlame(seq: ActiveSequence, triple: boolean): boolean {
    const s = seq.settings
    const reach = s.length
    const flight = Math.max(3, Math.round(2.4 + Math.sqrt(reach) * 1.9))
    const width = Math.max(0.32, Math.min(1.25, 0.34 + reach * 0.042))
    const spraying = seq.held || seq.ageTicks < s.durationTicks
    if (!spraying && seq.ageTicks >= s.durationTicks + 2) return false
    const strength = Math.max(0.35, (s.light / 100) * 0.85 + 0.25)

    const emitNozzle = (offset: THREE.Vector3, dir: THREE.Vector3, turn: number) => {
      const tangent = new THREE.Vector3().crossVectors(dir, seq.pose.transverse)
      if (tangent.lengthSq() < 1e-6) tangent.copy(seq.pose.side)
      else tangent.normalize()
      const w = triple ? width * 0.8 : width
      const angle = turn + seq.ageTicks * 0.68
      const curl = tangent
        .clone()
        .multiplyScalar(Math.cos(angle))
        .addScaledVector(seq.pose.transverse, Math.sin(angle))

      if (spraying) {
        const pulse = 0.98 + 0.045 * Math.sin(angle)
        const speed = (reach / flight) * pulse
        const jet = dir.clone().multiplyScalar(speed).addScaledVector(curl, 0.03 * w)
        const ox = seq.pose.origin.x + offset.x
        const oy = seq.pose.origin.y + offset.y
        const oz = seq.pose.origin.z + offset.z

        // Hot core
        const cores = Math.max(2, Math.min(4, Math.ceil(speed / (0.55 * w))))
        for (let i = 0; i < cores; i++) {
          const frac = (i + randRange(0.08, 0.92)) / cores
          this.emitBillboard(
            2,
            ox + jet.x * frac,
            oy + jet.y * frac,
            oz + jet.z * frac,
            jet.x,
            jet.y,
            jet.z,
            w * randRange(0.42, 0.58),
            0.76,
            1.45,
            0.35,
            flight * randRange(0.44, 0.68),
            i === 0 ? 0xfff9e2 : 0xffd6a1,
            0.64 * strength,
            0.98,
            0,
            1.7,
            false,
          )
        }
        // Flame tongues
        const tongues = triple ? 3 : 4
        for (let i = 0; i < tongues; i++) {
          const spin = angle + i * 2.4 + randRange(-0.25, 0.25)
          const radial = tangent
            .clone()
            .multiplyScalar(Math.cos(spin))
            .addScaledVector(seq.pose.transverse, Math.sin(spin))
          const scale = i === 0 ? 1 : randRange(0.69, 1.04)
          const vx = jet.x * scale + radial.x * w * randRange(0.025, 0.092)
          const vy = jet.y * scale + radial.y * w * randRange(0.025, 0.092)
          const vz = jet.z * scale + radial.z * w * randRange(0.025, 0.092)
          const u = Math.random()
          this.emitBillboard(
            1,
            ox + vx * u,
            oy + vy * u,
            oz + vz * u,
            vx,
            vy,
            vz,
            w * randRange(1.05, 1.55),
            0.48,
            1.35,
            0.78,
            flight * randRange(0.92, 1.18),
            mixHex(s.color, 0xff4606, randRange(0.08, 0.62)),
            0.92 * strength,
            0.97,
            -0.008,
            0,
            false,
          )
        }
        // Ambient glow haze
        if ((seq.ageTicks & 1) === 0) {
          this.emitBillboard(
            2,
            ox + jet.x * 0.45,
            oy + jet.y * 0.45,
            oz + jet.z * 0.45,
            jet.x * 0.58,
            jet.y * 0.58,
            jet.z * 0.58,
            w * 2.1,
            0.65,
            1.25,
            1.6,
            flight * 0.9,
            s.color,
            0.16 * strength,
            0.98,
            0,
            0,
            false,
          )
        }
        // Embers
        if (Math.random() < 0.65) {
          const u = Math.random()
          this.emitBillboard(
            2,
            ox + jet.x * u,
            oy + jet.y * u,
            oz + jet.z * u,
            jet.x + curl.x * 0.14 * w,
            jet.y + curl.y * 0.14 * w,
            jet.z + curl.z * 0.14 * w,
            randRange(0.06, 0.11),
            1.0,
            0.9,
            0.25,
            randRange(7, 15),
            0xffcf85,
            0.88,
            0.928,
            GRAVITY_PER_TICK_SQ,
            2.1,
            false,
          )
        }
      }
      // Smoke plume at flame tip
      if (!spraying || seq.ageTicks % 5 === 2) {
        const tipDist = reach * randRange(0.45, 0.72)
        this.emitBillboard(
          0,
          seq.pose.origin.x + offset.x + dir.x * tipDist,
          seq.pose.origin.y + offset.y + dir.y * tipDist,
          seq.pose.origin.z + offset.z + dir.z * tipDist,
          curl.x * 0.025 * w,
          0.07 + reach * 0.008,
          curl.z * 0.025 * w,
          w * 1.9,
          0.3,
          0.95,
          1.35,
          randRange(12, 20),
          0xb8aba4,
          0.13,
          0.95,
          -0.003,
          0,
          false,
        )
      }
    }

    if (triple) {
      const ang = (s.spread * Math.PI) / 180
      const fwd = seq.pose.axis.clone().multiplyScalar(Math.cos(ang))
      const out = seq.pose.wingSide.clone().multiplyScalar(Math.sin(ang))
      const base = seq.pose.axis.clone().multiplyScalar(-PYRO_TRIPLE_DROP)
      const sp = seq.pose.wingSide.clone().multiplyScalar(PYRO_TRIPLE_SPACING)
      emitNozzle(new THREE.Vector3(), seq.pose.axis, seq.phase)
      emitNozzle(base.clone().sub(sp), fwd.clone().sub(out).normalize(), seq.phase - 2.1)
      emitNozzle(base.clone().add(sp), fwd.clone().add(out).normalize(), seq.phase + 2.1)
    } else {
      emitNozzle(new THREE.Vector3(), seq.pose.axis, seq.phase)
    }
    return true
  }

  private sparkTrajectory(axisY: number, reach: number, friction: number, gravFactor: number) {
    const grav = gravFactor * GRAVITY_PER_TICK_SQ
    const terminal = (grav * friction) / (1 - friction)
    let ticks = 1
    let drag = friction
    let distFactor = 1
    while ((reach + terminal * ticks) * drag > terminal * distFactor && ticks < 80) {
      ticks++
      distFactor += drag
      drag *= friction
    }
    if (axisY < 1) {
      ticks = Math.max(2, Math.round(ticks * (0.54 + 0.46 * Math.max(0, axisY))))
      distFactor = (1 - Math.pow(friction, ticks)) / (1 - friction)
    }
    const drop = terminal * (ticks - distFactor)
    const speed = (reach + drop * axisY) / Math.max(0.1, distFactor)
    return { ticks, speed, drop }
  }

  private stepSpark(seq: ActiveSequence): boolean {
    const s = seq.settings
    const spraying = seq.held || seq.ageTicks < s.durationTicks
    const rain = this.sparkTrajectory(seq.pose.axis.y, s.length, 0.945, 1.18)
    if (!spraying && seq.ageTicks >= s.durationTicks + Math.min(8, rain.ticks)) return false
    const rate = Math.max(0.25, s.density / 100)
    const classic = s.color < 0
    const hot = classic ? 0xfffbe8 : mixHex(s.color, 0xffffff, 0.81)
    const bright = classic ? 0xffe082 : mixHex(s.color, 0xffffff, 0.27)
    const amber = classic ? 0xff8c1a : s.color

    const radialVec = (ang: number) =>
      seq.pose.side
        .clone()
        .multiplyScalar(Math.cos(ang))
        .addScaledVector(seq.pose.transverse, Math.sin(ang))

    if (spraying) {
      const ox = seq.pose.origin.x
      const oy = seq.pose.origin.y
      const oz = seq.pose.origin.z
      // Nozzle flash + core
      this.emitBillboard(
        2,
        ox + seq.pose.axis.x * 0.08,
        oy + seq.pose.axis.y * 0.08,
        oz + seq.pose.axis.z * 0.08,
        0,
        0,
        0,
        randRange(0.42, 0.58),
        0.7,
        1.1,
        0.2,
        2.6,
        bright,
        0.55,
        1,
        0,
        0,
        false,
      )
      this.emitBillboard(
        2,
        ox,
        oy,
        oz,
        seq.pose.axis.x * 0.12,
        seq.pose.axis.y * 0.12,
        seq.pose.axis.z * 0.12,
        0.16,
        0.9,
        1.2,
        0.3,
        2.5,
        hot,
        0.88,
        1,
        0,
        1.6,
        false,
      )

      const stream = this.sparkTrajectory(seq.pose.axis.y, s.length, 0.935, 0.95)
      seq.streamAcc += 9.5 * rate
      const sCount = Math.floor(seq.streamAcc)
      seq.streamAcc -= sCount
      for (let i = 0; i < sCount; i++) {
        const out = radialVec(Math.random() * Math.PI * 2)
        const spd = stream.speed * (i === 0 ? 1 : randRange(0.81, 1.0))
        const tanAng = Math.tan((randRange(4, 8.5) * Math.PI) / 180)
        const vx = seq.pose.axis.x * spd + out.x * spd * tanAng
        const vy = seq.pose.axis.y * spd + out.y * spd * tanAng
        const vz = seq.pose.axis.z * spd + out.z * spd * tanAng
        const rOff = randRange(0.015, 0.055)
        this.emitBillboard(
          2,
          ox + out.x * rOff,
          oy + out.y * rOff,
          oz + out.z * rOff,
          vx,
          vy,
          vz,
          randRange(0.055, 0.085),
          1.0,
          0.9,
          0.25,
          stream.ticks * randRange(1.04, 1.3),
          i % 4 === 0 ? bright : hot,
          0.95,
          0.935,
          0.95 * GRAVITY_PER_TICK_SQ,
          3.0,
          false,
        )
      }

      seq.fleckAcc += 2.8 * rate
      const fCount = Math.floor(seq.fleckAcc)
      seq.fleckAcc -= fCount
      for (let i = 0; i < fCount; i++) {
        const out = radialVec(Math.random() * Math.PI * 2)
        const spd = rain.speed * randRange(0.78, 1.1)
        const tanAng = Math.tan((randRange(8, 17) * Math.PI) / 180)
        this.emitBillboard(
          2,
          ox + out.x * 0.04,
          oy + out.y * 0.04,
          oz + out.z * 0.04,
          seq.pose.axis.x * spd + out.x * spd * tanAng,
          seq.pose.axis.y * spd + out.y * spd * tanAng,
          seq.pose.axis.z * spd + out.z * spd * tanAng,
          randRange(0.065, 0.11),
          0.9,
          0.95,
          0.3,
          rain.ticks * randRange(1.45, 1.95),
          Math.random() < 0.5 ? bright : amber,
          0.94,
          0.945,
          1.18 * GRAVITY_PER_TICK_SQ,
          1.6,
          true,
        )
      }
    }

    if (seq.ageTicks >= Math.min(6, rain.ticks)) {
      seq.glintAcc += 1.5 * rate
      const gCount = Math.floor(seq.glintAcc)
      seq.glintAcc -= gCount
      const crown = seq.pose.axis
        .clone()
        .multiplyScalar(s.length + rain.drop * seq.pose.axis.y)
        .add(new THREE.Vector3(0, -rain.drop, 0))
      for (let i = 0; i < gCount; i++) {
        const out = radialVec(Math.random() * Math.PI * 2)
        const f = randRange(0.76, 1.03)
        const spreadR = s.length * randRange(0.08, 0.34)
        this.emitBillboard(
          2,
          seq.pose.origin.x + crown.x * f + out.x * spreadR,
          seq.pose.origin.y + crown.y * f + out.y * spreadR,
          seq.pose.origin.z + crown.z * f + out.z * spreadR,
          out.x * randRange(0.02, 0.07),
          randRange(-0.06, 0.05),
          out.z * randRange(0.02, 0.07),
          randRange(0.07, 0.13),
          1.0,
          0.85,
          0.2,
          randRange(2.5, 5.5),
          Math.random() < 0.5 ? hot : amber,
          0.96,
          0.94,
          0.66 * GRAVITY_PER_TICK_SQ,
          0,
          true,
        )
      }
    }
    return true
  }

  private stepSmoke(seq: ActiveSequence): boolean {
    const s = seq.settings
    const spraying = seq.held || seq.ageTicks < s.durationTicks
    if (!spraying && seq.ageTicks >= s.durationTicks + 3) return false
    const reach = s.length
    const width = s.width
    const flight = Math.max(4, Math.round(3.0 + Math.sqrt(reach) * 2.1))
    const vaporDrag = 0.78
    const travelFactor = (1 - Math.pow(vaporDrag, flight)) / (1 - vaporDrag)
    const launchSpeed = (reach * 0.9) / travelFactor
    const colored = s.color >= 0
    const tint = colored ? mixHex(s.color, 0xffffff, 0.16) : 0xffffff
    const densityScale = Math.max(0.3, s.density / 100)
    const angle = seq.phase + seq.ageTicks * seq.spin
    const spread = Math.min(width, reach * 0.45)

    const radialVec = (ang: number) =>
      seq.pose.side
        .clone()
        .multiplyScalar(Math.cos(ang))
        .addScaledVector(seq.pose.transverse, Math.sin(ang))

    if (spraying) {
      const v = seq.pose.axis.clone().multiplyScalar(launchSpeed)
      const samples = Math.max(3, Math.min(9, Math.round(Math.ceil(v.length() / (0.28 * spread)) * densityScale)))
      const vaporLife = Math.min(s.dissipationTicks + flight, flight * 1.65)
      for (let i = 0; i < samples; i++) {
        const u = (i + randRange(0.1, 0.9)) / samples
        const r = radialVec(angle + 2.4 * i)
        const vx = v.x + (r.x * spread * randRange(0.04, 0.22)) / flight
        const vy = v.y + (r.y * spread * randRange(0.04, 0.22)) / flight
        const vz = v.z + (r.z * spread * randRange(0.04, 0.22)) / flight
        let shade = mixHex(0xd4deec, 0xffffff, randRange(0.45, 1.0))
        if (colored) shade = mixHex(shade, tint, 0.45 * (1 - u * 0.4))
        this.emitBillboard(
          0,
          seq.pose.origin.x + vx * u,
          seq.pose.origin.y + vy * u,
          seq.pose.origin.z + vz * u,
          vx,
          vy,
          vz,
          width * randRange(0.55, 0.8),
          0.32,
          1.15,
          1.62,
          vaporLife * randRange(0.9, 1.12),
          shade,
          0.54,
          vaporDrag,
          -0.1 * GRAVITY_PER_TICK_SQ,
          0,
          false,
        )
      }
      // Billowing crown cloud
      if (seq.ageTicks >= 2) {
        const center = seq.pose.origin
          .clone()
          .addScaledVector(seq.pose.axis, reach * randRange(0.72, 0.88))
        const billows = Math.max(1, Math.round(2 * densityScale))
        for (let i = 0; i < billows; i++) {
          const r = radialVec(angle + 2.39996 * i + randRange(-0.25, 0.25))
          const pos = center.clone().addScaledVector(r, spread * randRange(0.08, 0.34))
          const shade = colored ? mixHex(0xd8e2f0, tint, 0.3) : mixHex(0xc8d3e3, 0xffffff, randRange(0.3, 1.0))
          this.emitBillboard(
            0,
            pos.x,
            pos.y,
            pos.z,
            seq.pose.axis.x * reach * 0.035 + r.x * spread * 0.04,
            seq.pose.axis.y * reach * 0.035 + 0.015,
            seq.pose.axis.z * reach * 0.035 + r.z * spread * 0.04,
            width * randRange(0.65, 1.05),
            0.55,
            1.3,
            1.95,
            Math.max(12, s.dissipationTicks * randRange(0.75, 1.05)),
            shade,
            0.42,
            0.9,
            -0.08 * GRAVITY_PER_TICK_SQ,
            0,
            false,
          )
        }
      }
    }
    return true
  }

  private stepConfetti(seq: ActiveSequence): boolean {
    const s = seq.settings
    const spraying = seq.held || seq.ageTicks < s.durationTicks
    if (seq.ageTicks === 0) {
      // Initial CO2 puff
      for (let i = 0; i < 6; i++) {
        const ang = seq.phase + i * 2.4
        const u = Math.cos(ang) * 0.085
        const v = Math.sin(ang) * 0.085
        const spd = randRange(0.16, 0.44)
        this.emitBillboard(
          0,
          seq.pose.origin.x,
          seq.pose.origin.y,
          seq.pose.origin.z,
          seq.pose.axis.x * spd + seq.pose.side.x * u + seq.pose.transverse.x * v,
          seq.pose.axis.y * spd + seq.pose.transverse.y * v,
          seq.pose.axis.z * spd + seq.pose.side.z * u + seq.pose.transverse.z * v,
          randRange(0.32, 0.56),
          0.4,
          1.1,
          1.6,
          randRange(6, 10),
          0xeaf6ff,
          0.35,
          0.78,
          -0.06 * GRAVITY_PER_TICK_SQ,
          0,
          false,
        )
      }
    }
    if (!spraying) return false

    const strength = Math.max(0.3, s.density / 100)
    const rate = (seq.held ? 1.5 : 42 / Math.max(2, s.durationTicks)) * strength
    seq.ribbonAcc += rate
    seq.pieceAcc += rate * 2.2
    const rCount = Math.floor(seq.ribbonAcc)
    const pCount = Math.floor(seq.pieceAcc)
    seq.ribbonAcc -= rCount
    seq.pieceAcc -= pCount
    const cone = Math.cos((s.spread * Math.PI) / 180)

    const spawnBatch = (count: number, ribbon: boolean) => {
      const friction = ribbon ? 0.895 : 0.865
      const comp = (ribbon ? 0.92 : 0.57) * Math.log1p(s.length * 0.8)
      const launch = ((s.length + comp) * (1 - friction)) / friction
      for (let i = 0; i < count; i++) {
        if (this.confetti.length >= MAX_CONFETTI) break
        const forward = randRange(cone, 1.0)
        const radial = Math.sqrt(Math.max(0, 1 - forward * forward))
        const ang = Math.random() * Math.PI * 2
        const cos = Math.cos(ang)
        const sin = Math.sin(ang)
        const u = cos * radial
        const v = sin * radial
        const dx = seq.pose.axis.x * forward + seq.pose.side.x * u + seq.pose.transverse.x * v
        const dy = seq.pose.axis.y * forward + seq.pose.transverse.y * v
        const dz = seq.pose.axis.z * forward + seq.pose.side.z * u + seq.pose.transverse.z * v
        const speed = launch * randRange(0.82, 1.09)
        const radius = randRange(0.025, 0.16)
        const hex = this.confettiShade(s.color, ribbon)
        this.confetti.push({
          x: seq.pose.origin.x + (seq.pose.side.x * cos + seq.pose.transverse.x * sin) * radius,
          y: seq.pose.origin.y + seq.pose.transverse.y * sin * radius,
          z: seq.pose.origin.z + (seq.pose.side.z * cos + seq.pose.transverse.z * sin) * radius,
          vx: dx * speed,
          vy: dy * speed,
          vz: dz * speed,
          floorY: seq.floorY,
          width: ribbon ? randRange(0.045, 0.068) : randRange(0.065, 0.095),
          aspect: ribbon ? randRange(7.5, 13.0) : randRange(1.5, 2.5),
          age: 0,
          maxAge: 18 + s.fallTicks * randRange(0.86, 1.14),
          lingerTicks: s.lingerTicks,
          settled: false,
          r: ((hex >> 16) & 255) / 255,
          g: ((hex >> 8) & 255) / 255,
          b: (hex & 255) / 255,
          rx: Math.random() * Math.PI * 2,
          ry: Math.random() * Math.PI * 2,
          rz: Math.random() * Math.PI * 2,
          vrx: randRange(-0.22, 0.22),
          vry: randRange(-0.18, 0.18),
          vrz: randRange(-0.28, 0.28),
          friction,
          flutterAmp: ribbon ? randRange(0.8, 1.5) : randRange(0.5, 1.1),
          seed: Math.random(),
        })
      }
    }

    spawnBatch(rCount, true)
    spawnBatch(pCount, false)
    return true
  }

  private confettiShade(color: number, ribbon: boolean): number {
    if (color < 0) return CONFETTI_PALETTE[Math.floor(Math.random() * CONFETTI_PALETTE.length)]
    const r = Math.floor(Math.random() * 10)
    if (r === 0) return 0xffda93
    if (r <= 2) return mixHex(color, 0xffffff, ribbon ? 0.48 : 0.22)
    if (r <= 4) return mixHex(color, 0x000000, 0.22)
    return color
  }

  private stepFirework(seq: ActiveSequence): boolean {
    // Hold-mode firework repeats every 20 ticks (1s) via spawning single-shot sequences
    if (seq.held) {
      if (seq.ageTicks > 0 && seq.ageTicks % 20 === 0) {
        const shot = this.createSequence(seq.id, 'firework_launcher', false, seq.pose, seq.floorY, seq.settings)
        this.sequences.push(shot)
        this.stepFirework(shot)
        shot.ageTicks++
      }
      return true
    }

    const drag = 0.976
    const ox = seq.pose.origin.x
    const oy = seq.pose.origin.y
    const oz = seq.pose.origin.z

    if (seq.ageTicks === 0) {
      // Launch flash + comet
      this.emitBillboard(
        2,
        ox,
        oy,
        oz,
        seq.fwVel.x,
        seq.fwVel.y,
        seq.fwVel.z,
        0.52,
        1.1,
        0.85,
        0.6,
        seq.fwFlight + 0.5,
        mixHex(seq.fwPrimary, seq.fwSecondary, 0.36),
        0.98,
        drag,
        0,
        2.2,
        false,
        true,
        seq.fwSecondary,
      )
      this.emitBillboard(
        2,
        ox,
        oy,
        oz,
        seq.pose.axis.x * 0.15,
        seq.pose.axis.y * 0.15,
        seq.pose.axis.z * 0.15,
        1.65,
        0.7,
        1.2,
        1.6,
        5,
        seq.fwSecondary,
        0.78,
        1,
        0,
        0,
        false,
      )
    }

    if (seq.ageTicks < seq.fwFlight) {
      const u = seq.ageTicks / seq.fwFlight
      const dragPow = Math.pow(drag, seq.ageTicks)
      const factor = (1 - dragPow) / (1 - drag)
      const px = ox + seq.fwVel.x * factor
      const py = oy + seq.fwVel.y * factor
      const pz = oz + seq.fwVel.z * factor
      const vx = seq.fwVel.x * dragPow
      const vy = seq.fwVel.y * dragPow
      const vz = seq.fwVel.z * dragPow

      this.emitBillboard(
        2,
        px,
        py,
        pz,
        vx * 0.62,
        vy * 0.62,
        vz * 0.62,
        0.95 * (1 - u * 0.35),
        0.7,
        1.1,
        1.4,
        4,
        seq.fwPrimary,
        0.42,
        1,
        0,
        0,
        false,
      )
      for (let i = 0; i < 3; i++) {
        const ang = seq.ageTicks * 1.37 + i * 2.4
        const sc = randRange(0.015, 0.08)
        const sx = (seq.pose.side.x * Math.cos(ang) + seq.pose.transverse.x * Math.sin(ang)) * sc
        const sy = seq.pose.transverse.y * Math.sin(ang) * sc
        const sz = (seq.pose.side.z * Math.cos(ang) + seq.pose.transverse.z * Math.sin(ang)) * sc
        this.emitBillboard(
          2,
          px + vx * Math.random(),
          py + vy * Math.random(),
          pz + vz * Math.random(),
          sx + vx * 0.08,
          sy + vy * 0.08,
          sz + vz * 0.08,
          randRange(0.09, 0.16),
          1.0,
          0.9,
          0.25,
          randRange(5, 13),
          seq.fwSecondary,
          0.95,
          0.955,
          0.66 * GRAVITY_PER_TICK_SQ,
          0,
          true,
        )
      }
      if (seq.ageTicks % 3 === 0) {
        this.emitBillboard(
          0,
          px,
          py,
          pz,
          seq.pose.axis.x * 0.04,
          seq.pose.axis.y * 0.04,
          seq.pose.axis.z * 0.04,
          0.92,
          0.35,
          0.9,
          1.35,
          16,
          0x9d9b98,
          0.16,
          0.95,
          0,
          0,
          false,
        )
      }
      return true
    }

    if (seq.ageTicks === seq.fwFlight) {
      const ax = ox + seq.fwApex.x
      const ay = oy + seq.fwApex.y
      const az = oz + seq.fwApex.z
      const radius = seq.fwRadius
      const willow = seq.fwShape === 'willow'
      const ring = seq.fwShape === 'ring'

      // Burst flash
      this.emitBillboard(2, ax, ay, az, 0, 0, 0, radius * 0.65, 0.65, 1.15, 1.6, 6, seq.fwSecondary, 0.88, 1, 0, 0, false)
      this.emitBillboard(2, ax, ay, az, 0, 0, 0, radius * 1.55, 0.65, 1.15, 1.6, 13, seq.fwPrimary, 0.34, 1, 0, 0, false)

      const count = ring ? 64 : willow ? 84 : 112
      const speed = (radius * 0.045) / (1 - Math.pow(0.955, willow ? 42 : 26))
      const ringNormal = new THREE.Vector3().crossVectors(seq.fwRingX, seq.fwRingY)

      for (let i = 0; i < count; i++) {
        let dir: THREE.Vector3
        if (ring) {
          const a = seq.fwRingAngle + (2 * Math.PI * (i + randRange(-0.2, 0.2))) / count
          dir = seq.fwRingX
            .clone()
            .multiplyScalar(Math.cos(a))
            .addScaledVector(seq.fwRingY, Math.sin(a))
            .addScaledVector(ringNormal, randRange(-0.05, 0.05))
            .normalize()
        } else {
          let y = 1 - (2 * (i + 0.5)) / count
          if (willow) y = 0.4 + 0.6 * y
          const a = seq.fwRingAngle + i * 2.39996323 + randRange(-0.085, 0.085)
          const h = Math.sqrt(Math.max(0, 1 - y * y))
          dir = new THREE.Vector3(Math.cos(a) * h, y, Math.sin(a) * h)
        }
        const life = willow ? randRange(36, 54) : randRange(20, 32)
        const starCol =
          i % 5 === 0 || Math.random() < 0.13
            ? seq.fwSecondary
            : mixHex(seq.fwPrimary, seq.fwSecondary, randRange(0, 0.18))
        const sp = speed * randRange(ring ? 0.96 : 0.88, 1.08)
        const vx = dir.x * sp
        const vy = dir.y * sp + (willow ? 0.12 : 0)
        const vz = dir.z * sp

        this.emitBillboard(
          2,
          ax,
          ay,
          az,
          vx,
          vy,
          vz,
          randRange(0.24, 0.38),
          1.0,
          0.9,
          0.25,
          life,
          starCol,
          0.96,
          0.955,
          (willow ? 0.83 : 0.43) * GRAVITY_PER_TICK_SQ,
          1.8,
          false,
          i % 2 === 0,
          mixHex(starCol, 0xffe4b8, 0.45),
        )
        if (i % 3 === 0) {
          const dustScale = randRange(0.32, 0.94)
          this.emitBillboard(
            2,
            ax,
            ay,
            az,
            vx * dustScale,
            vy * dustScale,
            vz * dustScale,
            randRange(0.14, 0.25),
            1.0,
            0.85,
            0.2,
            life * randRange(0.48, 0.98),
            seq.fwSecondary,
            0.9,
            0.955,
            0.66 * GRAVITY_PER_TICK_SQ,
            0,
            true,
          )
        }
      }
      // Subtle burst smoke
      for (let i = 0; i < 4; i++) {
        const a = i * 1.57 + Math.random()
        this.emitBillboard(
          0,
          ax,
          ay,
          az,
          Math.cos(a) * 0.1,
          randRange(-0.05, 0.08),
          Math.sin(a) * 0.1,
          radius * 0.45,
          0.4,
          0.95,
          1.4,
          28,
          0xb6a9a2,
          0.11,
          0.94,
          0,
          0,
          false,
        )
      }
    }
    return seq.ageTicks <= seq.fwFlight
  }

  private emitBillboard(
    pass: PassKind,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    sizeStart: number,
    sizeMid: number,
    sizeEnd: number,
    maxAge: number,
    hex: number,
    alpha: number,
    friction: number,
    gravity: number,
    stretch: number,
    twinkle: boolean,
    emitTrail = false,
    trailColor = 0xffe5b0,
  ) {
    if (this.particles.length >= MAX_BILLBOARDS) return
    this.particles.push({
      pass,
      x,
      y,
      z,
      vx,
      vy,
      vz,
      size,
      sizeStart,
      sizeMid,
      sizeEnd,
      age: 0,
      maxAge: Math.max(1, maxAge),
      r: ((hex >> 16) & 255) / 255,
      g: ((hex >> 8) & 255) / 255,
      b: (hex & 255) / 255,
      alpha,
      friction,
      gravity,
      stretch,
      rot: Math.random() * Math.PI * 2,
      spin: randRange(-0.08, 0.08),
      twinkle,
      seed: Math.random(),
      trailTimer: 0,
      emitTrail,
      trailColor,
    })
  }

  private uploadBuffers() {
    let smokeCount = 0
    let flameCount = 0
    let glowCount = 0

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i]
      const t = Math.max(0, Math.min(1, p.age / p.maxAge))
      const szScale =
        t < 0.45
          ? p.sizeStart + (p.sizeMid - p.sizeStart) * (t / 0.45)
          : p.sizeMid + (p.sizeEnd - p.sizeMid) * ((t - 0.45) / 0.55)
      const sz = p.size * szScale
      if (sz <= 1e-4) continue

      // Smooth fade in & fade out envelope
      const fadeIn = Math.min(1, t / 0.12)
      const fadeOut = 1 - Math.pow(Math.max(0, (t - 0.35) / 0.65), 1.45)
      let a = p.alpha * fadeIn * fadeOut
      if (p.twinkle) {
        a *= 0.72 + 0.28 * Math.sin(p.age * (1.2 + p.seed) + p.seed * 31)
      }
      if (a <= 0.004) continue

      let target: BillboardPassMesh
      let idx: number
      if (p.pass === 0) {
        target = this.smokePass
        idx = smokeCount++
      } else if (p.pass === 1) {
        target = this.flamePass
        idx = flameCount++
      } else {
        target = this.glowPass
        idx = glowCount++
      }

      const i3 = idx * 3
      const i4 = idx * 4
      target.pos[i3] = p.x
      target.pos[i3 + 1] = p.y
      target.pos[i3 + 2] = p.z
      target.vel[i3] = p.vx
      target.vel[i3 + 1] = p.vy
      target.vel[i3 + 2] = p.vz
      target.col[i4] = p.r
      target.col[i4 + 1] = p.g
      target.col[i4 + 2] = p.b
      target.col[i4 + 3] = a
      target.params[i4] = sz
      target.params[i4 + 1] = p.rot
      target.params[i4 + 2] = p.stretch
      target.params[i4 + 3] = t
    }

    const flushInstancedRange = (attr: THREE.InstancedBufferAttribute, count: number) => {
      attr.clearUpdateRanges()
      attr.addUpdateRange(0, count * attr.itemSize)
      attr.needsUpdate = true
    }
    const finalize = (pass: BillboardPassMesh, count: number) => {
      pass.geo.instanceCount = count
      pass.mesh.visible = count > 0
      if (count > 0) {
        flushInstancedRange(pass.posAttr, count)
        flushInstancedRange(pass.velAttr, count)
        flushInstancedRange(pass.colAttr, count)
        flushInstancedRange(pass.paramsAttr, count)
      }
    }
    finalize(this.smokePass, smokeCount)
    finalize(this.flamePass, flameCount)
    finalize(this.glowPass, glowCount)

    // Upload confetti
    let cCount = 0
    for (let i = 0; i < this.confetti.length; i++) {
      const c = this.confetti[i]
      const t = Math.max(0, Math.min(1, c.age / c.maxAge))
      let alpha = 1
      if (c.settled) {
        const fadeStart = 0.72
        if (t > fadeStart) {
          const u = 1 - (t - fadeStart) / (1 - fadeStart)
          alpha = u * u * (3 - 2 * u)
        }
      } else if (t > 0.84) {
        const u = 1 - (t - 0.84) / 0.16
        alpha = u * u * (3 - 2 * u)
      }
      if (alpha <= 0.01) continue
      const i2 = cCount * 2
      const i3 = cCount * 3
      const i4 = cCount * 4
      this.cPos[i3] = c.x
      this.cPos[i3 + 1] = c.y
      this.cPos[i3 + 2] = c.z
      this.cRot[i3] = c.rx
      this.cRot[i3 + 1] = c.ry
      this.cRot[i3 + 2] = c.rz
      this.cCol[i4] = c.r
      this.cCol[i4 + 1] = c.g
      this.cCol[i4 + 2] = c.b
      this.cCol[i4 + 3] = alpha
      this.cSize[i2] = c.width
      this.cSize[i2 + 1] = c.width * c.aspect
      cCount++
    }
    this.confettiGeo.instanceCount = cCount
    this.confettiMesh.visible = cCount > 0
    if (cCount > 0) {
      flushInstancedRange(this.cPosAttr, cCount)
      flushInstancedRange(this.cRotAttr, cCount)
      flushInstancedRange(this.cColAttr, cCount)
      flushInstancedRange(this.cSizeAttr, cCount)
    }
  }

  dispose() {
    this.clear()
    for (const p of [this.smokePass, this.flamePass, this.glowPass]) {
      p.geo.dispose()
      p.mat.dispose()
    }
    this.confettiGeo.dispose()
    this.confettiMat.dispose()
    for (const tex of this.textures) {
      tex.dispose()
    }
  }
}
