package protocol

type EffectSpec struct {
	Movement      string  `json:"movement"`
	Amplitude     float64 `json:"amplitude"`
	Freq          float64 `json:"freq"`
	RotateSpeed   float64 `json:"rotateSpeed"`
	ColorMode     string  `json:"colorMode"`
	HsvSpeed      float64 `json:"hsvSpeed"`
	Phase         float64 `json:"phase"`
	Saturation    float64 `json:"saturation"`
	Value         float64 `json:"value"`
	Strobe        bool    `json:"strobe"`
	StrobeTicks   int     `json:"strobeTicks"`
	HoldStrobe    bool    `json:"holdStrobe"`
	Breathe       bool    `json:"breathe"`
	BreathePeriod float64 `json:"breathePeriod"`
	Flow          bool    `json:"flow"`
	FlowDirection string  `json:"flowDirection"`
	FlowSpeed     float64 `json:"flowSpeed"`
	FlowWidth     float64 `json:"flowWidth"`
	FlowGap       float64 `json:"flowGap"`
	FlowSlot      int     `json:"flowSlot"`
	FlowCount     int     `json:"flowCount"`
	DelayTicks    int     `json:"delayTicks"`
	CarouselSlot  int     `json:"carouselSlot"`
	CarouselCount int     `json:"carouselCount"`
	CarouselTicks int     `json:"carouselTicks"`
	InstantSwitch bool    `json:"instantSwitch"`
	StreamSmooth  bool    `json:"streamSmooth,omitempty"`
	Start         int64   `json:"start"`
}

type LightingState struct {
	Enabled      bool       `json:"enabled"`
	Color        int        `json:"color"`
	Intensity    float64    `json:"intensity"`
	Pan          float64    `json:"pan"`
	Tilt         float64    `json:"tilt"`
	Angle        float64    `json:"angle"`
	Length       float64    `json:"length"`
	BeamCount    int        `json:"beamCount"`
	FanAngle     float64    `json:"fanAngle"`
	FanRoll      float64    `json:"fanRoll"`
	Thickness    float64    `json:"thickness"`
	LaserSheet   bool       `json:"laserSheet"`
	Effect       EffectSpec `json:"effect"`
	Revision     int64      `json:"revision"`
	FollowTarget string     `json:"followTarget,omitempty"`
}

type Fixture struct {
	ID               string        `json:"id"`
	Name             string        `json:"name"`
	Group            string        `json:"group"`
	StageID          string        `json:"stageId"`
	Dimension        string        `json:"dimension"`
	X                int           `json:"x"`
	Y                int           `json:"y"`
	Z                int           `json:"z"`
	Kind             string        `json:"kind"`
	Facing           string        `json:"facing"`
	Vertical         bool          `json:"vertical"`
	Mount            string        `json:"mount"`
	Slot             string        `json:"slot"`
	State            LightingState `json:"state"`
	EntityPlacement  bool          `json:"entityPlacement"`
	Loaded           bool          `json:"loaded"`
	Seq              int           `json:"seq"`
	HoldStrobe       bool          `json:"holdStrobe"`
	FollowActive     bool          `json:"followActive"`
	FollowSuppressed bool          `json:"followSuppressed"`
}

func IsPyroKind(kind string) bool {
	switch kind {
	case "flame_jet", "triple_flame_jet", "spark_fountain", "smoke_jet", "firework_launcher", "confetti_cannon":
		return true
	}
	return false
}

type PyroSettings struct {
	Length      float64 `json:"length"`
	Duration    float64 `json:"duration"`
	Diameter    float64 `json:"diameter"`
	Color       string  `json:"color"`
	Shape       string  `json:"shape"`
	Width       float64 `json:"width"`
	Dissipation float64 `json:"dissipation"`
	Light       int     `json:"light"`
	Density     int     `json:"density"`
	Spread      float64 `json:"spread"`
	Fall        float64 `json:"fall"`
	Linger      float64 `json:"linger"`
}

type PyroPatch struct {
	Length      *float64 `json:"length,omitempty"`
	Duration    *float64 `json:"duration,omitempty"`
	Diameter    *float64 `json:"diameter,omitempty"`
	Color       *string  `json:"color,omitempty"`
	Shape       *string  `json:"shape,omitempty"`
	Width       *float64 `json:"width,omitempty"`
	Dissipation *float64 `json:"dissipation,omitempty"`
	Light       *int     `json:"light,omitempty"`
	Density     *int     `json:"density,omitempty"`
	Spread      *float64 `json:"spread,omitempty"`
	Fall        *float64 `json:"fall,omitempty"`
	Linger      *float64 `json:"linger,omitempty"`
}

func putPyroValue[T float64 | int | string](out map[string]any, key string, value *T) {
	if value != nil {
		out[key] = *value
	}
}

func (p *PyroPatch) ToWireMap() map[string]any {
	if p == nil {
		return nil
	}
	out := make(map[string]any)
	putPyroValue(out, "length", p.Length)
	putPyroValue(out, "duration", p.Duration)
	putPyroValue(out, "diameter", p.Diameter)
	putPyroValue(out, "color", p.Color)
	putPyroValue(out, "shape", p.Shape)
	putPyroValue(out, "width", p.Width)
	putPyroValue(out, "dissipation", p.Dissipation)
	putPyroValue(out, "light", p.Light)
	putPyroValue(out, "density", p.Density)
	putPyroValue(out, "spread", p.Spread)
	putPyroValue(out, "fall", p.Fall)
	putPyroValue(out, "linger", p.Linger)
	return out
}

