package mcp

import (
	"monokit-console/internal/protocol"
	"monokit-console/internal/scenes"
	"monokit-console/internal/show"
)

type ShowProjectSyncEvent struct {
	Project  show.ShowProject `json:"project"`
	Activate bool             `json:"activate"`
}

type Callbacks struct {
	OnStatus             func(Status)
	OnShowProjectUpdated func(ShowProjectSyncEvent)
	OnShowProjectDeleted func(string)
	OnNotice             func(string)
}

type Dependencies struct {
	ConfigDir  string
	WS         *protocol.WsClient
	SceneStore *scenes.Store
	ShowStore  *show.Store
	Runner     *show.Runner
	Callbacks  Callbacks
}
