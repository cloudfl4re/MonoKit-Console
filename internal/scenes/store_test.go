package scenes

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestStoreListExtractsStageMetadata(t *testing.T) {
	dir := t.TempDir()
	raw := `{
		"version": 1,
		"name": "overworld-test",
		"exportedAt": 1700000000000,
		"dimension": "minecraft:overworld",
		"origin": {"x": 0, "y": 64, "z": 0},
		"bounds": {"min": [0, 64, 0], "max": [10, 74, 10]},
		"atlas": {"file": "overworld-test.atlas.png", "tileSize": 16, "cols": 1, "rows": 1, "tileCount": 1},
		"palette": [],
		"blocks": [],
		"trusses": [],
		"fixtures": [
			{"id": "f1", "name": "L1", "stageId": "stage-b", "stageName": "Stage B", "kind": "profile"},
			{"id": "f2", "name": "L2", "stageId": "stage-a", "stageName": "Stage A", "kind": "profile"},
			{"id": "f3", "name": "L3", "stageId": "stage-a", "stageName": "Stage A", "kind": "laser"},
			{"id": "f4", "name": "Unbound", "stageId": "", "kind": "q7"}
		]
	}`
	if err := os.WriteFile(filepath.Join(dir, "overworld-test.json"), []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}

	store, err := NewStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	list, err := store.List()
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("expected 1 scene, got %d", len(list))
	}
	got := list[0]
	wantOrder := []string{"stage-a", "stage-b"}
	if !slices.Equal(got.StageIDs, wantOrder) {
		t.Fatalf("StageIDs = %v, want %v", got.StageIDs, wantOrder)
	}
	if got.StageNames["stage-a"] != "Stage A" || got.StageNames["stage-b"] != "Stage B" {
		t.Fatalf("unexpected StageNames: %+v", got.StageNames)
	}
}

func TestStoreListCachesUnchangedAndInvalidatesOnChangeAndDelete(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "venue.json")
	rawV1 := `{
		"version": 1,
		"name": "venue-v1",
		"exportedAt": 1700000000000,
		"dimension": "minecraft:overworld",
		"origin": {"x": 0, "y": 64, "z": 0},
		"bounds": {"min": [0, 64, 0], "max": [10, 74, 10]},
		"atlas": {"file": "venue.atlas.png", "tileSize": 16, "cols": 1, "rows": 1, "tileCount": 1},
		"palette": [],
		"blocks": [],
		"trusses": [],
		"fixtures": [
			{"id": "f1", "name": "L1", "stageId": "stage-1", "stageName": "Stage One", "kind": "profile"}
		]
	}`
	if err := os.WriteFile(path, []byte(rawV1), 0o644); err != nil {
		t.Fatal(err)
	}

	store, err := NewStore(dir)
	if err != nil {
		t.Fatal(err)
	}

	first, err := store.List()
	if err != nil {
		t.Fatalf("first List failed: %v", err)
	}
	if len(first) != 1 || first[0].Name != "venue-v1" || first[0].FixtureCount != 1 {
		t.Fatalf("unexpected first List: %+v", first)
	}

	// Mutating returned summary must not corrupt cached entry.
	first[0].StageIDs[0] = "mutated"
	first[0].StageNames["stage-1"] = "Mutated"

	second, err := store.List()
	if err != nil {
		t.Fatalf("second List failed: %v", err)
	}
	if second[0].StageIDs[0] != "stage-1" || second[0].StageNames["stage-1"] != "Stage One" {
		t.Fatalf("cache was mutated by caller: %+v", second[0])
	}

	// Modify file content and advance mtime to invalidate cache.
	rawV2 := `{
		"version": 1,
		"name": "venue-v2",
		"exportedAt": 1700000001000,
		"dimension": "minecraft:overworld",
		"origin": {"x": 0, "y": 64, "z": 0},
		"bounds": {"min": [0, 64, 0], "max": [10, 74, 10]},
		"atlas": {"file": "venue.atlas.png", "tileSize": 16, "cols": 1, "rows": 1, "tileCount": 1},
		"palette": [],
		"blocks": [],
		"trusses": [],
		"fixtures": [
			{"id": "f1", "name": "L1", "stageId": "stage-1", "stageName": "Stage One", "kind": "profile"},
			{"id": "f2", "name": "L2", "stageId": "stage-1", "stageName": "Stage One", "kind": "laser"}
		]
	}`
	if err := os.WriteFile(path, []byte(rawV2), 0o644); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Second)
	if err := os.Chtimes(path, future, future); err != nil {
		t.Fatal(err)
	}

	third, err := store.List()
	if err != nil {
		t.Fatalf("third List failed: %v", err)
	}
	if len(third) != 1 || third[0].Name != "venue-v2" || third[0].FixtureCount != 2 {
		t.Fatalf("expected invalidated cache with venue-v2, got %+v", third)
	}

	if err := store.Delete("venue"); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
	fourth, err := store.List()
	if err != nil {
		t.Fatalf("fourth List failed: %v", err)
	}
	if len(fourth) != 0 {
		t.Fatalf("expected empty list after delete, got %+v", fourth)
	}
	store.mu.Lock()
	_, stillCached := store.cache["venue.json"]
	store.mu.Unlock()
	if stillCached {
		t.Fatal("expected deleted scene to be removed from cache")
	}
}