type PyroDevice struct {
	ID        string       `json:"id"`
	Name      string       `json:"name"`
	Kind      string       `json:"kind"`
	StageID   string       `json:"stageId"`
	Groups    []string     `json:"groups"`
	Dimension string       `json:"dimension"`
	X         int          `json:"x"`
	Y         int          `json:"y"`
	Z         int          `json:"z"`
	Mount     string       `json:"mount,omitempty"`
	Facing    string       `json:"facing,omitempty"`
	Yaw       *float64     `json:"yaw,omitempty"`
	Tilt      *float64     `json:"tilt,omitempty"`
	Loaded    bool         `json:"loaded"`
	Active    bool         `json:"active"`
	Settings  PyroSettings `json:"settings"`
}

type PyroChannelTiming struct {
	Speed  int `json:"speed"`
	Gap    int `json:"gap"`
	Repeat int `json:"repeat"`
}

type PyroChannelState struct {
	Mode   string            `json:"mode"`
	Loop   bool              `json:"loop"`
	Step   int               `json:"step"`
	Steps  int               `json:"steps"`
	Timing PyroChannelTiming `json:"timing"`
}

type StageInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	CreatedAt   int64  `json:"createdAt"`
	Fixtures    int    `json:"fixtures"`
	PyroDevices int    `json:"pyroDevices,omitempty"`
}

type GroupInfo struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Fixtures []string `json:"fixtures"`
}

type SceneSummary struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	StageID  string `json:"stageId"`
	SavedAt  int64  `json:"savedAt"`
	Fixtures int    `json:"fixtures"`
}

type ControllerState struct {
	GroupDelay      int      `json:"groupDelay"`
	CarouselEnabled bool     `json:"carouselEnabled"`
	CarouselTicks   int      `json:"carouselTicks"`
	CarouselMembers []string `json:"carouselMembers"`
}

type ClientInfo struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Connected bool   `json:"connected"`
	Fixtures  int    `json:"fixtures"`
}

type PlayerPos struct {
	ID string `json:"id"`
}

type ServerShow struct {
	ID         string `json:"id"`
	StageID    string `json:"stageId"`
	Name       string `json:"name"`
	DurationMs int64  `json:"durationMs"`
	TimeMs     int64  `json:"timeMs"`
	Status     string `json:"status"`
}

type Snapshot struct {
	Shows            []ServerShow                           `json:"shows"`
	Type             string                                 `json:"type"`
	Version          int                                    `json:"version"`
	Revision         int64                                  `json:"revision"`
	WebStatus        string                                 `json:"webStatus"`
	UdpPort          int                                    `json:"udpPort"`
	Fixtures         []Fixture                              `json:"fixtures"`
	PyroAvailable    bool                                   `json:"pyroAvailable,omitempty"`
	PyroDevices      []PyroDevice                           `json:"pyroDevices,omitempty"`
	PyroChannels     map[string]map[string]PyroChannelState `json:"pyroChannels,omitempty"`
	Stages           []StageInfo                            `json:"stages"`
	Controllers      map[string]ControllerState             `json:"controllers"`
	StageControllers map[string]map[string]ControllerState  `json:"stageControllers"`
	Groups           []GroupInfo                            `json:"groups"`
	Scenes           []SceneSummary                         `json:"scenes"`
	Clients          []ClientInfo                           `json:"clients"`
	Players          []PlayerPos                            `json:"players"`
}

type ConnectionSettings struct {
	WsURL       string `json:"wsUrl"`
	Token       string `json:"token"`
	UdpHost     string `json:"udpHost"`
	UdpPort     int    `json:"udpPort"`
	StageID     string `json:"stageId"`
	Dimension   string `json:"dimension"`
	Label       string `json:"label"`
	AutoConnect bool   `json:"autoConnect"`
}

type ConnectionStatus struct {
	WsState        string `json:"wsState"` // disconnected | connecting | connected | error
	WsError        string `json:"wsError"`
	SessionID      string `json:"sessionId"`
	UdpState       string `json:"udpState"` // idle | active | ws_fallback | error
	UdpEndpoint    string `json:"udpEndpoint"`
	UdpExtended    bool   `json:"udpExtended"`
	UdpRttMs       int64  `json:"udpRttMs"`
	ServerTimeMs   int64  `json:"serverTimeMs"`
	LastSnapshotAt int64  `json:"lastSnapshotAt"`
	LastUdpAt      int64  `json:"lastUdpAt"`
	SnapshotRev    int64  `json:"snapshotRev"`
}

type UdpSessionPayload struct {
	ID                 string `json:"id"`
	Key                string `json:"key"`
	Host               string `json:"host"`
	Port               int    `json:"port"`
	LastClientSequence int64  `json:"lastClientSequence"`
}

type UdpStateUpdate struct {
	ID    string        `json:"id"`
	State LightingState `json:"state"`
}

type UdpFramePayload struct {
	ServerTimeMs float64                  `json:"serverTimeMs"`
	Connected    bool                     `json:"connected"`
	Updates      map[string]LightingState `json:"updates"`
}

type CommandResult struct {
	OK       bool   `json:"ok"`
	Message  string `json:"message"`
	Revision int64  `json:"revision"`
	Data     any    `json:"data,omitempty"`
}
