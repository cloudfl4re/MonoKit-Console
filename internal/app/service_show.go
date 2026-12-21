package app

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/egoist/mygo"
	"monokit-console/internal/protocol"
	"monokit-console/internal/show"
)

type ShowService struct {
	ws     *protocol.WsClient
	upload sync.Mutex
	store  *show.Store
	runner *show.Runner
	mu     sync.RWMutex
	media  map[string]string
}

func NewShowService(store *show.Store, runner *show.Runner, ws *protocol.WsClient) *ShowService {
	return &ShowService{
		ws:     ws,
		store:  store,
		runner: runner,
		media:  make(map[string]string),
	}
}

func (s *ShowService) ListProjects(_ context.Context) ([]show.ShowProject, error) {
	return s.store.ListProjects()
}

func (s *ShowService) SaveProject(_ context.Context, proj show.ShowProject) (show.ShowProject, error) {
	return s.store.SaveProject(show.WithPyroLayout(proj, s.ws.Snapshot()))
}

func (s *ShowService) LoadProject(_ context.Context, id string) (*show.ShowProject, error) {
	proj, err := s.store.LoadProject(id)
	if err == nil && proj.Audio != nil && proj.Audio.MediaKey != "" {
		// Restore mapping if stored under mediaDir
		s.registerExistingMedia(proj.Audio.MediaKey, proj.Audio.FileName)
	}
	return proj, err
}

func (s *ShowService) DeleteProject(_ context.Context, id string) error {
	var mediaBase string
	if proj, err := s.store.LoadProject(id); err == nil && proj != nil && proj.Audio != nil {
		base := filepath.Base(strings.TrimSpace(proj.Audio.MediaKey))
		if base != "" && base != "." && base != "/" {
			mediaBase = base
		}
	}
	if s.runner != nil {
		s.runner.UnloadIfProject(id)
	}
	if err := s.store.DeleteProject(id); err != nil {
		return err
	}
	if mediaBase != "" {
		mediaPath := filepath.Join(s.store.Dir(), "media", mediaBase)
		if _, err := os.Stat(mediaPath); os.IsNotExist(err) {
			s.mu.Lock()
			delete(s.media, mediaBase)
			s.mu.Unlock()
		}
	}
	return nil
}

func sanitizeExportFileName(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "未命名演出"
	}
	var b strings.Builder
	for _, r := range trimmed {
		if r < 0x20 || strings.ContainsRune(`<>:"/\|?*`, r) {
			b.WriteRune('_')
		} else {
			b.WriteRune(r)
		}
	}
	clean := strings.TrimRight(strings.TrimSpace(b.String()), ". ")
	if clean == "" {
		return "未命名演出"
	}
	return clean
}

