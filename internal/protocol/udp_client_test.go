package protocol

import "testing"

func TestUdpClientDeltaDrainAndSnapshot(t *testing.T) {
	c := &UdpClient{
		states:     make(map[string]LightingState),
		stateIsExt: make(map[string]bool),
		dirtyIDs:   make(map[string]struct{}),
	}

	c.states["fx-1"] = LightingState{Enabled: true, Color: 0xff0000, Revision: 1}
	c.states["fx-2"] = LightingState{Enabled: false, Color: 0x00ff00, Revision: 1}
	c.dirtyIDs["fx-1"] = struct{}{}
	c.dirtyIDs["fx-2"] = struct{}{}

	first := c.drainDirtyLocked()
	if len(first) != 2 {
		t.Fatalf("expected 2 dirty fixtures in first drain, got %d", len(first))
	}
	if _, ok := first["fx-1"]; !ok {
		t.Fatal("missing fx-1 in first drain")
	}
	if _, ok := first["fx-2"]; !ok {
		t.Fatal("missing fx-2 in first drain")
	}

	if empty := c.drainDirtyLocked(); empty != nil {
		t.Fatalf("expected nil on clean drain, got %d entries", len(empty))
	}

	// Only mutate fx-2: next delta should contain ONLY fx-2
	c.states["fx-2"] = LightingState{Enabled: true, Color: 0x0000ff, Revision: 2}
	c.dirtyIDs["fx-2"] = struct{}{}

	delta := c.drainDirtyLocked()
	if len(delta) != 1 {
		t.Fatalf("expected 1 dirty fixture in delta drain, got %d", len(delta))
	}
	st, ok := delta["fx-2"]
	if !ok || !st.Enabled || st.Color != 0x0000ff || st.Revision != 2 {
		t.Fatalf("unexpected delta payload: %+v", delta)
	}

	// Full snapshot should still include both fixtures
	snap := c.Snapshot()
	if len(snap.Updates) != 2 {
		t.Fatalf("expected 2 fixtures in full Snapshot, got %d", len(snap.Updates))
	}
	if snap.Updates["fx-1"].Color != 0xff0000 || snap.Updates["fx-2"].Color != 0x0000ff {
		t.Fatalf("unexpected Snapshot contents: %+v", snap.Updates)
	}
}

func TestUdpClientSkipsUnchangedFullSyncAtSameRevision(t *testing.T) {
	c := &UdpClient{
		states:     make(map[string]LightingState),
		stateIsExt: make(map[string]bool),
		dirtyIDs:   make(map[string]struct{}),
	}

	base := LightingState{Enabled: true, Color: 0x112233, Intensity: 0.8, Revision: 5}

	// 1. First extended update dirties fixture.
	if !c.applyDecodedStatesLocked([]UdpStateUpdate{{ID: "fx-1", State: base}}, true) {
		t.Fatal("expected first extended update to dirty fixture")
	}
	if len(c.drainDirtyLocked()) != 1 {
		t.Fatal("expected 1 dirty fixture after first extended update")
	}

	// 2. Re-receiving identical extended update at same revision does NOT dirty fixture.
	if c.applyDecodedStatesLocked([]UdpStateUpdate{{ID: "fx-1", State: base}}, true) {
		t.Fatal("expected identical extended update at same revision to be skipped")
	}
	if got := c.drainDirtyLocked(); got != nil {
		t.Fatalf("expected no dirty fixtures, got %+v", got)
	}

	// 3. Extended -> basic downgrade at same revision does NOT dirty fixture.
	basic := LightingState{Enabled: true, Color: 0x445566, Intensity: 0.5, Revision: 5}
	if c.applyDecodedStatesLocked([]UdpStateUpdate{{ID: "fx-1", State: basic}}, false) {
		t.Fatal("expected basic downgrade at same revision to be skipped")
	}

	// Basic -> extended upgrade at same revision DOES dirty fixture.
	if !c.applyDecodedStatesLocked([]UdpStateUpdate{{ID: "fx-2", State: basic}}, false) {
		t.Fatal("expected first basic fx-2 update to dirty fixture")
	}
	_ = c.drainDirtyLocked()
	if !c.applyDecodedStatesLocked([]UdpStateUpdate{{ID: "fx-2", State: basic}}, true) {
		t.Fatal("expected basic -> extended upgrade at same revision to dirty fixture")
	}
	_ = c.drainDirtyLocked()

	// 4. Same revision & extended flag with modified field DOES dirty fixture.
	modified := base
	modified.Color = 0xffaa00
	if !c.applyDecodedStatesLocked([]UdpStateUpdate{{ID: "fx-1", State: modified}}, true) {
		t.Fatal("expected modified state at same revision & ext flag to dirty fixture")
	}
	_ = c.drainDirtyLocked()

	// 5. Newer revision DOES dirty fixture.
	newer := modified
	newer.Revision = 6
	if !c.applyDecodedStatesLocked([]UdpStateUpdate{{ID: "fx-1", State: newer}}, true) {
		t.Fatal("expected newer revision to dirty fixture")
	}
}
