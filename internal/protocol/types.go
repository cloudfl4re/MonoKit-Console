package protocol

type EffectSpec struct {
	Movement         string  `json:"movement"`
	Amplitude        float64 `json:"amplitude"`
	Freq             float64 `json:"freq"`
	RotateSpeed      float64 `json:"rotateSpeed"`
	ColorMode        string  `json:"colorMode"`
	HsvSpeed         float64 `json:"hsvSpeed"`
	Phase            float64 `json:"phase"`
	Saturation       float64 `json:"saturation"`
	Value            float64 `json:"value"`
	Strobe           bool    `json:"strobe"`
	StrobeTicks      int     `json:"strobeTicks"`
	HoldStrobe       bool    `json:"holdStrobe"`
	Breathe          bool    `json:"breathe"`
	BreathePeriod    float64 `json:"breathePeriod"`
	Flow             bool    `json:"flow"`
	FlowDirection    string  `json:"flowDirection"`
	FlowSpeed        float64 `json:"flowSpeed"`
	FlowWidth        float64 `json:"flowWidth"`
	FlowGap          float64 `json:"flowGap"`
	FlowSlot         int     `json:"flowSlot"`
	FlowCount        int     `json:"flowCount"`
	DelayTicks       int     `json:"delayTicks"`
	CarouselSlot     int     `json:"carouselSlot"`
	CarouselCount    int     `json:"carouselCount"`
	CarouselTicks    int     `json:"carouselTicks"`
	InstantSwitch    bool    `json:"instantSwitch"`
	Start            int64   `json:"start"`
}

type LightingState struct {
	Enabled    bool       `json:"enabled"`
	Color      int        `json:"color"`
	Intensity  float64    `json:"intensity"`
	Pan        float64    `json:"pan"`
	Tilt       float64    `json:"tilt"`
	Angle      float64    `json:"angle"`
	Length     float64    `json:"length"`
	BeamCount  int        `json:"beamCount"`
	FanAngle   float64    `json:"fanAngle"`
	FanRoll    float64    `json:"fanRoll"`
	Thickness  float64    `json:"thickness"`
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

type StageInfo struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	CreatedAt int64  `json:"createdAt"`
	Fixtures  int    `json:"fixtures"`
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

type Snapshot struct {
	Type             string                                `json:"type"`
	Version          int                                   `json:"version"`
	Revision         int64                                 `json:"revision"`
	WebStatus        string                                `json:"webStatus"`
	UdpPort          int                                   `json:"udpPort"`
	Fixtures         []Fixture                             `json:"fixtures"`
	Stages           []StageInfo                           `json:"stages"`
	Controllers      map[string]ControllerState            `json:"controllers"`
	StageControllers map[string]map[string]ControllerState `json:"stageControllers"`
	Groups           []GroupInfo                           `json:"groups"`
	Scenes           []SceneSummary                      `json:"scenes"`
	Clients          []ClientInfo                          `json:"clients"`
	Players          []PlayerPos                           `json:"players"`
}

type ConnectionSettings struct {
	WsURL        string `json:"wsUrl"`
	Token        string `json:"token"`
	UdpHost      string `json:"udpHost"`
	UdpPort      int    `json:"udpPort"`
	StageID      string `json:"stageId"`
	Dimension    string `json:"dimension"`
	Label        string `json:"label"`
	AutoConnect  bool   `json:"autoConnect"`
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
	ServerTimeMs float64                   `json:"serverTimeMs"`
	Connected    bool                      `json:"connected"`
	Updates      map[string]LightingState  `json:"updates"`
}

type CommandResult struct {
	OK       bool   `json:"ok"`
	Message  string `json:"message"`
	Revision int64  `json:"revision"`
	Data     any    `json:"data,omitempty"`
}
