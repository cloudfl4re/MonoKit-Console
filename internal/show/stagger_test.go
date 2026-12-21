package show

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"sync"
	"testing"
	"time"

	"monokit-console/internal/protocol"
)

type recordedOp struct {
	op   string
	data map[string]any
}

type fakeTransport struct {
	mu         sync.Mutex
	snap       *protocol.Snapshot
	status     protocol.ConnectionStatus
	sessionGen uint64
	ops        []recordedOp
	notify     chan struct{}
}

func newFakeTransport(snap *protocol.Snapshot) *fakeTransport {
	return &fakeTransport{
		snap:       snap,
		status:     protocol.ConnectionStatus{WsState: "connected"},
		sessionGen: 1,
		notify:     make(chan struct{}, 64),
	}
}

func (f *fakeTransport) Snapshot() *protocol.Snapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.snap
}

func (f *fakeTransport) setSnapshot(snap *protocol.Snapshot) {
	f.mu.Lock()
	f.snap = snap
	f.mu.Unlock()
}

func (f *fakeTransport) Status() protocol.ConnectionStatus {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.status
}

func (f *fakeTransport) setConnected(connected bool) {
	f.mu.Lock()
	if connected {
		f.status.WsState = "connected"
	} else {
		f.status.WsState = "disconnected"
	}
	f.mu.Unlock()
}

func (f *fakeTransport) SessionGen() uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sessionGen
}

func (f *fakeTransport) SendOpNoWait(op string, data any) error {
	f.mu.Lock()
	var m map[string]any
	if raw, ok := data.(map[string]any); ok {
		m = make(map[string]any, len(raw))
		for k, v := range raw {
			m[k] = v
		}
	}
	f.ops = append(f.ops, recordedOp{op: op, data: m})
	f.mu.Unlock()
	select {
	case f.notify <- struct{}{}:
	default:
	}
	return nil
}

func (f *fakeTransport) snapshotOps() []recordedOp {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]recordedOp, len(f.ops))
	copy(out, f.ops)
	return out
}

func (f *fakeTransport) clearOps() {
	f.mu.Lock()
	f.ops = nil
	f.mu.Unlock()
}

func (f *fakeTransport) waitOps(t *testing.T, pred func([]recordedOp) bool) []recordedOp {
	t.Helper()
	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	for {
		ops := f.snapshotOps()
		if pred(ops) {
			return ops
		}
		select {
		case <-f.notify:
		case <-deadline.C:
			t.Fatalf("timed out waiting for ops; got %+v", f.snapshotOps())
		}
	}
}

func boolPtr(v bool) *bool       { return &v }
func floatPtr(v float64) *float64 { return &v }
func intPtr(v int) *int          { return &v }
func strPtr(v string) *string    { return &v }

func TestEvaluatePreparedAtOverlappingStaggerOverride(t *testing.T) {
	proj := ShowProject{
		ID:         "overlap",
		DurationMs: 2000,
		FixtureKinds: map[string]string{
			"f1": "profile",
			"f2": "profile",
		},
		Tracks: []TimelineTrack{
			{ID: "t1", Kind: "fixture", TargetIDs: []string{"f1", "f2"}},
			{ID: "t2", Kind: "fixture", TargetIDs: []string{"f1", "f2"}},
		},
		Clips: []TimelineClip{
			{
				ID:           "c1",
				TrackID:      "t1",
				Kind:         "patch",
				StartMs:      0,
				DurationMs:   2000,
				StaggerTicks: 5,
				StartPatch:   &CuePatch{Enabled: boolPtr(true), Movement: strPtr("SWING_YAW")},
			},
			{
				ID:           "c2",
				TrackID:      "t2",
				Kind:         "patch",
				StartMs:      500,
				DurationMs:   500,
				StaggerTicks: 0,
				StartPatch:   &CuePatch{Enabled: boolPtr(true), Movement: strPtr("SWING_YAW")},
			},
		},
	}
	p := PrepareShow(proj)
	p.FixtureSeqs = map[string]int{"f1": 0, "f2": 1}

	states, gDelays, fStaggers := evaluatePreparedAtDetailed(p, 100)
	if states["f2"].Effect.DelayTicks != 5 || gDelays["profile"] != 5 || fStaggers["f2"] != 5 {
		t.Fatalf("at 100ms expected delay 5; got state=%d group=%v staggers=%v",
			states["f2"].Effect.DelayTicks, gDelays, fStaggers)
	}

	states, gDelays, fStaggers = evaluatePreparedAtDetailed(p, 600)
	if states["f2"].Effect.DelayTicks != 0 || len(gDelays) != 0 || len(fStaggers) != 0 {
		t.Fatalf("at 600ms expected override to clear stagger; got state=%d group=%v staggers=%v",
			states["f2"].Effect.DelayTicks, gDelays, fStaggers)
	}
}

