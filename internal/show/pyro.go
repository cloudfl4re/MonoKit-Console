package show

import (
	"encoding/json"
	"maps"
	"slices"
	"sort"

	"monokit-console/internal/protocol"
)

func referencedPyroIDs(proj ShowProject) map[string]bool {
	ids := make(map[string]bool)
	for _, track := range proj.Tracks {
		if track.Kind == "pyro" {
			for _, id := range track.TargetIDs {
				ids[id] = true
			}
		}
	}
	for _, clip := range proj.Clips {
		if clip.Kind == "pyro" {
			for _, id := range clip.TargetIDs {
				ids[id] = true
			}
		}
	}
	return ids
}

func WithPyroLayout(proj ShowProject, snapshot *protocol.Snapshot) ShowProject {
	if snapshot == nil || !snapshot.PyroAvailable ||
		!slices.ContainsFunc(proj.Tracks, func(track TimelineTrack) bool { return track.Kind == "pyro" }) {
		return proj
	}
	refs := referencedPyroIDs(proj)
	var layout []PyroPlacement
	for _, d := range snapshot.PyroDevices {
		if !protocol.IsPyroKind(d.Kind) {
			continue
		}
		if d.StageID == proj.StageID || (d.StageID == "" && (proj.StageID == "" || refs[d.ID])) {
			layout = append(layout, PyroPlacement{
				ID: d.ID, Name: d.Name, Kind: d.Kind, Groups: d.Groups,
				StageID: d.StageID, Dimension: d.Dimension, X: d.X, Y: d.Y, Z: d.Z,
				Mount: d.Mount, Facing: d.Facing, Yaw: d.Yaw, Tilt: d.Tilt,
			})
		}
	}
	if len(layout) > 0 {
		proj.PyroLayout = layout
	}
	return WithPyroKinds(proj, snapshot)
}

func WithPyroKinds(proj ShowProject, snapshot *protocol.Snapshot) ShowProject {
	if snapshot == nil || len(snapshot.PyroDevices) == 0 {
		return proj
	}
	refs := referencedPyroIDs(proj)
	kinds := make(map[string]string, len(proj.PyroKinds))
	maps.Copy(kinds, proj.PyroKinds)
	for _, device := range snapshot.PyroDevices {
		if !protocol.IsPyroKind(device.Kind) {
			continue
		}
		if device.StageID == proj.StageID || (device.StageID == "" && (proj.StageID == "" || refs[device.ID])) {
			kinds[device.ID] = device.Kind
		}
	}
	proj.PyroKinds = kinds
	return proj
}

func (ev *PreparedPyroEvent) UnmarshalJSON(data []byte) error {
	var wire struct {
		TimeMs   int64               `json:"timeMs"`
		DeviceID string              `json:"deviceId"`
		Action   string              `json:"action"`
		Patch    *protocol.PyroPatch `json:"patch"`
	}
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	*ev = PreparedPyroEvent{wire.TimeMs, wire.DeviceID, wire.Action, wire.Patch.ToWireMap()}
	return nil
}

func preparePyroEvents(proj ShowProject, clips []TimelineClip, trackTargets map[string][]string, muted map[string]bool, duration int64) ([]PreparedPyroEvent, []string) {
	var events []PreparedPyroEvent
	devices := make(map[string]bool)
	emit := func(t int64, id, action string, patch map[string]any) {
		devices[id] = true
		events = append(events, PreparedPyroEvent{t, id, action, patch})
	}
	for _, clip := range clips {
		if clip.Kind != "pyro" || clip.Muted || muted[clip.TrackID] {
			continue
		}
		targets := clip.TargetIDs
		if len(targets) == 0 {
			targets = trackTargets[clip.TrackID]
		}
		patch := clip.PyroPatch.ToWireMap()
		staggerMs := int64(max(0, clip.StaggerTicks)) * 50
		for idx, id := range targets {
			start := min(duration, max(0, clip.StartMs+int64(idx)*staggerMs))
			if clip.PyroAction != "hold" || clip.DurationMs <= 0 {
				emit(start, id, "fire", patch)
				continue
			}
			end := min(start+clip.DurationMs, duration)
			if end <= start {
				continue
			}
			if proj.PyroKinds[id] == "firework_launcher" {
				for t := start; t < end; t += 1000 {
					emit(t, id, "fire", patch)
				}
			} else {
				emit(start, id, "hold_on", patch)
				emit(end, id, "hold_off", nil)
			}
		}
	}
	order := map[string]int{"hold_off": 0, "hold_on": 1, "fire": 2}
	sort.SliceStable(events, func(i, j int) bool {
		a, b := events[i], events[j]
		if a.TimeMs != b.TimeMs {
			return a.TimeMs < b.TimeMs
		}
		if a.Action != b.Action {
			return order[a.Action] < order[b.Action]
		}
		return a.DeviceID < b.DeviceID
	})
	ids := make([]string, 0, len(devices))
	for id := range devices {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return events, ids
}

type PyroBatch struct {
	TimeMs    int64
	Action    string
	Patch     map[string]any
	DeviceIDs []string
}

func BatchPyroEvents(events []PreparedPyroEvent) []PyroBatch {
	var batches []PyroBatch
	for _, ev := range events {
		index := len(batches)
		for i := index - 1; i >= 0; i-- {
			batch := batches[i]
			if batch.TimeMs != ev.TimeMs || batch.Action != ev.Action {
				break
			}
			if maps.Equal(batch.Patch, ev.Patch) {
				index = i
				break
			}
		}
		if index == len(batches) {
			batches = append(batches, PyroBatch{TimeMs: ev.TimeMs, Action: ev.Action, Patch: ev.Patch})
		}
		ids := batches[index].DeviceIDs
		if len(ids) == 0 || ids[len(ids)-1] != ev.DeviceID {
			batches[index].DeviceIDs = append(ids, ev.DeviceID)
		}
	}
	return batches
}

func EvaluatePyroHoldsAt(p *PreparedShow, tMs int64) map[string]map[string]any {
	holds := make(map[string]map[string]any)
	for _, ev := range p.PyroEvents {
		if ev.TimeMs > tMs {
			break
		}
		switch ev.Action {
		case "hold_on":
			holds[ev.DeviceID] = ev.Patch
		case "hold_off":
			delete(holds, ev.DeviceID)
		}
	}
	return holds
}

func EvaluatePyroCuesAt(p *PreparedShow, tMs int64) map[string]PyroCueState {
	if len(p.PyroEvents) == 0 {
		return nil
	}
	cues := make(map[string]PyroCueState)
	for id, patch := range EvaluatePyroHoldsAt(p, tMs) {
		cues[id] = PyroCueState{
			Active: true,
			Mode:   "hold",
			Patch:  patch,
		}
	}
	first := sort.Search(len(p.PyroEvents), func(i int) bool { return p.PyroEvents[i].TimeMs >= tMs-350 })
	for _, ev := range p.PyroEvents[first:] {
		if ev.TimeMs > tMs {
			break
		}
		if ev.Action == "fire" {
			cues[ev.DeviceID] = PyroCueState{
				Active:    true,
				Mode:      "fire",
				TriggerID: ev.TimeMs,
				Patch:     ev.Patch,
			}
		}
	}
	return cues
}

func EvaluatePyroActiveAt(p *PreparedShow, tMs int64) map[string]bool {
	cues := EvaluatePyroCuesAt(p, tMs)
	if len(cues) == 0 {
		return nil
	}
	active := make(map[string]bool, len(cues))
	for id, cue := range cues {
		if cue.Active {
			active[id] = true
		}
	}
	return active
}
