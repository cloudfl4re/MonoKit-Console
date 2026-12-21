package mcp

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
)

func (s *Server) listResources() []ResourceDefinition {
	return []ResourceDefinition{
		{
			URI:         "monokit://status",
			Name:        "Console & Playback Status",
			Description: "Current WebSocket/UDP connection status, MCP server status, and show playback state.",
			MimeType:    "application/json",
		},
		{
			URI:         "monokit://snapshot",
			Name:        "Live Console Snapshot",
			Description: "Full live snapshot from the connected MonoKit server (fixtures, stages, groups, scenes, players, controllers).",
			MimeType:    "application/json",
		},
		{
			URI:         "monokit://shows",
			Name:        "Pre-compiled Show Projects",
			Description: "Summary list of all show projects in the local shows/ directory.",
			MimeType:    "application/json",
		},
		{
			URI:         "monokit://venues",
			Name:        "Exported 3D Venue Scenes",
			Description: "Summary list of exported 3D Minecraft venues in the local scenes/ directory.",
			MimeType:    "application/json",
		},
		{
			URI:         "monokit://reference/schema",
			Name:        "MonoKit Lighting Parameter Reference",
			Description: "Reference specification for fixture kinds, optical/laser/motion/effect ranges, easings, and live vs pre-compiled conventions.",
			MimeType:    "application/json",
		},
	}
}

func (s *Server) listResourceTemplates() []ResourceTemplate {
	return []ResourceTemplate{
		{
			URITemplate: "monokit://shows/{id}",
			Name:        "Show Project Document",
			Description: "Full JSON of a specific pre-compiled show project by ID.",
			MimeType:    "application/json",
		},
		{
			URITemplate: "monokit://venues/{name}",
			Name:        "Exported 3D Venue Fixtures",
			Description: "Bounds, origin, and 3D fixture layout of an exported venue scene by name.",
			MimeType:    "application/json",
		},
	}
}

func (s *Server) readResource(uri string) ([]ResourceContents, error) {
	switch uri {
	case "monokit://status":
		res := s.toolConsoleGetStatus(nil)
		return []ResourceContents{{URI: uri, MimeType: "application/json", Text: res.Content[0].Text}}, nil

	case "monokit://snapshot":
		var payload any = map[string]any{"connected": false, "snapshot": nil}
		if s.deps.WS != nil {
			payload = map[string]any{
				"connected": s.deps.WS.Status().WsState == "connected",
				"snapshot":  s.deps.WS.Snapshot(),
			}
		}
		raw, err := json.MarshalIndent(payload, "", "  ")
		if err != nil {
			return nil, err
		}
		return []ResourceContents{{URI: uri, MimeType: "application/json", Text: string(raw)}}, nil

	case "monokit://shows":
		res := s.toolShowListProjects(nil)
		return []ResourceContents{{URI: uri, MimeType: "application/json", Text: res.Content[0].Text}}, nil

	case "monokit://venues":
		res := s.toolVenueList(nil)
		return []ResourceContents{{URI: uri, MimeType: "application/json", Text: res.Content[0].Text}}, nil

	case "monokit://reference/schema":
		ref := map[string]any{
			"fixtureKinds": map[string]string{
				"profile": "Moving head spotlight (pan, tilt, angle, length, movement, color, effects)",
				"laser":   "Multi-beam / sheet laser (beamCount, fanAngle, fanRoll, thickness, laserSheet, pan, tilt, movement)",
				"q7":      "Q7 square wash panel (static orientation, color, intensity, breathe/strobe/flow, vertical)",
				"line":    "Linear LED bar (static orientation, color, intensity, breathe/strobe/flow, slot, vertical)",
				"follow":  "Player-tracking follow spotlight (followTarget player ID, color, intensity, angle, length)",
			},
			"parameterRanges": map[string]any{
				"color":         "0..16777215 (0xRRGGBB) or hex string '#RRGGBB'",
				"intensity":     "0.0..1.0",
				"pan":           "-180..180 degrees",
				"tilt":          "-90..90 degrees",
				"angle":         "0.1..90 degrees",
				"length":        "1..64 blocks",
				"beamCount":     "1..32 (laser)",
				"fanAngle":      "0..180 degrees (laser)",
				"fanRoll":       "-360..360 degrees (laser)",
				"thickness":     "0.005..2.0 (laser)",
				"amplitude":     "0..180 degrees",
				"freq":          "0..6.283 rad/tick",
				"rotateSpeed":   "-45..45 deg/tick",
				"hsvSpeed":      "0..60 deg/tick",
				"phase":         "0..360 degrees",
				"saturation":    "0..1",
				"value":         "0..1",
				"strobeTicks":   "1..100 (1 tick = 50ms)",
				"breathePeriod": "0.3..20.0 seconds",
				"flowSpeed":     "0.5..20.0",
				"flowWidth":     "1.0..12.0",
				"flowGap":       "0.5..12.0",
				"staggerTicks":  "0..40 (1 tick = 50ms)",
			},
			"enums": map[string][]string{
				"movement":      {"STATIC", "SWING_YAW", "SWING_PITCH", "ROTATE"},
				"colorMode":     {"MANUAL", "HSV_GRADIENT"},
				"flowDirection": {"FORWARD", "REVERSE", "CENTER_OUT", "CENTER_IN"},
				"easing":        {"linear", "easeIn", "easeOut", "easeInOut", "step"},
				"mount":         {"floor", "wall", "ceiling"},
				"slot":          {"bottom", "middle", "top"},
			},
		}
		raw, err := json.MarshalIndent(ref, "", "  ")
		if err != nil {
			return nil, err
		}
		return []ResourceContents{{URI: uri, MimeType: "application/json", Text: string(raw)}}, nil
	}

	if strings.HasPrefix(uri, "monokit://shows/") {
		rawID := strings.TrimPrefix(uri, "monokit://shows/")
		id, _ := url.PathUnescape(rawID)
		argBytes, _ := json.Marshal(map[string]any{"id": id})
		res := s.toolShowGetProject(argBytes)
		if res.IsError {
			return nil, simpleError(res.Content[0].Text)
		}
		return []ResourceContents{{URI: uri, MimeType: "application/json", Text: res.Content[0].Text}}, nil
	}

	if strings.HasPrefix(uri, "monokit://venues/") {
		rawName := strings.TrimPrefix(uri, "monokit://venues/")
		name, _ := url.PathUnescape(rawName)
		argBytes, _ := json.Marshal(map[string]any{"name": name})
		res := s.toolVenueGetFixtures(argBytes)
		if res.IsError {
			return nil, simpleError(res.Content[0].Text)
		}
		return []ResourceContents{{URI: uri, MimeType: "application/json", Text: res.Content[0].Text}}, nil
	}

	return nil, fmt.Errorf("unknown resource URI: %s", uri)
}

