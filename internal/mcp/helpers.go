package mcp

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"monokit-console/internal/protocol"
	"monokit-console/internal/show"
)

var validFixtureKinds = map[string]bool{
	"profile": true,
	"laser":   true,
	"q7":      true,
	"line":    true,
	"follow":  true,
}

func rejectPyroDirections(raw json.RawMessage) error {
	var obj any
	if err := decodeArgs(raw, &obj); err != nil {
		return err
	}
	var check func(any) error
	check = func(value any) error {
		switch v := value.(type) {
		case map[string]any:
			for key, child := range v {
				switch strings.ToLower(strings.TrimSpace(key)) {
				case "yaw", "tilt", "mount", "facing", "pan", "movement":
					return fmt.Errorf("MonoPyro forbids %q: 方向与安装方式仅在游戏内调整，控制台已锁定防误触", key)
				}
				if err := check(child); err != nil {
					return err
				}
			}
		case []any:
			for _, child := range v {
				if err := check(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return check(obj)
}

var pyroShapes = []string{"random", "small_ball", "large_ball", "star", "burst", "creeper"}

var pyroRanges = map[string][2]float64{
	"length": {1, 96}, "duration": {0.1, 2}, "diameter": {4, 48}, "width": {0.8, 6},
	"dissipation": {0.5, 3}, "light": {0, 200}, "density": {0, 200}, "spread": {10, 60},
	"fall": {3, 12}, "linger": {0, 30},
}

var pyroSpecs = map[string]struct {
	length [2]float64
	fields []string
}{
	"flame_jet":         {[2]float64{1, 20}, []string{"duration", "light"}},
	"triple_flame_jet":  {[2]float64{1, 20}, []string{"duration", "light", "spread"}},
	"spark_fountain":    {[2]float64{1, 12}, []string{"duration", "light", "density", "color"}},
	"smoke_jet":         {[2]float64{2, 24}, []string{"duration", "width", "dissipation", "density", "color"}},
	"firework_launcher": {[2]float64{8, 96}, []string{"diameter", "shape", "color"}},
	"confetti_cannon":   {[2]float64{3, 32}, []string{"duration", "density", "spread", "fall", "linger", "color"}},
}

func pyroPatchSchema() map[string]any {
	props := map[string]any{
		"shape": propString("Firework shape", pyroShapes...),
		"color": map[string]any{"type": "string", "pattern": "^(random|[A-F0-9]{6})$"},
	}
	for field, bounds := range pyroRanges {
		typ := "number"
		if field == "light" || field == "density" {
			typ = "integer"
		}
		props[field] = map[string]any{"type": typ, "minimum": bounds[0], "maximum": bounds[1]}
	}
	props["length"].(map[string]any)["description"] = "Flame 1..20, sparks 1..12, smoke 2..24, fireworks 8..96, confetti 3..32"
	return map[string]any{"type": "object", "properties": props, "additionalProperties": false}
}

func decodePyroPatch(raw json.RawMessage) (*protocol.PyroPatch, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	if err := rejectPyroDirections(raw); err != nil {
		return nil, err
	}
	var patch protocol.PyroPatch
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&patch); err != nil {
		return nil, fmt.Errorf("invalid pyro patch: %w", err)
	}
	return &patch, validatePyroPatch("", &patch)
}

func validatePyroPatch(kind string, patch *protocol.PyroPatch) error {
	spec, known := pyroSpecs[kind]
	if kind != "" && !known {
		return fmt.Errorf("unknown MonoPyro kind %q", kind)
	}
	for field, value := range patch.ToWireMap() {
		if known && field != "length" && !slices.Contains(spec.fields, field) {
			return fmt.Errorf("%s does not support %s", kind, field)
		}
		var number float64
		switch v := value.(type) {
		case string:
			if field == "shape" && !slices.Contains(pyroShapes, v) {
				return fmt.Errorf("invalid firework shape %q", v)
			}
			if field == "color" && v != "random" {
				if _, err := hex.DecodeString(v); err != nil || len(v) != 6 || strings.ToUpper(v) != v {
					return fmt.Errorf("color must be random or six uppercase hex digits")
				}
			}
			continue
		case int:
			number = float64(v)
		case float64:
			number = v
		}
		bounds := pyroRanges[field]
		if known && field == "length" {
			bounds = spec.length
		}
		if number < bounds[0] || number > bounds[1] {
			return fmt.Errorf("%s must be within %g..%g", field, bounds[0], bounds[1])
		}
	}
	return nil
}

var validMovements = map[string]bool{
	"STATIC":      true,
	"SWING_YAW":   true,
	"SWING_PITCH": true,
	"ROTATE":      true,
}

var validColorModes = map[string]bool{
	"MANUAL":       true,
	"HSV_GRADIENT": true,
}

var validFlowDirs = map[string]bool{
	"FORWARD":    true,
	"REVERSE":    true,
	"CENTER_OUT": true,
	"CENTER_IN":  true,
}

var validEasings = map[string]bool{
	"linear":    true,
	"easeIn":    true,
	"easeOut":   true,
	"easeInOut": true,
	"step":      true,
}

var validMounts = map[string]bool{
	"floor":   true,
	"wall":    true,
	"ceiling": true,
}

var validSlots = map[string]bool{
	"bottom": true,
	"middle": true,
	"top":    true,
}

func parseColorValue(raw any) (int, error) {
	switch v := raw.(type) {
	case float64:
		n := int(math.Round(v))
		if n < 0 {
			n = 0
		} else if n > 0xFFFFFF {
			n = 0xFFFFFF
		}
		return n, nil
	case int:
		if v < 0 {
			v = 0
		} else if v > 0xFFFFFF {
			v = 0xFFFFFF
		}
		return v, nil
	case json.Number:
		i64, err := v.Int64()
		if err != nil {
			f, fErr := v.Float64()
			if fErr != nil {
				return 0, fmt.Errorf("invalid color number: %v", raw)
			}
			i64 = int64(math.Round(f))
		}
		if i64 < 0 {
			i64 = 0
		} else if i64 > 0xFFFFFF {
			i64 = 0xFFFFFF
		}
		return int(i64), nil
	case string:
		s := strings.TrimSpace(v)
		s = strings.TrimPrefix(s, "#")
		s = strings.TrimPrefix(s, "0x")
		s = strings.TrimPrefix(s, "0X")
		if len(s) == 3 {
			s = string([]byte{s[0], s[0], s[1], s[1], s[2], s[2]})
		}
		if len(s) != 6 {
			return 0, fmt.Errorf("invalid hex color %q, expected #RRGGBB or integer 0..16777215", v)
		}
		parsed, err := strconv.ParseUint(s, 16, 32)
		if err != nil {
			return 0, fmt.Errorf("invalid hex color %q: %w", v, err)
		}
		return int(parsed & 0xFFFFFF), nil
	default:
		return 0, fmt.Errorf("invalid color type %T", raw)
	}
}

func formatHexColor(c int) string {
	return fmt.Sprintf("#%06X", c&0xFFFFFF)
}

type fixtureFilter struct {
	StageID      string `json:"stageId,omitempty"`
	Kind         string `json:"kind,omitempty"`
	Group        string `json:"group,omitempty"`
	NameContains string `json:"nameContains,omitempty"`
	EnabledOnly  bool   `json:"enabledOnly,omitempty"`
	All          bool   `json:"all,omitempty"`
}

func selectLiveFixtures(snap *protocol.Snapshot, ids []string, filter *fixtureFilter, stageID string) []protocol.Fixture {
	if snap == nil {
		return nil
	}
	if len(ids) > 0 {
		want := make(map[string]bool, len(ids))
		for _, id := range ids {
			trimmed := strings.TrimSpace(id)
			if trimmed != "" {
				want[trimmed] = true
			}
		}
		var out []protocol.Fixture
		for _, f := range snap.Fixtures {
			if want[f.ID] {
				out = append(out, f)
			}
		}
		return out
	}

	effStage := strings.TrimSpace(stageID)
	var kind, group, nameSub string
	var enabledOnly bool
	if filter != nil {
		if strings.TrimSpace(filter.StageID) != "" {
			effStage = strings.TrimSpace(filter.StageID)
		}
		kind = strings.ToLower(strings.TrimSpace(filter.Kind))
		group = strings.TrimSpace(filter.Group)
		nameSub = strings.ToLower(strings.TrimSpace(filter.NameContains))
		enabledOnly = filter.EnabledOnly
	}
	hasFilter := effStage != "" || kind != "" || group != "" || nameSub != "" || enabledOnly || (filter != nil && filter.All)
	if !hasFilter {
		return nil
	}
	var out []protocol.Fixture
	for _, f := range snap.Fixtures {
		if effStage != "" && f.StageID != effStage {
			continue
		}
		if kind != "" && strings.ToLower(f.Kind) != kind {
			continue
		}
		if group != "" && !strings.EqualFold(f.Group, group) {
			continue
		}
		if nameSub != "" && !strings.Contains(strings.ToLower(f.Name), nameSub) && !strings.Contains(strings.ToLower(f.ID), nameSub) {
			continue
		}
		if enabledOnly && !f.State.Enabled {
			continue
		}
		out = append(out, f)
	}
	return out
}

func resolveDefaultStageID(snap *protocol.Snapshot, explicit string) string {
	if s := strings.TrimSpace(explicit); s != "" {
		return s
	}
	if snap != nil && len(snap.Stages) > 0 {
		return snap.Stages[0].ID
	}
	return ""
}

func groupFixtureIDsByStage(fixtures []protocol.Fixture, fallbackStage string) map[string][]string {
	byStage := make(map[string][]string)
	for _, f := range fixtures {
		sid := f.StageID
		if sid == "" {
			sid = fallbackStage
		}
		byStage[sid] = append(byStage[sid], f.ID)
	}
	return byStage
}

var topLevelEffectKeys = map[string]bool{
	"movement":      true,
	"amplitude":     true,
	"freq":          true,
	"rotateSpeed":   true,
	"colorMode":     true,
	"hsvSpeed":      true,
	"phase":         true,
	"saturation":    true,
	"value":         true,
	"strobe":        true,
	"strobeTicks":   true,
	"breathe":       true,
	"breathePeriod": true,
	"flow":          true,
	"flowDirection": true,
	"flowSpeed":     true,
	"flowWidth":     true,
	"flowGap":       true,
}

func normalizeLivePatch(raw map[string]any) (map[string]any, error) {
	if len(raw) == 0 {
		return nil, fmt.Errorf("patch must not be empty")
	}
	out := make(map[string]any, len(raw))
	effect := make(map[string]any)
	if existingEff, ok := raw["effect"].(map[string]any); ok {
		for k, v := range existingEff {
			effect[k] = v
		}
	}

	for k, v := range raw {
		if k == "effect" {
			continue
		}
		if topLevelEffectKeys[k] {
			effect[k] = v
			continue
		}
		if k == "color" {
			c, err := parseColorValue(v)
			if err != nil {
				return nil, err
			}
			out["color"] = c
			continue
		}
		out[k] = v
	}

	if mv, ok := effect["movement"].(string); ok {
		upper := strings.ToUpper(strings.TrimSpace(mv))
		if !validMovements[upper] {
			return nil, fmt.Errorf("invalid movement %q, expected STATIC|SWING_YAW|SWING_PITCH|ROTATE", mv)
		}
		effect["movement"] = upper
	}
	if cm, ok := effect["colorMode"].(string); ok {
		upper := strings.ToUpper(strings.TrimSpace(cm))
		if !validColorModes[upper] {
			return nil, fmt.Errorf("invalid colorMode %q, expected MANUAL|HSV_GRADIENT", cm)
		}
		effect["colorMode"] = upper
	}
	if fd, ok := effect["flowDirection"].(string); ok {
		upper := strings.ToUpper(strings.TrimSpace(fd))
		if !validFlowDirs[upper] {
			return nil, fmt.Errorf("invalid flowDirection %q, expected FORWARD|REVERSE|CENTER_OUT|CENTER_IN", fd)
		}
		effect["flowDirection"] = upper
	}

	if len(effect) > 0 {
		out["effect"] = effect
	}
	return out, nil
}

func decodeFlexibleCuePatch(raw json.RawMessage) (*show.CuePatch, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil, err
	}
	if len(obj) == 0 {
		return &show.CuePatch{}, nil
	}
	if eff, ok := obj["effect"].(map[string]any); ok {
		for k, v := range eff {
			if _, exists := obj[k]; !exists {
				obj[k] = v
			}
		}
		delete(obj, "effect")
	}
	if cRaw, ok := obj["color"]; ok && cRaw != nil {
		c, err := parseColorValue(cRaw)
		if err != nil {
			return nil, err
		}
		obj["color"] = c
	}
	if mv, ok := obj["movement"].(string); ok {
		upper := strings.ToUpper(strings.TrimSpace(mv))
		if !validMovements[upper] {
			return nil, fmt.Errorf("invalid movement %q", mv)
		}
		obj["movement"] = upper
	}
	if cm, ok := obj["colorMode"].(string); ok {
		upper := strings.ToUpper(strings.TrimSpace(cm))
		if !validColorModes[upper] {
			return nil, fmt.Errorf("invalid colorMode %q", cm)
		}
		obj["colorMode"] = upper
	}
	if fd, ok := obj["flowDirection"].(string); ok {
		upper := strings.ToUpper(strings.TrimSpace(fd))
		if !validFlowDirs[upper] {
			return nil, fmt.Errorf("invalid flowDirection %q", fd)
		}
		obj["flowDirection"] = upper
	}
	reEncoded, err := json.Marshal(obj)
	if err != nil {
		return nil, err
	}
	var patch show.CuePatch
	if err := json.Unmarshal(reEncoded, &patch); err != nil {
		return nil, err
	}
	return &patch, nil
}

func fixtureFilterSchema(desc string) map[string]any {
	return map[string]any{
		"type":        "object",
		"description": desc,
		"properties": map[string]any{
			"stageId":      propString("Filter by stage ID"),
			"kind":         propString("Filter by fixture kind", "profile", "laser", "q7", "line", "follow"),
			"group":        propString("Filter by fixture group name"),
			"nameContains": propString("Case-insensitive substring match against fixture name or ID"),
			"enabledOnly":  propBool("Only match currently enabled fixtures"),
			"all":          propBool("Set true to select all live fixtures when no other filter is specified"),
		},
	}
}

func cuePatchSchema(desc string) map[string]any {
	return map[string]any{
		"type":        "object",
		"description": desc,
		"properties": map[string]any{
			"enabled":       propBool("Turn fixture on/off"),
			"color":         map[string]any{"description": "RGB color as integer (0..16777215) or hex string like '#FF4400'"},
			"intensity":     propNumber("Brightness 0.0..1.0"),
			"pan":           propNumber("Horizontal angle in degrees (-180..180)"),
			"tilt":          propNumber("Vertical pitch angle in degrees (-90..90)"),
			"angle":         propNumber("Beam spread angle in degrees (0.1..90)"),
			"length":        propNumber("Beam length in blocks (1..64)"),
			"beamCount":     propInt("Laser beam count (1..32)"),
			"fanAngle":      propNumber("Laser fan angle in degrees (0..180)"),
			"fanRoll":       propNumber("Laser fan roll angle in degrees (-360..360)"),
			"thickness":     propNumber("Laser line thickness (0.005..2.0)"),
			"laserSheet":    propBool("Laser sheet mode (true = sheet, false = separated beams)"),
			"followTarget":  propString("Follow light player target name (empty string clears target)"),
			"movement":      propString("Movement effect mode", "STATIC", "SWING_YAW", "SWING_PITCH", "ROTATE"),
			"amplitude":     propNumber("Movement swing/cone amplitude (0..180)"),
			"freq":          propNumber("Swing frequency (0..6.283)"),
			"rotateSpeed":   propNumber("Rotation speed (-45..45)"),
			"colorMode":     propString("Color mode", "MANUAL", "HSV_GRADIENT"),
			"hsvSpeed":      propNumber("HSV hue gradient speed (0..60)"),
			"phase":         propNumber("HSV hue starting phase (0..360)"),
			"saturation":    propNumber("HSV saturation (0..1)"),
			"value":         propNumber("HSV brightness value (0..1)"),
			"strobe":        propBool("Enable strobe effect"),
			"strobeTicks":   propInt("Strobe half-period in ticks (1..100)"),
			"breathe":       propBool("Enable breathe effect"),
			"breathePeriod": propNumber("Breathe cycle period in seconds (0.3..20)"),
			"flow":          propBool("Enable flow wave effect"),
			"flowDirection": propString("Flow direction", "FORWARD", "REVERSE", "CENTER_OUT", "CENTER_IN"),
			"flowSpeed":     propNumber("Flow speed (0.5..20)"),
			"flowWidth":     propNumber("Flow bright segment width (1..12)"),
			"flowGap":       propNumber("Flow dark segment gap (0.5..12)"),
			"staggerTicks":  propInt("Per-fixture stagger delay in ticks (0..40, show clips only)"),
		},
	}
}
