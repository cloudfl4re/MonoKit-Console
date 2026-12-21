package mcp

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"monokit-console/internal/protocol"
	"monokit-console/internal/show"
)

type showTrackInputs []show.TimelineTrack

func (tracks *showTrackInputs) UnmarshalJSON(data []byte) error {
	if err := rejectPyroDirections(data); err != nil {
		return err
	}
	return json.Unmarshal(data, (*[]show.TimelineTrack)(tracks))
}

type clipFields rawClipInput

func (rc *rawClipInput) UnmarshalJSON(data []byte) error {
	if err := json.Unmarshal(data, (*clipFields)(rc)); err != nil {
		return err
	}
	if strings.EqualFold(strings.TrimSpace(rc.Kind), "pyro") || rc.PyroAction != "" || (len(rc.PyroPatch) > 0 && string(rc.PyroPatch) != "null") {
		return rejectPyroDirections(data)
	}
	return nil
}

func (s *Server) populatePyroKinds(proj *show.ShowProject) {
	if s.deps.WS != nil {
		*proj = show.WithPyroKinds(*proj, s.deps.WS.Snapshot())
	}
}

func showClipEndMs(clip show.TimelineClip, tracks []show.TimelineTrack) int64 {
	end := clip.StartMs + clip.DurationMs
	if clip.Kind != "pyro" || clip.StaggerTicks <= 0 {
		return end
	}
	targets := clip.TargetIDs
	if len(targets) == 0 {
		for _, tr := range tracks {
			if tr.ID == clip.TrackID {
				targets = tr.TargetIDs
				break
			}
		}
	}
	return end + int64(max(0, len(targets)-1))*int64(clip.StaggerTicks)*50
}

func validatePyroTracks(proj show.ShowProject) error {
	for id, kind := range proj.PyroKinds {
		if !protocol.IsPyroKind(kind) {
			return fmt.Errorf("device %q: invalid pyro kind %q", id, kind)
		}
	}
	for id, kind := range proj.FixtureKinds {
		if protocol.IsPyroKind(kind) {
			return fmt.Errorf("use pyroKinds for device %q", id)
		}
	}
	checkTarget := func(id string, pyro bool) error {
		_, isPyro := proj.PyroKinds[id]
		_, isLight := proj.FixtureKinds[id]
		if pyro && isLight && !isPyro {
			return fmt.Errorf("fixture %q cannot be a pyro target", id)
		}
		if !pyro && isPyro && !isLight {
			return fmt.Errorf("pyro device %q cannot be a fixture target", id)
		}
		return nil
	}
	for id := range proj.BaseStates {
		if err := checkTarget(id, false); err != nil {
			return err
		}
	}
	tracks := make(map[string]show.TimelineTrack, len(proj.Tracks))
	for _, tr := range proj.Tracks {
		if existing, ok := tracks[tr.ID]; ok && (existing.Kind == "pyro" || tr.Kind == "pyro") {
			return fmt.Errorf("duplicate track ID %q", tr.ID)
		}
		tracks[tr.ID] = tr
		for _, id := range tr.TargetIDs {
			if err := checkTarget(id, tr.Kind == "pyro"); err != nil {
				return fmt.Errorf("track %q: %w", tr.ID, err)
			}
		}
	}
	for _, clip := range proj.Clips {
		tr := tracks[clip.TrackID]
		pyro := clip.Kind == "pyro"
		if pyro != (tr.Kind == "pyro") {
			return fmt.Errorf("clip %q: pyro clips must be on pyro tracks, which only accept pyro clips", clip.ID)
		}
		if !pyro && (clip.PyroAction != "" || clip.PyroPatch != nil) {
			return fmt.Errorf("clip %q: pyroAction and pyroPatch require kind=pyro", clip.ID)
		}
		if pyro {
			if clip.StartPatch != nil || clip.EndPatch != nil || len(clip.Keyframes) != 0 || clip.SceneID != "" {
				return fmt.Errorf("clip %q: use pyroPatch without lighting patches, keyframes or scenes", clip.ID)
			}
			if clip.PyroAction != "fire" && clip.PyroAction != "hold" && clip.PyroAction != "" {
				return fmt.Errorf("clip %q: pyroAction must be fire or hold", clip.ID)
			}
		}
		ids := clip.TargetIDs
		if len(ids) == 0 {
			ids = tr.TargetIDs
		}
		for _, id := range ids {
			if err := checkTarget(id, pyro); err != nil {
				return fmt.Errorf("clip %q: %w", clip.ID, err)
			}
			if clip.PyroPatch != nil {
				if err := validatePyroPatch(proj.PyroKinds[id], clip.PyroPatch); err != nil {
					return fmt.Errorf("clip %q device %q: %w", clip.ID, id, err)
				}
			}
		}
	}
	return nil
}

func (s *Server) toolShowAddPyroClip(raw json.RawMessage) CallToolResult {
	if err := rejectPyroDirections(raw); err != nil {
		return errResult("invalid pyro clip: %v", err)
	}
	if s.deps.ShowStore == nil {
		return errResult("show store is not initialized")
	}
	var args struct {
		clipFields
		ProjectID    string `json:"projectId"`
		SyncToRunner *bool  `json:"syncToRunner"`
		ActivateInUI bool   `json:"activateInUI"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	if args.StartMs == nil || *args.StartMs < 0 || (args.DurationMs != nil && *args.DurationMs < 0) {
		return errResult("startMs is required and clip times must be non-negative")
	}
	if args.PyroAction != "fire" && args.PyroAction != "hold" {
		return errResult("pyroAction must be fire or hold")
	}
	proj, err := s.deps.ShowStore.LoadProject(args.ProjectID)
	if err != nil {
		return errResult("failed to load project %q: %v", args.ProjectID, err)
	}
	args.TrackID = strings.TrimSpace(args.TrackID)
	if args.TrackID == "" {
		args.TrackID = fmt.Sprintf("tr-pyro-%d", time.Now().UnixNano())
	}
	found := false
	targets := args.TargetIDs
	for _, tr := range proj.Tracks {
		if tr.ID != args.TrackID {
			continue
		}
		if tr.Kind != "pyro" {
			return errResult("track %q is not a pyro track", tr.ID)
		}
		found = true
		if len(targets) == 0 {
			targets = tr.TargetIDs
		}
		break
	}
	if len(targets) == 0 {
		return errResult("targetIds are required when the track has no device targets")
	}
	if !found {
		proj.Tracks = append(proj.Tracks, show.TimelineTrack{
			ID: args.TrackID, Name: "烟火轨", Kind: "pyro", TargetIDs: targets,
		})
	}
	args.Kind = "pyro"
	clip, err := decodeRawClip(rawClipInput(args.clipFields), len(proj.Clips))
	if err != nil {
		return errResult("invalid pyro clip: %v", err)
	}
	proj.Clips = append(proj.Clips, clip)
	proj.DurationMs = max(proj.DurationMs, showClipEndMs(clip, proj.Tracks))
	saved, err := s.persistAndSyncShow(*proj, args.SyncToRunner == nil || *args.SyncToRunner, args.ActivateInUI)
	if err != nil {
		return errResult("failed to save project: %v", err)
	}
	return okResult(map[string]any{
		"ok": true, "projectId": saved.ID, "trackId": clip.TrackID, "clipId": clip.ID, "durationMs": saved.DurationMs,
	})
}
