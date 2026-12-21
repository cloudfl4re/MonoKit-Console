package app

import (
	"github.com/egoist/mygo"
	"monokit-console/internal/mcp"
	"monokit-console/internal/protocol"
	"monokit-console/internal/scenes"
	"monokit-console/internal/show"
)

type PreviewSyncPayload struct {
	Source           string                            `json:"source,omitempty"`
	ActiveScene      string                            `json:"activeScene"`
	SelectedIDs      []string                          `json:"selectedIds"`
	StageID          string                            `json:"stageId"`
	FixtureOverrides map[string]protocol.LightingState `json:"fixtureOverrides,omitempty"`
	CameraPreset     string                            `json:"cameraPreset,omitempty"`
	RenderMode       string                            `json:"renderMode,omitempty"`
}

var (
	EvConnectionStatus = mygo.NewEvent[protocol.ConnectionStatus]("console:status")
	EvSnapshot         = mygo.NewEvent[protocol.Snapshot]("console:snapshot")
	EvUdpFrame         = mygo.NewEvent[protocol.UdpFramePayload]("console:udpFrame")
	EvScenesUpdated    = mygo.NewEvent[[]scenes.SceneSummary]("scenes:updated")
	EvSceneNotice      = mygo.NewEvent[string]("scenes:notice")
	EvShowPlayback       = mygo.NewEvent[show.PlaybackState]("show:playback")
	EvShowFrame          = mygo.NewEvent[show.ShowFrameEvent]("show:frame")
	EvShowError          = mygo.NewEvent[string]("show:error")
	EvShowProjectUpdated = mygo.NewEvent[mcp.ShowProjectSyncEvent]("show:projectUpdated")
	EvShowProjectDeleted = mygo.NewEvent[string]("show:projectDeleted")
	EvPreviewSync        = mygo.NewEvent[PreviewSyncPayload]("preview:sync")
	EvMcpStatus          = mygo.NewEvent[mcp.Status]("mcp:status")
)