func TestRunnerHydratesKindsAndResolvesFixtureStage(t *testing.T) {
	tr := newFakeTransport(nil)
	tr.setConnected(false)

	r := newRunnerWithTransport(tr, RunnerCallbacks{})
	defer r.Close()

	// Loaded while disconnected with stale StageID and empty FixtureKinds.
	proj := ShowProject{
		ID:         "show-stage-b",
		StageID:    "stage-stale",
		DurationMs: 4000,
		Tracks: []TimelineTrack{
			{ID: "t1", Kind: "fixture", TargetIDs: []string{"f1", "f2"}},
		},
		Clips: []TimelineClip{
			{
				ID:           "c1",
				TrackID:      "t1",
				Kind:         "patch",
				StartMs:      0,
				DurationMs:   4000,
				StaggerTicks: 4,
				StartPatch:   &CuePatch{Enabled: boolPtr(true), Movement: strPtr("SWING_YAW")},
			},
		},
	}
	r.LoadProject(proj)

	// Connect later with multi-stage snapshot where fixtures live on stage-b (not Stages[0]).
	tr.setSnapshot(&protocol.Snapshot{
		Stages: []protocol.StageInfo{{ID: "stage-a"}, {ID: "stage-b"}},
		Fixtures: []protocol.Fixture{
			{ID: "f1", StageID: "stage-b", Kind: "profile", Seq: 0},
			{ID: "f2", StageID: "stage-b", Kind: "profile", Seq: 1},
		},
	})
	tr.setConnected(true)
	r.HandleConnectionStatus(true, 1)

	if err := r.Play(); err != nil {
		t.Fatal(err)
	}

	ops := tr.waitOps(t, func(ops []recordedOp) bool {
		hasDelay, hasPatch := false, false
		for _, op := range ops {
			if op.op == "controller.groupDelay" {
				hasDelay = true
			}
			if op.op == "fixture.patch" {
				hasPatch = true
			}
		}
		return hasDelay && hasPatch
	})

	delayIdx, patchIdx := -1, -1
	for i, op := range ops {
		if op.op == "controller.groupDelay" && delayIdx == -1 {
			delayIdx = i
			if op.data["stageId"] != "stage-b" || op.data["kind"] != "profile" || op.data["ticks"] != 4 {
				t.Fatalf("unexpected groupDelay op: %+v", op.data)
			}
		}
		if op.op == "fixture.patch" && patchIdx == -1 {
			patchIdx = i
			if op.data["stageId"] != "stage-b" {
				t.Fatalf("expected fixture.patch on stage-b, got %+v", op.data)
			}
		}
	}
	if delayIdx == -1 || patchIdx == -1 || delayIdx >= patchIdx {
		t.Fatalf("expected controller.groupDelay before fixture.patch; ops=%+v", ops)
	}
}

