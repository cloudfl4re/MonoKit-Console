package mcp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"monokit-console/internal/protocol"
	"monokit-console/internal/show"
)

func (s *Server) registerShowTools() {
	pyroKinds := map[string]any{"type": "object", "description": "MonoPyro device ID to kind, for offline shows", "additionalProperties": propString("Device kind", "flame_jet", "triple_flame_jet", "spark_fountain", "smoke_jet", "firework_launcher", "confetti_cannon")}
	pyroAction := propString("MonoPyro trigger. Hold needs positive durationMs and defaults to 1000 ms.", "fire", "hold")
	keyframeSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"id":       propString("Optional keyframe ID (auto-generated if omitted)"),
			"offsetMs": propInt("Offset from clip start in milliseconds (>= 0)"),
			"easing":   propString("Optional easing override for segment starting at this keyframe", "linear", "easeIn", "easeOut", "easeInOut", "step"),
			"patch":    cuePatchSchema("Parameter values at this keyframe"),
		},
		"required": []string{"offsetMs", "patch"},
	}

	clipInputSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"id":           propString("Optional clip ID (auto-generated if omitted)"),
			"trackId":      propString("Target track ID"),
			"kind":         propString("Clip type", "patch", "scene", "pyro"),
			"label":        propString("Clip display label"),
			"startMs":      propInt("Clip start timestamp in milliseconds (>= 0)"),
			"durationMs":   propInt("Clip duration in milliseconds (>= 0)"),
			"easing":       propString("Default interpolation easing", "easeInOut", "linear", "easeIn", "easeOut", "step"),
			"locked":       propBool("Lock clip against accidental edits"),
			"muted":        propBool("Mute clip"),
			"sceneId":      propString("Server scene ID (when kind='scene')"),
			"targetIds":    propStringArray("Optional fixture or MonoPyro IDs overriding track targetIds"),
			"pyroAction":   pyroAction,
			"pyroPatch":    pyroPatchSchema(),
			"startPatch":   cuePatchSchema("Start lighting patch (when kind='patch')"),
			"endPatch":     cuePatchSchema("End lighting patch for transition (when kind='patch')"),
			"keyframes":    map[string]any{"type": "array", "items": keyframeSchema, "description": "Optional multi-keyframe animation list"},
			"staggerTicks": propInt("Per-target stagger delay in ticks (0..40)"),
			"colorTag":     propString("Optional UI color tag"),
		},
	}

	trackInputSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"id":        propString("Optional track ID (auto-generated if omitted)"),
			"name":      propString("Track display name"),
			"kind":      propString("Track type", "fixture", "scene", "pyro"),
			"muted":     propBool("Mute track"),
			"targetIds": propStringArray("Default fixture or MonoPyro IDs for this track"),
		},
	}

	markerInputSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"id":     propString("Optional marker ID"),
			"timeMs": propInt("Marker timestamp in milliseconds"),
			"color":  propString("Marker color style", "default", "alt"),
			"label":  propString("Marker label"),
		},
		"required": []string{"timeMs"},
	}

	s.registerTool(ToolDefinition{
		Name:        "show_list_projects",
		Description: "List pre-compiled show projects in shows/ along with track/clip/audio/beat counts, compiled status, and current playback runner state. Optionally filter by stageId.",
		InputSchema: objectSchema(map[string]any{
			"stageId": propString("Optional stage ID filter; when set, returns only projects belonging to this stage"),
		}),
	}, s.toolShowListProjects)

	s.registerTool(ToolDefinition{
		Name:        "show_get_project",
		Description: "Read a show project (.mkproj.json) including tracks, clips, keyframes, markers, audio beats, and fixtureKinds. Supports optional time-range and track filters.",
		InputSchema: objectSchema(map[string]any{
			"id":                propString("Show project ID"),
			"trackId":           propString("Optional filter to return only clips on this track"),
			"fromMs":            propInt("Optional clip window start filter in ms"),
			"toMs":              propInt("Optional clip window end filter in ms"),
			"includeBaseStates": propBool("Include baseStates map (default false)"),
			"includeRawBeats":   propBool("Include audio.rawBeats array (default false)"),
		}, "id"),
	}, s.toolShowGetProject)

	s.registerTool(ToolDefinition{
		Name:        "show_create_project",
		Description: "Create and save a new pre-compiled show project. Can auto-populate tracks and fixtureKinds from the live server snapshot or an exported 3D venue scene.",
		InputSchema: objectSchema(map[string]any{
			"id":                 propString("Optional project ID (auto-generated if omitted)"),
			"name":               propString("Project display name"),
			"stageId":            propString("Optional bound stage ID"),
			"sceneName":          propString("Optional bound exported 3D venue scene name"),
			"durationMs":         propInt("Show duration in ms (default 60000)"),
			"bpm":                propNumber("Tempo in BPM (default 120)"),
			"stepMs":             propInt("Compiler time step in ms (default 50, min 20)"),
			"tracks":             map[string]any{"type": "array", "items": trackInputSchema},
			"pyroKinds":          pyroKinds,
			"clips":              map[string]any{"type": "array", "items": clipInputSchema},
			"markers":            map[string]any{"type": "array", "items": markerInputSchema},
			"autoPopulateTracks": propBool("If true and tracks is empty, auto-create a scene track plus per-kind fixture tracks from live snapshot or sceneName venue"),
			"syncToRunner":       propBool("Load the new project into the desktop show runner (default true)"),
			"activateInUI":       propBool("Open/activate the new project in the desktop GUI Show tab (default true)"),
		}, "name"),
	}, s.toolShowCreateProject)

	s.registerTool(ToolDefinition{
		Name:        "show_save_project",
		Description: "Save or update a show project's metadata, tracks, clips, markers, fixtureKinds, or baseStates. Omitted fields are preserved when updating an existing project by id.",
		InputSchema: objectSchema(map[string]any{
			"id":           propString("Show project ID"),
			"name":         propString("Updated project name"),
			"stageId":      propString("Updated stage ID"),
			"sceneName":    propString("Updated exported 3D venue scene name"),
			"durationMs":   propInt("Updated duration in ms"),
			"bpm":          propNumber("Updated BPM"),
			"stepMs":       propInt("Updated compiler step in ms (min 20)"),
			"fixtureKinds": map[string]any{"type": "object", "description": "Optional map of fixtureId -> kind"},
			"pyroKinds":    pyroKinds,
			"baseStates":   map[string]any{"type": "object", "description": "Optional map of fixtureId -> LightingState"},
			"tracks":       map[string]any{"type": "array", "items": trackInputSchema},
			"clips":        map[string]any{"type": "array", "items": clipInputSchema},
			"markers":      map[string]any{"type": "array", "items": markerInputSchema},
			"syncToRunner": propBool("Sync updated project into the show runner (default true)"),
			"activateInUI": propBool("Activate/switch to this project in the desktop GUI (default false; always refreshes if already open)"),
		}, "id"),
	}, s.toolShowSaveProject)

	s.registerTool(ToolDefinition{
		Name:        "show_delete_project",
		Description: "Delete a show project (.mkproj.json and .mkshow.json) from shows/.",
		InputSchema: objectSchema(map[string]any{
			"id": propString("Show project ID to delete"),
		}, "id"),
	}, s.toolShowDeleteProject)

	s.registerTool(ToolDefinition{
		Name:        "show_edit_tracks",
		Description: "Perform batch track mutations (add, update, delete, reorder) on an existing show project and sync changes to the desktop GUI and runner.",
		InputSchema: objectSchema(map[string]any{
			"projectId": propString("Show project ID"),
			"operations": map[string]any{
				"type": "array",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"action":     propString("Track operation", "add", "update", "delete", "reorder"),
						"trackId":    propString("Track ID (required for update/delete; optional custom ID for add)"),
						"name":       propString("Track name"),
						"kind":       propString("Track kind", "fixture", "scene", "pyro"),
						"muted":      propBool("Track mute flag"),
						"targetIds":  propStringArray("Explicit fixture or MonoPyro target IDs"),
						"filter":     fixtureFilterSchema("Optional live/venue fixture filter to resolve targetIds automatically"),
						"trackOrder": propStringArray("Ordered list of track IDs (for reorder)"),
					},
					"required": []string{"action"},
				},
			},
			"syncToRunner": propBool("Sync updated project to runner if active (default true)"),
			"activateInUI": propBool("Switch desktop GUI to this project (default false)"),
		}, "projectId", "operations"),
	}, s.toolShowEditTracks)

	s.registerTool(ToolDefinition{
		Name:        "show_add_pyro_clip",
		Description: "Add a MonoPyro fire or hold to a show. Uses the specified pyro track or creates one. Direction and mounting are locked in the console.",
		InputSchema: objectSchema(map[string]any{
			"projectId":    propString("Show project ID"),
			"trackId":      propString("Pyro track ID. If omitted a new pyro track is created."),
			"targetIds":    propStringArray("Device IDs in trigger order, required unless the track already has targets"),
			"label":        propString("Clip display label"),
			"startMs":      propInt("Start time in milliseconds"),
			"durationMs":   propInt("Duration in milliseconds. Zero means a single pulse."),
			"pyroAction":   pyroAction,
			"pyroPatch":    pyroPatchSchema(),
			"staggerTicks": propInt("Delay between devices in 50 ms ticks (0..40)"),
			"syncToRunner": propBool("Sync the active project to the desktop runner (default true)"),
			"activateInUI": propBool("Switch the desktop GUI to this project (default false)"),
		}, "projectId", "startMs", "pyroAction"),
	}, s.toolShowAddPyroClip)

	s.registerTool(ToolDefinition{
		Name:        "show_edit_clips",
		Description: "Perform batch clip & keyframe mutations (add, update, delete, clear_track) on an existing show project. Colors in patches/keyframes accept integers or '#RRGGBB' hex strings.",
		InputSchema: objectSchema(map[string]any{
			"projectId": propString("Show project ID"),
			"operations": map[string]any{
				"type": "array",
				"items": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"action":       propString("Clip operation", "add", "update", "delete", "clear_track"),
						"clipId":       propString("Clip ID (required for update; optional for add/delete)"),
						"clipIds":      propStringArray("Multiple clip IDs (for delete)"),
						"trackId":      propString("Track ID (required for add and clear_track; optional move target for update)"),
						"kind":         propString("Clip kind", "patch", "scene", "pyro"),
						"label":        propString("Clip label"),
						"startMs":      propInt("Clip start time in ms"),
						"durationMs":   propInt("Clip duration in ms"),
						"easing":       propString("Easing curve", "easeInOut", "linear", "easeIn", "easeOut", "step"),
						"locked":       propBool("Lock flag"),
						"muted":        propBool("Mute clip"),
						"sceneId":      propString("Server scene ID (for kind='scene')"),
						"targetIds":    propStringArray("Optional fixture or MonoPyro IDs overriding track targets"),
						"pyroAction":   pyroAction,
						"pyroPatch":    pyroPatchSchema(),
						"startPatch":   cuePatchSchema("Start CuePatch"),
						"endPatch":     cuePatchSchema("End CuePatch"),
						"keyframes":    map[string]any{"type": "array", "items": keyframeSchema},
						"staggerTicks": propInt("Per-target stagger delay in ticks (0..40)"),
						"colorTag":     propString("Optional color tag"),
						"fromMs":       propInt("Optional range start for clear_track"),
						"toMs":         propInt("Optional range end for clear_track"),
					},
					"required": []string{"action"},
				},
			},
			"autoExtendDuration": propBool("Extend project durationMs when clips go beyond current end (default true)"),
			"syncToRunner":       propBool("Sync updated project into runner if active (default true)"),
			"activateInUI":       propBool("Switch desktop GUI to this project (default false)"),
		}, "projectId", "operations"),
	}, s.toolShowEditClips)

	s.registerTool(ToolDefinition{
		Name:        "show_edit_markers",
		Description: "Add, delete, or replace timeline markers, or update audio beats/offset metadata on a show project.",
		InputSchema: objectSchema(map[string]any{
			"projectId":     propString("Show project ID"),
			"action":        propString("Marker/beat action", "add", "delete", "replace", "set_beats"),
			"markers":       map[string]any{"type": "array", "items": markerInputSchema},
			"markerIds":     propStringArray("Marker IDs to delete (for action='delete')"),
			"beats":         map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "Beat timestamps in ms (for action='set_beats')"},
			"audioOffsetMs": propInt("Optional audio offset in ms (for action='set_beats')"),
			"syncToRunner":  propBool("Sync project to runner (default true)"),
			"activateInUI":  propBool("Activate project in GUI (default false)"),
		}, "projectId", "action"),
	}, s.toolShowEditMarkers)

	s.registerTool(ToolDefinition{
		Name:        "show_compile",
		Description: "Pre-compile a show project into a .mkshow.json artifact (with checkpoints and delta frames) and load it into the desktop show runner for playback.",
		InputSchema: objectSchema(map[string]any{
			"projectId":      propString("Show project ID to compile"),
			"saveCompiled":   propBool("Persist compiled .mkshow.json file to shows/ (default true)"),
			"loadIntoRunner": propBool("Load/prepare project in desktop runner immediately (default true)"),
			"activateInUI":   propBool("Activate project in desktop GUI Show tab (default true)"),
		}, "projectId"),
	}, s.toolShowCompile)

	s.registerTool(ToolDefinition{
		Name:        "show_evaluate_at",
		Description: "Evaluate fixture lighting states, groupDelays and pyroActive at one or more timestamps (works offline without playing live).",
		InputSchema: objectSchema(map[string]any{
			"projectId":     propString("Show project ID"),
			"timeMs":        propInt("Single timestamp in ms to evaluate"),
			"timesMs":       map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "Multiple timestamps in ms to evaluate (max 50)"},
			"fixtureIds":    propStringArray("Optional subset of fixture IDs to return"),
			"enabledOnly":   propBool("Only include fixtures with enabled=true"),
			"freezeEffects": propBool("Also evaluate dynamic effects (strobe/breathe/HSV/movement) frozen at each timestamp"),
		}, "projectId"),
	}, s.toolShowEvaluateAt)

	s.registerTool(ToolDefinition{
		Name:        "show_playback",
		Description: "Control the desktop console's pre-compiled show playback engine (status, load, play, pause, stop, seek, nudge, set_live_sync, blackout). Drives both the 3D preview and live server when liveSync=true.",
		InputSchema: objectSchema(map[string]any{
			"action":    propString("Playback action", "status", "load", "play", "pause", "stop", "seek", "nudge", "set_live_sync", "blackout"),
			"projectId": propString("Optional project ID to load before load/play"),
			"timeMs":    propInt("Timestamp in ms (for seek, or initial position on play)"),
			"deltaMs":   propInt("Relative offset in ms (for nudge)"),
			"liveSync":  propBool("Enable/disable real-time server sync (for set_live_sync or optional toggle before play)"),
			"ids":       propStringArray("Fixture IDs to blackout (for blackout; defaults to all live/show fixtures)"),
		}, "action"),
	}, s.toolShowPlayback)
}