func (s *ShowService) resolveMediaPath(key string) string {
	base := filepath.Base(strings.TrimSpace(key))
	if base == "" || base == "." || base == "/" {
		return ""
	}
	s.mu.RLock()
	p, ok := s.media[base]
	s.mu.RUnlock()
	if ok {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	candidate := filepath.Join(s.store.Dir(), "media", base)
	if _, err := os.Stat(candidate); err == nil {
		return candidate
	}
	return ""
}

func (s *ShowService) ExportProject(ctx context.Context, proj show.ShowProject) (string, error) {
	if proj.Format == "" {
		proj.Format = "monokit-show-project"
	}
	if proj.Version == 0 {
		proj.Version = 1
	}
	if proj.StepMs < 20 {
		proj.StepMs = 50
	}
	if proj.BPM <= 0 {
		proj.BPM = 120
	}
	proj.UpdatedAt = time.Now().UnixMilli()

	defaultDir := s.store.Dir()
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		desktop := filepath.Join(home, "Desktop")
		if st, statErr := os.Stat(desktop); statErr == nil && st.IsDir() {
			defaultDir = desktop
		}
	}
	defaultName := sanitizeExportFileName(proj.Name) + ".mkpack"

	dstPath, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "导出演出工程",
		DefaultPath: filepath.Join(defaultDir, defaultName),
		Filters: []mygo.FileFilter{
			{Name: "MonoKit 演出包 (*.mkpack)", Extensions: []string{"mkpack"}},
			{Name: "JSON 工程文件 (*.json)", Extensions: []string{"json"}},
		},
	})
	if err != nil || dstPath == "" {
		return "", err
	}
	if filepath.Ext(dstPath) == "" {
		dstPath += ".mkpack"
	}

	exportProj := compactProjectForExport(show.WithPyroLayout(proj, s.ws.Snapshot()))

	if strings.EqualFold(filepath.Ext(dstPath), ".json") {
		projBytes, err := json.Marshal(exportProj)
		if err != nil {
			return "", err
		}
		if err := os.WriteFile(dstPath, projBytes, 0o644); err != nil {
			return "", err
		}
		return dstPath, nil
	}

	var (
		mediaEntryKey  string
		mediaPath      string
		transcodedMP3  []byte
	)
	if exportProj.Audio != nil && exportProj.Audio.MediaKey != "" {
		if resolved := s.resolveMediaPath(exportProj.Audio.MediaKey); resolved != "" {
			mediaPath = resolved
			baseKey := filepath.Base(exportProj.Audio.MediaKey)
			if mp3Bytes, ok := transcodeAudioForExport(resolved); ok {
				transcodedMP3 = mp3Bytes
				mediaEntryKey = replaceExtToMP3(baseKey)
				exportProj.Audio.MediaKey = mediaEntryKey
				if exportProj.Audio.FileName != "" {
					exportProj.Audio.FileName = replaceExtToMP3(exportProj.Audio.FileName)
				}
			} else {
				mediaEntryKey = baseKey
			}
		}
	}

	projBytes, err := json.Marshal(exportProj)
	if err != nil {
		return "", err
	}

	outFile, err := os.Create(dstPath)
	if err != nil {
		return "", err
	}
	zw := zip.NewWriter(outFile)
	zw.RegisterCompressor(zip.Deflate, func(out io.Writer) (io.WriteCloser, error) {
		return flate.NewWriter(out, flate.BestCompression)
	})

	pw, err := zw.CreateHeader(&zip.FileHeader{
		Name:   "project.json",
		Method: zip.Deflate,
	})
	if err != nil {
		_ = zw.Close()
		_ = outFile.Close()
		return "", err
	}
	if _, err := pw.Write(projBytes); err != nil {
		_ = zw.Close()
		_ = outFile.Close()
		return "", err
	}

	if mediaEntryKey != "" {
		if len(transcodedMP3) > 0 {
			hdr := &zip.FileHeader{
				Name:   "media/" + mediaEntryKey,
				Method: zip.Store,
			}
			if mw, createErr := zw.CreateHeader(hdr); createErr == nil {
				_, _ = mw.Write(transcodedMP3)
			}
		} else if mediaPath != "" {
			if mf, openErr := os.Open(mediaPath); openErr == nil {
				hdr := &zip.FileHeader{
					Name:   "media/" + mediaEntryKey,
					Method: zip.Store,
				}
				if strings.EqualFold(filepath.Ext(mediaEntryKey), ".wav") {
					hdr.Method = zip.Deflate
				}
				if mw, createErr := zw.CreateHeader(hdr); createErr == nil {
					_, _ = io.Copy(mw, mf)
				}
				_ = mf.Close()
			}
		}
	}

	if err := zw.Close(); err != nil {
		_ = outFile.Close()
		return "", err
	}
	if err := outFile.Close(); err != nil {
		return "", err
	}
	return dstPath, nil
}

func (s *ShowService) ImportProject(ctx context.Context) (*show.ShowProject, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx),
		Title:  "导入演出工程",
		Filters: []mygo.FileFilter{
			{Name: "MonoKit 演出工程 (*.mkpack; *.json)", Extensions: []string{"mkpack", "json"}},
		},
	})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	return s.importProjectFromPath(paths[0])
}

