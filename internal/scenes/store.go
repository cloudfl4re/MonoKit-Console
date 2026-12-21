package scenes

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

type cachedSceneEntry struct {
	modTime int64
	size    int64
	valid   bool
	summary SceneSummary
}

type Store struct {
	dir   string
	mu    sync.Mutex
	cache map[string]cachedSceneEntry
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	return &Store{
		dir:   dir,
		cache: make(map[string]cachedSceneEntry),
	}, nil
}

func cloneSceneSummary(in SceneSummary) SceneSummary {
	out := in
	if in.StageIDs != nil {
		out.StageIDs = make([]string, len(in.StageIDs))
		copy(out.StageIDs, in.StageIDs)
	}
	if in.StageNames != nil {
		out.StageNames = make(map[string]string, len(in.StageNames))
		for k, v := range in.StageNames {
			out.StageNames[k] = v
		}
	}
	return out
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
	seen := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		lower := strings.ToLower(name)
		if entry.IsDir() || !strings.HasSuffix(lower, ".json") {
			continue
		}
		if strings.HasSuffix(lower, ".tmp") || strings.HasSuffix(lower, ".pending") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		modTime := info.ModTime().UnixNano()
		size := info.Size()
		seen[name] = struct{}{}

		s.mu.Lock()
		if s.cache == nil {
			s.cache = make(map[string]cachedSceneEntry)
		}
		cached, hit := s.cache[name]
		s.mu.Unlock()
		if hit && cached.modTime == modTime && cached.size == size {
			if cached.valid {
				out = append(out, cloneSceneSummary(cached.summary))
			}
			continue
		}

		full := filepath.Join(s.dir, name)
		raw, err := os.ReadFile(full)
		if err != nil {
			continue
		}
		var doc SceneDocument
		if err := json.Unmarshal(raw, &doc); err != nil || doc.Version < 1 || doc.Name == "" || doc.Fixtures == nil {
			s.mu.Lock()
			s.cache[name] = cachedSceneEntry{modTime: modTime, size: size, valid: false}
			s.mu.Unlock()
			continue
		}
		modMs := doc.ExportedAt
		if info.ModTime().UnixMilli() > modMs {
			modMs = info.ModTime().UnixMilli()
		}
		boundsSize := Size3{
			X: doc.Bounds.Max[0] - doc.Bounds.Min[0] + 1,
			Y: doc.Bounds.Max[1] - doc.Bounds.Min[1] + 1,
			Z: doc.Bounds.Max[2] - doc.Bounds.Min[2] + 1,
		}
		stageCounts := make(map[string]int)
		stageNames := make(map[string]string)
		for _, f := range doc.Fixtures {
			sid := strings.TrimSpace(f.StageID)
			if sid == "" {
				continue
			}
			stageCounts[sid]++
			if stageName := strings.TrimSpace(f.StageName); stageName != "" && stageNames[sid] == "" {
				stageNames[sid] = stageName
			}
		}
		var stageIDs []string
		if len(stageCounts) > 0 {
			stageIDs = make([]string, 0, len(stageCounts))
			for sid := range stageCounts {
				stageIDs = append(stageIDs, sid)
			}
			sort.Slice(stageIDs, func(i, j int) bool {
				ci, cj := stageCounts[stageIDs[i]], stageCounts[stageIDs[j]]
				if ci != cj {
					return ci > cj
				}
				return stageIDs[i] < stageIDs[j]
			})
		}
		if len(stageNames) == 0 {
			stageNames = nil
		}
		summary := SceneSummary{
			Name:         doc.Name,
			FileName:     name,
			AtlasFile:    doc.Atlas.File,
			Dimension:    doc.Dimension,
			ExportedAt:   doc.ExportedAt,
			ModifiedAt:   modMs,
			Origin:       doc.Origin,
			Size:         boundsSize,
			BlockCount:   len(doc.Blocks),
			TrussCount:   len(doc.Trusses),
			FixtureCount: len(doc.Fixtures),
			StageIDs:     stageIDs,
			StageNames:   stageNames,
		}
		s.mu.Lock()
		s.cache[name] = cachedSceneEntry{modTime: modTime, size: size, valid: true, summary: summary}
		s.mu.Unlock()
		out = append(out, cloneSceneSummary(summary))
	}
	s.mu.Lock()
	for name := range s.cache {
		if _, ok := seen[name]; !ok {
			delete(s.cache, name)
		}
	}
	s.mu.Unlock()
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
	err = os.Remove(jsonPath)
	s.mu.Lock()
	delete(s.cache, clean+".json")
	s.mu.Unlock()
	return err
}
