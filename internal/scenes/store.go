package scenes

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type Store struct {
	dir string
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	return &Store{dir: dir}, nil
}

func (s *Store) Dir() string {
	return s.dir
}

func sanitizeSceneName(name string) (string, error) {
	clean := filepath.Base(strings.TrimSpace(name))
	clean = strings.TrimSuffix(clean, ".json")
	if clean == "" || clean == "." || clean == ".." {
		return "", fmt.Errorf("invalid scene name")
	}
	return clean, nil
}

func (s *Store) List() ([]SceneSummary, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var out []SceneSummary
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
			continue
		}
		if strings.HasSuffix(strings.ToLower(entry.Name()), ".tmp") || strings.HasSuffix(strings.ToLower(entry.Name()), ".pending") {
			continue
		}
		full := filepath.Join(s.dir, entry.Name())
		raw, err := os.ReadFile(full)
		if err != nil {
			continue
		}
		var doc SceneDocument
		if err := json.Unmarshal(raw, &doc); err != nil || doc.Version < 1 || doc.Name == "" || doc.Atlas.File == "" {
			continue
		}
		info, _ := entry.Info()
		modMs := doc.ExportedAt
		if info != nil && info.ModTime().UnixMilli() > modMs {
			modMs = info.ModTime().UnixMilli()
		}
		size := Size3{
			X: doc.Bounds.Max[0] - doc.Bounds.Min[0] + 1,
			Y: doc.Bounds.Max[1] - doc.Bounds.Min[1] + 1,
			Z: doc.Bounds.Max[2] - doc.Bounds.Min[2] + 1,
		}
		out = append(out, SceneSummary{
			Name:         doc.Name,
			FileName:     entry.Name(),
			AtlasFile:    doc.Atlas.File,
			Dimension:    doc.Dimension,
			ExportedAt:   doc.ExportedAt,
			ModifiedAt:   modMs,
			Origin:       doc.Origin,
			Size:         size,
			BlockCount:   len(doc.Blocks),
			TrussCount:   len(doc.Trusses),
			FixtureCount: len(doc.Fixtures),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].ModifiedAt > out[j].ModifiedAt
	})
	return out, nil
}

func (s *Store) Load(name string) (*SceneDocument, error) {
	clean, err := sanitizeSceneName(name)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(s.dir, clean+".json"))
	if err != nil {
		return nil, err
	}
	var doc SceneDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	return &doc, nil
}

func (s *Store) Delete(name string) error {
	clean, err := sanitizeSceneName(name)
	if err != nil {
		return err
	}
	jsonPath := filepath.Join(s.dir, clean+".json")
	atlasPath := filepath.Join(s.dir, clean+".atlas.png")
	_ = os.Remove(atlasPath)
	return os.Remove(jsonPath)
}