type rawClipInput struct {
	ID           string            `json:"id"`
	TrackID      string            `json:"trackId"`
	Kind         string            `json:"kind"`
	Label        string            `json:"label"`
	StartMs      *int64            `json:"startMs"`
	DurationMs   *int64            `json:"durationMs"`
	Easing       string            `json:"easing"`
	Locked       *bool             `json:"locked"`
	Muted        *bool             `json:"muted"`
	SceneID      string            `json:"sceneId"`
	TargetIDs    []string          `json:"targetIds"`
	PyroAction   string            `json:"pyroAction"`
	PyroPatch    json.RawMessage   `json:"pyroPatch"`
	StartPatch   json.RawMessage   `json:"startPatch"`
	EndPatch     json.RawMessage   `json:"endPatch"`
	Keyframes    []rawKeyframeSpec `json:"keyframes"`
	StaggerTicks *int              `json:"staggerTicks"`
	ColorTag     string            `json:"colorTag"`
}

type rawKeyframeSpec struct {
	ID       string          `json:"id"`
	OffsetMs int64           `json:"offsetMs"`
	Easing   string          `json:"easing"`
	Patch    json.RawMessage `json:"patch"`
}

func decodeClipKeyframes(rawKfs []rawKeyframeSpec, clipID string) ([]show.ClipKeyframe, error) {
	if rawKfs == nil {
		return nil, nil
	}
	out := make([]show.ClipKeyframe, 0, len(rawKfs))
	for i, rk := range rawKfs {
		p, err := decodeFlexibleCuePatch(rk.Patch)
		if err != nil {
			return nil, fmt.Errorf("keyframe[%d]: %w", i, err)
		}
		if rk.Easing != "" && !validEasings[rk.Easing] {
			return nil, fmt.Errorf("keyframe[%d]: invalid easing %q", i, rk.Easing)
		}
		id := strings.TrimSpace(rk.ID)
		if id == "" {
			id = fmt.Sprintf("kf-%s-%d-%d", clipID, time.Now().UnixNano()%100000, i)
		}
		offset := rk.OffsetMs
		if offset < 0 {
			offset = 0
		}
		out = append(out, show.ClipKeyframe{
			ID:       id,
			OffsetMs: offset,
			Easing:   rk.Easing,
			Patch:    p,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].OffsetMs < out[j].OffsetMs
	})
	return out, nil
}

