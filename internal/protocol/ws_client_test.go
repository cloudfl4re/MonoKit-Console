package protocol

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestUpdateUdpSubscriptionPersistsStageID(t *testing.T) {
	dir := t.TempDir()
	c1 := NewWsClient(dir, WsCallbacks{})
	defer c1.Close()

	c1.UpdateUdpSubscription("stage-alpha", "minecraft:overworld")
	if got := c1.Settings().StageID; got != "stage-alpha" {
		t.Fatalf("in-memory StageID = %q, want %q", got, "stage-alpha")
	}

	c2 := NewWsClient(dir, WsCallbacks{})
	defer c2.Close()
	if got := c2.Settings().StageID; got != "stage-alpha" {
		t.Fatalf("persisted StageID = %q, want %q", got, "stage-alpha")
	}

	c2.UpdateUdpSubscription("", "minecraft:overworld")
	c3 := NewWsClient(dir, WsCallbacks{})
	defer c3.Close()
	if got := c3.Settings().StageID; got != "" {
		t.Fatalf("cleared persisted StageID = %q, want empty", got)
	}
}

func TestWsClientCompressionAndPlayerWithoutCoords(t *testing.T) {
	upgrader := websocket.Upgrader{
		EnableCompression: true,
		CheckOrigin:       func(r *http.Request) bool { return true },
	}
	negotiatedExt := make(chan string, 1)

	fixtures := make([]map[string]any, 0, 200)
	for i := 0; i < 200; i++ {
		fixtures = append(fixtures, map[string]any{
			"id":      fmt.Sprintf("fx-%03d", i),
			"name":    fmt.Sprintf("Fixture %d", i),
			"kind":    "line",
			"stageId": "stage-1",
			"state": map[string]any{
				"enabled":   true,
				"color":     16777215,
				"intensity": 0.85,
				"effect": map[string]any{
					"movement":  "STATIC",
					"colorMode": "MANUAL",
				},
			},
		})
	}
	snapBytes, err := json.Marshal(map[string]any{
		"type":     "state",
		"version":  3,
		"revision": 42,
		"fixtures": fixtures,
		"players": []map[string]any{
			{"id": "Alice", "dimension": "minecraft:overworld"},
			{"id": "Bob", "dimension": "minecraft:overworld"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		negotiatedExt <- r.Header.Get("Sec-WebSocket-Extensions")
		_, _, err = conn.ReadMessage()
		if err != nil {
			return
		}
		_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"authenticated","version":1,"sessionId":"s-1"}`))
		_ = conn.WriteMessage(websocket.TextMessage, snapBytes)
		time.Sleep(300 * time.Millisecond)
	}))
	defer srv.Close()

	gotSnap := make(chan Snapshot, 1)
	c := NewWsClient(t.TempDir(), WsCallbacks{
		OnSnapshot: func(s Snapshot) {
			select {
			case gotSnap <- s:
			default:
			}
		},
	})
	defer c.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	if err := c.Connect(ConnectionSettings{WsURL: wsURL, Token: "secret", Label: "test"}); err != nil {
		t.Fatal(err)
	}

	select {
	case ext := <-negotiatedExt:
		if !strings.Contains(ext, "permessage-deflate") {
			t.Fatalf("expected client to request permessage-deflate, got %q", ext)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for WebSocket upgrade")
	}

	select {
	case s := <-gotSnap:
		if len(s.Fixtures) != 200 {
			t.Fatalf("expected 200 fixtures, got %d", len(s.Fixtures))
		}
		if len(s.Players) != 2 || s.Players[0].ID != "Alice" || s.Players[1].ID != "Bob" {
			t.Fatalf("unexpected players: %+v", s.Players)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for compressed state snapshot")
	}
}
