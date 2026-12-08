package app

import (
	"os"
	"path/filepath"
	"strings"
)

type AppDirs struct {
	ExeDir    string
	ScenesDir string
	ShowsDir  string
	ConfigDir string
}

func ResolveAppDirs() (*AppDirs, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	exeDir := filepath.Dir(exe)
	// When running via `go run` inside temp dir, fall back to working directory if needed.
	if strings.Contains(strings.ToLower(exeDir), strings.ToLower(os.TempDir())) {
		if wd, wdErr := os.Getwd(); wdErr == nil {
			exeDir = wd
		}
	}

	dirs := &AppDirs{
		ExeDir:    exeDir,
		ScenesDir: filepath.Join(exeDir, "scenes"),
		ShowsDir:  filepath.Join(exeDir, "shows"),
		ConfigDir: filepath.Join(exeDir, "config"),
	}
	for _, p := range []string{dirs.ScenesDir, dirs.ShowsDir, dirs.ConfigDir} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			return nil, err
		}
	}

	if appData, err := os.UserConfigDir(); err == nil && appData != "" {
		markerDir := filepath.Join(appData, "MonoKitConsole")
		if os.MkdirAll(markerDir, 0o755) == nil {
			_ = os.WriteFile(filepath.Join(markerDir, "app-dir.txt"), []byte(exeDir), 0o644)
		}
	}
	return dirs, nil
}
