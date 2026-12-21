package scenes

import "encoding/json"

type FaceSample struct {
	Tile     int `json:"tile"`
	Tint     int `json:"tint"`
	AvgColor int `json:"avgColor"`
}

type QuadSample struct {
	V    [20]float64 `json:"v"`
	N    [3]float64  `json:"n"`
	Tile int         `json:"tile"`
	Tint int         `json:"tint"`
	Cull int         `json:"cull"`
}

type PaletteEntry struct {
	ID           string            `json:"id"`
	Props        map[string]string `json:"props"`
	Layer        string            `json:"layer,omitempty"`
	FullCube     bool              `json:"fullCube"`
	Transparent  bool              `json:"transparent"`
	LightLevel   int               `json:"lightLevel"`
	OccludesBeam bool              `json:"occludesBeam"`
	AABBs        [][6]float64      `json:"aabbs"`
	Faces        [6]FaceSample     `json:"faces"`
	Quads        []QuadSample      `json:"quads,omitempty"`
}

type TrussEntry struct {
	X      int    `json:"x"`
	Y      int    `json:"y"`
	Z      int    `json:"z"`
	WorldX int    `json:"worldX"`
	WorldY int    `json:"worldY"`
	WorldZ int    `json:"worldZ"`
	Kind   string `json:"kind"`
	Facing string `json:"facing"`
	Mount  string `json:"mount"`
}

type ExportedFixture struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	Group        string          `json:"group"`
	StageID      string          `json:"stageId"`
	StageName    string          `json:"stageName"`
	InitialState json.RawMessage `json:"initialState,omitempty"`
	Kind         string          `json:"kind"`
	X            int             `json:"x"`
	Y            int             `json:"y"`
	Z            int             `json:"z"`
	WorldX       int             `json:"worldX"`
	WorldY       int             `json:"worldY"`
	WorldZ       int             `json:"worldZ"`
	Facing       string          `json:"facing"`
	Mount        string          `json:"mount"`
	Slot         string          `json:"slot"`
	Vertical     bool            `json:"vertical"`
}

type OriginPos struct {
	X int `json:"x"`
	Y int `json:"y"`
	Z int `json:"z"`
}

type Size3 struct {
	X int `json:"x"`
	Y int `json:"y"`
	Z int `json:"z"`
}

type Bounds struct {
	Min [3]int `json:"min"`
	Max [3]int `json:"max"`
}

type AtlasInfo struct {
	File      string `json:"file"`
	TileSize  int    `json:"tileSize"`
	Cols      int    `json:"cols"`
	Rows      int    `json:"rows"`
	TileCount int    `json:"tileCount"`
}

type SceneDocument struct {
	Version    int               `json:"version"`
	Name       string            `json:"name"`
	ExportedAt int64             `json:"exportedAt"`
	Dimension  string            `json:"dimension"`
	Origin     OriginPos         `json:"origin"`
	Bounds     Bounds            `json:"bounds"`
	Atlas      AtlasInfo         `json:"atlas"`
	Palette    []PaletteEntry    `json:"palette"`
	Blocks     [][4]int          `json:"blocks"`
	Trusses    []TrussEntry      `json:"trusses"`
	Fixtures   []ExportedFixture `json:"fixtures"`
}

type SceneSummary struct {
	Name         string    `json:"name"`
	FileName     string    `json:"fileName"`
	AtlasFile    string    `json:"atlasFile"`
	Dimension    string    `json:"dimension"`
	ExportedAt   int64     `json:"exportedAt"`
	ModifiedAt   int64     `json:"modifiedAt"`
	Origin       OriginPos `json:"origin"`
	Size         Size3     `json:"size"`
	BlockCount   int               `json:"blockCount"`
	TrussCount   int               `json:"trussCount"`
	FixtureCount int               `json:"fixtureCount"`
	StageIDs     []string          `json:"stageIds,omitempty"`
	StageNames   map[string]string `json:"stageNames,omitempty"`
}