func TestRunnerGroupDelayReconcilesAndResetsOnTransitionAndStop(t *testing.T) {
	snap := &protocol.Snapshot{
		Stages: []protocol.StageInfo{{ID: "stage-a"}},
		Fixtures: []protocol.Fixture{
			{ID: "f1", StageID: "stage-a", Kind: "profile", Seq: 0},
			{ID: "f2", StageID: "stage-a", Kind: "profile", Seq: 1},
		},
		StageControllers: map[string]map[string]protocol.ControllerState{
			"stage-a": {
				"profile": {GroupDelay: 6},
			},
		},
	}
	tr := newFakeTransport(snap)
	r := newRunnerWithTransport(tr, RunnerCallbacks{})
	defer r.Close()

	// Clip 1: stagger 0 (should reconcile pre-existing server delay 6 -> 0)
	// Clip 2: stagger 4
	// Clip 3: stagger 2
	// Clip 4: stagger 0
	proj := ShowProject{
		ID:         "show-transitions",
		StageID:    "stage-a",
		DurationMs: 8000,
		Tracks:     []TimelineTrack{{ID: "t1", Kind: "fixture", TargetIDs: []string{"f1", "f2"}}},
		Clips: []TimelineClip{
			{ID: "c0", TrackID: "t1", Kind: "patch", StartMs: 0, DurationMs: 1000, StaggerTicks: 0,
				StartPatch: &CuePatch{Enabled: boolPtr(true), Movement: strPtr("SWING_YAW")}},
			{ID: "c1", TrackID: "t1", Kind: "patch", StartMs: 1000, DurationMs: 1000, StaggerTicks: 4,
				StartPatch: &CuePatch{Enabled: boolPtr(true), Movement: strPtr("SWING_YAW")}},
			{ID: "c2", TrackID: "t1", Kind: "patch", StartMs: 2000, DurationMs: 1000, StaggerTicks: 2,
				StartPatch: &CuePatch{Enabled: boolPtr(true), Movement: strPtr("SWING_YAW")}},
			{ID: "c3", TrackID: "t1", Kind: "patch", StartMs: 3000, DurationMs: 1000, StaggerTicks: 0,
				StartPatch: &CuePatch{Enabled: boolPtr(true), Movement: strPtr("SWING_YAW")}},
		},
	}
	r.LoadProject(proj)
	if err := r.Play(); err != nil {
		t.Fatal(err)
	}

	// 1. Initial reconcile: server had 6, clip wants 0 -> sends 0 before fixture.patch.
	tr.waitOps(t, func(ops []recordedOp) bool {
		hasDelay, hasPatch := false, false
		for _, op := range ops {
			if op.op == "controller.groupDelay" && op.data["ticks"] == 0 {
				hasDelay = true
			}
			if op.op == "fixture.patch" {
				hasPatch = true
			}
		}
		return hasDelay && hasPatch
	})

	// 2. Real playback transitions 4 -> 2 -> 0 via dispatchLive + flushPending (verifying replacement, never stuck at old max).
	r.mu.Lock()
	gen := r.dispatchGen
	r.mu.Unlock()

	for _, want := range []int{4, 2, 0} {
		tr.clearOps()
		var staggers map[string]int
		var gDelays map[string]int
		if want > 0 {
			staggers = map[string]int{"f1": want, "f2": want}
			gDelays = map[string]int{"profile": want}
		}
		sent, hadErr := r.flushPending(gen, "stage-a", nil, gDelays, staggers, true, nil, nil, false)
		if hadErr || sent != 1 {
			t.Fatalf("want ticks=%d: sent=%d hadErr=%v", want, sent, hadErr)
		}
		ops := tr.snapshotOps()
		var delayOps []recordedOp
		for _, op := range ops {
			if op.op == "controller.groupDelay" {
				delayOps = append(delayOps, op)
			}
		}
		if len(delayOps) != 1 || delayOps[0].data["ticks"] != want {
			t.Fatalf("want single groupDelay ticks=%d, got %+v", want, ops)
		}
	}

	// 3. Apply non-zero delay 5 then call Stop() -> must reset back to 0.
	if _, hadErr := r.flushPending(gen, "stage-a", nil, map[string]int{"profile": 5}, map[string]int{"f1": 5}, true, nil, nil, false); hadErr {
		t.Fatal("failed to set delay 5")
	}
	tr.clearOps()
	r.Stop()
	tr.waitOps(t, func(ops []recordedOp) bool {
		for _, op := range ops {
			if op.op == "controller.groupDelay" && op.data["stageId"] == "stage-a" && op.data["kind"] == "profile" && op.data["ticks"] == 0 {
				return true
			}
		}
		return false
	})
}

func TestRunnerLoadProjectPausedDoesNotClobberPreview(t *testing.T) {
	tr := newFakeTransport(&protocol.Snapshot{
		Stages:   []protocol.StageInfo{{ID: "s1"}},
		Fixtures: []protocol.Fixture{{ID: "f1", StageID: "s1", Kind: "profile", Seq: 0}},
	})
	var mu sync.Mutex
	stateCount := 0
	frameCount := 0
	r := newRunnerWithTransport(tr, RunnerCallbacks{
		OnState: func(PlaybackState) {
			mu.Lock()
			stateCount++
			mu.Unlock()
		},
		OnFrame: func(ShowFrameEvent) {
			mu.Lock()
			frameCount++
			mu.Unlock()
		},
	})
	defer r.Close()

	proj := ShowProject{
		ID:         "edit-test",
		StageID:    "s1",
		DurationMs: 5000,
		Tracks:     []TimelineTrack{{ID: "t1", Kind: "fixture", TargetIDs: []string{"f1"}}},
		Clips: []TimelineClip{
			{ID: "c1", TrackID: "t1", Kind: "patch", StartMs: 0, DurationMs: 2000,
				StartPatch: &CuePatch{Enabled: boolPtr(true), Intensity: floatPtr(1.0)}},
		},
	}

	// First load updates metadata (ProjectID/DurationMs) -> 1 state emit, 0 frame emits.
	r.LoadProject(proj)
	mu.Lock()
	s1, f1 := stateCount, frameCount
	mu.Unlock()
	if s1 != 1 || f1 != 0 {
		t.Fatalf("after first paused LoadProject: stateCount=%d frameCount=%d, want 1, 0", s1, f1)
	}

	// Subsequent parameter edits with same ProjectID & DurationMs -> 0 state emits, 0 frame emits.
	proj.Clips[0].StartPatch.Movement = strPtr("SWING_YAW")
	proj.Clips[0].Keyframes = []ClipKeyframe{
		{ID: "k1", OffsetMs: 0, Easing: "linear", Patch: &CuePatch{Intensity: floatPtr(1.0)}},
		{ID: "k2", OffsetMs: 2000, Easing: "linear", Patch: &CuePatch{Intensity: floatPtr(0.0)}},
	}
	r.LoadProject(proj)
	mu.Lock()
	s2, f2 := stateCount, frameCount
	mu.Unlock()
	if s2 != 1 || f2 != 0 {
		t.Fatalf("paused parameter edit must not emit state/frame; got stateCount=%d frameCount=%d", s2, f2)
	}
}

