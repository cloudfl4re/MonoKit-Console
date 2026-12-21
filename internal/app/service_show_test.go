package app

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"

	"monokit-console/internal/show"
)

func newImportService(t *testing.T) *ShowService {
	t.Helper()
	store, err := show.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return NewShowService(store, nil, nil)
}

func writeImportFile(t *testing.T, path string, data []byte) string {
	t.Helper()
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestImportLegacyShowProject(t *testing.T) {
	s := newImportService(t)
	const legacy = "\uFEFF" + `{
		"format":"monokit-show-project", "id":"legacy", "stageId":"",
		"tracks":[{"id":"track", "kind":"", "targetIds":["a","b"]}],
		"clips":[
			{"id":"move", "trackId":"track", "kind":"", "startPatch":{"movement":"SWING_YAW"}},
			{"id":"scene", "trackId":"track", "sceneId":"intro"}
		]
	}`
	path := writeImportFile(t, filepath.Join(s.store.Dir(), "legacy.mkproj.json"), []byte(legacy))
	checkLegacy := func(p show.ShowProject) {
		t.Helper()
		if p.StageID != "" || len(p.FixtureKinds)+len(p.PyroKinds)+len(p.PyroLayout) != 0 || p.BaseStates == nil {
			t.Fatalf("unexpected legacy project defaults: %+v", p)
		}
		if len(p.Tracks) != 1 || p.Tracks[0].Kind != "fixture" || len(p.Clips) != 2 ||
			p.Clips[0].Kind != "patch" || p.Clips[1].Kind != "scene" {
			t.Fatalf("unexpected track or clip kinds: %+v, %+v", p.Tracks, p.Clips)
		}
	}
	listed, err := s.store.ListProjects()
	if err != nil || len(listed) != 1 {
		t.Fatalf("list legacy project: got %d projects, err %v", len(listed), err)
	}
	checkLegacy(listed[0])
	raw, err := s.store.LoadProject("legacy")
	if err != nil {
		t.Fatal(err)
	}
	checkLegacy(*raw)

	imported, err := s.importProjectFromPath(path)
	if err != nil {
		t.Fatal(err)
	}
	if imported.ID == "legacy" {
		t.Fatal("import overwrote the original project")
	}
	saved, err := s.store.LoadProject(imported.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []*show.ShowProject{imported, saved} {
		checkLegacy(*p)
		if !slices.Equal(p.Clips[0].TargetIDs, []string{"a", "b"}) || len(p.Clips[1].TargetIDs) != 0 {
			t.Fatalf("incorrect restored targets: %+v", p.Clips)
		}
	}
}

func TestImportNestedShowPack(t *testing.T) {
	s := newImportService(t)
	const project = "\uFEFF" + `{"format":"monokit-show-project","id":"concert","audio":{"mediaKey":"song.mp3"}}`
	const song = "packed audio"
	var data bytes.Buffer
	zw := zip.NewWriter(&data)
	for name, content := range map[string]string{"bundle/project.json": project, "bundle/media/song.mp3": song} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(w, content); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	path := writeImportFile(t, filepath.Join(t.TempDir(), "show.mkpack"), data.Bytes())
	mediaPath := filepath.Join(s.store.Dir(), "media", "song.mp3")
	importPack := func() {
		t.Helper()
		p, err := s.importProjectFromPath(path)
		if err != nil {
			t.Fatal(err)
		}
		if p.Audio == nil || p.Audio.MediaKey != "song.mp3" || s.resolveMediaPath(p.Audio.MediaKey) != mediaPath {
			t.Fatalf("unexpected audio reference: %+v", p.Audio)
		}
		if p.Tracks == nil || p.Clips == nil || p.BaseStates == nil {
			t.Fatal("missing project collections were not initialized")
		}
		if got, err := os.ReadFile(mediaPath); err != nil || string(got) != song {
			t.Fatalf("extracted media = %q, err %v", got, err)
		}
	}
	importPack()
	openAudio, err := os.Open(mediaPath)
	if err != nil {
		t.Fatal(err)
	}
	defer openAudio.Close()
	importPack()
}

func TestImportShowProjectIDs(t *testing.T) {
	s := newImportService(t)
	path := filepath.Join(t.TempDir(), "source.mkproj.json")
	generated := regexp.MustCompile(`^show-[0-9]+$`)
	seen := make(map[string]bool)
	for i, id := range []string{"valid_ID-1", "valid_ID-1", "bad:id/name", ""} {
		raw := fmt.Sprintf(`{"format":"monokit-show-project","id":%q}`, id)
		writeImportFile(t, path, []byte(raw))
		p, err := s.importProjectFromPath(path)
		if err != nil {
			t.Fatal(err)
		}
		if seen[p.ID] || (i == 0 && p.ID != id) || (i > 0 && !generated.MatchString(p.ID)) {
			t.Fatalf("unexpected or duplicate ID %q for input %q", p.ID, id)
		}
		seen[p.ID] = true
	}
	listed, err := s.store.ListProjects()
	if err != nil || len(listed) != len(seen) {
		t.Fatalf("got %d saved projects, want %d, err %v", len(listed), len(seen), err)
	}
}

func TestImportRejectsCompiledShow(t *testing.T) {
	s := newImportService(t)
	path := writeImportFile(t, filepath.Join(t.TempDir(), "show.mkshow.json"),
		[]byte(`{"format":"monokit-compiled-show","durationMs":30000,"frames":[]}`))
	const want = "这是已编译演出文件（.mkshow.json），请导入演出工程文件（.mkproj.json 或 .mkpack）"
	if _, err := s.importProjectFromPath(path); err == nil || err.Error() != want {
		t.Fatalf("got %v, want %s", err, want)
	}
}

func TestDeleteProjectCleansOrphanMediaAndUnloadsRunner(t *testing.T) {
	store, err := show.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	runner := show.NewRunner(nil, show.RunnerCallbacks{})
	defer runner.Close()
	s := NewShowService(store, runner, nil)

	mediaDir := filepath.Join(store.Dir(), "media")
	if err := os.MkdirAll(mediaDir, 0o755); err != nil {
		t.Fatal(err)
	}
	sharedPath := writeImportFile(t, filepath.Join(mediaDir, "shared.mp3"), []byte("shared"))
	orphanPath := writeImportFile(t, filepath.Join(mediaDir, "orphan.mp3"), []byte("orphan"))

	p1, err := store.SaveProject(show.ShowProject{
		ID: "proj-1", Name: "Show 1", DurationMs: 5000,
		Audio: &show.AudioTrackMeta{FileName: "shared.mp3", MediaKey: "shared.mp3"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveProject(show.ShowProject{
		ID: "proj-2", Name: "Show 2", DurationMs: 5000,
		Audio: &show.AudioTrackMeta{FileName: "shared.mp3", MediaKey: "shared.mp3"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveProject(show.ShowProject{
		ID: "proj-3", Name: "Show 3", DurationMs: 5000,
		Audio: &show.AudioTrackMeta{FileName: "orphan.mp3", MediaKey: "orphan.mp3"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveCompiled(&show.CompiledShow{ProjectID: "proj-1"}); err != nil {
		t.Fatal(err)
	}

	runner.LoadProject(p1)
	if err := s.DeleteProject(t.Context(), "proj-1"); err != nil {
		t.Fatalf("DeleteProject proj-1 failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(store.Dir(), "proj-1.mkproj.json")); !os.IsNotExist(err) {
		t.Fatalf("expected proj-1.mkproj.json removed")
	}
	if _, err := os.Stat(filepath.Join(store.Dir(), "proj-1.mkshow.json")); !os.IsNotExist(err) {
		t.Fatalf("expected proj-1.mkshow.json removed")
	}
	if _, err := os.Stat(sharedPath); err != nil {
		t.Fatalf("expected shared.mp3 preserved while referenced by proj-2, got %v", err)
	}

	if err := s.DeleteProject(t.Context(), "proj-3"); err != nil {
		t.Fatalf("DeleteProject proj-3 failed: %v", err)
	}
	if _, err := os.Stat(orphanPath); !os.IsNotExist(err) {
		t.Fatalf("expected unreferenced orphan.mp3 removed")
	}

	// Deleting an unsaved / missing project ID should be idempotent.
	if err := s.DeleteProject(t.Context(), "unsaved-draft"); err != nil {
		t.Fatalf("expected deleting missing project to succeed idempotently, got %v", err)
	}
}
