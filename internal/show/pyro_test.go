package show

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"reflect"
	"slices"
	"testing"

	"monokit-console/internal/protocol"
)

func TestShowMotionByFixtureKind(t *testing.T) {
	for _, tc := range []struct {
		name, kind, initial, patch string
	}{
		{"legacy-yaw", "", "SWING_YAW", "SWING_PITCH"},
		{"legacy-pitch", "", "SWING_PITCH", "ROTATE"},
		{"legacy-rotate", "", "ROTATE", "SWING_YAW"},
		{"q7", "q7", "SWING_YAW", "ROTATE"},
		{"line", "line", "ROTATE", "SWING_PITCH"},
		{"pyro", "flame_jet", "SWING_PITCH", "SWING_YAW"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := defaultBlackoutState()
			base.Effect.Movement = tc.initial
			project := ShowProject{
				DurationMs: 100,
				BaseStates: map[string]protocol.LightingState{"lamp": base},
				Clips: []TimelineClip{{
					Kind: "patch", DurationMs: 100, TargetIDs: []string{"lamp"},
					StartPatch: &CuePatch{Movement: &tc.patch},
				}},
			}
			wantInitial, wantPatch := tc.initial, tc.patch
			if tc.kind != "" {
				project.FixtureKinds = map[string]string{"lamp": tc.kind}
				wantInitial, wantPatch = "STATIC", "STATIC"
			}
			prepared := PrepareShow(project)
			states, _ := EvaluatePreparedAt(prepared, 0)
			compiled, err := Compile(project)
			if err != nil {
				t.Fatal(err)
			}
			if len(compiled.Frames) == 0 || compiled.Frames[0].TimeMs != 0 {
				t.Fatal("missing first compiled frame")
			}
			check := func(stage string, states map[string]protocol.LightingState, want string) {
				t.Helper()
				if got := states["lamp"].Effect.Movement; got != want {
					t.Errorf("%s movement = %q, want %q", stage, got, want)
				}
			}
			check("prepared initial", prepared.Initial, wantInitial)
			check("evaluated patch", states, wantPatch)
			check("compiled initial", compiled.Initial, wantInitial)
			check("compiled patch", compiled.Frames[0].Fixtures, wantPatch)
		})
	}
}

func TestPrepareShowPyro(t *testing.T) {
	p := PrepareShow(ShowProject{
		DurationMs: 2400,
		PyroKinds:  map[string]string{"fx": "firework_launcher"},
		Tracks: []TimelineTrack{
			{ID: "jets", Kind: "pyro", TargetIDs: []string{"b", "a"}},
			{ID: "muted", Kind: "pyro", TargetIDs: []string{"ignored"}, Muted: true},
		},
		Clips: []TimelineClip{
			{Kind: "pyro", TrackID: "jets", PyroAction: "hold", StartMs: 75, DurationMs: 1000, StaggerTicks: 2},
			{Kind: "pyro", TrackID: "jets", PyroAction: "hold", StartMs: 1075, DurationMs: 2000, TargetIDs: []string{"b"}},
			{Kind: "pyro", TrackID: "jets", PyroAction: "hold", StartMs: 1075, TargetIDs: []string{"a"}},
			{Kind: "pyro", TrackID: "jets", PyroAction: "hold", StartMs: 75, DurationMs: 2100, TargetIDs: []string{"fx"}},
			{Kind: "pyro", TrackID: "jets", PyroAction: "fire", StartMs: 1075, TargetIDs: []string{"z"}},
			{Kind: "pyro", TrackID: "jets", PyroAction: "fire", Muted: true},
			{Kind: "pyro", TrackID: "muted", PyroAction: "fire"},
		},
	})
	want := []PreparedPyroEvent{
		{75, "b", "hold_on", nil}, {75, "fx", "fire", nil},
		{175, "a", "hold_on", nil},
		{1075, "b", "hold_off", nil}, {1075, "b", "hold_on", nil},
		{1075, "a", "fire", nil}, {1075, "fx", "fire", nil}, {1075, "z", "fire", nil},
		{1175, "a", "hold_off", nil}, {2075, "fx", "fire", nil}, {2400, "b", "hold_off", nil},
	}
	if !reflect.DeepEqual(p.PyroEvents, want) || len(p.Initial) != 0 {
		t.Fatalf("unexpected pyro events %v or lighting state %v", p.PyroEvents, p.Initial)
	}
	if !EvaluatePyroActiveAt(p, 425)["fx"] || EvaluatePyroActiveAt(p, 426)["fx"] ||
		!EvaluatePyroActiveAt(p, 1175)["a"] || !EvaluatePyroActiveAt(p, 2399)["b"] ||
		EvaluatePyroActiveAt(p, 2400)["b"] {
		t.Fatal("preview must combine active holds with inclusive 350 ms pulses")
	}
}

