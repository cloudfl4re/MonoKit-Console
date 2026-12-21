package mcp

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"time"

	"monokit-console/internal/protocol"
)

var pyroModes = []string{"hold", "forward", "reverse", "center_out", "center_in"}

func (s *Server) registerPyroTools() {
	stage := propString("Stage ID")
	kind := propString("MonoPyro device kind", slices.Sorted(maps.Keys(pyroSpecs))...)
	ids := propStringArray("Bound MonoPyro device IDs on the selected stage")
	patch := pyroPatchSchema()
	register := func(name, op, description string, fields map[string]any, required ...string) {
		schema := objectSchema(fields, required...)
		schema["additionalProperties"] = false
		s.registerTool(ToolDefinition{Name: name, Description: description, InputSchema: schema}, func(raw json.RawMessage) CallToolResult {
			if err := rejectPyroDirections(raw); err != nil {
				return errResult("%v", err)
			}
			var args map[string]json.RawMessage
			if err := decodeArgs(raw, &args); err != nil {
				return errResult("invalid arguments: %v", err)
			}
			for field := range args {
				if _, ok := fields[field]; !ok {
					return errResult("unsupported %s argument %q", name, field)
				}
			}
			for _, field := range required {
				if v := args[field]; len(v) == 0 || string(v) == "null" {
					return errResult("%s requires %s", name, field)
				}
			}
			return s.callPyro(op, raw)
		})
	}
	register("pyro_list", "", "List bound MonoPyro devices, settings, channel states and online players.",
		map[string]any{"stageId": stage, "kind": kind, "group": propString("Group name")})
	register("pyro_patch", "pyro.patch", "Change only the supported settings of selected MonoPyro devices.",
		map[string]any{"stageId": stage, "ids": ids, "patch": patch}, "stageId", "ids", "patch")
	register("pyro_fire", "pyro.fire", "Fire selected MonoPyro devices once.",
		map[string]any{"stageId": stage, "ids": ids, "patch": patch}, "stageId", "ids")
	register("pyro_hold", "pyro.hold", "Start or release a sustained effect on the selected devices.",
		map[string]any{"stageId": stage, "ids": ids, "active": propBool("True to hold, false to release"), "patch": patch},
		"stageId", "ids", "active")
	register("pyro_perform", "pyro.perform", "Control a stage channel. Use stop_all without kind for an emergency stop.",
		map[string]any{"stageId": stage, "kind": kind,
			"op":   propString("Operation", "fire", "start", "loop", "stop", "stop_all"),
			"mode": propString("Required for start", pyroModes...), "enabled": propBool("Required for loop")},
		"stageId", "op")
	register("pyro_timing", "pyro.timing", "Set speed (1..40), gap (1..200 ticks) or firework repeat (5..200 ticks).",
		map[string]any{"stageId": stage, "kind": kind, "op": propString("Parameter", "speed", "gap", "repeat"), "value": propInt("Timing value")},
		"stageId", "kind", "op", "value")
	register("pyro_give_binder", "pyro.giveBinder", "Give an online player a MonoPyro stage binder.",
		map[string]any{"stageId": stage, "player": propString("Online player ID")}, "stageId", "player")
}

func (s *Server) callPyro(op string, raw json.RawMessage) CallToolResult {
	var a struct {
		StageID string          `json:"stageId"`
		Kind    string          `json:"kind"`
		Group   string          `json:"group"`
		IDs     []string        `json:"ids"`
		Patch   json.RawMessage `json:"patch"`
		Active  bool            `json:"active"`
		Op      string          `json:"op"`
		Mode    string          `json:"mode"`
		Enabled *bool           `json:"enabled"`
		Value   int             `json:"value"`
		Player  string          `json:"player"`
	}
	if err := decodeArgs(raw, &a); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	if a.Kind != "" && !protocol.IsPyroKind(a.Kind) {
		return errResult("invalid MonoPyro kind %q", a.Kind)
	}
	patch, err := decodePyroPatch(a.Patch)
	if err != nil {
		return errResult("%v", err)
	}
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	snap := ws.Snapshot()
	if snap == nil || ws.Status().WsState != "connected" {
		return errResult("connect to a MonoKit server first")
	}
	if op == "" {
		devices := make([]protocol.PyroDevice, 0)
		for _, d := range snap.PyroDevices {
			if (a.StageID == "" || d.StageID == a.StageID) && (a.Kind == "" || d.Kind == a.Kind) &&
				(a.Group == "" || slices.Contains(d.Groups, a.Group)) {
				devices = append(devices, d)
			}
		}
		return okResult(map[string]any{"pyroAvailable": snap.PyroAvailable, "pyroDevices": devices,
			"pyroChannels": snap.PyroChannels, "stages": snap.Stages, "players": snap.Players})
	}
	if !snap.PyroAvailable || strings.TrimSpace(a.StageID) == "" {
		return errResult("MonoPyro and a stageId are required")
	}
	data := map[string]any{"stageId": a.StageID}
	switch op {
	case "pyro.patch", "pyro.fire", "pyro.hold":
		if len(a.IDs) == 0 {
			return errResult("ids must not be empty")
		}
		kinds := make(map[string]string)
		for _, d := range snap.PyroDevices {
			if d.StageID == a.StageID {
				kinds[d.ID] = d.Kind
			}
		}
		for _, id := range a.IDs {
			kind, found := kinds[id]
			if !found {
				return errResult("unknown or duplicate device %q on stage %q", id, a.StageID)
			}
			delete(kinds, id)
			if err := validatePyroPatch(kind, patch); err != nil {
				return errResult("%v", err)
			}
		}
		data["ids"] = a.IDs
		if fields := patch.ToWireMap(); len(fields) > 0 {
			data["patch"] = fields
		} else if op == "pyro.patch" {
			return errResult("patch must not be empty")
		}
		if op == "pyro.hold" {
			data["active"] = a.Active
		}
	case "pyro.perform":
		if a.Op != "stop_all" {
			if a.Kind == "" {
				return errResult("kind is required for a channel operation")
			}
			data["kind"] = a.Kind
		}
		data["op"] = a.Op
		switch a.Op {
		case "start":
			if !slices.Contains(pyroModes, a.Mode) {
				return errResult("invalid start mode %q", a.Mode)
			}
			data["mode"] = a.Mode
		case "loop":
			if a.Enabled == nil {
				return errResult("loop requires enabled")
			}
			data["enabled"] = *a.Enabled
		case "stop", "stop_all", "fire":
		default:
			return errResult("invalid pyro operation %q", a.Op)
		}
	case "pyro.timing":
		bounds, ok := map[string][2]int{"speed": {1, 40}, "gap": {1, 200}, "repeat": {5, 200}}[a.Op]
		if !ok || a.Kind == "" || a.Value < bounds[0] || a.Value > bounds[1] || (a.Op == "repeat" && a.Kind != "firework_launcher") {
			return errResult("invalid %s timing %q=%d", a.Kind, a.Op, a.Value)
		}
		data["kind"], data["op"], data["value"] = a.Kind, a.Op, a.Value
	case "pyro.giveBinder":
		if !slices.ContainsFunc(snap.Players, func(p protocol.PlayerPos) bool { return p.ID == a.Player }) {
			return errResult("player %q is not online", a.Player)
		}
		data["player"] = a.Player
	}
	res, err := ws.SendOpTimeout(op, data, 4*time.Second)
	if err != nil {
		return errResult("%s: %v", op, err)
	}
	if !res.OK {
		return errResult("%s: %s", op, res.Message)
	}
	return okResult(res)
}