func (s *ShowService) ImportProjectFile(_ context.Context, srcPath string) (*show.ShowProject, error) {
	clean := strings.TrimSpace(srcPath)
	if clean == "" {
		return nil, fmt.Errorf("文件路径为空")
	}
	return s.importProjectFromPath(clean)
}

func packEntryName(entry *zip.File) string {
	return strings.TrimPrefix(strings.ReplaceAll(entry.Name, "\\", "/"), "/")
}

func findPackProject(files []*zip.File) (*zip.File, string) {
	var root, nested *zip.File
	var prefix string
	var nestedCount int
	var multipleDirs bool
	for _, entry := range files {
		name := packEntryName(entry)
		if entry.FileInfo().IsDir() || !strings.HasSuffix(strings.ToLower(name), ".json") {
			continue
		}
		dir, base, inDir := strings.Cut(name, "/")
		if !inDir {
			if strings.EqualFold(name, "project.json") {
				return entry, ""
			}
			if root == nil {
				root = entry
			}
			continue
		}
		if strings.Contains(base, "/") || dir == "." || dir == ".." || strings.EqualFold(dir, "media") {
			continue
		}
		if prefix != "" && prefix != dir+"/" {
			multipleDirs = true
		}
		prefix = dir + "/"
		nestedCount++
		if nested == nil || strings.EqualFold(base, "project.json") {
			nested = entry
		}
	}
	if root != nil {
		return root, ""
	}
	if nested == nil || multipleDirs || (nestedCount > 1 && !strings.EqualFold(packEntryName(nested), prefix+"project.json")) {
		return nil, ""
	}
	return nested, prefix
}

func findPackMedia(files []*zip.File, prefix, key string) *zip.File {
	want := filepath.Base(key)
	var first *zip.File
	for _, entry := range files {
		name := strings.TrimPrefix(packEntryName(entry), prefix)
		if entry.FileInfo().IsDir() || !strings.HasPrefix(strings.ToLower(name), "media/") {
			continue
		}
		if filepath.Base(name) == want {
			return entry
		}
		if first == nil {
			first = entry
		}
	}
	return first
}

