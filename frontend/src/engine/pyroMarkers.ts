import * as THREE from 'three'
import {
  PYRO_KINDS,
  type PyroCueState,
  type PyroKind,
  type PyroPatch,
  type PyroPlacement,
  type PyroSettings,
} from '../types/monokit'
import {
  applyPyroRigPose,
  computePyroMuzzleWorld,
  createPyroRig,
  resolvePyroPose,
  setPyroRigLit,
  type PyroMuzzleWorld,
  type PyroPoseSpec,
  type PyroRig,
} from './pyroModelLoader'
import { PyroVfxSystem } from './pyroVfx'

export type PyroMarkerDevice = PyroPlacement & {
  active?: boolean
  settings?: PyroSettings
}

interface DeviceEntry {
  device: PyroMarkerDevice
  localX: number
  localY: number
  localZ: number
  pose: PyroPoseSpec
  muzzle: PyroMuzzleWorld
  rig: PyroRig | null
  loading: boolean
}

function isKnownPyroKind(kind: string): kind is PyroKind {
  return (PYRO_KINDS as readonly string[]).includes(kind)
}

export class PyroMarkers {
  readonly group = new THREE.Group()
  private readonly rigsGroup = new THREE.Group()
  private readonly vfx = new PyroVfxSystem()

  private entries = new Map<string, DeviceEntry>()
  private selectedIds = new Set<string>()
  private showMode = false
  private showPyroActive: Record<string, boolean> = {}
  private showPyroCues: Record<string, PyroCueState> = {}
  private lastFireTrigger = new Map<string, number>()
  private prevLiveActive = new Set<string>()
  private localHoldMap = new Map<string, PyroPatch | undefined>()
  private localFireFlashUntil = new Map<string, number>()
  private generation = 0
  private disposed = false

  constructor() {
    this.group.add(this.rigsGroup, this.vfx.group)
  }

  update(devices: PyroMarkerDevice[], origin: { x: number; y: number; z: number }) {
    const gen = ++this.generation
    const nextIds = new Set<string>()

    for (const d of devices) {
      if (!isKnownPyroKind(d.kind)) continue
      nextIds.add(d.id)
      const localX = d.x - origin.x
      const localY = d.y - origin.y
      const localZ = d.z - origin.z
      const pose = resolvePyroPose(d.kind, d)
      const muzzle = computePyroMuzzleWorld(d.kind, pose, localX, localY, localZ)

      const existing = this.entries.get(d.id)
      if (existing && existing.device.kind === d.kind) {
        existing.device = d
        existing.localX = localX
        existing.localY = localY
        existing.localZ = localZ
        existing.pose = pose
        existing.muzzle = muzzle
        if (existing.rig) {
          existing.rig.root.position.set(localX, localY, localZ)
          applyPyroRigPose(existing.rig, pose)
          existing.rig.selectionBox.visible = this.selectedIds.has(d.id)
        }
        continue
      }

      if (existing?.rig) {
        this.rigsGroup.remove(existing.rig.root)
      }

      const entry: DeviceEntry = {
        device: d,
        localX,
        localY,
        localZ,
        pose,
        muzzle,
        rig: null,
        loading: true,
      }
      this.entries.set(d.id, entry)

      void createPyroRig(d.id, d.kind, localX, localY, localZ, pose)
        .then((rig) => {
          if (this.disposed || this.entries.get(d.id) !== entry) return
          entry.rig = rig
          entry.loading = false
          rig.root.position.set(entry.localX, entry.localY, entry.localZ)
          applyPyroRigPose(rig, entry.pose)
          rig.selectionBox.visible = this.selectedIds.has(d.id)
          setPyroRigLit(rig, this.isDeviceLit(entry))
          this.rigsGroup.add(rig.root)
          void gen
        })
        .catch(() => {
          entry.loading = false
        })
    }

    for (const [id, entry] of this.entries) {
      if (!nextIds.has(id)) {
        if (entry.rig) this.rigsGroup.remove(entry.rig.root)
        this.entries.delete(id)
        this.prevLiveActive.delete(id)
        this.lastFireTrigger.delete(id)
        this.localHoldMap.delete(id)
        this.localFireFlashUntil.delete(id)
      }
    }

    this.syncLiveAndVisuals()
  }

  get pickTargets(): THREE.Object3D[] {
    const out: THREE.Object3D[] = []
    for (const entry of this.entries.values()) {
      if (entry.rig) out.push(...entry.rig.meshes)
    }
    return out
  }

  select(ids: string[]) {
    this.selectedIds = new Set(ids)
    for (const [id, entry] of this.entries) {
      if (entry.rig) entry.rig.selectionBox.visible = this.selectedIds.has(id)
    }
  }

  triggerLocal(ids: string[], mode: 'fire' | 'hold', active: boolean, patch?: PyroPatch) {
    const now = performance.now()
    for (const id of ids) {
      const entry = this.entries.get(id)
      if (!entry) continue
      if (mode === 'fire') {
        if (active) {
          this.vfx.triggerFire(id, entry.device.kind, entry.muzzle, entry.localY, entry.device.settings, patch)
          this.localFireFlashUntil.set(id, now + 450)
          if (entry.rig) setPyroRigLit(entry.rig, true)
        }
      } else {
        if (active) {
          this.localHoldMap.set(id, patch)
        } else {
          this.localHoldMap.delete(id)
        }
      }
    }
    this.syncLiveAndVisuals()
  }

