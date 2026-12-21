package mcp

import (
	"encoding/json"
	"strings"
	"time"

	"monokit-console/internal/protocol"
)

func (s *Server) registerConsoleTools() {
	s.registerPyroTools()
	s.registerTool(ToolDefinition{
		Name:        "console_get_status",
		Description: "Get live MonoKit console connection status (WebSocket/UDP), redacted connection settings, snapshot counts, online players, active show playback state, and MCP server status.",
		InputSchema: objectSchema(nil),
	}, s.toolConsoleGetStatus)

	s.registerTool(ToolDefinition{
		Name:        "console_connect",
		Description: "Connect (or reconnect) the desktop console to a MonoKit server via WebSocket/UDP. Any omitted setting falls back to saved console settings.",
		InputSchema: objectSchema(map[string]any{
			"wsUrl":       propString("WebSocket URL, e.g. ws://127.0.0.1:25580/ws"),
			"token":       propString("Server console access token"),
			"udpHost":     propString("Optional UDP host override"),
			"udpPort":     propInt("Optional UDP port override (0 = auto)"),
			"stageId":     propString("Optional default stage ID scope"),
			"dimension":   propString("Optional dimension scope"),
			"label":       propString("Client display label"),
			"autoConnect": propBool("Whether to auto-connect on console startup"),
			"waitMs":      propInt("Milliseconds to wait for connection and initial snapshot (default 3000, max 15000)"),
		}),
	}, s.toolConsoleConnect)

	s.registerTool(ToolDefinition{
		Name:        "console_disconnect",
		Description: "Disconnect the desktop console from the MonoKit server.",
		InputSchema: objectSchema(nil),
	}, s.toolConsoleDisconnect)

	s.registerTool(ToolDefinition{
		Name:        "console_list_fixtures",
		Description: "List live fixtures, stages, groups, server scene snapshots, controllers, and online players from the connected MonoKit server snapshot.",
		InputSchema: objectSchema(map[string]any{
			"stageId":      propString("Filter fixtures and scenes by stage ID"),
			"kind":         propString("Filter by fixture kind", "profile", "laser", "q7", "line", "follow"),
			"group":        propString("Filter by fixture group name"),
			"nameContains": propString("Filter by substring in fixture name or ID"),
			"enabledOnly":  propBool("Only return fixtures currently enabled"),
			"includeState": propBool("Include full lighting state for each fixture (default true)"),
			"limit":        propInt("Max number of fixtures to return (default 200)"),
		}),
	}, s.toolConsoleListFixtures)

	livePatchSchema := cuePatchSchema("Lighting state patch to apply. Supports flat effect fields (movement, strobe, breathe, flow, colorMode, etc.), nested effect object, and 'instant' boolean for snap vs fade switch.")
	livePatchProps := livePatchSchema["properties"].(map[string]any)
	livePatchProps["instant"] = propBool("True for instant on/off switch, false for smooth fade")
	livePatchProps["effect"] = map[string]any{"type": "object", "description": "Optional nested effect object (or provide effect fields directly at top level)"}

	s.registerTool(ToolDefinition{
		Name:        "console_patch_fixtures",
		Description: "Real-time control of one or more fixtures (fixture.patch). Supports targeting by explicit IDs or filter, and optional batch 'patches' array to apply multiple zone looks in a single call.",
		InputSchema: objectSchema(map[string]any{
			"stageId": propString("Optional stage ID (auto-resolved from target fixtures when omitted)"),
			"ids":     propStringArray("Explicit fixture IDs to patch"),
			"filter":  fixtureFilterSchema("Alternative selector when ids is omitted"),
			"patch":   livePatchSchema,
			"patches": map[string]any{
				"type":        "array",
				"description": "Optional batch list of patch items; each item accepts {stageId?, ids?, filter?, patch}",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"stageId": propString("Optional stage ID"),
						"ids":     propStringArray("Explicit fixture IDs"),
						"filter":  fixtureFilterSchema("Alternative selector"),
						"patch":   livePatchSchema,
					},
					"required": []string{"patch"},
				},
			},
		}),
	}, s.toolConsolePatchFixtures)

	s.registerTool(ToolDefinition{
		Name:        "console_blackout",
		Description: "Turn off (blackout) selected fixtures, a stage, or all live fixtures immediately (or with fade).",
		InputSchema: objectSchema(map[string]any{
			"stageId": propString("Optional stage ID to blackout"),
			"ids":     propStringArray("Optional explicit fixture IDs"),
			"filter":  fixtureFilterSchema("Optional fixture filter; omit ids/filter/stageId to blackout all live fixtures"),
			"instant": propBool("True for instant blackout (default true), false for fade out"),
		}),
	}, s.toolConsoleBlackout)

	s.registerTool(ToolDefinition{
		Name:        "console_hold_strobe",
		Description: "Trigger or release real-time hold-strobe on target fixtures (fixture.holdStrobe). Set durationMs to automatically release hold-strobe after a pulse.",
		InputSchema: objectSchema(map[string]any{
			"stageId":    propString("Optional stage ID"),
			"ids":        propStringArray("Explicit fixture IDs"),
			"filter":     fixtureFilterSchema("Alternative fixture selector"),
			"on":         propBool("True to activate hold strobe, false to release"),
			"durationMs": propInt("Optional auto-release delay in ms when on=true (max 10000)"),
		}, "on"),
	}, s.toolConsoleHoldStrobe)

	s.registerTool(ToolDefinition{
		Name:        "console_manage_fixture",
		Description: "Manage fixture metadata or physical mounting on the live server: rename, set_group, set_placement (mount/slot), or set_vertical (q7/line).",
		InputSchema: objectSchema(map[string]any{
			"action":   propString("Management action", "rename", "set_group", "set_placement", "set_vertical"),
			"stageId":  propString("Optional stage ID"),
			"id":       propString("Single fixture ID (used by rename)"),
			"ids":      propStringArray("Target fixture IDs (used by set_group, set_placement, set_vertical)"),
			"filter":   fixtureFilterSchema("Alternative fixture selector"),
			"name":     propString("New fixture name (for rename)"),
			"group":    propString("Group name (for set_group; empty string clears group)"),
			"mount":    propString("Mount mode (for set_placement)", "floor", "wall", "ceiling"),
			"slot":     propString("Line fixture slot (for set_placement)", "bottom", "middle", "top"),
			"vertical": propBool("Vertical orientation (for set_vertical on q7/line)"),
		}, "action"),
	}, s.toolConsoleManageFixture)

	s.registerTool(ToolDefinition{
		Name:        "console_controller",
		Description: "Control per-kind cluster controllers on a live stage: group_delay (stagger ticks), carousel (rotating fixture chase), or reset_type.",
		InputSchema: objectSchema(map[string]any{
			"action":  propString("Controller action", "group_delay", "carousel", "reset_type"),
			"stageId": propString("Stage ID (defaults to first stage in snapshot)"),
			"kind":    propString("Fixture kind", "profile", "laser", "q7", "line", "follow"),
			"ticks":   propInt("Delay ticks (0..40 for group_delay) or carousel interval ticks (1..40 for carousel)"),
			"enabled": propBool("Enable/disable carousel (for carousel)"),
			"ids":     propStringArray("Optional carousel member fixture IDs"),
			"filter":  fixtureFilterSchema("Optional filter for carousel members"),
		}, "action", "kind"),
	}, s.toolConsoleController)

	s.registerTool(ToolDefinition{
		Name:        "console_scene",
		Description: "Manage server-side live lighting scene snapshots: list, save current stage state, apply a saved scene, or delete a saved scene.",
		InputSchema: objectSchema(map[string]any{
			"action":  propString("Scene action", "list", "save", "apply", "delete"),
			"stageId": propString("Stage ID (defaults to first stage in snapshot)"),
			"id":      propString("Scene ID (for apply/delete)"),
			"name":    propString("Scene name (for save, or name lookup for apply/delete)"),
		}, "action"),
	}, s.toolConsoleScene)

	s.registerTool(ToolDefinition{
		Name:        "console_stage",
		Description: "Manage stages on the live MonoKit server: list, create, rename, or delete.",
		InputSchema: objectSchema(map[string]any{
			"action": propString("Stage action", "list", "create", "rename", "delete"),
			"id":     propString("Stage ID (for rename/delete)"),
			"name":   propString("Stage name (for create/rename)"),
		}, "action"),
	}, s.toolConsoleStage)
}