func decodeRawClip(rc rawClipInput, idx int) (show.TimelineClip, error) {
	id := strings.TrimSpace(rc.ID)
	if id == "" {
		id = fmt.Sprintf("clip-%d-%d", time.Now().UnixMilli(), idx)
	}
	kind := strings.ToLower(strings.TrimSpace(rc.Kind))
	if kind == "" {
		if rc.PyroAction != "" || (len(rc.PyroPatch) > 0 && string(rc.PyroPatch) != "null") {
			kind = "pyro"
		} else if strings.TrimSpace(rc.SceneID) != "" {
			kind = "scene"
		} else {
			kind = "patch"
		}
	}
	if kind != "scene" && kind != "patch" && kind != "pyro" {
		return show.TimelineClip{}, fmt.Errorf("invalid clip kind %q, expected patch|scene|pyro", rc.Kind)
	}
	if kind == "pyro" && rc.PyroAction == "" {
		rc.PyroAction = "fire"
	}
	pyroPatch, err := decodePyroPatch(rc.PyroPatch)
	if err != nil {
		return show.TimelineClip{}, fmt.Errorf("pyroPatch: %w", err)
	}
	easing := strings.TrimSpace(rc.Easing)
	if easing == "" {
		easing = "easeInOut"
	}
	if !validEasings[easing] {
		return show.TimelineClip{}, fmt.Errorf("invalid easing %q", easing)
	}
	var startMs, durMs int64
	if rc.StartMs != nil && *rc.StartMs > 0 {
		startMs = *rc.StartMs
	}
	if rc.DurationMs != nil && *rc.DurationMs >= 0 {
		durMs = *rc.DurationMs
	} else if kind == "patch" {
		durMs = 2000
	} else if kind == "pyro" && rc.PyroAction == "hold" {
		durMs = 1000
	}
	sp, err := decodeFlexibleCuePatch(rc.StartPatch)
	if err != nil {
		return show.TimelineClip{}, fmt.Errorf("startPatch: %w", err)
	}
	ep, err := decodeFlexibleCuePatch(rc.EndPatch)
	if err != nil {
		return show.TimelineClip{}, fmt.Errorf("endPatch: %w", err)
	}
	kfs, err := decodeClipKeyframes(rc.Keyframes, id)
	if err != nil {
		return show.TimelineClip{}, err
	}
	stagger := 0
	if rc.StaggerTicks != nil {
		stagger = *rc.StaggerTicks
		if stagger < 0 {
			stagger = 0
		} else if stagger > 40 {
			stagger = 40
		}
	}
	locked := false
	if rc.Locked != nil {
		locked = *rc.Locked
	}
	label := strings.TrimSpace(rc.Label)
	if label == "" {
		if kind == "scene" {
			label = "场景快照"
		} else if kind == "pyro" {
			label = "单次点火"
			if rc.PyroAction == "hold" {
				label = "持续喷射"
			}
		} else {
			label = "参数过渡"
		}
	}
	return show.TimelineClip{
		ID:           id,
		TrackID:      strings.TrimSpace(rc.TrackID),
		Kind:         kind,
		Label:        label,
		StartMs:      startMs,
		DurationMs:   durMs,
		Easing:       easing,
		Locked:       locked,
		Muted:        rc.Muted != nil && *rc.Muted,
		SceneID:      strings.TrimSpace(rc.SceneID),
		TargetIDs:    rc.TargetIDs,
		PyroAction:   rc.PyroAction,
		PyroPatch:    pyroPatch,
		StartPatch:   sp,
		EndPatch:     ep,
		Keyframes:    kfs,
		StaggerTicks: stagger,
		ColorTag:     strings.TrimSpace(rc.ColorTag),
	}, nil
}

func (s *Server) collectFixtureKinds(stageID, sceneName string) (map[string]string, map[string][]string) {
	kinds := make(map[string]string)
	byKind := make(map[string][]string)

	if s.deps.WS != nil {
		if snap := s.deps.WS.Snapshot(); snap != nil && len(snap.Fixtures) > 0 {
			for _, f := range snap.Fixtures {
				if stageID != "" && f.StageID != stageID {
					continue
				}
				kinds[f.ID] = f.Kind
				byKind[f.Kind] = append(byKind[f.Kind], f.ID)
			}
		}
	}
	if len(kinds) == 0 && s.deps.SceneStore != nil && strings.TrimSpace(sceneName) != "" {
		if doc, err := s.deps.SceneStore.Load(sceneName); err == nil && doc != nil {
			for _, f := range doc.Fixtures {
				if stageID != "" && f.StageID != "" && f.StageID != stageID {
					continue
				}
				kinds[f.ID] = f.Kind
				byKind[f.Kind] = append(byKind[f.Kind], f.ID)
			}
		}
	}
	return kinds, byKind
}

func (s *Server) resolveFilterIDsForShow(flt *fixtureFilter, stageID, sceneName string) []string {
	if flt == nil {
		return nil
	}
	if s.deps.WS != nil {
		if snap := s.deps.WS.Snapshot(); snap != nil && len(snap.Fixtures) > 0 {
			matched := selectLiveFixtures(snap, nil, flt, stageID)
			out := make([]string, 0, len(matched))
			for _, f := range matched {
				out = append(out, f.ID)
			}
			return out
		}
	}
	if s.deps.SceneStore != nil && strings.TrimSpace(sceneName) != "" {
		if doc, err := s.deps.SceneStore.Load(sceneName); err == nil && doc != nil {
			effStage := strings.TrimSpace(stageID)
			if strings.TrimSpace(flt.StageID) != "" {
				effStage = strings.TrimSpace(flt.StageID)
			}
			kind := strings.ToLower(strings.TrimSpace(flt.Kind))
			group := strings.TrimSpace(flt.Group)
			nameSub := strings.ToLower(strings.TrimSpace(flt.NameContains))
			var out []string
			for _, f := range doc.Fixtures {
				if effStage != "" && f.StageID != "" && f.StageID != effStage {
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
				out = append(out, f.ID)
			}
			return out
		}
	}
	return nil
}

func (s *Server) persistAndSyncShow(proj show.ShowProject, syncToRunner, activateInUI bool) (show.ShowProject, error) {
	if s.deps.ShowStore == nil {
		return proj, errNotAvailable("show store")
	}
	if proj.BaseStates == nil {
		proj.BaseStates = make(map[string]protocol.LightingState)
	}
	if proj.Tracks == nil {
		proj.Tracks = []show.TimelineTrack{}
	}
	if proj.Clips == nil {
		proj.Clips = []show.TimelineClip{}
	}
	if len(proj.FixtureKinds) == 0 {
		kinds, _ := s.collectFixtureKinds(proj.StageID, proj.SceneName)
		if len(kinds) > 0 {
			proj.FixtureKinds = kinds
		}
	}
	if s.deps.WS != nil {
		proj = show.WithPyroLayout(proj, s.deps.WS.Snapshot())
	}
	if err := validatePyroTracks(proj); err != nil {
		return proj, err
	}
	saved, err := s.deps.ShowStore.SaveProject(proj)
	if err != nil {
		return proj, err
	}
	if syncToRunner && s.deps.Runner != nil {
		cur := s.deps.Runner.State()
		if activateInUI || cur.ProjectID == "" || cur.ProjectID == saved.ID {
			s.deps.Runner.LoadProject(saved)
		}
	}
	if s.deps.Callbacks.OnShowProjectUpdated != nil {
		s.deps.Callbacks.OnShowProjectUpdated(ShowProjectSyncEvent{
			Project:  saved,
			Activate: activateInUI,
		})
	}
	return saved, nil
}

func (s *Server) hasCompiledFile(projectID string) bool {
	if s.deps.ShowStore == nil {
		return false
	}
	base := filepath.Base(strings.TrimSpace(projectID))
	if base == "" || base == "." || base == ".." {
		return false
	}
	_, err := os.Stat(filepath.Join(s.deps.ShowStore.Dir(), base+".mkshow.json"))
	return err == nil
}

func (s *Server) toolShowListProjects(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		StageID string `json:"stageId"`
	}
	if len(bytes.TrimSpace(raw)) > 0 {
		if err := decodeArgs(raw, &args); err != nil {
			return errResult("invalid arguments: %v", err)
		}
	}
	filterStage := strings.TrimSpace(args.StageID)
	list, err := s.deps.ShowStore.ListProjects()
	if err != nil {
		return errResult("failed to list show projects: %v", err)
	}
	summaries := make([]map[string]any, 0, len(list))
	for _, p := range list {
		if filterStage != "" && strings.TrimSpace(p.StageID) != filterStage {
			continue
		}
		item := map[string]any{
			"id":          p.ID,
			"name":        p.Name,
			"stageId":     p.StageID,
			"sceneName":   p.SceneName,
			"durationMs":  p.DurationMs,
			"bpm":         p.BPM,
			"stepMs":      p.StepMs,
			"trackCount":  len(p.Tracks),
			"clipCount":   len(p.Clips),
			"markerCount": len(p.Markers),
			"hasAudio":    p.Audio != nil && p.Audio.MediaKey != "",
			"hasCompiled": s.hasCompiledFile(p.ID),
			"updatedAt":   p.UpdatedAt,
		}
		if p.Audio != nil {
			item["audioFileName"] = p.Audio.FileName
			item["audioDurationMs"] = p.Audio.DurationMs
			item["beatCount"] = len(p.Audio.Beats)
			item["detectedBpm"] = p.Audio.DetectedBPM
		}
		summaries = append(summaries, item)
	}
	out := map[string]any{
		"dir":      s.deps.ShowStore.Dir(),
		"count":    len(summaries),
		"projects": summaries,
	}
	if s.deps.Runner != nil {
		out["playback"] = s.deps.Runner.State()
	}
	return okResult(out)
}

