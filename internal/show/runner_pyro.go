package show

import (
	"maps"
	"slices"
	"sort"
)

func (r *Runner) releasePyroLocked() {
	if len(r.activePyroHolds) > 0 && r.pyroSource != nil && r.ws != nil &&
		r.ws.SessionGen() == r.pyroSession && r.ws.Status().WsState == "connected" &&
		!serverControlsStage(r.ws.Snapshot(), r.pyroSource.StageID) {
		if err := r.ws.SendOpNoWait("pyro.hold", map[string]any{
			"stageId": r.pyroSource.StageID, "active": false,
			"ids": slices.Sorted(maps.Keys(r.activePyroHolds)),
		}); err != nil {
			r.reportError(err.Error())
		}
	}
	clear(r.activePyroHolds)
	r.pyroSource = nil
}

func (r *Runner) resetPyro(ms int64) {
	r.pyroMu.Lock()
	defer r.pyroMu.Unlock()
	r.lastPyroMs = ms
	r.reportedUnboundPyro = false
	r.releasePyroLocked()
}

func (r *Runner) stepPyro(gen uint64, p *PreparedShow, ms int64, starting bool) {
	r.pyroMu.Lock()
	defer r.pyroMu.Unlock()
	r.mu.Lock()
	current := r.dispatchGen == gen && r.prepared == p && r.playing && r.timeMs == ms
	live := r.liveSync
	r.mu.Unlock()
	if !current {
		return
	}
	prev := r.lastPyroMs
	r.lastPyroMs = ms
	if starting {
		prev = ms
		if ms == 0 {
			prev = -1
		}
	}
	if r.pyroSource != nil && (r.pyroSource.StageID != p.StageID || r.pyroSource.ProjectID != p.ProjectID) {
		r.releasePyroLocked()
		prev = ms
	}
	if !live || len(p.PyroEvents) == 0 || r.ws == nil || r.ws.Status().WsState != "connected" {
		r.releasePyroLocked()
		return
	}
	snap := r.ws.Snapshot()
	if snap == nil || !snap.PyroAvailable || serverControlsStage(snap, p.StageID) {
		clear(r.activePyroHolds)
		r.pyroSource = nil
		return
	}
	if session := r.ws.SessionGen(); r.pyroSession != session {
		clear(r.activePyroHolds)
		r.pyroSource = nil
		r.pyroSession = session
	}
	events := p.PyroEvents
	first := sort.Search(len(events), func(i int) bool { return events[i].TimeMs > prev })
	end := first
	for end < len(events) && events[end].TimeMs <= ms {
		end++
	}
	var due []PreparedPyroEvent
	if r.pyroSource != p || ms < prev {
		r.pyroSource = p
		holds := EvaluatePyroHoldsAt(p, min(prev, ms))
		for id := range r.activePyroHolds {
			if _, ok := holds[id]; !ok {
				due = append(due, PreparedPyroEvent{TimeMs: prev, DeviceID: id, Action: "hold_off"})
			}
		}
		for id, patch := range holds {
			due = append(due, PreparedPyroEvent{TimeMs: prev, DeviceID: id, Action: "hold_on", Patch: patch})
		}
	}
	due = append(due, events[first:end]...)
	unboundIDs := make(map[string]bool)
	if p.StageID != "" {
		for _, dev := range snap.PyroDevices {
			if dev.StageID == "" {
				unboundIDs[dev.ID] = true
			}
		}
	}
	for _, batch := range BatchPyroEvents(due) {
		r.mu.Lock()
		valid := r.dispatchGen == gen && r.playing && r.liveSync && r.prepared == p && r.timeMs == ms
		r.mu.Unlock()
		if !valid || r.ws.SessionGen() != r.pyroSession || serverControlsStage(r.ws.Snapshot(), p.StageID) {
			return
		}
		if len(unboundIDs) > 0 {
			before := len(batch.DeviceIDs)
			batch.DeviceIDs = slices.DeleteFunc(batch.DeviceIDs, func(id string) bool {
				return unboundIDs[id]
			})
			if len(batch.DeviceIDs) < before && !r.reportedUnboundPyro {
				r.reportedUnboundPyro = true
				r.reportError("部分烟火设备尚未绑定舞台，仅在本地 3D 预览")
			}
			if len(batch.DeviceIDs) == 0 {
				continue
			}
		}
		op := "pyro.fire"
		data := map[string]any{"stageId": p.StageID}
		if batch.Action != "fire" {
			op = "pyro.hold"
			on := batch.Action == "hold_on"
			data["active"] = on
			batch.DeviceIDs = slices.DeleteFunc(batch.DeviceIDs, func(id string) bool {
				patch, held := r.activePyroHolds[id]
				return held == on && (!on || maps.Equal(patch, batch.Patch))
			})
			if len(batch.DeviceIDs) == 0 {
				continue
			}
		}
		data["ids"] = batch.DeviceIDs
		if len(batch.Patch) > 0 {
			data["patch"] = batch.Patch
		}
		if err := r.ws.SendOpNoWait(op, data); err != nil {
			r.reportError(err.Error())
			continue
		}
		for _, id := range batch.DeviceIDs {
			switch batch.Action {
			case "hold_on":
				r.activePyroHolds[id] = batch.Patch
			case "hold_off":
				delete(r.activePyroHolds, id)
			}
		}
		r.mu.Lock()
		r.dispatched++
		r.mu.Unlock()
	}
}