func (s *Server) listPrompts() []PromptDefinition {
	return []PromptDefinition{
		{
			Name:        "live_lighting_control",
			Description: "Inspect live stage fixtures and apply a coordinated real-time lighting look.",
			Arguments: []PromptArgument{
				{Name: "goal", Description: "Desired live lighting mood, look, or action", Required: true},
				{Name: "stageId", Description: "Optional target stage ID"},
			},
		},
		{
			Name:        "choreograph_show",
			Description: "Design, author, compile, verify, and preview a pre-compiled MonoKit show timeline.",
			Arguments: []PromptArgument{
				{Name: "goal", Description: "Show concept, pacing, and lighting choreography request", Required: true},
				{Name: "projectId", Description: "Optional existing show project ID to edit"},
				{Name: "sceneName", Description: "Optional exported 3D venue scene name for spatial fixture layout"},
			},
		},
	}
}

func (s *Server) getPrompt(name string, args map[string]string) (string, []PromptMessage, error) {
	switch name {
	case "live_lighting_control":
		goal := strings.TrimSpace(args["goal"])
		if goal == "" {
			goal = "Design a balanced stage look"
		}
		stageHint := ""
		if sid := strings.TrimSpace(args["stageId"]); sid != "" {
			stageHint = fmt.Sprintf(" Target stageId: %s.", sid)
		}
		text := fmt.Sprintf(
			"You are operating MonoKit Console in live mode.%s\n"+
				"Goal: %s\n\n"+
				"Workflow:\n"+
				"1. Call console_get_status and console_list_fixtures to inspect connected stages, fixture kinds (profile, laser, q7, line, follow), positions, and groups.\n"+
				"2. Use console_patch_fixtures (prefer batch 'patches' for multi-zone looks) and console_controller (group_delay/carousel) to execute the look cleanly. Remember q7/line are static wash fixtures while profile/laser support pan/tilt/movement.\n"+
				"3. Summarize which fixtures and parameters were updated.",
			stageHint, goal,
		)
		return "Live lighting control workflow", []PromptMessage{
			{Role: "user", Content: TextContent{Type: "text", Text: text}},
		}, nil

	case "choreograph_show":
		goal := strings.TrimSpace(args["goal"])
		if goal == "" {
			goal = "Create a multi-section lighting show"
		}
		ctxHint := ""
		if pid := strings.TrimSpace(args["projectId"]); pid != "" {
			ctxHint += fmt.Sprintf(" Existing projectId: %s.", pid)
		}
		if sc := strings.TrimSpace(args["sceneName"]); sc != "" {
			ctxHint += fmt.Sprintf(" Venue sceneName: %s.", sc)
		}
		text := fmt.Sprintf(
			"You are choreographing a pre-compiled timeline show in MonoKit Console.%s\n"+
				"Goal: %s\n\n"+
				"Workflow:\n"+
				"1. Inspect available fixtures via console_list_fixtures (if online) and/or venue_list + venue_get_fixtures (for 3D layout).\n"+
				"2. Inspect existing shows with show_list_projects / show_get_project (including audio.beats and BPM if a soundtrack is loaded), or create one via show_create_project.\n"+
				"3. Organize tracks by fixture kind/role using show_edit_tracks, then author timed clips and keyframes aligned to beats/markers via show_edit_clips and show_edit_markers.\n"+
				"4. Call show_compile to build the .mkshow.json and load it into the runner, verify key timestamps with show_evaluate_at, and optionally start preview/live playback with show_playback.",
			ctxHint, goal,
		)
		return "Pre-compiled show choreography workflow", []PromptMessage{
			{Role: "user", Content: TextContent{Type: "text", Text: text}},
		}, nil

	default:
		return "", nil, fmt.Errorf("unknown prompt: %s", name)
	}
}
