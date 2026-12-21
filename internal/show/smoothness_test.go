package show

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"sync"
	"sync/atomic"
	"testing"

	"monokit-console/internal/protocol"
)

func f64Ptr(v float64) *float64 { return &v }

type decodedServerArchive struct {
	header serverHeader
	cues   []serverCue
}

func decodeServerArchive(t *testing.T, raw []byte) decodedServerArchive {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("gzip open: %v", err)
	}
	defer zr.Close()
	readChunk := func() ([]byte, bool) {
		var n uint32
		if err := binary.Read(zr, binary.BigEndian, &n); err != nil {
			t.Fatalf("read len: %v", err)
		}
		if n == 0 {
			return nil, false
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(zr, buf); err != nil {
			t.Fatalf("read payload: %v", err)
		}
		return buf, true
	}
	hdrBytes, ok := readChunk()
	if !ok {
		t.Fatalf("missing header")
	}
	var out decodedServerArchive
	if err := json.Unmarshal(hdrBytes, &out.header); err != nil {
		t.Fatalf("unmarshal header: %v", err)
	}
	for {
		chunk, more := readChunk()
		if !more {
			break
		}
		var cue serverCue
		if err := json.Unmarshal(chunk, &cue); err != nil {
			t.Fatalf("unmarshal cue: %v", err)
		}
		out.cues = append(out.cues, cue)
	}
	return out
}

func TestCompileForServerSmoothFadeAnchorAndStepInstant(t *testing.T) {
	const stageID = "11111111-1111-1111-1111-111111111111"
	const fixID = "22222222-2222-2222-2222-222222222222"

	snap := &protocol.Snapshot{
		Stages: []protocol.StageInfo{{ID: stageID, Name: "Main"}},
		Fixtures: []protocol.Fixture{
			{ID: fixID, StageID: stageID, Kind: "profile", Seq: 0},
		},
	}
	proj := ShowProject{
		ID:         "smooth-fade-test",
		Name:       "Smooth Fade",
		StageID:    stageID,
		DurationMs: 2500,
		StepMs:     50,
		Tracks: []TimelineTrack{
			{ID: "tr1", Name: "Beams", Kind: "fixture", TargetIDs: []string{fixID}},
		},
		Clips: []TimelineClip{
			{
				ID:         "c1",
				TrackID:    "tr1",
				Kind:       "patch",
				StartMs:    0,
				DurationMs: 2500,
				Easing:     "linear",
				StartPatch: &CuePatch{Enabled: boolPtr(true), Intensity: f64Ptr(0.1)},
				Keyframes: []ClipKeyframe{
					// Static hold 0..500ms at 0.1, then linear fade 500..1500ms to 1.0,
					// then step jump at 2000ms to 0.2.
					{ID: "k0", OffsetMs: 0, Easing: "linear", Patch: &CuePatch{Enabled: boolPtr(true), Intensity: f64Ptr(0.1)}},
					{ID: "k1", OffsetMs: 500, Easing: "linear", Patch: &CuePatch{Intensity: f64Ptr(0.1)}},
					{ID: "k2", OffsetMs: 1500, Easing: "step", Patch: &CuePatch{Intensity: f64Ptr(1.0)}},
					{ID: "k3", OffsetMs: 2000, Easing: "linear", Patch: &CuePatch{Intensity: f64Ptr(0.2)}},
				},
			},
		},
	}

	raw, err := CompileForServer(context.Background(), proj, snap)
	if err != nil {
		t.Fatalf("CompileForServer failed: %v", err)
	}
	arch := decodeServerArchive(t, raw)
	if arch.header.StepMs != 50 {
		t.Fatalf("expected header stepMs=50, got %d", arch.header.StepMs)
	}

	byTime := make(map[int64]serverCue)
	var prevT int64 = -1
	for _, cue := range arch.cues {
		if cue.TimeMs < prevT {
			t.Fatalf("non-monotonic cue timestamps: %d < %d", cue.TimeMs, prevT)
		}
		prevT = cue.TimeMs
		byTime[cue.TimeMs] = cue
	}

	// Anchor cue at t=500ms should be emitted before fade starts at 550ms!
	anchor, hasAnchor := byTime[500]
	if !hasAnchor {
		t.Fatalf("expected anchor cue at t=500ms before fade ramp")
	}
	if inst, _ := anchor.Patch["instant"].(bool); inst {
		t.Fatalf("expected anchor cue at t=500ms to have instant=false")
	}

	// Mid-fade cue at t=750ms must have instant=false.
	mid, hasMid := byTime[750]
	if !hasMid {
		t.Fatalf("expected mid-fade cue at t=750ms")
	}
	if inst, _ := mid.Patch["instant"].(bool); inst {
		t.Fatalf("expected mid-fade cue at t=750ms to have instant=false")
	}

	// Step transition at t=2000ms must have instant=true.
	stepCue, hasStep := byTime[2000]
	if !hasStep {
		t.Fatalf("expected step cue at t=2000ms")
	}
	if inst, _ := stepCue.Patch["instant"].(bool); !inst {
		t.Fatalf("expected step cue at t=2000ms to have instant=true")
	}
}

