package show

import "monokit-console/internal/protocol"

type CuePatch struct {
	Enabled       *bool    `json:"enabled,omitempty"`
	Color         *int     `json:"color,omitempty"`
	Intensity     *float64 `json:"intensity,omitempty"`
	Pan           *float64 `json:"pan,omitempty"`
	Tilt          *float64 `json:"tilt,omitempty"`
	Angle         *float64 `json:"angle,omitempty"`
	Length        *float64 `json:"length,omitempty"`
	BeamCount     *int     `json:"beamCount,omitempty"`
	FanAngle      *float64 `json:"fanAngle,omitempty"`
	FanRoll       *float64 `json:"fanRoll,omitempty"`
	Thickness     *float64 `json:"thickness,omitempty"`
	LaserSheet    *bool    `json:"laserSheet,omitempty"`
	Movement      *string  `json:"movement,omitempty"`
	Amplitude     *float64 `json:"amplitude,omitempty"`
	Freq          *float64 `json:"freq,omitempty"`
	RotateSpeed   *float64 `json:"rotateSpeed,omitempty"`
	ColorMode     *string  `json:"colorMode,omitempty"`
	HsvSpeed      *float64 `json:"hsvSpeed,omitempty"`
	Phase         *float64 `json:"phase,omitempty"`
	Saturation    *float64 `json:"saturation,omitempty"`
	Value         *float64 `json:"value,omitempty"`
	Strobe        *bool    `json:"strobe,omitempty"`
	StrobeTicks   *int     `json:"strobeTicks,omitempty"`
	Breathe       *bool    `json:"breathe,omitempty"`
	BreathePeriod *float64 `json:"breathePeriod,omitempty"`
	Flow          *bool    `json:"flow,omitempty"`
	FlowDirection *string  `json:"flowDirection,omitempty"`
	FlowSpeed     *float64 `json:"flowSpeed,omitempty"`
	FlowWidth     *float64 `json:"flowWidth,omitempty"`
	FlowGap       *float64 `json:"flowGap,omitempty"`
	FollowTarget  *string  `json:"followTarget,omitempty"`
	StaggerTicks  *int     `json:"staggerTicks,omitempty"`
}

type ClipKeyframe struct {
	ID       string    `json:"id"`
	OffsetMs int64     `json:"offsetMs"`
	Easing   string    `json:"easing,omitempty"`
	Patch    *CuePatch `json:"patch,omitempty"`
}

type TimelineClip struct {
	ID           string              `json:"id"`
	TrackID      string              `json:"trackId"`
	Kind         string              `json:"kind"` // "scene" | "patch" | "pyro"
	Label        string              `json:"label"`
	StartMs      int64               `json:"startMs"`
	DurationMs   int64               `json:"durationMs"`
	Easing       string              `json:"easing"` // "linear" | "easeIn" | "easeOut" | "easeInOut" | "step"
	Locked       bool                `json:"locked,omitempty"`
	Muted        bool                `json:"muted,omitempty"`
	SceneID      string              `json:"sceneId,omitempty"`
	TargetIDs    []string            `json:"targetIds,omitempty"`
	StartPatch   *CuePatch           `json:"startPatch,omitempty"`
	EndPatch     *CuePatch           `json:"endPatch,omitempty"`
	Keyframes    []ClipKeyframe      `json:"keyframes,omitempty"`
	StaggerTicks int                 `json:"staggerTicks,omitempty"`
	ColorTag     string              `json:"colorTag,omitempty"`
	PyroAction   string              `json:"pyroAction,omitempty"`
	PyroPatch    *protocol.PyroPatch `json:"pyroPatch,omitempty"`
}

type TimelineTrack struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"` // "scene" | "fixture" | "pyro"
	Muted     bool     `json:"muted"`
	TargetIDs []string `json:"targetIds,omitempty"`
}

type TimelineMarker struct {
	ID     string `json:"id"`
	TimeMs int64  `json:"timeMs"`
	Color  string `json:"color,omitempty"`
	Label  string `json:"label,omitempty"`
}

type AudioTrackMeta struct {
	FileName    string   `json:"fileName"`
	MediaKey    string   `json:"mediaKey"`
	DurationMs  int64    `json:"durationMs"`
	OffsetMs    int64    `json:"offsetMs"`
	Volume      *float64 `json:"volume,omitempty"`
	Beats       []int64  `json:"beats,omitempty"`
	RawBeats    []int64  `json:"rawBeats,omitempty"`
	ManualBeats []int64  `json:"manualBeats,omitempty"`
	BeatSource  string   `json:"beatSource,omitempty"`
	BeatGear    int      `json:"beatGear,omitempty"`
	BeatPhase   int      `json:"beatPhase,omitempty"`
	DetectedBPM float64  `json:"detectedBpm,omitempty"`
}