  show(
    activeIds?: Record<string, boolean>,
    cues?: Record<string, PyroCueState>,
    reset = false,
  ) {
    if (!activeIds && !cues) {
      if (this.showMode) {
        this.showMode = false
        this.showPyroActive = {}
        this.showPyroCues = {}
        this.lastFireTrigger.clear()
        this.vfx.beginHoldSync()
        this.vfx.endHoldSync()
      }
      this.syncLiveAndVisuals()
      return
    }

    const wasShow = this.showMode
    this.showMode = true
    this.showPyroActive = activeIds ?? {}
    this.showPyroCues = cues ?? {}

    if (reset || !wasShow) {
      // Clear triggers that are no longer active so scrubbing back re-triggers cleanly
      for (const id of Array.from(this.lastFireTrigger.keys())) {
        const cue = this.showPyroCues[id]
        if (!cue?.active || cue.mode !== 'fire' || cue.triggerId !== this.lastFireTrigger.get(id)) {
          this.lastFireTrigger.delete(id)
        }
      }
    }

    this.vfx.beginHoldSync()
    for (const [id, entry] of this.entries) {
      const cue = this.showPyroCues[id]
      if (cue?.active) {
        if (cue.mode === 'fire') {
          const trig = cue.triggerId ?? 1
          if (this.lastFireTrigger.get(id) !== trig) {
            this.lastFireTrigger.set(id, trig)
            this.vfx.triggerFire(id, entry.device.kind, entry.muzzle, entry.localY, entry.device.settings, cue.patch)
          }
        } else {
          this.lastFireTrigger.delete(id)
          this.vfx.syncHold(id, entry.device.kind, entry.muzzle, entry.localY, entry.device.settings, cue.patch)
        }
      } else if (!cues && this.showPyroActive[id] === true) {
        // Legacy boolean-only fallback
        if (entry.device.kind === 'firework_launcher') {
          if (!this.lastFireTrigger.has(id)) {
            this.lastFireTrigger.set(id, 1)
            this.vfx.triggerFire(id, entry.device.kind, entry.muzzle, entry.localY, entry.device.settings)
          }
        } else {
          this.vfx.syncHold(id, entry.device.kind, entry.muzzle, entry.localY, entry.device.settings)
        }
      } else {
        this.lastFireTrigger.delete(id)
      }
      if (entry.rig) setPyroRigLit(entry.rig, this.isDeviceLit(entry))
    }
    this.vfx.endHoldSync()
  }

  tick(dtSec: number) {
    if (this.localFireFlashUntil.size > 0) {
      const now = performance.now()
      let expired = false
      for (const [id, until] of this.localFireFlashUntil) {
        if (now >= until) {
          this.localFireFlashUntil.delete(id)
          expired = true
        }
      }
      if (expired) {
        for (const entry of this.entries.values()) {
          if (entry.rig) setPyroRigLit(entry.rig, this.isDeviceLit(entry))
        }
      }
    }
    this.vfx.update(dtSec)
  }

  private isDeviceLit(entry: DeviceEntry): boolean {
    const id = entry.device.id
    if (this.showMode) {
      return this.showPyroCues[id]?.active === true || this.showPyroActive[id] === true
    }
    return (
      entry.device.active === true ||
      this.localHoldMap.has(id) ||
      this.localFireFlashUntil.has(id)
    )
  }

  private syncLiveAndVisuals() {
    if (!this.showMode) {
      this.vfx.beginHoldSync()
      for (const [id, entry] of this.entries) {
        const localHeld = this.localHoldMap.has(id)
        const serverActive = entry.device.active === true
        const wasActive = this.prevLiveActive.has(id)
        if (localHeld) {
          this.vfx.syncHold(
            id,
            entry.device.kind,
            entry.muzzle,
            entry.localY,
            entry.device.settings,
            this.localHoldMap.get(id),
          )
        } else if (serverActive) {
          if (entry.device.kind === 'firework_launcher') {
            if (!wasActive && !this.localFireFlashUntil.has(id)) {
              this.vfx.triggerFire(id, entry.device.kind, entry.muzzle, entry.localY, entry.device.settings)
            }
          } else {
            this.vfx.syncHold(id, entry.device.kind, entry.muzzle, entry.localY, entry.device.settings)
          }
        }
        if (serverActive) this.prevLiveActive.add(id)
        else this.prevLiveActive.delete(id)
        if (entry.rig) setPyroRigLit(entry.rig, this.isDeviceLit(entry))
      }
      this.vfx.endHoldSync()
    } else {
      for (const entry of this.entries.values()) {
        if (entry.rig) setPyroRigLit(entry.rig, this.isDeviceLit(entry))
      }
    }
  }

  dispose() {
    this.disposed = true
    this.generation++
    this.rigsGroup.clear()
    this.entries.clear()
    this.vfx.dispose()
    this.group.clear()
  }
}