func (s *Server) toolShowGetProject(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		ID                string `json:"id"`
		TrackID           string `json:"trackId"`
		FromMs            *int64 `json:"fromMs"`
		ToMs              *int64 `json:"toMs"`
		IncludeBaseStates bool   `json:"includeBaseStates"`
		IncludeRawBeats   bool   `json:"includeRawBeats"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	id := strings.TrimSpace(args.ID)
	if id == "" {
		return errResult("project 'id' is required")
	}
	proj, err := s.deps.ShowStore.LoadProject(id)
	if err != nil {
		return errResult("failed to load project %q: %v", id, err)
	}

	cp := *proj
	if !args.IncludeBaseStates {
		cp.BaseStates = nil
	}
	if cp.Audio != nil && !args.IncludeRawBeats {
		aud := *cp.Audio
		aud.RawBeats = nil
		cp.Audio = &aud
	}
	if args.TrackID != "" || args.FromMs != nil || args.ToMs != nil {
		filtered := make([]show.TimelineClip, 0, len(proj.Clips))
		for _, c := range proj.Clips {
			if args.TrackID != "" && c.TrackID != args.TrackID {
				continue
			}
			endMs := c.StartMs + c.DurationMs
			if args.FromMs != nil && endMs < *args.FromMs {
				continue
			}
			if args.ToMs != nil && c.StartMs > *args.ToMs {
				continue
			}
			filtered = append(filtered, c)
		}
		cp.Clips = filtered
	}

	out := map[string]any{
		"project":     cp,
		"hasCompiled": s.hasCompiledFile(proj.ID),
	}
	if s.deps.Runner != nil {
		st := s.deps.Runner.State()
		if st.ProjectID == proj.ID {
			out["playback"] = st
		}
	}
	return okResult(out)
}

func (s *Server) toolShowCreateProject(raw json.RawMessage) CallToolResult {
	var args struct {
		ID                 string                `json:"id"`
		Name               string                `json:"name"`
		StageID            string                `json:"stageId"`
		SceneName          string                `json:"sceneName"`
		DurationMs         int64                 `json:"durationMs"`
		BPM                float64               `json:"bpm"`
		StepMs             int                   `json:"stepMs"`
		Tracks             showTrackInputs       `json:"tracks"`
		PyroKinds          map[string]string     `json:"pyroKinds"`
		Clips              []rawClipInput        `json:"clips"`
		Markers            []show.TimelineMarker `json:"markers"`
		AutoPopulateTracks bool                  `json:"autoPopulateTracks"`
		SyncToRunner       *bool                 `json:"syncToRunner"`
		ActivateInUI       *bool                 `json:"activateInUI"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	name := strings.TrimSpace(args.Name)
	if name == "" {
		return errResult("project 'name' is required")
	}
	id := strings.TrimSpace(args.ID)
	if id == "" {
		id = fmt.Sprintf("show-%d", time.Now().UnixMilli())
	}
	dur := args.DurationMs
	if dur <= 0 {
		dur = 60000
	}
	bpm := args.BPM
	if bpm <= 0 {
		bpm = 120
	}
	stepMs := args.StepMs
	if stepMs < 20 {
		stepMs = 50
	}

	stageID := strings.TrimSpace(args.StageID)
	if stageID == "" && s.deps.WS != nil {
		stageID = resolveDefaultStageID(s.deps.WS.Snapshot(), "")
	}
	sceneName := strings.TrimSpace(args.SceneName)
	fixtureKinds, byKind := s.collectFixtureKinds(stageID, sceneName)

	tracks := make([]show.TimelineTrack, 0, len(args.Tracks))
	for i, tr := range args.Tracks {
		if strings.TrimSpace(tr.ID) == "" {
			tr.ID = fmt.Sprintf("tr-%d-%d", time.Now().UnixMilli(), i)
		}
		if tr.Kind != "scene" && tr.Kind != "fixture" && tr.Kind != "pyro" {
			tr.Kind = "fixture"
		}
		if strings.TrimSpace(tr.Name) == "" {
			if tr.Kind == "scene" {
				tr.Name = "场景快照轨"
			} else if tr.Kind == "pyro" {
				tr.Name = "烟火轨"
			} else {
				tr.Name = fmt.Sprintf("灯具轨 %d", i+1)
			}
		}
		tracks = append(tracks, tr)
	}
	if len(tracks) == 0 && args.AutoPopulateTracks {
		tracks = append(tracks, show.TimelineTrack{
			ID:   "tr-scenes",
			Name: "场景快照",
			Kind: "scene",
		})
		kindLabels := []struct {
			kind  string
			label string
		}{
			{"profile", "聚光灯"},
			{"laser", "激光"},
			{"q7", "Q7 方灯"},
			{"line", "Line 条灯"},
			{"follow", "跟随灯"},
		}
		for _, kl := range kindLabels {
			if ids := byKind[kl.kind]; len(ids) > 0 {
				tracks = append(tracks, show.TimelineTrack{
					ID:        "tr-" + kl.kind,
					Name:      kl.label,
					Kind:      "fixture",
					TargetIDs: ids,
				})
			}
		}
	}

	clips := make([]show.TimelineClip, 0, len(args.Clips))
	for i, rc := range args.Clips {
		c, err := decodeRawClip(rc, i)
		if err != nil {
			return errResult("clip[%d]: %v", i, err)
		}
		dur = max(dur, showClipEndMs(c, tracks))
		clips = append(clips, c)
	}

	markers := make([]show.TimelineMarker, 0, len(args.Markers))
	for i, m := range args.Markers {
		if strings.TrimSpace(m.ID) == "" {
			m.ID = fmt.Sprintf("mk-%d-%d", time.Now().UnixMilli(), i)
		}
		if m.Color == "" {
			m.Color = "default"
		}
		markers = append(markers, m)
	}

	proj := show.ShowProject{
		Format:       "monokit-show-project",
		Version:      1,
		ID:           id,
		Name:         name,
		StageID:      stageID,
		SceneName:    sceneName,
		DurationMs:   dur,
		BPM:          bpm,
		StepMs:       stepMs,
		Markers:      markers,
		FixtureKinds: fixtureKinds,
		PyroKinds:    args.PyroKinds,
		BaseStates:   make(map[string]protocol.LightingState),
		Tracks:       tracks,
		Clips:        clips,
	}

	syncRunner := true
	if args.SyncToRunner != nil {
		syncRunner = *args.SyncToRunner
	}
	activateUI := true
	if args.ActivateInUI != nil {
		activateUI = *args.ActivateInUI
	}
	saved, err := s.persistAndSyncShow(proj, syncRunner, activateUI)
	if err != nil {
		return errResult("failed to save project: %v", err)
	}
	return okResult(map[string]any{
		"ok":         true,
		"id":         saved.ID,
		"name":       saved.Name,
		"durationMs": saved.DurationMs,
		"trackCount": len(saved.Tracks),
		"clipCount":  len(saved.Clips),
		"tracks":     saved.Tracks,
	})
}