func decodeServerShow(t *testing.T, data []byte) (serverHeader, []serverCue) {
	t.Helper()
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
	read := func(dest any) bool {
		var size uint32
		if err := binary.Read(reader, binary.BigEndian, &size); err != nil {
			t.Fatal(err)
		}
		if size == 0 {
			return false
		}
		buf := make([]byte, size)
		if _, err := io.ReadFull(reader, buf); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(buf, dest); err != nil {
			t.Fatal(err)
		}
		return true
	}
	var hdr serverHeader
	if !read(&hdr) {
		t.Fatal("missing header")
	}
	var cues []serverCue
	for {
		var cue serverCue
		if !read(&cue) {
			break
		}
		cues = append(cues, cue)
	}
	return hdr, cues
}

func TestCompileForServerStaggerAndBrightnessKeyframes(t *testing.T) {
	snap := &protocol.Snapshot{
		Stages: []protocol.StageInfo{{ID: "s1"}},
		Fixtures: []protocol.Fixture{
			{ID: "f1", StageID: "s1", Kind: "profile", Seq: 0},
			{ID: "f2", StageID: "s1", Kind: "profile", Seq: 1},
			{ID: "f3", StageID: "s1", Kind: "profile", Seq: 2},
		},
	}
	proj := ShowProject{
		ID:         "stagger-kf",
		StageID:    "s1",
		Name:       "Stagger & Brightness",
		DurationMs: 400,
		StepMs:     100,
		Tracks:     []TimelineTrack{{ID: "t1", Kind: "fixture", TargetIDs: []string{"f1", "f2", "f3"}}},
		Clips: []TimelineClip{
			{
				ID:           "c1",
				TrackID:      "t1",
				Kind:         "patch",
				StartMs:      0,
				DurationMs:   300,
				StaggerTicks: 3,
				Easing:       "linear",
				StartPatch:   &CuePatch{Enabled: boolPtr(true), Intensity: floatPtr(1.0), Movement: strPtr("SWING_YAW")},
				EndPatch:     &CuePatch{Enabled: boolPtr(true), Intensity: floatPtr(1.0), Movement: strPtr("SWING_YAW")},
				Keyframes: []ClipKeyframe{
					{ID: "k1", OffsetMs: 0, Easing: "linear", Patch: &CuePatch{Intensity: floatPtr(1.0)}},
					{ID: "k2", OffsetMs: 200, Easing: "linear", Patch: &CuePatch{Intensity: floatPtr(0.0)}},
				},
			},
			{
				ID:           "c2",
				TrackID:      "t1",
				Kind:         "patch",
				StartMs:      300,
				DurationMs:   100,
				StaggerTicks: 0,
				Easing:       "linear",
				StartPatch:   &CuePatch{Enabled: boolPtr(true), Intensity: floatPtr(0.8), Movement: strPtr("SWING_YAW")},
			},
		},
	}

	b1, err := CompileForServer(t.Context(), proj, snap)
	if err != nil {
		t.Fatal(err)
	}
	b2, err := CompileForServer(t.Context(), proj, snap)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(b1, b2) {
		t.Fatal("CompileForServer output must be deterministic")
	}

	hdr, cues := decodeServerShow(t, b1)
	if len(hdr.Fixtures) != 3 || hdr.Fixtures[0] != "f1" || hdr.Fixtures[1] != "f2" || hdr.Fixtures[2] != "f3" {
		t.Fatalf("unexpected header fixtures: %+v", hdr.Fixtures)
	}

	// Track per-fixture cue state at each timestamp.
	type snapCue struct {
		delay     int
		intensity float64
		movement  string
	}
	byTime := make(map[int64]map[int]snapCue)
	for _, c := range cues {
		if byTime[c.TimeMs] == nil {
			byTime[c.TimeMs] = make(map[int]snapCue)
		}
		intensity, _ := c.Patch["intensity"].(float64)
		eff, _ := c.Patch["effect"].(map[string]any)
		mv, _ := eff["movement"].(string)
		for _, idx := range c.Targets {
			byTime[c.TimeMs][idx] = snapCue{delay: c.Delay, intensity: intensity, movement: mv}
		}
	}

	// t = 0: delays 0, 3, 6; intensity 1.0; SWING_YAW
	for idx, wantDelay := range []int{0, 3, 6} {
		got, ok := byTime[0][idx]
		if !ok {
			t.Fatalf("missing cue at t=0 for fixture index %d", idx)
		}
		if got.delay != wantDelay || math.Abs(got.intensity-1.0) > 1e-4 || got.movement != "SWING_YAW" {
			t.Fatalf("t=0 fixture %d: got %+v, want delay=%d intensity=1.0 SWING_YAW", idx, got, wantDelay)
		}
	}

	// t = 100: brightness interpolated to 0.5, stagger still 0, 3, 6
	for idx, wantDelay := range []int{0, 3, 6} {
		got, ok := byTime[100][idx]
		if !ok {
			t.Fatalf("missing cue at t=100 for fixture index %d", idx)
		}
		if got.delay != wantDelay || math.Abs(got.intensity-0.5) > 1e-4 {
			t.Fatalf("t=100 fixture %d: got %+v, want delay=%d intensity=0.5", idx, got, wantDelay)
		}
	}

	// t = 200: brightness reaches 0.0
	for idx := 0; idx < 3; idx++ {
		got, ok := byTime[200][idx]
		if !ok {
			t.Fatalf("missing cue at t=200 for fixture index %d", idx)
		}
		if math.Abs(got.intensity-0.0) > 1e-4 {
			t.Fatalf("t=200 fixture %d: intensity=%v, want 0.0", idx, got.intensity)
		}
	}

	// t = 300: stagger resets to 0 for all fixtures, intensity 0.8
	for idx := 0; idx < 3; idx++ {
		got, ok := byTime[300][idx]
		if !ok {
			t.Fatalf("missing cue at t=300 for fixture index %d", idx)
		}
		if got.delay != 0 || math.Abs(got.intensity-0.8) > 1e-4 {
			t.Fatalf("t=300 fixture %d: got %+v, want delay=0 intensity=0.8", idx, got)
		}
	}
}

