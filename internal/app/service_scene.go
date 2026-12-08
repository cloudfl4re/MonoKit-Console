package app

import (
	"context"
	"os/exec"
	"runtime"

	"monokit-console/internal/scenes"
)

type SceneService struct {
	store *scenes.Store
	dirs  *AppDirs
}

func NewSceneService(store *scenes.Store, dirs *AppDirs) *SceneService {
	return &SceneService{store: store, dirs: dirs}
}

func (s *SceneService) GetPaths(_ context.Context) AppDirs {
	return *s.dirs
}

func (s *SceneService) ListScenes(_ context.Context) ([]scenes.SceneSummary, error) {
	return s.store.List()
}

func (s *SceneService) LoadScene(_ context.Context, name string) (*scenes.SceneDocument, error) {
	return s.store.Load(name)
}

func (s *SceneService) DeleteScene(_ context.Context, name string) error {
	return s.store.Delete(name)
}

func (s *SceneService) OpenScenesDir(_ context.Context) error {
	return openFolderInOS(s.dirs.ScenesDir)
}

func openFolderInOS(dir string) error {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("explorer.exe", dir).Start()
	case "darwin":
		return exec.Command("open", dir).Start()
	default:
		return exec.Command("xdg-open", dir).Start()
	}
}
