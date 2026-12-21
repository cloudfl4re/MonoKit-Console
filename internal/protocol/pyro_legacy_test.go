package protocol

import "testing"

func TestDecodeSnapshotLegacyPyroCompatibility(t *testing.T) {
	payload := []byte(`{
		"type": "snapshot",
		"version": 1,
		"revision": 7,
		"stages": [{"id": "stage-1", "name": "Main", "fixtures": 1}],
		"fixtures": [],
		"pyroDevices": [
			{
				"id": "p-legacy-1",
				"name": "Old Flame",
				"kind": "flame_jet",
				"groups": null,
				"world": "minecraft:overworld",
				"x": 10.0,
				"y": 64,
				"z": -5,
				"active": false,
				"settings": {
					"length": 8.5,
					"ticks": 12,
					"color": -1,
					"yaw": 90,
					"tilt": 15,
					"mount": "WALL"
				}
			},
			{
				"id": "p-legacy-2",
				"name": "Old Firework",
				"kind": "firework",
				"stageId": "",
				"groups": "center",
				"dimension": "minecraft:overworld",
				"x": 12,
				"y": 64,
				"z": -5,
				"settings": {
					"color": 16746526,
					"shape": "star"
				}
			},
			{
				"id": "",
				"kind": "unknown_broken"
			}
		],
		"pyroChannels": {
			"flame_jet": {"mode": "idle", "loop": false, "step": 0, "steps": 0, "timing": {"speed": 4, "gap": 2, "repeat": 20}}
		}
	}`)

	snap, err := DecodeSnapshot(payload)
	if err != nil {
		t.Fatalf("DecodeSnapshot failed: %v", err)
	}
	if !snap.PyroAvailable {
		t.Fatalf("expected PyroAvailable inferred true when pyroDevices is present")
	}
	if len(snap.PyroDevices) != 2 {
		t.Fatalf("expected 2 valid pyro devices (skipping malformed), got %d", len(snap.PyroDevices))
	}

	d1 := snap.PyroDevices[0]
	if d1.StageID != "" || d1.Dimension != "minecraft:overworld" || !d1.Loaded {
		t.Fatalf("unexpected d1 identity/loaded: %+v", d1)
	}
	if d1.Mount != "wall" || d1.Yaw == nil || *d1.Yaw != 90 || d1.Tilt == nil || *d1.Tilt != 15 {
		t.Fatalf("expected nested pose fallback on d1, got mount=%q yaw=%v tilt=%v", d1.Mount, d1.Yaw, d1.Tilt)
	}
	if d1.Settings.Duration != 0.6 || d1.Settings.Light != 100 || d1.Settings.Color != "random" {
		t.Fatalf("unexpected d1 settings defaults/conversion: %+v", d1.Settings)
	}

	d2 := snap.PyroDevices[1]
	if d2.Kind != "firework_launcher" || d2.Settings.Color != "FF881E" || d2.Settings.Shape != "willow" || d2.Settings.Length != 32.0 {
		t.Fatalf("unexpected d2 normalization: %+v", d2)
	}
	if len(d2.Groups) != 1 || d2.Groups[0] != "center" {
		t.Fatalf("expected single string group normalized to slice, got %+v", d2.Groups)
	}
	if snap.PyroChannels[""]["flame_jet"].Timing.Speed != 4 {
		t.Fatalf("expected legacy flat pyroChannels under empty stageId, got %+v", snap.PyroChannels)
	}
}
