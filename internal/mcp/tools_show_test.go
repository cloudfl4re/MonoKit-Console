package mcp

import (
	"encoding/json"
	"testing"

	"monokit-console/internal/show"
)

func TestToolShowListProjectsStageFilter(t *testing.T) {
	store, err := show.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveProject(show.ShowProject{ID: "p-a", Name: "Show A", StageID: "stage-a", DurationMs: 5000}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveProject(show.ShowProject{ID: "p-b", Name: "Show B", StageID: "stage-b", DurationMs: 5000}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveProject(show.ShowProject{ID: "p-empty", Name: "Show Legacy", StageID: "", DurationMs: 5000}); err != nil {
		t.Fatal(err)
	}

	srv := &Server{deps: Dependencies{ShowStore: store}}

	parseCount := func(res CallToolResult) (int, []string) {
		t.Helper()
		if res.IsError {
			t.Fatalf("unexpected error result: %+v", res)
		}
		var payload struct {
			Count    int `json:"count"`
			Projects []struct {
				ID string `json:"id"`
			} `json:"projects"`
		}
		if err := json.Unmarshal([]byte(res.Content[0].Text), &payload); err != nil {
			t.Fatalf("decode result: %v", err)
		}
		ids := make([]string, 0, len(payload.Projects))
		for _, p := range payload.Projects {
			ids = append(ids, p.ID)
		}
		return payload.Count, ids
	}

	allCount, _ := parseCount(srv.toolShowListProjects(nil))
	if allCount != 3 {
		t.Fatalf("unfiltered count = %d, want 3", allCount)
	}

	filteredCount, filteredIDs := parseCount(srv.toolShowListProjects(json.RawMessage(`{"stageId":"stage-a"}`)))
	if filteredCount != 1 || len(filteredIDs) != 1 || filteredIDs[0] != "p-a" {
		t.Fatalf("filtered stage-a = (%d, %v), want (1, [p-a])", filteredCount, filteredIDs)
	}
}