func TestCompileForServerPyro(t *testing.T) {
	snapshot := &protocol.Snapshot{
		Fixtures: []protocol.Fixture{{StageID: "s", ID: "lamp", Kind: "profile"}},
		PyroDevices: []protocol.PyroDevice{
			{StageID: "s", ID: "b", Kind: "flame_jet"},
			{StageID: "s", ID: "a", Kind: "flame_jet"},
			{StageID: "s", ID: "fx", Kind: "firework_launcher"},
		},
	}
	var patch protocol.PyroPatch
	if err := json.Unmarshal([]byte(`{"light":0,"length":8,"yaw":1,"tilt":2,"pan":3,"mount":"top","facing":"up","movement":"ROTATE"}`), &patch); err != nil {
		t.Fatal(err)
	}
	proj := ShowProject{
		ID: "show", StageID: "s", DurationMs: 1300, StepMs: 100,
		Tracks: []TimelineTrack{{ID: "jets", Kind: "pyro", TargetIDs: []string{"b", "a"}}},
		Clips: []TimelineClip{
			{Kind: "pyro", TrackID: "jets", StartMs: 42, PyroAction: "fire", PyroPatch: &patch},
			{Kind: "pyro", TrackID: "jets", StartMs: 55, DurationMs: 500, PyroAction: "hold", TargetIDs: []string{"b"}},
			{Kind: "pyro", TrackID: "jets", StartMs: 60, DurationMs: 1200, PyroAction: "hold", TargetIDs: []string{"fx"}},
		},
	}
	for _, variant := range []string{"pyro-only", "hybrid"} {
		t.Run(variant, func(t *testing.T) {
			project := proj
			hybrid := variant == "hybrid"
			if hybrid {
				project.Tracks = append(project.Tracks,
					TimelineTrack{ID: "lights", Kind: "fixture", TargetIDs: []string{"lamp"}},
					TimelineTrack{ID: "scenes", Kind: "scene"})
				project.Clips = append(project.Clips, TimelineClip{Kind: "scene", TrackID: "scenes", StartMs: 53, SceneID: "scene"})
			}
			data, err := CompileForServer(t.Context(), project, snapshot)
			if err != nil {
				t.Fatal(err)
			}
			zr, err := gzip.NewReader(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			defer zr.Close()
			raw, err := io.ReadAll(zr)
			if err != nil {
				t.Fatal(err)
			}
			reader := bytes.NewReader(raw)
			read := func(dest any) []byte {
				var size uint32
				if err := binary.Read(reader, binary.BigEndian, &size); err != nil {
					t.Fatal(err)
				}
				if size == 0 {
					return nil
				}
				record := make([]byte, size)
				if _, err := io.ReadFull(reader, record); err != nil {
					t.Fatal(err)
				}
				if err := json.Unmarshal(record, dest); err != nil {
					t.Fatal(err)
				}
				return record
			}
			var header serverHeader
			read(&header)
			if header.Format != "monokit-stage-v1" || !slices.Equal(header.PyroDevices, []string{"a", "b", "fx"}) || (len(header.Fixtures) > 0) != hybrid {
				t.Fatalf("unexpected header %+v", header)
			}
			var pyro []serverCue
			var light, scene bool
			var last int64
			for {
				var cue serverCue
				record := read(&cue)
				if record == nil {
					break
				}
				if cue.TimeMs < last {
					t.Fatalf("time regressed from %d to %d", last, cue.TimeMs)
				}
				last = cue.TimeMs
				if len(cue.Targets) > 0 {
					light = true
					continue
				}
				for _, key := range []string{"yaw", "tilt", "mount", "facing", "pan", "movement"} {
					if bytes.Contains(record, []byte(`"`+key+`":`)) {
						t.Fatalf("unexpected direction in %s", record)
					}
				}
				if cue.SceneID == "scene" {
					scene = true
					continue
				}
				pyro = append(pyro, cue)
			}
			want := []serverCue{
				{TimeMs: 42, PyroAction: "fire", PyroTargets: []int{0, 1}, PyroPatch: map[string]any{"light": float64(0), "length": float64(8)}},
				{TimeMs: 55, PyroAction: "hold_on", PyroTargets: []int{1}},
				{TimeMs: 60, PyroAction: "fire", PyroTargets: []int{2}},
				{TimeMs: 555, PyroAction: "hold_off", PyroTargets: []int{1}},
				{TimeMs: 1060, PyroAction: "fire", PyroTargets: []int{2}},
			}
			if light != hybrid || scene != hybrid || !reflect.DeepEqual(pyro, want) || reader.Len() != 0 {
				t.Fatalf("unexpected cues, light=%t scene=%t pyro=%+v", light, scene, pyro)
			}
		})
	}
	snapshot.PyroDevices[0].StageID = "other"
	if _, err := CompileForServer(t.Context(), proj, snapshot); err == nil {
		t.Fatal("accepted a pyro device from another stage")
	}
}
