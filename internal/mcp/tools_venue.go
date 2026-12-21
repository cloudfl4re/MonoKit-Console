package mcp

import (
	"encoding/json"
	"strings"
)

func (s *Server) registerVenueTools() {
	s.registerTool(ToolDefinition{
		Name:        "venue_list",
		Description: "List all locally exported 3D Minecraft venue scenes in the console's scenes/ directory (works both online and offline).",
		InputSchema: objectSchema(nil),
	}, s.toolVenueList)

	s.registerTool(ToolDefinition{
		Name:        "venue_get_fixtures",
		Description: "Inspect an exported 3D venue scene's bounds, coordinate origin, and fixture 3D layout (x/y/z, worldX/Y/Z, kind, group, facing, mount, slot) without raw voxel block dumps. Useful for both live aiming and offline show choreography.",
		InputSchema: objectSchema(map[string]any{
			"name":                propString("Exported venue scene name from venue_list"),
			"kind":                propString("Optional filter by fixture kind", "profile", "laser", "q7", "line", "follow"),
			"group":               propString("Optional filter by group name"),
			"stageId":             propString("Optional filter by stage ID"),
			"includeInitialState": propBool("Include exported initialState JSON per fixture (default false)"),
			"includeTrusses":      propBool("Include exported truss coordinates (default false)"),
		}, "name"),
	}, s.toolVenueGetFixtures)
}

func (s *Server) toolVenueList(_ json.RawMessage) CallToolResult {
	if s.deps.SceneStore == nil {
		return errResult("scene store is not initialized")
	}
	list, err := s.deps.SceneStore.List()
	if err != nil {
		return errResult("failed to list exported venues: %v", err)
	}
	return okResult(map[string]any{
		"dir":    s.deps.SceneStore.Dir(),
		"count":  len(list),
		"venues": list,
	})
}

func (s *Server) toolVenueGetFixtures(raw json.RawMessage) CallToolResult {
	if s.deps.SceneStore == nil {
		return errResult("scene store is not initialized")
	}
	var args struct {
		Name                string `json:"name"`
		Kind                string `json:"kind"`
		Group               string `json:"group"`
		StageID             string `json:"stageId"`
		IncludeInitialState bool   `json:"includeInitialState"`
		IncludeTrusses      bool   `json:"includeTrusses"`
	}
	if err := decodeArgs(raw, &args); err != nil {
		return errResult("invalid arguments: %v", err)
	}
	name := strings.TrimSpace(args.Name)
	if name == "" {
		return errResult("venue 'name' is required")
	}
	doc, err := s.deps.SceneStore.Load(name)
	if err != nil {
		return errResult("failed to load venue %q: %v", name, err)
	}

	kindFilter := strings.ToLower(strings.TrimSpace(args.Kind))
	groupFilter := strings.TrimSpace(args.Group)
	stageFilter := strings.TrimSpace(args.StageID)

	kindCounts := make(map[string]int)
	groupCounts := make(map[string]int)
	stages := make(map[string]string)
	fixturesOut := make([]map[string]any, 0, len(doc.Fixtures))

	for _, f := range doc.Fixtures {
		kindCounts[f.Kind]++
		if f.Group != "" {
			groupCounts[f.Group]++
		}
		if f.StageID != "" {
			stages[f.StageID] = f.StageName
		}
		if kindFilter != "" && strings.ToLower(f.Kind) != kindFilter {
			continue
		}
		if groupFilter != "" && !strings.EqualFold(f.Group, groupFilter) {
			continue
		}
		if stageFilter != "" && f.StageID != stageFilter {
			continue
		}
		item := map[string]any{
			"id":        f.ID,
			"name":      f.Name,
			"kind":      f.Kind,
			"group":     f.Group,
			"stageId":   f.StageID,
			"stageName": f.StageName,
			"x":         f.X,
			"y":         f.Y,
			"z":         f.Z,
			"worldX":    f.WorldX,
			"worldY":    f.WorldY,
			"worldZ":    f.WorldZ,
			"facing":    f.Facing,
			"mount":     f.Mount,
			"slot":      f.Slot,
			"vertical":  f.Vertical,
		}
		if args.IncludeInitialState && len(f.InitialState) > 0 {
			item["initialState"] = f.InitialState
		}
		fixturesOut = append(fixturesOut, item)
	}

	out := map[string]any{
		"name":         doc.Name,
		"dimension":    doc.Dimension,
		"exportedAt":   doc.ExportedAt,
		"origin":       doc.Origin,
		"bounds":       doc.Bounds,
		"blockCount":   len(doc.Blocks),
		"trussCount":   len(doc.Trusses),
		"totalCount":   len(doc.Fixtures),
		"matchedCount": len(fixturesOut),
		"kindCounts":   kindCounts,
		"groupCounts":  groupCounts,
		"stages":       stages,
		"fixtures":     fixturesOut,
	}
	if args.IncludeTrusses {
		out["trusses"] = doc.Trusses
	}
	return okResult(out)
}