func TestCompileForServerKeyframedStagger(t *testing.T) {
	snap := &protocol.Snapshot{
		Stages: []protocol.StageInfo{{ID: "s1"}},
		Fixtures: []protocol.Fixture{
			{ID: "f1", StageID: "s1", Kind: "profile", Seq: 0},
			{ID: "f2", StageID: "s1", Kind: "profile", Seq: 2},
		},
	}
	proj := ShowProject{
		ID:         "kf-stagger",
		StageID:    "s1",
		Name:       "Keyframed Stagger",
		DurationMs: 200,
		StepMs:     100,
		Tracks:     []TimelineTrack{{ID: "t1", Kind: "fixture", TargetIDs: []string{"f1", "f2"}}},
		Clips: []TimelineClip{
			{
				ID:           "c1",
				TrackID:      "t1",
				Kind:         "patch",
				StartMs:      0,
				DurationMs:   200,
				StaggerTicks: 0,
				Easing:       "linear",
				StartPatch:   &CuePatch{Enabled: boolPtr(true), Movement: strPtr("ROTATE")},
				Keyframes: []ClipKeyframe{
					{ID: "k1", OffsetMs: 0, Easing: "linear", Patch: &CuePatch{StaggerTicks: intPtr(0)}},
					{ID: "k2", OffsetMs: 200, Easing: "linear", Patch: &CuePatch{StaggerTicks: intPtr(4)}},
				},
			},
		},
	}
	data, err := CompileForServer(t.Context(), proj, snap)
	if err != nil {
		t.Fatal(err)
	}
	_, cues := decodeServerShow(t, data)
	delayAt := make(map[int64]int)
	for _, c := range cues {
		for _, idx := range c.Targets {
			if idx == 1 { // f2 (seq=2)
				delayAt[c.TimeMs] = c.Delay
			}
		}
	}
	if delayAt[0] != 0 || delayAt[100] != 4 || delayAt[200] != 8 {
		t.Fatalf("unexpected f2 delays across keyframed stagger: %+v (want 0->0, 100->4, 200->8)", delayAt)
	}
}