func (s *Server) requireLiveWS() (*protocol.WsClient, error) {
	if s.deps.WS == nil {
		return nil, errNotAvailable("WebSocket client")
	}
	return s.deps.WS, nil
}

type simpleError string

func (e simpleError) Error() string { return string(e) }

func errNotAvailable(what string) error {
	return simpleError(what + " is not initialized")
}

func (s *Server) toolConsoleGetStatus(_ json.RawMessage) CallToolResult {
	ws := s.deps.WS
	var status protocol.ConnectionStatus
	var settingsMap map[string]any
	var snapSummary map[string]any

	if ws != nil {
		status = ws.Status()
		cfg := ws.Settings()
		settingsMap = map[string]any{
			"wsUrl":       cfg.WsURL,
			"hasToken":    strings.TrimSpace(cfg.Token) != "",
			"udpHost":     cfg.UdpHost,
			"udpPort":     cfg.UdpPort,
			"stageId":     cfg.StageID,
			"dimension":   cfg.Dimension,
			"label":       cfg.Label,
			"autoConnect": cfg.AutoConnect,
		}
		if snap := ws.Snapshot(); snap != nil {
			kindCounts := make(map[string]int)
			enabledCount := 0
			for _, f := range snap.Fixtures {
				kindCounts[f.Kind]++
				if f.State.Enabled {
					enabledCount++
				}
			}
			players := make([]string, 0, len(snap.Players))
			for _, p := range snap.Players {
				players = append(players, p.ID)
			}
			snapSummary = map[string]any{
				"revision":        snap.Revision,
				"fixtureCount":    len(snap.Fixtures),
				"pyroAvailable":   snap.PyroAvailable,
				"pyroDeviceCount": len(snap.PyroDevices),
				"enabledCount":    enabledCount,
				"kindCounts":      kindCounts,
				"stages":          snap.Stages,
				"groupCount":      len(snap.Groups),
				"sceneCount":      len(snap.Scenes),
				"players":         players,
			}
		}
	}

	out := map[string]any{
		"connection": status,
		"settings":   settingsMap,
		"snapshot":   snapSummary,
		"mcp":        s.Status(),
	}
	if s.deps.Runner != nil {
		out["playback"] = s.deps.Runner.State()
	}
	return okResult(out)
}

