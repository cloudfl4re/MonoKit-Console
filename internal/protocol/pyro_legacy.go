package protocol

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
)

func NormalizePyroKind(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "flame_jet", "flame":
		return "flame_jet"
	case "triple_flame_jet", "triple_flame", "triple":
		return "triple_flame_jet"
	case "spark_fountain", "spark":
		return "spark_fountain"
	case "smoke_jet", "smoke":
		return "smoke_jet"
	case "firework_launcher", "firework":
		return "firework_launcher"
	case "confetti_cannon", "confetti":
		return "confetti_cannon"
	default:
		return strings.TrimSpace(raw)
	}
}

func NormalizePyroShape(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "sphere", "willow", "ring", "random":
		return strings.ToLower(strings.TrimSpace(raw))
	case "small_ball", "large_ball", "burst":
		return "sphere"
	case "star", "creeper":
		return "willow"
	default:
		return "random"
	}
}

func DefaultPyroSettings(kind string) PyroSettings {
	s := PyroSettings{
		Length:      6.0,
		Duration:    0.4,
		Diameter:    20.0,
		Color:       "random",
		Shape:       "random",
		Width:       2.4,
		Dissipation: 1.5,
		Light:       100,
		Density:     100,
		Spread:      28.0,
		Fall:        7.0,
		Linger:      8.0,
	}
	switch NormalizePyroKind(kind) {
	case "firework_launcher":
		s.Length = 32.0
		s.Duration = 0.4
	case "smoke_jet":
		s.Length = 10.0
		s.Duration = 0.6
	case "confetti_cannon":
		s.Length = 12.0
		s.Duration = 0.35
	case "spark_fountain":
		s.Length = 5.0
		s.Duration = 1.0
	}
	return s
}

func parseFlexibleFloat(raw json.RawMessage) (float64, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return 0, false
	}
	var f float64
	if err := json.Unmarshal(trimmed, &f); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return f, true
	}
	var s string
	if err := json.Unmarshal(trimmed, &s); err == nil {
		if parsed, err := strconv.ParseFloat(strings.TrimSpace(s), 64); err == nil && !math.IsNaN(parsed) && !math.IsInf(parsed, 0) {
			return parsed, true
		}
	}
	return 0, false
}

func parseFlexibleInt(raw json.RawMessage) (int, bool) {
	f, ok := parseFlexibleFloat(raw)
	if !ok {
		return 0, false
	}
	return int(math.Round(f)), true
}

func parseFlexibleString(raw json.RawMessage) (string, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "", false
	}
	var s string
	if err := json.Unmarshal(trimmed, &s); err == nil {
		return s, true
	}
	return "", false
}

func parseFlexibleBool(raw json.RawMessage) (bool, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return false, false
	}
	var b bool
	if err := json.Unmarshal(trimmed, &b); err == nil {
		return b, true
	}
	return false, false
}

func parseLegacyColor(raw json.RawMessage) (string, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "", false
	}
	if s, ok := parseFlexibleString(trimmed); ok {
		clean := strings.TrimSpace(s)
		if clean == "" || strings.EqualFold(clean, "random") {
			return "random", true
		}
		clean = strings.TrimPrefix(strings.TrimPrefix(clean, "#"), "0x")
		clean = strings.TrimPrefix(clean, "0X")
		if v, err := strconv.ParseUint(clean, 16, 32); err == nil {
			return fmt.Sprintf("%06X", v&0xFFFFFF), true
		}
		if v, err := strconv.ParseInt(clean, 10, 64); err == nil {
			if v < 0 {
				return "random", true
			}
			return fmt.Sprintf("%06X", uint64(v)&0xFFFFFF), true
		}
		return "random", true
	}
	if n, ok := parseFlexibleInt(trimmed); ok {
		if n < 0 {
			return "random", true
		}
		return fmt.Sprintf("%06X", uint64(n)&0xFFFFFF), true
	}
	return "", false
}

func parseFlexibleGroups(raw json.RawMessage) []string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return []string{}
	}
	var list []string
	if err := json.Unmarshal(trimmed, &list); err == nil {
		if list == nil {
			return []string{}
		}
		out := make([]string, 0, len(list))
		for _, g := range list {
			if g = strings.TrimSpace(g); g != "" {
				out = append(out, g)
			}
		}
		return out
	}
	if single, ok := parseFlexibleString(trimmed); ok {
		if single = strings.TrimSpace(single); single != "" {
			return []string{single}
		}
	}
	return []string{}
}