type PyroPlacement struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Groups    []string `json:"groups"`
	StageID   string   `json:"stageId"`
	Dimension string   `json:"dimension"`
	X         int      `json:"x"`
	Y         int      `json:"y"`
	Z         int      `json:"z"`
	Mount     string   `json:"mount,omitempty"`
	Facing    string   `json:"facing,omitempty"`
	Yaw       *float64 `json:"yaw,omitempty"`
	Tilt      *float64 `json:"tilt,omitempty"`
}

type ShowProject struct {
	Format       string                            `json:"format"`
	Version      int                               `json:"version"`
	ID           string                            `json:"id"`
	Name         string                            `json:"name"`
	StageID      string                            `json:"stageId"`
	SceneName    string                            `json:"sceneName"`
	DurationMs   int64                             `json:"durationMs"`
	BPM          float64                           `json:"bpm"`
	StepMs       int                               `json:"stepMs"`
	UpdatedAt    int64                             `json:"updatedAt"`
	Audio        *AudioTrackMeta                   `json:"audio,omitempty"`
	Markers      []TimelineMarker                  `json:"markers,omitempty"`
	FixtureKinds map[string]string                 `json:"fixtureKinds,omitempty"`
	PyroKinds    map[string]string                 `json:"pyroKinds,omitempty"`
	PyroLayout   []PyroPlacement                   `json:"pyroLayout,omitempty"`
	BaseStates   map[string]protocol.LightingState `json:"baseStates"`
	Tracks       []TimelineTrack                   `json:"tracks"`
	Clips        []TimelineClip                    `json:"clips"`
}

type GroupDelayAction struct {
	StageID string `json:"stageId"`
	Kind    string `json:"kind"`
	Ticks   int    `json:"ticks"`
}

type PyroCueState struct {
	Active    bool           `json:"active"`
	Mode      string         `json:"mode"`
	TriggerID int64          `json:"triggerId,omitempty"`
	Patch     map[string]any `json:"patch,omitempty"`
}

type ShowFrameEvent struct {
	Reset      bool                              `json:"reset"`
	Playing    bool                              `json:"playing"`
	TimeMs     int64                             `json:"timeMs"`
	Changes    map[string]protocol.LightingState `json:"changes,omitempty"`
	PyroActive map[string]bool                   `json:"pyroActive,omitempty"`
	PyroCues   map[string]PyroCueState           `json:"pyroCues,omitempty"`
}

type CompileSummary struct {
	ProjectID  string `json:"projectId"`
	DurationMs int64  `json:"durationMs"`
	FrameCount int    `json:"frameCount"`
	CompiledAt int64  `json:"compiledAt"`
}

type CompiledFrame struct {
	TimeMs      int64                             `json:"t"`
	SceneIDs    []string                          `json:"sceneIds,omitempty"`
	GroupDelays []GroupDelayAction                `json:"groupDelays,omitempty"`
	Fixtures    map[string]protocol.LightingState `json:"fixtures,omitempty"`
}

type CompiledShow struct {
	Format      string                                      `json:"format"`
	Version     int                                         `json:"version"`
	ProjectID   string                                      `json:"projectId"`
	Name        string                                      `json:"name"`
	StageID     string                                      `json:"stageId"`
	SceneName   string                                      `json:"sceneName"`
	CompiledAt  int64                                       `json:"compiledAt"`
	DurationMs  int64                                       `json:"durationMs"`
	StepMs      int                                         `json:"stepMs"`
	BPM         float64                                     `json:"bpm"`
	Audio       *AudioTrackMeta                             `json:"audio,omitempty"`
	Initial     map[string]protocol.LightingState           `json:"initial"`
	Checkpoints map[int64]map[string]protocol.LightingState `json:"checkpoints"`
	Frames      []CompiledFrame                             `json:"frames"`
	PyroEvents  []PreparedPyroEvent                         `json:"pyroEvents,omitempty"`
}

type PlaybackState struct {
	Playing    bool   `json:"playing"`
	LiveSync   bool   `json:"liveSync"`
	ProjectID  string `json:"projectId"`
	Compiled   bool   `json:"compiled"`
	TimeMs     int64  `json:"timeMs"`
	DurationMs int64  `json:"durationMs"`
	StepIndex  int    `json:"stepIndex"`
	Dispatched int64  `json:"dispatchedCount"`
}