func (s *Server) toolConsoleConnect(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	var args struct {
		WsURL       *string `json:"wsUrl"`
		Token       *string `json:"token"`
		UdpHost     *string `json:"udpHost"`
		UdpPort     *int    `json:"udpPort"`
		StageID     *string `json:"stageId"`
		Dimension   *string `json:"dimension"`
		Label       *string `json:"label"`
		AutoConnect *bool   `json:"autoConnect"`
		WaitMs      *int    `json:"waitMs"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	next := ws.Settings()
	if args.WsURL != nil {
		next.WsURL = strings.TrimSpace(*args.WsURL)
	}
	if args.Token != nil {
		next.Token = *args.Token
	}
	if args.UdpHost != nil {
		next.UdpHost = strings.TrimSpace(*args.UdpHost)
	}
	if args.UdpPort != nil {
		next.UdpPort = *args.UdpPort
	}
	if args.StageID != nil {
		next.StageID = strings.TrimSpace(*args.StageID)
	}
	if args.Dimension != nil {
		next.Dimension = strings.TrimSpace(*args.Dimension)
	}
	if args.Label != nil {
		next.Label = strings.TrimSpace(*args.Label)
	}
	if args.AutoConnect != nil {
		next.AutoConnect = *args.AutoConnect
	}

	if err := ws.Connect(next); err != nil {
		return errResult("connect failed: %v", err)
	}

	waitMs := 3000
	if args.WaitMs != nil {
		waitMs = *args.WaitMs
	}
	if waitMs < 0 {
		waitMs = 0
	} else if waitMs > 15000 {
		waitMs = 15000
	}

	if waitMs > 0 {
		deadline := time.Now().Add(time.Duration(waitMs) * time.Millisecond)
		for time.Now().Before(deadline) {
			st := ws.Status()
			if st.WsState == "error" {
				break
			}
			if st.WsState == "connected" && ws.Snapshot() != nil {
				break
			}
			time.Sleep(50 * time.Millisecond)
		}
	}

	st := ws.Status()
	fixtureCount := 0
	if snap := ws.Snapshot(); snap != nil {
		fixtureCount = len(snap.Fixtures)
	}
	return okResult(map[string]any{
		"status":       st,
		"fixtureCount": fixtureCount,
	})
}

func (s *Server) toolConsoleDisconnect(_ json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	ws.Disconnect()
	return okResult(map[string]any{
		"disconnected": true,
		"status":       ws.Status(),
	})
}

func (s *Server) toolConsoleListFixtures(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	var args struct {
		StageID      string `json:"stageId"`
		Kind         string `json:"kind"`
		Group        string `json:"group"`
		NameContains string `json:"nameContains"`
		EnabledOnly  bool   `json:"enabledOnly"`
		IncludeState *bool  `json:"includeState"`
		Limit        int    `json:"limit"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	includeState := true
	if args.IncludeState != nil {
		includeState = *args.IncludeState
	}
	limit := args.Limit
	if limit <= 0 {
		limit = 200
	}

	st := ws.Status()
	snap := ws.Snapshot()
	if snap == nil {
		return okResult(map[string]any{
			"connected": st.WsState == "connected",
			"wsState":   st.WsState,
			"wsError":   st.WsError,
			"message":   "no live snapshot available yet; call console_connect or inspect offline exported venues with venue_list/venue_get_fixtures",
			"fixtures":  []any{},
		})
	}

	flt := &fixtureFilter{
		StageID:      args.StageID,
		Kind:         args.Kind,
		Group:        args.Group,
		NameContains: args.NameContains,
		EnabledOnly:  args.EnabledOnly,
		All:          true,
	}
	matched := selectLiveFixtures(snap, nil, flt, args.StageID)
	totalMatched := len(matched)
	truncated := false
	if len(matched) > limit {
		matched = matched[:limit]
		truncated = true
	}

	fixturesOut := make([]map[string]any, 0, len(matched))
	for _, f := range matched {
		item := map[string]any{
			"id":               f.ID,
			"name":             f.Name,
			"kind":             f.Kind,
			"group":            f.Group,
			"stageId":          f.StageID,
			"dimension":        f.Dimension,
			"x":                f.X,
			"y":                f.Y,
			"z":                f.Z,
			"facing":           f.Facing,
			"mount":            f.Mount,
			"slot":             f.Slot,
			"vertical":         f.Vertical,
			"seq":              f.Seq,
			"loaded":           f.Loaded,
			"enabled":          f.State.Enabled,
			"colorHex":         formatHexColor(f.State.Color),
			"holdStrobe":       f.HoldStrobe,
			"followActive":     f.FollowActive,
			"followSuppressed": f.FollowSuppressed,
		}
		if includeState {
			item["state"] = f.State
		}
		fixturesOut = append(fixturesOut, item)
	}

	effStage := resolveDefaultStageID(snap, args.StageID)
	var controllers map[string]protocol.ControllerState
	if effStage != "" && snap.StageControllers != nil {
		controllers = snap.StageControllers[effStage]
	}
	if controllers == nil {
		controllers = snap.Controllers
	}

	var scenesOut []protocol.SceneSummary
	for _, sc := range snap.Scenes {
		if args.StageID == "" || sc.StageID == args.StageID {
			scenesOut = append(scenesOut, sc)
		}
	}
	players := make([]string, 0, len(snap.Players))
	for _, p := range snap.Players {
		players = append(players, p.ID)
	}

	return okResult(map[string]any{
		"connected":    st.WsState == "connected",
		"revision":     snap.Revision,
		"totalMatched": totalMatched,
		"returned":     len(fixturesOut),
		"truncated":    truncated,
		"fixtures":     fixturesOut,
		"stages":       snap.Stages,
		"groups":       snap.Groups,
		"scenes":       scenesOut,
		"controllers":  controllers,
		"players":      players,
	})
}

func (s *Server) toolConsolePatchFixtures(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	if ws.Status().WsState != "connected" {
		return errResult("not connected to MonoKit server; call console_connect first")
	}

	type patchItem struct {
		StageID string         `json:"stageId"`
		IDs     []string       `json:"ids"`
		Filter  *fixtureFilter `json:"filter"`
		Patch   map[string]any `json:"patch"`
	}
	var args struct {
		StageID string         `json:"stageId"`
		IDs     []string       `json:"ids"`
		Filter  *fixtureFilter `json:"filter"`
		Patch   map[string]any `json:"patch"`
		Patches []patchItem    `json:"patches"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}

	items := args.Patches
	if len(items) == 0 && len(args.Patch) > 0 {
		items = []patchItem{{
			StageID: args.StageID,
			IDs:     args.IDs,
			Filter:  args.Filter,
			Patch:   args.Patch,
		}}
	}
	if len(items) == 0 {
		return errResult("provide either 'patch' or non-empty 'patches'")
	}

	snap := ws.Snapshot()
	results := make([]map[string]any, 0, len(items))
	totalAffected := 0

	for idx, item := range items {
		normPatch, err := normalizeLivePatch(item.Patch)
		if err != nil {
			return errResult("patch[%d]: %v", idx, err)
		}
		fallbackStage := resolveDefaultStageID(snap, item.StageID)
		var byStage map[string][]string
		if len(item.IDs) > 0 {
			matched := selectLiveFixtures(snap, item.IDs, nil, item.StageID)
			if len(matched) > 0 {
				byStage = groupFixtureIDsByStage(matched, fallbackStage)
			} else {
				byStage = map[string][]string{fallbackStage: item.IDs}
			}
		} else {
			matched := selectLiveFixtures(snap, nil, item.Filter, item.StageID)
			if len(matched) == 0 {
				return errResult("patch[%d]: no live fixtures matched the selector", idx)
			}
			byStage = groupFixtureIDsByStage(matched, fallbackStage)
		}

		for sid, ids := range byStage {
			if len(ids) == 0 {
				continue
			}
			res, sendErr := ws.SendOpTimeout("fixture.patch", map[string]any{
				"stageId": sid,
				"ids":     ids,
				"patch":   normPatch,
			}, 4*time.Second)
			if sendErr != nil {
				return errResult("patch[%d] failed: %v", idx, sendErr)
			}
			totalAffected += len(ids)
			results = append(results, map[string]any{
				"stageId":  sid,
				"ids":      ids,
				"ok":       res.OK,
				"message":  res.Message,
				"revision": res.Revision,
			})
		}
	}

	return okResult(map[string]any{
		"ok":            true,
		"affectedCount": totalAffected,
		"dispatches":    results,
	})
}

func (s *Server) toolConsoleBlackout(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	if ws.Status().WsState != "connected" {
		return errResult("not connected to MonoKit server")
	}
	var args struct {
		StageID string         `json:"stageId"`
		IDs     []string       `json:"ids"`
		Filter  *fixtureFilter `json:"filter"`
		Instant *bool          `json:"instant"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	instant := true
	if args.Instant != nil {
		instant = *args.Instant
	}
	snap := ws.Snapshot()
	fallbackStage := resolveDefaultStageID(snap, args.StageID)

	var byStage map[string][]string
	if len(args.IDs) > 0 {
		matched := selectLiveFixtures(snap, args.IDs, nil, args.StageID)
		if len(matched) > 0 {
			byStage = groupFixtureIDsByStage(matched, fallbackStage)
		} else {
			byStage = map[string][]string{fallbackStage: args.IDs}
		}
	} else {
		flt := args.Filter
		if flt == nil {
			flt = &fixtureFilter{StageID: args.StageID, All: true}
		}
		matched := selectLiveFixtures(snap, nil, flt, args.StageID)
		if len(matched) == 0 {
			return okResult(map[string]any{"ok": true, "affectedCount": 0, "message": "no matching live fixtures"})
		}
		byStage = groupFixtureIDsByStage(matched, fallbackStage)
	}

	affected := 0
	var dispatches []map[string]any
	for sid, ids := range byStage {
		res, sendErr := ws.SendOpTimeout("fixture.patch", map[string]any{
			"stageId": sid,
			"ids":     ids,
			"patch": map[string]any{
				"enabled": false,
				"instant": instant,
			},
		}, 4*time.Second)
		if sendErr != nil {
			return errResult("blackout failed: %v", sendErr)
		}
		affected += len(ids)
		dispatches = append(dispatches, map[string]any{
			"stageId": sid,
			"count":   len(ids),
			"ok":      res.OK,
			"message": res.Message,
		})
	}
	return okResult(map[string]any{
		"ok":            true,
		"instant":       instant,
		"affectedCount": affected,
		"dispatches":    dispatches,
	})
}

func (s *Server) toolConsoleHoldStrobe(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	if ws.Status().WsState != "connected" {
		return errResult("not connected to MonoKit server")
	}
	var args struct {
		StageID    string         `json:"stageId"`
		IDs        []string       `json:"ids"`
		Filter     *fixtureFilter `json:"filter"`
		On         bool           `json:"on"`
		DurationMs int            `json:"durationMs"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	snap := ws.Snapshot()
	fallbackStage := resolveDefaultStageID(snap, args.StageID)
	matched := selectLiveFixtures(snap, args.IDs, args.Filter, args.StageID)
	var byStage map[string][]string
	if len(matched) > 0 {
		byStage = groupFixtureIDsByStage(matched, fallbackStage)
	} else if len(args.IDs) > 0 {
		byStage = map[string][]string{fallbackStage: args.IDs}
	} else {
		return errResult("no matching fixtures for hold strobe")
	}

	affected := 0
	for sid, ids := range byStage {
		_, sendErr := ws.SendOpTimeout("fixture.holdStrobe", map[string]any{
			"stageId": sid,
			"ids":     ids,
			"on":      args.On,
		}, 2*time.Second)
		if sendErr != nil {
			return errResult("hold strobe failed: %v", sendErr)
		}
		affected += len(ids)
	}

	autoReleaseMs := 0
	if args.On && args.DurationMs > 0 {
		autoReleaseMs = args.DurationMs
		if autoReleaseMs > 10000 {
			autoReleaseMs = 10000
		}
		stageCopy := make(map[string][]string, len(byStage))
		for k, v := range byStage {
			cp := make([]string, len(v))
			copy(cp, v)
			stageCopy[k] = cp
		}
		s.mu.Lock()
		stopCtx := s.shutdownCtx
		s.mu.Unlock()
		go func() {
			timer := time.NewTimer(time.Duration(autoReleaseMs) * time.Millisecond)
			defer timer.Stop()
			if stopCtx != nil {
				select {
				case <-stopCtx.Done():
					return
				case <-timer.C:
				}
			} else {
				<-timer.C
			}
			for sid, ids := range stageCopy {
				_ = ws.SendOpNoWait("fixture.holdStrobe", map[string]any{
					"stageId": sid,
					"ids":     ids,
					"on":      false,
				})
			}
		}()
	}

	return okResult(map[string]any{
		"ok":            true,
		"on":            args.On,
		"affectedCount": affected,
		"autoReleaseMs": autoReleaseMs,
	})
}

func (s *Server) toolConsoleManageFixture(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	if ws.Status().WsState != "connected" {
		return errResult("not connected to MonoKit server")
	}
	var args struct {
		Action   string         `json:"action"`
		StageID  string         `json:"stageId"`
		ID       string         `json:"id"`
		IDs      []string       `json:"ids"`
		Filter   *fixtureFilter `json:"filter"`
		Name     string         `json:"name"`
		Group    string         `json:"group"`
		Mount    string         `json:"mount"`
		Slot     string         `json:"slot"`
		Vertical *bool          `json:"vertical"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	snap := ws.Snapshot()
	fallbackStage := resolveDefaultStageID(snap, args.StageID)

	switch strings.ToLower(strings.TrimSpace(args.Action)) {
	case "rename":
		id := strings.TrimSpace(args.ID)
		if id == "" && len(args.IDs) == 1 {
			id = strings.TrimSpace(args.IDs[0])
		}
		name := strings.TrimSpace(args.Name)
		if id == "" || name == "" {
			return errResult("rename requires 'id' and non-empty 'name'")
		}
		sid := fallbackStage
		if snap != nil {
			for _, f := range snap.Fixtures {
				if f.ID == id && f.StageID != "" {
					sid = f.StageID
					break
				}
			}
		}
		res, err := ws.SendOpTimeout("fixture.rename", map[string]any{
			"stageId": sid,
			"id":      id,
			"name":    name,
		}, 6*time.Second)
		if err != nil {
			return errResult("rename failed: %v", err)
		}
		return okResult(res)

	case "set_group":
		matched := selectLiveFixtures(snap, args.IDs, args.Filter, args.StageID)
		var byStage map[string][]string
		if len(matched) > 0 {
			byStage = groupFixtureIDsByStage(matched, fallbackStage)
		} else if len(args.IDs) > 0 {
			byStage = map[string][]string{fallbackStage: args.IDs}
		} else {
			return errResult("set_group requires matching fixtures via 'ids' or 'filter'")
		}
		var out []protocol.CommandResult
		for sid, ids := range byStage {
			res, err := ws.SendOpTimeout("fixture.setGroup", map[string]any{
				"stageId": sid,
				"ids":     ids,
				"group":   strings.TrimSpace(args.Group),
			}, 6*time.Second)
			if err != nil {
				return errResult("set_group failed: %v", err)
			}
			out = append(out, res)
		}
		return okResult(map[string]any{"ok": true, "results": out})

	case "set_placement":
		mount := strings.ToLower(strings.TrimSpace(args.Mount))
		slot := strings.ToLower(strings.TrimSpace(args.Slot))
		if mount != "" && !validMounts[mount] {
			return errResult("invalid mount %q, expected floor|wall|ceiling", mount)
		}
		if slot != "" && !validSlots[slot] {
			return errResult("invalid slot %q, expected bottom|middle|top", slot)
		}
		if mount == "" && slot == "" {
			return errResult("set_placement requires at least 'mount' or 'slot'")
		}
		matched := selectLiveFixtures(snap, args.IDs, args.Filter, args.StageID)
		var byStage map[string][]string
		if len(matched) > 0 {
			if mount == "" {
				mount = matched[0].Mount
			}
			if slot == "" {
				slot = matched[0].Slot
			}
			byStage = groupFixtureIDsByStage(matched, fallbackStage)
		} else if len(args.IDs) > 0 {
			byStage = map[string][]string{fallbackStage: args.IDs}
		} else {
			return errResult("set_placement requires matching fixtures via 'ids' or 'filter'")
		}
		if mount == "" {
			mount = "floor"
		}
		if slot == "" {
			slot = "bottom"
		}
		var out []protocol.CommandResult
		for sid, ids := range byStage {
			res, err := ws.SendOpTimeout("fixture.setPlacement", map[string]any{
				"stageId": sid,
				"ids":     ids,
				"mount":   mount,
				"slot":    slot,
			}, 6*time.Second)
			if err != nil {
				return errResult("set_placement failed: %v", err)
			}
			out = append(out, res)
		}
		return okResult(map[string]any{"ok": true, "mount": mount, "slot": slot, "results": out})

	case "set_vertical":
		if args.Vertical == nil {
			return errResult("set_vertical requires boolean 'vertical'")
		}
		matched := selectLiveFixtures(snap, args.IDs, args.Filter, args.StageID)
		var byStage map[string][]string
		if len(matched) > 0 {
			byStage = groupFixtureIDsByStage(matched, fallbackStage)
		} else if len(args.IDs) > 0 {
			byStage = map[string][]string{fallbackStage: args.IDs}
		} else {
			return errResult("set_vertical requires matching fixtures via 'ids' or 'filter'")
		}
		var out []protocol.CommandResult
		for sid, ids := range byStage {
			res, err := ws.SendOpTimeout("fixture.setVertical", map[string]any{
				"stageId":  sid,
				"ids":      ids,
				"vertical": *args.Vertical,
			}, 6*time.Second)
			if err != nil {
				return errResult("set_vertical failed: %v", err)
			}
			out = append(out, res)
		}
		return okResult(map[string]any{"ok": true, "vertical": *args.Vertical, "results": out})

	default:
		return errResult("unknown action %q, expected rename|set_group|set_placement|set_vertical", args.Action)
	}
}

func (s *Server) toolConsoleController(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	if ws.Status().WsState != "connected" {
		return errResult("not connected to MonoKit server")
	}
	var args struct {
		Action  string         `json:"action"`
		StageID string         `json:"stageId"`
		Kind    string         `json:"kind"`
		Ticks   *int           `json:"ticks"`
		Enabled *bool          `json:"enabled"`
		IDs     []string       `json:"ids"`
		Filter  *fixtureFilter `json:"filter"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	kind := strings.ToLower(strings.TrimSpace(args.Kind))
	if !validFixtureKinds[kind] {
		return errResult("invalid kind %q, expected profile|laser|q7|line|follow", args.Kind)
	}
	snap := ws.Snapshot()
	sid := resolveDefaultStageID(snap, args.StageID)
	if sid == "" {
		return errResult("stageId is required when no default stage exists in snapshot")
	}

	switch strings.ToLower(strings.TrimSpace(args.Action)) {
	case "group_delay":
		if args.Ticks == nil {
			return errResult("group_delay requires 'ticks' (0..40)")
		}
		ticks := *args.Ticks
		if ticks < 0 {
			ticks = 0
		} else if ticks > 40 {
			ticks = 40
		}
		res, err := ws.SendOpTimeout("controller.groupDelay", map[string]any{
			"stageId": sid,
			"kind":    kind,
			"ticks":   ticks,
		}, 4*time.Second)
		if err != nil {
			return errResult("group_delay failed: %v", err)
		}
		return okResult(res)

	case "carousel":
		payload := map[string]any{
			"stageId": sid,
			"kind":    kind,
		}
		if args.Enabled != nil {
			payload["enabled"] = *args.Enabled
		}
		if args.Ticks != nil {
			ticks := *args.Ticks
			if ticks < 1 {
				ticks = 1
			} else if ticks > 40 {
				ticks = 40
			}
			payload["ticks"] = ticks
		}
		if len(args.IDs) > 0 {
			payload["ids"] = args.IDs
		} else if args.Filter != nil {
			matched := selectLiveFixtures(snap, nil, args.Filter, sid)
			ids := make([]string, 0, len(matched))
			for _, f := range matched {
				ids = append(ids, f.ID)
			}
			payload["ids"] = ids
		}
		res, err := ws.SendOpTimeout("controller.carousel", payload, 4*time.Second)
		if err != nil {
			return errResult("carousel failed: %v", err)
		}
		return okResult(res)

	case "reset_type":
		res, err := ws.SendOpTimeout("controller.resetType", map[string]any{
			"stageId": sid,
			"kind":    kind,
		}, 6*time.Second)
		if err != nil {
			return errResult("reset_type failed: %v", err)
		}
		return okResult(res)

	default:
		return errResult("unknown action %q, expected group_delay|carousel|reset_type", args.Action)
	}
}

func (s *Server) toolConsoleScene(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	var args struct {
		Action  string `json:"action"`
		StageID string `json:"stageId"`
		ID      string `json:"id"`
		Name    string `json:"name"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	snap := ws.Snapshot()
	sid := resolveDefaultStageID(snap, args.StageID)

	resolveSceneID := func() string {
		if id := strings.TrimSpace(args.ID); id != "" {
			return id
		}
		wantName := strings.TrimSpace(args.Name)
		if wantName != "" && snap != nil {
			for _, sc := range snap.Scenes {
				if (sid == "" || sc.StageID == sid) && strings.EqualFold(sc.Name, wantName) {
					return sc.ID
				}
			}
		}
		return ""
	}

	switch strings.ToLower(strings.TrimSpace(args.Action)) {
	case "list":
		if snap == nil {
			return okResult(map[string]any{"scenes": []any{}})
		}
		var out []protocol.SceneSummary
		for _, sc := range snap.Scenes {
			if args.StageID == "" || sc.StageID == args.StageID {
				out = append(out, sc)
			}
		}
		return okResult(map[string]any{"scenes": out})

	case "save":
		if ws.Status().WsState != "connected" {
			return errResult("not connected to MonoKit server")
		}
		name := strings.TrimSpace(args.Name)
		if sid == "" || name == "" {
			return errResult("save requires stageId (or connected default stage) and non-empty 'name'")
		}
		res, err := ws.SendOpTimeout("scene.save", map[string]any{
			"stageId": sid,
			"name":    name,
		}, 8*time.Second)
		if err != nil {
			return errResult("scene.save failed: %v", err)
		}
		return okResult(res)

	case "apply":
		if ws.Status().WsState != "connected" {
			return errResult("not connected to MonoKit server")
		}
		sceneID := resolveSceneID()
		if sceneID == "" {
			return errResult("apply requires scene 'id' or matching scene 'name'")
		}
		res, err := ws.SendOpTimeout("scene.apply", map[string]any{
			"id":      sceneID,
			"stageId": sid,
		}, 8*time.Second)
		if err != nil {
			return errResult("scene.apply failed: %v", err)
		}
		return okResult(res)

	case "delete":
		if ws.Status().WsState != "connected" {
			return errResult("not connected to MonoKit server")
		}
		sceneID := resolveSceneID()
		if sceneID == "" {
			return errResult("delete requires scene 'id' or matching scene 'name'")
		}
		res, err := ws.SendOpTimeout("scene.delete", map[string]any{
			"id":      sceneID,
			"stageId": sid,
		}, 8*time.Second)
		if err != nil {
			return errResult("scene.delete failed: %v", err)
		}
		return okResult(res)

	default:
		return errResult("unknown action %q, expected list|save|apply|delete", args.Action)
	}
}

func (s *Server) toolConsoleStage(raw json.RawMessage) CallToolResult {
	ws, err := s.requireLiveWS()
	if err != nil {
		return errResult("%v", err)
	}
	var args struct {
		Action string `json:"action"`
		ID     string `json:"id"`
		Name   string `json:"name"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	snap := ws.Snapshot()

	switch strings.ToLower(strings.TrimSpace(args.Action)) {
	case "list":
		if snap == nil {
			return okResult(map[string]any{"stages": []any{}})
		}
		return okResult(map[string]any{"stages": snap.Stages})

	case "create":
		if ws.Status().WsState != "connected" {
			return errResult("not connected to MonoKit server")
		}
		name := strings.TrimSpace(args.Name)
		if name == "" {
			return errResult("create requires non-empty 'name'")
		}
		res, err := ws.SendOpTimeout("stage.create", map[string]any{"name": name}, 8*time.Second)
		if err != nil {
			return errResult("stage.create failed: %v", err)
		}
		return okResult(res)

	case "rename":
		if ws.Status().WsState != "connected" {
			return errResult("not connected to MonoKit server")
		}
		id := strings.TrimSpace(args.ID)
		name := strings.TrimSpace(args.Name)
		if id == "" || name == "" {
			return errResult("rename requires 'id' and 'name'")
		}
		res, err := ws.SendOpTimeout("stage.rename", map[string]any{"id": id, "name": name}, 8*time.Second)
		if err != nil {
			return errResult("stage.rename failed: %v", err)
		}
		return okResult(res)

	case "delete":
		if ws.Status().WsState != "connected" {
			return errResult("not connected to MonoKit server")
		}
		id := strings.TrimSpace(args.ID)
		if id == "" {
			return errResult("delete requires 'id'")
		}
		res, err := ws.SendOpTimeout("stage.delete", map[string]any{"id": id}, 8*time.Second)
		if err != nil {
			return errResult("stage.delete failed: %v", err)
		}
		return okResult(res)

	default:
		return errResult("unknown action %q, expected list|create|rename|delete", args.Action)
	}
}
