package app

import (
	"io/fs"
	"net/http"
	"os"

	"github.com/egoist/mygo"
	"monokit-console/internal/mcp"
	"monokit-console/internal/protocol"
	"monokit-console/internal/scenes"
	"monokit-console/internal/show"
)

func Run(frontendFS fs.FS) error {
	dirs, err := ResolveAppDirs()
	if err != nil {
		return err
	}

	sceneStore, err := scenes.NewStore(dirs.ScenesDir)
	if err != nil {
		return err
	}
	showStore, err := show.NewStore(dirs.ShowsDir)
	if err != nil {
		return err
	}

	var ws *protocol.WsClient
	var runner *show.Runner

	ws = protocol.NewWsClient(dirs.ConfigDir, protocol.WsCallbacks{
		OnStatus: func(st protocol.ConnectionStatus) {
			EvConnectionStatus.Broadcast(st)
			if ws != nil && runner != nil {
				runner.HandleConnectionStatus(st.WsState == "connected", ws.SessionGen())
			}
		},
		OnSnapshot: func(snap protocol.Snapshot) {
			EvSnapshot.Broadcast(snap)
		},
		OnUdpFrame: func(frame protocol.UdpFramePayload) {
			EvUdpFrame.Broadcast(frame)
		},
	})

	runner = show.NewRunner(ws, show.RunnerCallbacks{
		OnState: func(st show.PlaybackState) {
			EvShowPlayback.Broadcast(st)
		},
		OnFrame: func(ev show.ShowFrameEvent) {
			EvShowFrame.Broadcast(ev)
		},
		OnError: func(msg string) {
			EvShowError.Broadcast(msg)
		},
	})
	ws.SetStreamErrorHandler(runner.ReportStreamError)

	consoleSvc := NewConsoleService(ws)
	sceneSvc := NewSceneService(sceneStore, dirs)
	showSvc := NewShowService(showStore, runner, ws)
	mcpServer := mcp.NewServer(mcp.Dependencies{
		ConfigDir:  dirs.ConfigDir,
		WS:         ws,
		SceneStore: sceneStore,
		ShowStore:  showStore,
		Runner:     runner,
		Callbacks: mcp.Callbacks{
			OnStatus: func(st mcp.Status) {
				EvMcpStatus.Broadcast(st)
			},
			OnShowProjectUpdated: func(ev mcp.ShowProjectSyncEvent) {
				EvShowProjectUpdated.Broadcast(ev)
			},
			OnShowProjectDeleted: func(id string) {
				EvShowProjectDeleted.Broadcast(id)
			},
		},
	})
	mcpSvc := NewMcpService(mcpServer)

	watcher := scenes.NewWatcher(sceneStore, func(list []scenes.SceneSummary, newest string) {
		EvScenesUpdated.Broadcast(list)
		if newest != "" {
			EvSceneNotice.Broadcast(newest)
		}
	})

	mygo.SetFrontend(frontendFS)
	_ = mygo.Protocol.Handle("scenefs", withCors(mygo.FileServer(os.DirFS(dirs.ScenesDir))))
	_ = mygo.Protocol.Handle("showmedia", http.HandlerFunc(showSvc.serveMediaHTTP))

	winSvc := NewWindowService(nil)

	mygo.BindAs("Console", consoleSvc)
	mygo.BindAs("Scene", sceneSvc)
	mygo.BindAs("Show", showSvc)
	mygo.BindAs("Window", winSvc)
	mygo.BindAs("Mcp", mcpSvc)

	mygo.App.OnWindowCreated(installWindowMenuGuard)

	mygo.App.WhenReady(func() {
		mainWin := mygo.NewWindow(mygo.WindowOptions{
			Title:           "MonoKit Console",
			URL:             "/",
			Width:           1480,
			Height:          920,
			MinWidth:        1040,
			MinHeight:       680,
			BackgroundColor: "#0f1013",
		})
		if mainWin == nil {
			return
		}
		_ = mainWin.SetIcon(appIconPNG)
		_ = mygo.App.Dock.SetIcon(appIconPNG)
		winSvc.setMainWindow(mainWin)

		watcher.Start()
		s := ws.Settings()
		if s.AutoConnect && s.WsURL != "" {
			_ = ws.Connect(s)
		}
		mcpCfg := mcpServer.Settings()
		if mcpCfg.AutoStart {
			_ = mcpServer.Start()
		}
	})

	mygo.App.OnBeforeQuit(func(_ *mygo.QuitEvent) {
		mcpServer.Stop()
		watcher.Stop()
		runner.Close()
		ws.Close()
	})

	return mygo.App.Run()
}

func withCors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}