type fakeBatchTransport struct {
	*fakeTransport
	supportsBatch atomic.Bool
	fallbackCount atomic.Uint64
	mu            sync.Mutex
	batchOps      []recordedOp
}

func newFakeBatchTransport(snap *protocol.Snapshot, batchOK bool) *fakeBatchTransport {
	ft := &fakeBatchTransport{fakeTransport: newFakeTransport(snap)}
	ft.supportsBatch.Store(batchOK)
	return ft
}

func (f *fakeBatchTransport) SupportsPatchBatch() bool   { return f.supportsBatch.Load() }
func (f *fakeBatchTransport) BatchFallbackCount() uint64 { return f.fallbackCount.Load() }
func (f *fakeBatchTransport) SendOpNoWaitBatch(op string, data any) error {
	f.mu.Lock()
	var m map[string]any
	if raw, ok := data.(map[string]any); ok {
		m = raw
	}
	f.batchOps = append(f.batchOps, recordedOp{op: op, data: m})
	f.mu.Unlock()
	return f.fakeTransport.SendOpNoWait(op, data)
}

func TestRunnerUsesPatchBatchAndDeltaDiffDuringFade(t *testing.T) {
	const stageID = "stage-1"
	snap := &protocol.Snapshot{
		Stages: []protocol.StageInfo{{ID: stageID, Name: "Main"}},
		Fixtures: []protocol.Fixture{
			{ID: "f1", StageID: stageID, Kind: "profile", Seq: 0},
			{ID: "f2", StageID: stageID, Kind: "profile", Seq: 1},
		},
	}
	tr := newFakeBatchTransport(snap, true)
	runner := newRunnerWithTransport(tr, RunnerCallbacks{})
	defer runner.Close()

	initial1 := defaultBlackoutState()
	initial1.Enabled = true
	initial1.Intensity = 0.2
	initial2 := defaultBlackoutState()
	initial2.Enabled = true
	initial2.Intensity = 0.4

	// First flush: two distinct groups -> must pack into 1 fixture.patchBatch!
	sent, hadErr := runner.flushPending(
		0, stageID, nil, nil, nil, false,
		map[string]protocol.LightingState{"f1": initial1, "f2": initial2},
		nil, true,
	)
	if hadErr || sent != 1 {
		t.Fatalf("expected 1 batched WS message, got sent=%d err=%v", sent, hadErr)
	}
	ops := tr.snapshotOps()
	if len(ops) != 1 || ops[0].op != "fixture.patchBatch" {
		t.Fatalf("expected fixture.patchBatch, got %+v", ops)
	}

	// Second flush: smooth brightness increment only -> delta patch with ONLY intensity + instant:false + stream:true!
	tr.clearOps()
	next1 := initial1
	next1.Intensity = 0.25
	next2 := initial2
	next2.Intensity = 0.45
	sent, hadErr = runner.flushPending(
		0, stageID, nil, nil, nil, false,
		map[string]protocol.LightingState{"f1": next1, "f2": next2},
		nil, false,
	)
	if hadErr || sent != 1 {
		t.Fatalf("expected 1 batched smooth delta message, got sent=%d err=%v", sent, hadErr)
	}
	ops = tr.snapshotOps()
	if len(ops) != 1 || ops[0].op != "fixture.patchBatch" {
		t.Fatalf("expected fixture.patchBatch, got %+v", ops)
	}
	entries := ops[0].data["entries"].([]map[string]any)
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries in patchBatch, got %d", len(entries))
	}
	for _, entry := range entries {
		patch := entry["patch"].(map[string]any)
		if inst, _ := patch["instant"].(bool); inst {
			t.Fatalf("expected smooth brightness fade instant=false, got patch=%+v", patch)
		}
		if stream, _ := patch["stream"].(bool); !stream {
			t.Fatalf("expected smooth brightness fade stream=true, got patch=%+v", patch)
		}
		if _, hasColor := patch["color"]; hasColor {
			t.Fatalf("expected delta patch to omit unchanged color field, got %+v", patch)
		}
		if _, hasInt := patch["intensity"]; !hasInt {
			t.Fatalf("expected delta patch to include intensity, got %+v", patch)
		}
	}
}

