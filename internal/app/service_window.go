package app

import (
	"context"
	"sync"

	"github.com/egoist/mygo"
)

type WindowService struct {
	mu      sync.Mutex
	mainWin *mygo.Window
	preview *mygo.Window
	state   PreviewSyncPayload
}

func NewWindowService(mainWin *mygo.Window) *WindowService {
	return &WindowService{mainWin: mainWin}
}

func (w *WindowService) setMainWindow(mainWin *mygo.Window) {
	w.mu.Lock()
	w.mainWin = mainWin
	w.mu.Unlock()
}

func (w *WindowService) OpenPreviewWindow(_ context.Context) error {
	w.mu.Lock()
	existing := w.preview
	syncState := w.state
	w.mu.Unlock()

	if existing != nil {
		existing.Show()
		existing.Focus()
		EvPreviewSync.Emit(existing, syncState)
		return nil
	}

	win := mygo.NewWindow(mygo.WindowOptions{
		Title:           "MonoKit · 3D 舞台监视窗",
		URL:             "/?mode=preview",
		Width:           1120,
		Height:          720,
		MinWidth:        640,
		MinHeight:       420,
		BackgroundColor: "#0e0f12",
	})
	if win == nil {
		return nil
	}
	_ = win.SetIcon(appIconPNG)
	w.mu.Lock()
	w.preview = win
	w.mu.Unlock()

	win.OnClose(func(_ *mygo.CloseEvent) {
		w.mu.Lock()
		if w.preview == win {
			w.preview = nil
		}
		w.mu.Unlock()
	})

	EvPreviewSync.Emit(win, syncState)
	return nil
}

func (w *WindowService) SyncPreview(_ context.Context, payload PreviewSyncPayload) {
	w.mu.Lock()
	w.state = payload
	mainWin := w.mainWin
	previewWin := w.preview
	w.mu.Unlock()
	if payload.Source == "preview" {
		if mainWin != nil {
			EvPreviewSync.Emit(mainWin, payload)
		}
		return
	}
	if previewWin != nil {
		EvPreviewSync.Emit(previewWin, payload)
	}
}

func (w *WindowService) GetPreviewSync(_ context.Context) PreviewSyncPayload {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.state
}