func (s *Server) toolShowSaveProject(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		ID           string                            `json:"id"`
		Name         *string                           `json:"name"`
		StageID      *string                           `json:"stageId"`
		SceneName    *string                           `json:"sceneName"`
		DurationMs   *int64                            `json:"durationMs"`
		BPM          *float64                          `json:"bpm"`
		StepMs       *int                              `json:"stepMs"`
		FixtureKinds map[string]string                 `json:"fixtureKinds"`
		PyroKinds    map[string]string                 `json:"pyroKinds"`
		BaseStates   map[string]protocol.LightingState `json:"baseStates"`
		Tracks       *showTrackInputs                  `json:"tracks"`
		Clips        *[]rawClipInput                   `json:"clips"`
		Markers      *[]show.TimelineMarker            `json:"markers"`
		SyncToRunner *bool                             `json:"syncToRunner"`
		ActivateInUI *bool                             `json:"activateInUI"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	id := strings.TrimSpace(args.ID)
	if id == "" {
		return errResult("project 'id' is required")
	}

	var proj show.ShowProject
	if existing, err := s.deps.ShowStore.LoadProject(id); err == nil && existing != nil {
		proj = *existing
	} else {
		proj = show.ShowProject{
			Format:     "monokit-show-project",
			Version:    1,
			ID:         id,
			Name:       id,
			DurationMs: 60000,
			BPM:        120,
			StepMs:     50,
			BaseStates: make(map[string]protocol.LightingState),
			Tracks:     []show.TimelineTrack{},
			Clips:      []show.TimelineClip{},
		}
	}

	if args.Name != nil {
		proj.Name = strings.TrimSpace(*args.Name)
	}
	if args.StageID != nil {
		proj.StageID = strings.TrimSpace(*args.StageID)
	}
	if args.SceneName != nil {
		proj.SceneName = strings.TrimSpace(*args.SceneName)
	}
	if args.DurationMs != nil && *args.DurationMs > 0 {
		proj.DurationMs = *args.DurationMs
	}
	if args.BPM != nil && *args.BPM > 0 {
		proj.BPM = *args.BPM
	}
	if args.StepMs != nil && *args.StepMs >= 20 {
		proj.StepMs = *args.StepMs
	}
	if args.FixtureKinds != nil {
		proj.FixtureKinds = args.FixtureKinds
	}
	if args.PyroKinds != nil {
		proj.PyroKinds = args.PyroKinds
	}
	if args.BaseStates != nil {
		proj.BaseStates = args.BaseStates
	}
	if args.Tracks != nil {
		tracks := make([]show.TimelineTrack, 0, len(*args.Tracks))
		for i, tr := range *args.Tracks {
			if strings.TrimSpace(tr.ID) == "" {
				tr.ID = fmt.Sprintf("tr-%d-%d", time.Now().UnixMilli(), i)
			}
			if tr.Kind != "scene" && tr.Kind != "fixture" && tr.Kind != "pyro" {
				tr.Kind = "fixture"
			}
			tracks = append(tracks, tr)
		}
		proj.Tracks = tracks
	}
	if args.Clips != nil {
		clips := make([]show.TimelineClip, 0, len(*args.Clips))
		for i, rc := range *args.Clips {
			c, err := decodeRawClip(rc, i)
			if err != nil {
				return errResult("clip[%d]: %v", i, err)
			}
			clips = append(clips, c)
		}
		proj.Clips = clips
	}
	if args.Markers != nil {
		markers := make([]show.TimelineMarker, 0, len(*args.Markers))
		for i, m := range *args.Markers {
			if strings.TrimSpace(m.ID) == "" {
				m.ID = fmt.Sprintf("mk-%d-%d", time.Now().UnixMilli(), i)
			}
			markers = append(markers, m)
		}
		proj.Markers = markers
	}

	syncRunner := true
	if args.SyncToRunner != nil {
		syncRunner = *args.SyncToRunner
	}
	activateUI := false
	if args.ActivateInUI != nil {
		activateUI = *args.ActivateInUI
	}
	saved, err := s.persistAndSyncShow(proj, syncRunner, activateUI)
	if err != nil {
		return errResult("failed to save project: %v", err)
	}
	return okResult(map[string]any{
		"ok":          true,
		"id":          saved.ID,
		"name":        saved.Name,
		"durationMs":  saved.DurationMs,
		"trackCount":  len(saved.Tracks),
		"clipCount":   len(saved.Clips),
		"markerCount": len(saved.Markers),
		"updatedAt":   saved.UpdatedAt,
	})
}

func (s *Server) toolShowDeleteProject(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		ID string `json:"id"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	id := strings.TrimSpace(args.ID)
	if id == "" {
		return errResult("project 'id' is required")
	}
	if s.deps.Runner != nil {
		s.deps.Runner.UnloadIfProject(id)
	}
	if err := s.deps.ShowStore.DeleteProject(id); err != nil {
		return errResult("failed to delete project %q: %v", id, err)
	}
	if s.deps.Callbacks.OnShowProjectDeleted != nil {
		s.deps.Callbacks.OnShowProjectDeleted(id)
	}
	return okResult(map[string]any{"ok": true, "deletedId": id})
}