func TestPyroLayoutPoseAndCues(t *testing.T) {
	yaw := 90.0
	tilt := 35.0
	snap := &protocol.Snapshot{
		PyroAvailable: true,
		PyroDevices: []protocol.PyroDevice{
			{
				ID: "p1", Name: "Flame 1", Kind: "flame_jet", StageID: "s1",
				Dimension: "minecraft:overworld", X: 1, Y: 2, Z: 3,
				Mount: "wall", Facing: "west", Yaw: &yaw, Tilt: &tilt,
			},
		},
	}
	proj := ShowProject{
		StageID:    "s1",
		DurationMs: 5000,
		Tracks:     []TimelineTrack{{ID: "tp", Kind: "pyro", TargetIDs: []string{"p1"}}},
		Clips: []TimelineClip{
			{
				ID: "pc1", TrackID: "tp", Kind: "pyro", StartMs: 1000, DurationMs: 500,
				PyroAction: "fire", PyroPatch: &protocol.PyroPatch{Length: f64Ptr(12)},
			},
			{
				ID: "pc2", TrackID: "tp", Kind: "pyro", StartMs: 2000, DurationMs: 1000,
				PyroAction: "hold", PyroPatch: &protocol.PyroPatch{Length: f64Ptr(8)},
			},
		},
	}
	hydrated := WithPyroLayout(proj, snap)
	if len(hydrated.PyroLayout) != 1 {
		t.Fatalf("expected 1 pyro layout entry, got %d", len(hydrated.PyroLayout))
	}
	pl := hydrated.PyroLayout[0]
	if pl.Mount != "wall" || pl.Facing != "west" || pl.Yaw == nil || *pl.Yaw != 90 || pl.Tilt == nil || *pl.Tilt != 35 {
		t.Fatalf("pyro pose not preserved: %+v", pl)
	}

	prep := PrepareShow(hydrated)
	fireCues := EvaluatePyroCuesAt(prep, 1100)
	if !fireCues["p1"].Active || fireCues["p1"].Mode != "fire" || fireCues["p1"].TriggerID != 1000 {
		t.Fatalf("unexpected fire cue: %+v", fireCues["p1"])
	}
	holdCues := EvaluatePyroCuesAt(prep, 2500)
	if !holdCues["p1"].Active || holdCues["p1"].Mode != "hold" || holdCues["p1"].Patch["length"] != 8.0 {
		t.Fatalf("unexpected hold cue: %+v", holdCues["p1"])
	}
}