func decodeLegacyPyroDevice(raw json.RawMessage) (PyroDevice, bool) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || len(fields) == 0 {
		return PyroDevice{}, false
	}
	id, _ := parseFlexibleString(fields["id"])
	id = strings.TrimSpace(id)
	if id == "" {
		return PyroDevice{}, false
	}
	rawKind, _ := parseFlexibleString(fields["kind"])
	kind := NormalizePyroKind(rawKind)
	if !IsPyroKind(kind) {
		return PyroDevice{}, false
	}

	name, _ := parseFlexibleString(fields["name"])
	stageID, _ := parseFlexibleString(fields["stageId"])
	stageID = strings.TrimSpace(stageID)
	dim, _ := parseFlexibleString(fields["dimension"])
	if dim == "" {
		dim, _ = parseFlexibleString(fields["world"])
	}
	x, _ := parseFlexibleInt(fields["x"])
	y, _ := parseFlexibleInt(fields["y"])
	z, _ := parseFlexibleInt(fields["z"])
	loaded, hasLoaded := parseFlexibleBool(fields["loaded"])
	if !hasLoaded {
		loaded = true
	}
	active, _ := parseFlexibleBool(fields["active"])

	mount, _ := parseFlexibleString(fields["mount"])
	facing, _ := parseFlexibleString(fields["facing"])
	var yawPtr, tiltPtr *float64
	if v, ok := parseFlexibleFloat(fields["yaw"]); ok {
		yawPtr = &v
	}
	if v, ok := parseFlexibleFloat(fields["tilt"]); ok {
		tiltPtr = &v
	}

	settings := DefaultPyroSettings(kind)
	if rawSettings, ok := fields["settings"]; ok && len(bytes.TrimSpace(rawSettings)) > 0 {
		var sm map[string]json.RawMessage
		if err := json.Unmarshal(rawSettings, &sm); err == nil && len(sm) > 0 {
			if v, ok := parseFlexibleFloat(sm["length"]); ok {
				settings.Length = v
			}
			if v, ok := parseFlexibleFloat(sm["duration"]); ok {
				settings.Duration = v
			} else if ticks, ok := parseFlexibleFloat(sm["ticks"]); ok {
				settings.Duration = ticks / 20.0
			}
			if v, ok := parseFlexibleFloat(sm["diameter"]); ok {
				settings.Diameter = v
			}
			if c, ok := parseLegacyColor(sm["color"]); ok {
				settings.Color = c
			}
			if sh, ok := parseFlexibleString(sm["shape"]); ok {
				settings.Shape = NormalizePyroShape(sh)
			}
			if v, ok := parseFlexibleFloat(sm["width"]); ok {
				settings.Width = v
			}
			if v, ok := parseFlexibleFloat(sm["dissipation"]); ok {
				settings.Dissipation = v
			} else if ticks, ok := parseFlexibleFloat(sm["dissipationTicks"]); ok {
				settings.Dissipation = ticks / 20.0
			}
			if v, ok := parseFlexibleInt(sm["light"]); ok {
				settings.Light = v
			}
			if v, ok := parseFlexibleInt(sm["density"]); ok {
				settings.Density = v
			}
			if v, ok := parseFlexibleFloat(sm["spread"]); ok {
				settings.Spread = v
			}
			if v, ok := parseFlexibleFloat(sm["fall"]); ok {
				settings.Fall = v
			} else if ticks, ok := parseFlexibleFloat(sm["fallTicks"]); ok {
				settings.Fall = ticks / 20.0
			}
			if v, ok := parseFlexibleFloat(sm["linger"]); ok {
				settings.Linger = v
			} else if ticks, ok := parseFlexibleFloat(sm["lingerTicks"]); ok {
				settings.Linger = ticks / 20.0
			}
			// Legacy plugins may nest mount/facing/yaw/tilt inside settings.
			if mount == "" {
				mount, _ = parseFlexibleString(sm["mount"])
			}
			if facing == "" {
				facing, _ = parseFlexibleString(sm["facing"])
			}
			if yawPtr == nil {
				if v, ok := parseFlexibleFloat(sm["yaw"]); ok {
					yawPtr = &v
				}
			}
			if tiltPtr == nil {
				if v, ok := parseFlexibleFloat(sm["tilt"]); ok {
					tiltPtr = &v
				}
			}
		}
	}

	return PyroDevice{
		ID:        id,
		Name:      name,
		Kind:      kind,
		StageID:   stageID,
		Groups:    parseFlexibleGroups(fields["groups"]),
		Dimension: dim,
		X:         x,
		Y:         y,
		Z:         z,
		Mount:     strings.ToLower(strings.TrimSpace(mount)),
		Facing:    strings.ToLower(strings.TrimSpace(facing)),
		Yaw:       yawPtr,
		Tilt:      tiltPtr,
		Loaded:    loaded,
		Active:    active,
		Settings:  settings,
	}, true
}