func (s *Server) toolShowEditTracks(raw json.RawMessage) CallToolResult {
	if err := rejectPyroDirections(raw); err != nil {
		return errResult("invalid track arguments: %v", err)
	}
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	type trackOp struct {
		Action     string         `json:"action"`
		TrackID    string         `json:"trackId"`
		Name       *string        `json:"name"`
		Kind       *string        `json:"kind"`
		Muted      *bool          `json:"muted"`
		TargetIDs  *[]string      `json:"targetIds"`
		Filter     *fixtureFilter `json:"filter"`
		TrackOrder []string       `json:"trackOrder"`
	}
	var args struct {
		ProjectID    string    `json:"projectId"`
		Operations   []trackOp `json:"operations"`
		SyncToRunner *bool     `json:"syncToRunner"`
		ActivateInUI *bool     `json:"activateInUI"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	proj, err := s.deps.ShowStore.LoadProject(args.ProjectID)
	if err != nil {
		return errResult("failed to load project %q: %v", args.ProjectID, err)
	}
	if len(args.Operations) == 0 {
		return errResult("operations must not be empty")
	}

	var addedIDs []string
	for i, op := range args.Operations {
		switch strings.ToLower(strings.TrimSpace(op.Action)) {
		case "add":
			tid := strings.TrimSpace(op.TrackID)
			if tid == "" {
				tid = fmt.Sprintf("tr-%d-%d", time.Now().UnixMilli(), i)
			}
			kind := "fixture"
			if op.Kind != nil && (*op.Kind == "scene" || *op.Kind == "fixture" || *op.Kind == "pyro") {
				kind = *op.Kind
			}
			name := "灯具轨"
			if kind == "scene" {
				name = "场景快照轨"
			} else if kind == "pyro" {
				name = "烟火轨"
				if op.Filter != nil {
					return errResult("operations[%d]: use targetIds for pyro devices", i)
				}
			}
			if op.Name != nil && strings.TrimSpace(*op.Name) != "" {
				name = strings.TrimSpace(*op.Name)
			}
			var targets []string
			if op.TargetIDs != nil {
				targets = *op.TargetIDs
			} else if op.Filter != nil {
				targets = s.resolveFilterIDsForShow(op.Filter, proj.StageID, proj.SceneName)
			}
			muted := false
			if op.Muted != nil {
				muted = *op.Muted
			}
			proj.Tracks = append(proj.Tracks, show.TimelineTrack{
				ID:        tid,
				Name:      name,
				Kind:      kind,
				Muted:     muted,
				TargetIDs: targets,
			})
			addedIDs = append(addedIDs, tid)

		case "update":
			tid := strings.TrimSpace(op.TrackID)
			found := false
			for ti := range proj.Tracks {
				if proj.Tracks[ti].ID != tid {
					continue
				}
				found = true
				if op.Name != nil {
					proj.Tracks[ti].Name = strings.TrimSpace(*op.Name)
				}
				if op.Kind != nil && (*op.Kind == "scene" || *op.Kind == "fixture" || *op.Kind == "pyro") {
					proj.Tracks[ti].Kind = *op.Kind
				}
				if proj.Tracks[ti].Kind == "pyro" && op.Filter != nil {
					return errResult("operations[%d]: use targetIds for pyro devices", i)
				}
				if op.Muted != nil {
					proj.Tracks[ti].Muted = *op.Muted
				}
				if op.TargetIDs != nil {
					proj.Tracks[ti].TargetIDs = *op.TargetIDs
				} else if op.Filter != nil {
					proj.Tracks[ti].TargetIDs = s.resolveFilterIDsForShow(op.Filter, proj.StageID, proj.SceneName)
				}
				break
			}
			if !found {
				return errResult("operations[%d]: track %q not found", i, tid)
			}

		case "delete":
			tid := strings.TrimSpace(op.TrackID)
			nextTracks := make([]show.TimelineTrack, 0, len(proj.Tracks))
			removed := false
			for _, tr := range proj.Tracks {
				if tr.ID == tid {
					removed = true
					continue
				}
				nextTracks = append(nextTracks, tr)
			}
			if !removed {
				return errResult("operations[%d]: track %q not found", i, tid)
			}
			proj.Tracks = nextTracks
			nextClips := make([]show.TimelineClip, 0, len(proj.Clips))
			for _, c := range proj.Clips {
				if c.TrackID != tid {
					nextClips = append(nextClips, c)
				}
			}
			proj.Clips = nextClips

		case "reorder":
			if len(op.TrackOrder) == 0 {
				return errResult("operations[%d]: reorder requires trackOrder", i)
			}
			byID := make(map[string]show.TimelineTrack, len(proj.Tracks))
			for _, tr := range proj.Tracks {
				byID[tr.ID] = tr
			}
			seen := make(map[string]bool, len(proj.Tracks))
			ordered := make([]show.TimelineTrack, 0, len(proj.Tracks))
			for _, tid := range op.TrackOrder {
				if tr, ok := byID[tid]; ok && !seen[tid] {
					ordered = append(ordered, tr)
					seen[tid] = true
				}
			}
			for _, tr := range proj.Tracks {
				if !seen[tr.ID] {
					ordered = append(ordered, tr)
				}
			}
			proj.Tracks = ordered

		default:
			return errResult("operations[%d]: unknown action %q", i, op.Action)
		}
	}

	syncRunner := true
	if args.SyncToRunner != nil {
		syncRunner = *args.SyncToRunner
	}
	activateUI := false
	if args.ActivateInUI != nil {
		activateUI = *args.ActivateInUI
	}
	saved, err := s.persistAndSyncShow(*proj, syncRunner, activateUI)
	if err != nil {
		return errResult("failed to save project: %v", err)
	}
	return okResult(map[string]any{
		"ok":         true,
		"projectId":  saved.ID,
		"addedIds":   addedIDs,
		"trackCount": len(saved.Tracks),
		"clipCount":  len(saved.Clips),
		"tracks":     saved.Tracks,
	})
}

func (s *Server) toolShowEditClips(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	type clipOp struct {
		Action       string            `json:"action"`
		ClipID       string            `json:"clipId"`
		ClipIDs      []string          `json:"clipIds"`
		TrackID      string            `json:"trackId"`
		Kind         string            `json:"kind"`
		Label        *string           `json:"label"`
		StartMs      *int64            `json:"startMs"`
		DurationMs   *int64            `json:"durationMs"`
		Easing       *string           `json:"easing"`
		Locked       *bool             `json:"locked"`
		Muted        *bool             `json:"muted"`
		SceneID      *string           `json:"sceneId"`
		TargetIDs    *[]string         `json:"targetIds"`
		PyroAction   *string           `json:"pyroAction"`
		PyroPatch    json.RawMessage   `json:"pyroPatch"`
		StartPatch   json.RawMessage   `json:"startPatch"`
		EndPatch     json.RawMessage   `json:"endPatch"`
		Keyframes    []rawKeyframeSpec `json:"keyframes"`
		HasKeyframes bool              `json:"-"`
		StaggerTicks *int              `json:"staggerTicks"`
		ColorTag     *string           `json:"colorTag"`
		FromMs       *int64            `json:"fromMs"`
		ToMs         *int64            `json:"toMs"`
	}
	var args struct {
		ProjectID          string            `json:"projectId"`
		Operations         []json.RawMessage `json:"operations"`
		AutoExtendDuration *bool             `json:"autoExtendDuration"`
		SyncToRunner       *bool             `json:"syncToRunner"`
		ActivateInUI       *bool             `json:"activateInUI"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	proj, err := s.deps.ShowStore.LoadProject(args.ProjectID)
	if err != nil {
		return errResult("failed to load project %q: %v", args.ProjectID, err)
	}
	if len(args.Operations) == 0 {
		return errResult("operations must not be empty")
	}

	autoExtend := true
	if args.AutoExtendDuration != nil {
		autoExtend = *args.AutoExtendDuration
	}
	trackKinds := make(map[string]string, len(proj.Tracks))
	for _, tr := range proj.Tracks {
		trackKinds[tr.ID] = tr.Kind
	}

	var addedIDs []string
	var updatedIDs []string
	deletedCount := 0

	for i, rawOp := range args.Operations {
		var rawMap map[string]json.RawMessage
		if err := json.Unmarshal(rawOp, &rawMap); err != nil {
			return errResult("operations[%d]: invalid JSON object: %v", i, err)
		}
		var op clipOp
		if err := json.Unmarshal(rawOp, &op); err != nil {
			return errResult("operations[%d]: %v", i, err)
		}
		_, hasStartPatch := rawMap["startPatch"]
		_, hasEndPatch := rawMap["endPatch"]
		_, hasKfs := rawMap["keyframes"]

		switch strings.ToLower(strings.TrimSpace(op.Action)) {
		case "add":
			tid := strings.TrimSpace(op.TrackID)
			if _, ok := trackKinds[tid]; tid == "" || !ok {
				return errResult("operations[%d]: valid trackId is required (track %q not found)", i, tid)
			}
			if trackKinds[tid] == "pyro" {
				if err := rejectPyroDirections(rawOp); err != nil {
					return errResult("operations[%d]: %v", i, err)
				}
				if op.Kind == "" {
					op.Kind = "pyro"
				}
			}
			rc := rawClipInput{
				ID:           op.ClipID,
				TrackID:      tid,
				Kind:         op.Kind,
				StartMs:      op.StartMs,
				DurationMs:   op.DurationMs,
				Locked:       op.Locked,
				Muted:        op.Muted,
				PyroPatch:    op.PyroPatch,
				StartPatch:   op.StartPatch,
				EndPatch:     op.EndPatch,
				Keyframes:    op.Keyframes,
				StaggerTicks: op.StaggerTicks,
			}
			if op.Label != nil {
				rc.Label = *op.Label
			}
			if op.PyroAction != nil {
				rc.PyroAction = *op.PyroAction
			}
			if op.Easing != nil {
				rc.Easing = *op.Easing
			}
			if op.SceneID != nil {
				rc.SceneID = *op.SceneID
			}
			if op.TargetIDs != nil {
				rc.TargetIDs = *op.TargetIDs
			}
			if op.ColorTag != nil {
				rc.ColorTag = *op.ColorTag
			}
			clip, err := decodeRawClip(rc, i)
			if err != nil {
				return errResult("operations[%d]: %v", i, err)
			}
			proj.Clips = append(proj.Clips, clip)
			addedIDs = append(addedIDs, clip.ID)
			if autoExtend {
				proj.DurationMs = max(proj.DurationMs, showClipEndMs(clip, proj.Tracks))
			}

		case "update":
			cid := strings.TrimSpace(op.ClipID)
			if cid == "" {
				return errResult("operations[%d]: update requires clipId", i)
			}
			found := false
			for ci := range proj.Clips {
				if proj.Clips[ci].ID != cid {
					continue
				}
				found = true
				c := &proj.Clips[ci]
				if tid := strings.TrimSpace(op.TrackID); tid != "" {
					if _, ok := trackKinds[tid]; !ok {
						return errResult("operations[%d]: track %q not found", i, tid)
					}
					c.TrackID = tid
				}
				if op.Kind != "" {
					k := strings.ToLower(strings.TrimSpace(op.Kind))
					if k != "scene" && k != "patch" && k != "pyro" {
						return errResult("operations[%d]: invalid kind %q", i, op.Kind)
					}
					if (k == "pyro") != (c.Kind == "pyro") {
						return errResult("operations[%d]: create a new clip when switching between pyro and lighting", i)
					}
					c.Kind = k
				}
				if c.Kind == "pyro" {
					if err := rejectPyroDirections(rawOp); err != nil {
						return errResult("operations[%d]: %v", i, err)
					}
				}
				if op.PyroAction != nil {
					c.PyroAction = *op.PyroAction
				}
				if len(op.PyroPatch) > 0 {
					patch, err := decodePyroPatch(op.PyroPatch)
					if err != nil {
						return errResult("operations[%d] pyroPatch: %v", i, err)
					}
					c.PyroPatch = patch
				}
				if op.Label != nil {
					c.Label = strings.TrimSpace(*op.Label)
				}
				if op.StartMs != nil {
					if *op.StartMs < 0 {
						c.StartMs = 0
					} else {
						c.StartMs = *op.StartMs
					}
				}
				if op.DurationMs != nil {
					if *op.DurationMs < 0 {
						c.DurationMs = 0
					} else {
						c.DurationMs = *op.DurationMs
					}
				}
				if op.Easing != nil {
					if !validEasings[*op.Easing] {
						return errResult("operations[%d]: invalid easing %q", i, *op.Easing)
					}
					c.Easing = *op.Easing
				}
				if op.Locked != nil {
					c.Locked = *op.Locked
				}
				if op.Muted != nil {
					c.Muted = *op.Muted
				}
				if op.SceneID != nil {
					c.SceneID = strings.TrimSpace(*op.SceneID)
				}
				if op.TargetIDs != nil {
					c.TargetIDs = *op.TargetIDs
				}
				if hasStartPatch {
					sp, err := decodeFlexibleCuePatch(op.StartPatch)
					if err != nil {
						return errResult("operations[%d] startPatch: %v", i, err)
					}
					c.StartPatch = sp
				}
				if hasEndPatch {
					ep, err := decodeFlexibleCuePatch(op.EndPatch)
					if err != nil {
						return errResult("operations[%d] endPatch: %v", i, err)
					}
					c.EndPatch = ep
				}
				if hasKfs {
					kfs, err := decodeClipKeyframes(op.Keyframes, c.ID)
					if err != nil {
						return errResult("operations[%d]: %v", i, err)
					}
					c.Keyframes = kfs
				}
				if op.StaggerTicks != nil {
					st := *op.StaggerTicks
					if st < 0 {
						st = 0
					} else if st > 40 {
						st = 40
					}
					c.StaggerTicks = st
				}
				if op.ColorTag != nil {
					c.ColorTag = strings.TrimSpace(*op.ColorTag)
				}
				if autoExtend {
					proj.DurationMs = max(proj.DurationMs, showClipEndMs(*c, proj.Tracks))
				}
				updatedIDs = append(updatedIDs, c.ID)
				break
			}
			if !found {
				return errResult("operations[%d]: clip %q not found", i, cid)
			}

		case "delete":
			drop := make(map[string]bool)
			if cid := strings.TrimSpace(op.ClipID); cid != "" {
				drop[cid] = true
			}
			for _, cid := range op.ClipIDs {
				if trimmed := strings.TrimSpace(cid); trimmed != "" {
					drop[trimmed] = true
				}
			}
			if len(drop) == 0 {
				return errResult("operations[%d]: delete requires clipId or clipIds", i)
			}
			next := make([]show.TimelineClip, 0, len(proj.Clips))
			for _, c := range proj.Clips {
				if drop[c.ID] {
					deletedCount++
					continue
				}
				next = append(next, c)
			}
			proj.Clips = next

		case "clear_track":
			tid := strings.TrimSpace(op.TrackID)
			if tid == "" {
				return errResult("operations[%d]: clear_track requires trackId", i)
			}
			next := make([]show.TimelineClip, 0, len(proj.Clips))
			for _, c := range proj.Clips {
				if c.TrackID == tid {
					inWindow := true
					if op.FromMs != nil && c.StartMs+c.DurationMs < *op.FromMs {
						inWindow = false
					}
					if op.ToMs != nil && c.StartMs > *op.ToMs {
						inWindow = false
					}
					if inWindow {
						deletedCount++
						continue
					}
				}
				next = append(next, c)
			}
			proj.Clips = next

		default:
			return errResult("operations[%d]: unknown action %q", i, op.Action)
		}
	}

	syncRunner := true
	if args.SyncToRunner != nil {
		syncRunner = *args.SyncToRunner
	}
	activateUI := false
	if args.ActivateInUI != nil {
		activateUI = *args.ActivateInUI
	}
	saved, err := s.persistAndSyncShow(*proj, syncRunner, activateUI)
	if err != nil {
		return errResult("failed to save project: %v", err)
	}
	return okResult(map[string]any{
		"ok":           true,
		"projectId":    saved.ID,
		"durationMs":   saved.DurationMs,
		"addedIds":     addedIDs,
		"updatedIds":   updatedIDs,
		"deletedCount": deletedCount,
		"totalClips":   len(saved.Clips),
	})
}

func (s *Server) toolShowEditMarkers(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		ProjectID     string                `json:"projectId"`
		Action        string                `json:"action"`
		Markers       []show.TimelineMarker `json:"markers"`
		MarkerIDs     []string              `json:"markerIds"`
		Beats         []int64               `json:"beats"`
		AudioOffsetMs *int64                `json:"audioOffsetMs"`
		SyncToRunner  *bool                 `json:"syncToRunner"`
		ActivateInUI  *bool                 `json:"activateInUI"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	proj, err := s.deps.ShowStore.LoadProject(args.ProjectID)
	if err != nil {
		return errResult("failed to load project %q: %v", args.ProjectID, err)
	}

	switch strings.ToLower(strings.TrimSpace(args.Action)) {
	case "add":
		for i, m := range args.Markers {
			if strings.TrimSpace(m.ID) == "" {
				m.ID = fmt.Sprintf("mk-%d-%d", time.Now().UnixMilli(), i)
			}
			if m.Color == "" {
				m.Color = "default"
			}
			proj.Markers = append(proj.Markers, m)
		}
		sort.SliceStable(proj.Markers, func(i, j int) bool {
			return proj.Markers[i].TimeMs < proj.Markers[j].TimeMs
		})

	case "delete":
		drop := make(map[string]bool, len(args.MarkerIDs))
		for _, id := range args.MarkerIDs {
			drop[strings.TrimSpace(id)] = true
		}
		next := make([]show.TimelineMarker, 0, len(proj.Markers))
		for _, m := range proj.Markers {
			if !drop[m.ID] {
				next = append(next, m)
			}
		}
		proj.Markers = next

	case "replace":
		next := make([]show.TimelineMarker, 0, len(args.Markers))
		for i, m := range args.Markers {
			if strings.TrimSpace(m.ID) == "" {
				m.ID = fmt.Sprintf("mk-%d-%d", time.Now().UnixMilli(), i)
			}
			if m.Color == "" {
				m.Color = "default"
			}
			next = append(next, m)
		}
		sort.SliceStable(next, func(i, j int) bool {
			return next[i].TimeMs < next[j].TimeMs
		})
		proj.Markers = next

	case "set_beats":
		if proj.Audio == nil {
			proj.Audio = &show.AudioTrackMeta{}
		}
		if args.Beats != nil {
			beats := make([]int64, len(args.Beats))
			copy(beats, args.Beats)
			sort.Slice(beats, func(i, j int) bool { return beats[i] < beats[j] })
			proj.Audio.Beats = beats
			proj.Audio.ManualBeats = beats
			proj.Audio.BeatSource = "manual"
		}
		if args.AudioOffsetMs != nil {
			proj.Audio.OffsetMs = *args.AudioOffsetMs
		}

	default:
		return errResult("unknown action %q, expected add|delete|replace|set_beats", args.Action)
	}

	syncRunner := true
	if args.SyncToRunner != nil {
		syncRunner = *args.SyncToRunner
	}
	activateUI := false
	if args.ActivateInUI != nil {
		activateUI = *args.ActivateInUI
	}
	saved, err := s.persistAndSyncShow(*proj, syncRunner, activateUI)
	if err != nil {
		return errResult("failed to save project: %v", err)
	}
	return okResult(map[string]any{
		"ok":          true,
		"projectId":   saved.ID,
		"markerCount": len(saved.Markers),
		"markers":     saved.Markers,
	})
}

func (s *Server) toolShowCompile(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		ProjectID      string `json:"projectId"`
		SaveCompiled   *bool  `json:"saveCompiled"`
		LoadIntoRunner *bool  `json:"loadIntoRunner"`
		ActivateInUI   *bool  `json:"activateInUI"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	proj, err := s.deps.ShowStore.LoadProject(args.ProjectID)
	if err != nil {
		return errResult("failed to load project %q: %v", args.ProjectID, err)
	}
	if len(proj.FixtureKinds) == 0 {
		kinds, _ := s.collectFixtureKinds(proj.StageID, proj.SceneName)
		if len(kinds) > 0 {
			proj.FixtureKinds = kinds
		}
	}

	s.populatePyroKinds(proj)
	compiled, err := show.Compile(*proj)
	if err != nil {
		return errResult("compile failed: %v", err)
	}

	saveCompiled := true
	if args.SaveCompiled != nil {
		saveCompiled = *args.SaveCompiled
	}
	compiledPath := ""
	if saveCompiled {
		p, err := s.deps.ShowStore.SaveCompiled(compiled)
		if err != nil {
			return errResult("failed to save compiled show: %v", err)
		}
		compiledPath = p
	}

	loadRunner := true
	if args.LoadIntoRunner != nil {
		loadRunner = *args.LoadIntoRunner
	}
	var runnerSummary *show.CompileSummary
	if loadRunner && s.deps.Runner != nil {
		sum := s.deps.Runner.LoadProject(*proj)
		runnerSummary = &sum
	}

	activateUI := true
	if args.ActivateInUI != nil {
		activateUI = *args.ActivateInUI
	}
	if s.deps.Callbacks.OnShowProjectUpdated != nil {
		s.deps.Callbacks.OnShowProjectUpdated(ShowProjectSyncEvent{
			Project:  *proj,
			Activate: activateUI,
		})
	}

	return okResult(map[string]any{
		"ok":                 true,
		"projectId":          compiled.ProjectID,
		"name":               compiled.Name,
		"durationMs":         compiled.DurationMs,
		"stepMs":             compiled.StepMs,
		"compiledAt":         compiled.CompiledAt,
		"compiledFrameCount": len(compiled.Frames),
		"checkpointCount":    len(compiled.Checkpoints),
		"fixtureCount":       len(compiled.Initial),
		"pyroEventCount":     len(compiled.PyroEvents),
		"compiledPath":       compiledPath,
		"runnerSummary":      runnerSummary,
	})
}

func (s *Server) toolShowEvaluateAt(raw json.RawMessage) CallToolResult {
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		ProjectID     string   `json:"projectId"`
		TimeMs        *int64   `json:"timeMs"`
		TimesMs       []int64  `json:"timesMs"`
		FixtureIDs    []string `json:"fixtureIds"`
		EnabledOnly   bool     `json:"enabledOnly"`
		FreezeEffects bool     `json:"freezeEffects"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	proj, err := s.deps.ShowStore.LoadProject(args.ProjectID)
	if err != nil {
		return errResult("failed to load project %q: %v", args.ProjectID, err)
	}

	var times []int64
	if len(args.TimesMs) > 0 {
		times = args.TimesMs
		if len(times) > 50 {
			times = times[:50]
		}
	} else if args.TimeMs != nil {
		times = []int64{*args.TimeMs}
	} else {
		times = []int64{0}
	}

	wantFixture := make(map[string]bool, len(args.FixtureIDs))
	for _, id := range args.FixtureIDs {
		if t := strings.TrimSpace(id); t != "" {
			wantFixture[t] = true
		}
	}

	s.populatePyroKinds(proj)
	prepared := show.PrepareShow(*proj)
	if s.deps.WS != nil {
		if snap := s.deps.WS.Snapshot(); snap != nil && len(snap.Fixtures) > 0 {
			seqs := make(map[string]int, len(snap.Fixtures))
			for _, f := range snap.Fixtures {
				seqs[f.ID] = f.Seq
			}
			prepared.FixtureSeqs = seqs
		}
	}

	samples := make([]map[string]any, 0, len(times))
	for _, tMs := range times {
		if tMs < 0 {
			tMs = 0
		} else if tMs > prepared.DurationMs {
			tMs = prepared.DurationMs
		}
		states, groupDelays := show.EvaluatePreparedAt(prepared, tMs)
		fixturesOut := make(map[string]any)
		for id, st := range states {
			if len(wantFixture) > 0 && !wantFixture[id] {
				continue
			}
			evalSt := st
			if args.FreezeEffects {
				evalSt = show.EvaluateEffectFrozen(st, tMs)
			}
			if args.EnabledOnly && !evalSt.Enabled {
				continue
			}
			fixturesOut[id] = map[string]any{
				"colorHex": formatHexColor(evalSt.Color),
				"state":    evalSt,
			}
		}
		var activeScenes []string
		for _, sc := range prepared.SceneClips {
			if sc.StartMs <= tMs && (sc.DurationMs <= 0 || tMs <= sc.StartMs+sc.DurationMs) {
				activeScenes = append(activeScenes, sc.SceneID)
			}
		}
		samples = append(samples, map[string]any{
			"timeMs":       tMs,
			"groupDelays":  groupDelays,
			"activeScenes": activeScenes,
			"pyroActive":   show.EvaluatePyroActiveAt(prepared, tMs),
			"fixtureCount": len(fixturesOut),
			"fixtures":     fixturesOut,
		})
	}

	return okResult(map[string]any{
		"projectId":  proj.ID,
		"durationMs": prepared.DurationMs,
		"samples":    samples,
	})
}

func (s *Server) toolShowPlayback(raw json.RawMessage) CallToolResult {
	if s.deps.Runner == nil {
		return errResult("show runner is not initialized")
	}
	var args struct {
		Action    string   `json:"action"`
		ProjectID string   `json:"projectId"`
		TimeMs    *int64   `json:"timeMs"`
		DeltaMs   *int64   `json:"deltaMs"`
		LiveSync  *bool    `json:"liveSync"`
		IDs       []string `json:"ids"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}

	loadProjectByID := func(pid string) error {
		if s.deps.ShowStore == nil {
			return errNotAvailable("show store")
		}
		proj, err := s.deps.ShowStore.LoadProject(pid)
		if err != nil {
			return err
		}
		if len(proj.FixtureKinds) == 0 {
			kinds, _ := s.collectFixtureKinds(proj.StageID, proj.SceneName)
			if len(kinds) > 0 {
				proj.FixtureKinds = kinds
			}
		}
		s.populatePyroKinds(proj)
		s.deps.Runner.LoadProject(*proj)
		if s.deps.Callbacks.OnShowProjectUpdated != nil {
			s.deps.Callbacks.OnShowProjectUpdated(ShowProjectSyncEvent{
				Project:  *proj,
				Activate: true,
			})
		}
		return nil
	}

	switch strings.ToLower(strings.TrimSpace(args.Action)) {
	case "status":
		return okResult(s.deps.Runner.State())

	case "load":
		pid := strings.TrimSpace(args.ProjectID)
		if pid == "" {
			return errResult("load requires 'projectId'")
		}
		if err := loadProjectByID(pid); err != nil {
			return errResult("failed to load project %q: %v", pid, err)
		}
		if args.LiveSync != nil {
			s.deps.Runner.SetLiveSync(*args.LiveSync)
		}
		return okResult(map[string]any{
			"ok":       true,
			"playback": s.deps.Runner.State(),
		})

	case "play":
		if pid := strings.TrimSpace(args.ProjectID); pid != "" {
			if err := loadProjectByID(pid); err != nil {
				return errResult("failed to load project %q: %v", pid, err)
			}
		}
		if args.LiveSync != nil {
			s.deps.Runner.SetLiveSync(*args.LiveSync)
		}
		if args.TimeMs != nil {
			s.deps.Runner.SeekTo(*args.TimeMs)
		}
		if err := s.deps.Runner.Play(); err != nil {
			return errResult("play failed: %v", err)
		}
		return okResult(map[string]any{
			"ok":       true,
			"playback": s.deps.Runner.State(),
		})

	case "pause":
		s.deps.Runner.Pause()
		return okResult(map[string]any{
			"ok":       true,
			"playback": s.deps.Runner.State(),
		})

	case "stop":
		s.deps.Runner.Stop()
		return okResult(map[string]any{
			"ok":       true,
			"playback": s.deps.Runner.State(),
		})

	case "seek":
		if args.TimeMs == nil {
			return errResult("seek requires 'timeMs'")
		}
		s.deps.Runner.SeekTo(*args.TimeMs)
		return okResult(map[string]any{
			"ok":       true,
			"playback": s.deps.Runner.State(),
		})

	case "nudge":
		if args.DeltaMs == nil {
			return errResult("nudge requires 'deltaMs'")
		}
		targetMs := s.deps.Runner.Nudge(*args.DeltaMs)
		return okResult(map[string]any{
			"ok":       true,
			"timeMs":   targetMs,
			"playback": s.deps.Runner.State(),
		})

	case "set_live_sync":
		if args.LiveSync == nil {
			return errResult("set_live_sync requires boolean 'liveSync'")
		}
		s.deps.Runner.SetLiveSync(*args.LiveSync)
		return okResult(map[string]any{
			"ok":       true,
			"playback": s.deps.Runner.State(),
		})

	case "blackout":
		ids := args.IDs
		if len(ids) == 0 && s.deps.WS != nil {
			if snap := s.deps.WS.Snapshot(); snap != nil {
				ids = make([]string, 0, len(snap.Fixtures))
				for _, f := range snap.Fixtures {
					ids = append(ids, f.ID)
				}
			}
		}
		s.deps.Runner.BlackoutFixtures(ids)
		return okResult(map[string]any{
			"ok":    true,
			"count": len(ids),
		})

	default:
		return errResult("unknown action %q, expected status|load|play|pause|stop|seek|nudge|set_live_sync|blackout", args.Action)
	}
}