func extractPackMedia(entry *zip.File, dir string) (string, error) {
	key := filepath.Base(packEntryName(entry))
	if key == "." || !filepath.IsLocal(key) {
		return "", fmt.Errorf("演出包内音频文件名无效")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	src, err := entry.Open()
	if err != nil {
		return "", err
	}
	defer src.Close()
	tmp, err := os.CreateTemp(dir, ".media-*.tmp")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	const maxAudioSize = 256 << 20
	size, copyErr := io.Copy(tmp, io.LimitReader(src, maxAudioSize+1))
	closeErr := tmp.Close()
	if copyErr != nil {
		return "", copyErr
	}
	if closeErr != nil {
		return "", closeErr
	}
	if size > maxAudioSize {
		return "", fmt.Errorf("演出包音频超过 256 MiB 大小限制")
	}
	dst := filepath.Join(dir, key)
	if err := os.Rename(tmp.Name(), dst); err != nil {
		const sharingViolation = syscall.Errno(32)
		if runtime.GOOS == "windows" && (os.IsPermission(err) || errors.Is(err, sharingViolation)) {
			if info, statErr := os.Stat(dst); statErr == nil && info.Mode().IsRegular() && info.Size() == size {
				return key, nil
			}
		}
		return "", err
	}
	return key, nil
}

func (s *ShowService) importProjectFromPath(srcPath string) (*show.ShowProject, error) {
	f, err := os.Open(srcPath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, fmt.Errorf("不支持导入文件夹，请拖入 .mkpack 或 .json 文件")
	}

	var head [4]byte
	n, _ := f.ReadAt(head[:], 0)
	ext := strings.ToLower(filepath.Ext(srcPath))
	var reader io.Reader = f
	var files []*zip.File
	var prefix string
	if (n == 4 && bytes.Equal(head[:], []byte{'P', 'K', 3, 4})) || ext == ".mkpack" || ext == ".zip" {
		zr, err := zip.NewReader(f, info.Size())
		if err != nil {
			return nil, fmt.Errorf("无法打开演出包：%w", err)
		}
		files = zr.File
		var entry *zip.File
		entry, prefix = findPackProject(files)
		if entry == nil {
			return nil, fmt.Errorf("演出包内缺少 project.json")
		}
		rc, err := entry.Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		reader = rc
	}

	const maxProjectSize = 128 << 20
	raw, err := io.ReadAll(io.LimitReader(reader, maxProjectSize+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > maxProjectSize {
		return nil, fmt.Errorf("演出工程 JSON 超过 128 MiB 大小限制")
	}
	proj, err := show.DecodeProject(raw)
	if err != nil {
		return nil, fmt.Errorf("演出工程 JSON 解析失败：%w", err)
	}
	if proj.Format == "monokit-compiled-show" {
		return nil, fmt.Errorf("这是已编译演出文件（.mkshow.json），请导入演出工程文件（.mkproj.json 或 .mkpack）")
	}
	if proj.Format != "monokit-show-project" && len(proj.Tracks) == 0 && len(proj.Clips) == 0 && proj.DurationMs <= 0 {
		return nil, fmt.Errorf("文件不是有效的 MonoKit 演出工程")
	}

	if proj.Audio != nil && proj.Audio.MediaKey != "" {
		if entry := findPackMedia(files, prefix, proj.Audio.MediaKey); entry != nil {
			key, err := extractPackMedia(entry, filepath.Join(s.store.Dir(), "media"))
			if err != nil {
				return nil, fmt.Errorf("演出包音频提取失败：%w", err)
			}
			proj.Audio.MediaKey = key
		}
		s.registerExistingMedia(proj.Audio.MediaKey, proj.Audio.FileName)
	}

	if strings.TrimSpace(proj.Name) == "" {
		base := filepath.Base(srcPath)
		base = strings.TrimSuffix(base, ".mkproj.json")
		base = strings.TrimSuffix(base, ".mkpack")
		base = strings.TrimSuffix(base, ".json")
		if strings.TrimSpace(base) == "" {
			base = "导入演出"
		}
		proj.Name = base
	}
	if proj.DurationMs < 5000 {
		proj.DurationMs = 30000
	}
	restoreCompactedProject(&proj)

	saved, err := s.store.SaveImportedProject(proj)
	if err != nil {
		return nil, err
	}
	return &saved, nil
}

func (s *ShowService) SyncProject(_ context.Context, proj show.ShowProject) (show.CompileSummary, error) {
	return s.runner.LoadProject(proj), nil
}

func (s *ShowService) Compile(_ context.Context, proj show.ShowProject) (show.CompileSummary, error) {
	summary := s.runner.LoadProject(proj)
	go func(p show.ShowProject) {
		_, _ = s.store.SaveProject(show.WithPyroLayout(p, s.ws.Snapshot()))
	}(proj)
	return summary, nil
}

func (s *ShowService) Upload(ctx context.Context, proj show.ShowProject) error {
	if !s.upload.TryLock() {
		return fmt.Errorf("已有演出正在上传")
	}
	defer s.upload.Unlock()
	session := s.ws.SessionGen()
	if s.ws.Status().WsState != "connected" {
		return fmt.Errorf("请先连接服务器")
	}
	payload, err := show.CompileForServer(ctx, proj, s.ws.Snapshot())
	if err != nil {
		return err
	}
	const chunk = 128 << 10
	for offset := 0; offset < len(payload); offset += chunk {
		if err := ctx.Err(); err != nil {
			return err
		}
		if session != s.ws.SessionGen() {
			return fmt.Errorf("服务器连接已改变，请重新上传")
		}
		part := payload[offset:min(offset+chunk, len(payload))]
		result, err := s.ws.SendOpTimeout("show.upload", map[string]any{
			"stageId": proj.StageID, "id": proj.ID, "offset": offset, "size": len(payload),
			"chunk": base64.StdEncoding.EncodeToString(part),
		}, 60*time.Second)
		if err != nil {
			return err
		}
		if !result.OK {
			return fmt.Errorf("上传失败：%s", result.Message)
		}
	}
	return nil
}

func (s *ShowService) BlackoutFixtures(_ context.Context, ids []string) {
	s.runner.BlackoutFixtures(ids)
}

func (s *ShowService) LoadCompiled(_ context.Context, id string) (*show.CompiledShow, error) {
	c, err := s.store.LoadCompiled(id)
	if err != nil {
		return nil, err
	}
	s.runner.Load(c)
	return c, nil
}

func (s *ShowService) Play(_ context.Context) error {
	return s.runner.Play()
}

func (s *ShowService) Pause(_ context.Context) {
	s.runner.Pause()
}

func (s *ShowService) Stop(_ context.Context) {
	s.runner.Stop()
}

func (s *ShowService) Seek(_ context.Context, timeMs int64) {
	s.runner.SeekTo(timeMs)
}

func (s *ShowService) Nudge(_ context.Context, deltaMs int64) int64 {
	return s.runner.Nudge(deltaMs)
}

func (s *ShowService) SetLiveSync(_ context.Context, enabled bool) {
	s.runner.SetLiveSync(enabled)
}

func (s *ShowService) GetPlayback(_ context.Context) show.PlaybackState {
	return s.runner.State()
}

func (s *ShowService) PickAudio(ctx context.Context) (*show.AudioTrackMeta, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: mygo.CallerWindow(ctx),
		Title:  "选择配乐音频",
		Filters: []mygo.FileFilter{
			{Name: "音频文件", Extensions: []string{"mp3", "wav", "ogg", "flac", "m4a"}},
		},
	})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	srcPath := paths[0]
	ext := strings.ToLower(filepath.Ext(srcPath))
	sum := sha1.Sum([]byte(srcPath))
	key := hex.EncodeToString(sum[:8]) + ext

	// Copy into shows/media/<key> so show projects stay self-contained
	mediaDir := filepath.Join(s.store.Dir(), "media")
	if err := os.MkdirAll(mediaDir, 0o755); err == nil {
		dst := filepath.Join(mediaDir, key)
		if data, rErr := os.ReadFile(srcPath); rErr == nil {
			_ = os.WriteFile(dst, data, 0o644)
			srcPath = dst
		}
	}

	s.mu.Lock()
	s.media[key] = srcPath
	s.mu.Unlock()

	return &show.AudioTrackMeta{
		FileName: filepath.Base(paths[0]),
		MediaKey: key,
	}, nil
}

func (s *ShowService) registerExistingMedia(key, _ string) {
	mediaPath := filepath.Join(s.store.Dir(), "media", filepath.Base(key))
	if _, err := os.Stat(mediaPath); err == nil {
		s.mu.Lock()
		s.media[filepath.Base(key)] = mediaPath
		s.mu.Unlock()
	}
}

func (s *ShowService) serveMediaHTTP(w http.ResponseWriter, r *http.Request) {
	key := filepath.Base(strings.TrimPrefix(r.URL.Path, "/"))
	if key == "" || key == "." || key == "/" {
		http.NotFound(w, r)
		return
	}
	s.mu.RLock()
	p, ok := s.media[key]
	s.mu.RUnlock()
	if !ok {
		candidate := filepath.Join(s.store.Dir(), "media", key)
		if _, err := os.Stat(candidate); err == nil {
			p = candidate
			ok = true
		}
	}
	if !ok {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	mod := time.Now()
	if info, err := f.Stat(); err == nil {
		mod = info.ModTime()
	}
	http.ServeContent(w, r, fmt.Sprintf("audio-%s", key), mod, f)
}