func decodeLegacyPyroChannels(raw json.RawMessage) map[string]map[string]PyroChannelState {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	var nested map[string]map[string]PyroChannelState
	if err := json.Unmarshal(trimmed, &nested); err == nil && len(nested) > 0 {
		out := make(map[string]map[string]PyroChannelState, len(nested))
		for stageID, kinds := range nested {
			if len(kinds) == 0 {
				continue
			}
			normKinds := make(map[string]PyroChannelState, len(kinds))
			for kind, ch := range kinds {
				normKinds[NormalizePyroKind(kind)] = ch
			}
			out[stageID] = normKinds
		}
		if len(out) > 0 {
			return out
		}
	}
	// Legacy single-stage flat map: { "flame_jet": { ... } }
	var flat map[string]PyroChannelState
	if err := json.Unmarshal(trimmed, &flat); err == nil && len(flat) > 0 {
		normKinds := make(map[string]PyroChannelState, len(flat))
		for kind, ch := range flat {
			normKinds[NormalizePyroKind(kind)] = ch
		}
		return map[string]map[string]PyroChannelState{"": normKinds}
	}
	return nil
}

// DecodeSnapshot tolerantly parses a WebSocket snapshot, preserving legacy
// MonoKit/MonoPyro payloads where pyroDevices may omit stageId, mount/facing/yaw/tilt,
// newer settings fields, or pyroAvailable, and ensuring malformed legacy pyro entries
// never discard the rest of the snapshot.
func DecodeSnapshot(payload []byte) (Snapshot, error) {
	type snapshotWire struct {
		Shows            []ServerShow                          `json:"shows"`
		Type             string                                `json:"type"`
		Version          int                                   `json:"version"`
		Revision         int64                                 `json:"revision"`
		WebStatus        string                                `json:"webStatus"`
		UdpPort          int                                   `json:"udpPort"`
		Fixtures         []Fixture                             `json:"fixtures"`
		PyroAvailable    bool                                  `json:"pyroAvailable,omitempty"`
		PyroDevices      []json.RawMessage                     `json:"pyroDevices,omitempty"`
		PyroChannels     json.RawMessage                       `json:"pyroChannels,omitempty"`
		Stages           []StageInfo                           `json:"stages"`
		Controllers      map[string]ControllerState            `json:"controllers"`
		StageControllers map[string]map[string]ControllerState `json:"stageControllers"`
		Groups           []GroupInfo                           `json:"groups"`
		Scenes           []SceneSummary                        `json:"scenes"`
		Clients          []ClientInfo                          `json:"clients"`
		Players          []PlayerPos                           `json:"players"`
	}

	var wire snapshotWire
	if err := json.Unmarshal(payload, &wire); err != nil {
		return Snapshot{}, err
	}

	var devices []PyroDevice
	if len(wire.PyroDevices) > 0 {
		devices = make([]PyroDevice, 0, len(wire.PyroDevices))
		for _, raw := range wire.PyroDevices {
			if dev, ok := decodeLegacyPyroDevice(raw); ok {
				devices = append(devices, dev)
			}
		}
	}
	channels := decodeLegacyPyroChannels(wire.PyroChannels)
	pyroAvailable := wire.PyroAvailable || len(devices) > 0 || len(channels) > 0

	return Snapshot{
		Shows:            wire.Shows,
		Type:             wire.Type,
		Version:          wire.Version,
		Revision:         wire.Revision,
		WebStatus:        wire.WebStatus,
		UdpPort:          wire.UdpPort,
		Fixtures:         wire.Fixtures,
		PyroAvailable:    pyroAvailable,
		PyroDevices:      devices,
		PyroChannels:     channels,
		Stages:           wire.Stages,
		Controllers:      wire.Controllers,
		StageControllers: wire.StageControllers,
		Groups:           wire.Groups,
		Scenes:           wire.Scenes,
		Clients:          wire.Clients,
		Players:          wire.Players,
	}, nil
}
