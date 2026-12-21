package protocol

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

const (
	wsReadTimeout  = 50 * time.Second
	wsPingInterval = 15 * time.Second
	wsTokenRate    = 54.0
	wsTokenBurst   = 12.0
)

type rawSnapshotItem struct {
	conn    *websocket.Conn
	payload []byte
}

type WsCallbacks struct {
	OnStatus   func(ConnectionStatus)
	OnSnapshot func(Snapshot)
	OnUdpFrame func(UdpFramePayload)
}

type WsClient struct {
	callbacks   WsCallbacks
	settingsDir string

	mu          sync.Mutex
	settingsMu  sync.Mutex
	settings    ConnectionSettings
	status    ConnectionStatus
	snapshot  *Snapshot
	conn      *websocket.Conn
	udp       *UdpClient
	wanted    bool
	closed    bool
	reqSeq      atomic.Int64
	sessionGen  atomic.Uint64
	pending     map[string]chan CommandResult
	stopConn    chan struct{}
	writeMu          sync.Mutex
	rateMu           sync.Mutex
	rateTokens       float64
	rateLast         time.Time
	batchUnsupported atomic.Bool
	batchFallbackGen atomic.Uint64
	lastSubAt        int64
	eventOnce   sync.Once
	eventStop   chan struct{}
	statusCh    chan ConnectionStatus
	snapCh      chan Snapshot
	rawSnapCh   chan rawSnapshotItem
	streamErrCh chan string
	streamErrFn func(string)
}

func NewWsClient(settingsDir string, cb WsCallbacks) *WsClient {
	c := &WsClient{
		callbacks:   cb,
		settingsDir: settingsDir,
		pending:     make(map[string]chan CommandResult),
		eventStop:   make(chan struct{}),
		statusCh:    make(chan ConnectionStatus, 1),
		snapCh:      make(chan Snapshot, 1),
		rawSnapCh:   make(chan rawSnapshotItem, 1),
		streamErrCh: make(chan string, 4),
		status: ConnectionStatus{
			WsState:  "disconnected",
			UdpState: "idle",
		},
		settings: ConnectionSettings{
			WsURL: "ws://127.0.0.1:25580/ws",
			Label: "MonoKit-Desktop",
		},
	}
	c.loadSettings()
	go c.eventLoop()
	go c.snapshotDecodeLoop()
	return c
}

func (c *WsClient) SetStreamErrorHandler(fn func(string)) {
	c.mu.Lock()
	c.streamErrFn = fn
	c.mu.Unlock()
}

func (c *WsClient) SessionGen() uint64 {
	return c.sessionGen.Load()
}

func (c *WsClient) isConnActive(conn *websocket.Conn) bool {
	c.mu.Lock()
	active := c.conn == conn && conn != nil
	c.mu.Unlock()
	return active
}

func (c *WsClient) eventLoop() {
	for {
		select {
		case <-c.eventStop:
			return
		case st := <-c.statusCh:
			if c.callbacks.OnStatus != nil {
				c.callbacks.OnStatus(st)
			}
		case snap := <-c.snapCh:
			if c.callbacks.OnSnapshot != nil {
				c.callbacks.OnSnapshot(snap)
			}
		case msg := <-c.streamErrCh:
			c.mu.Lock()
			fn := c.streamErrFn
			c.mu.Unlock()
			if fn != nil && msg != "" {
				fn(msg)
			}
		}
	}
}

func (c *WsClient) snapshotDecodeLoop() {
	for {
		select {
		case <-c.eventStop:
			return
		case item := <-c.rawSnapCh:
			snap, err := DecodeSnapshot(item.payload)
			if err != nil {
				continue
			}
			c.mu.Lock()
			if c.conn != item.conn {
				c.mu.Unlock()
				continue
			}
			c.snapshot = &snap
			c.status.SnapshotRev = snap.Revision
			c.status.LastSnapshotAt = time.Now().UnixMilli()
			c.mu.Unlock()
			c.enqueueSnapshot(snap)
		}
	}
}

func (c *WsClient) enqueueStreamError(msg string) {
	if msg == "" {
		return
	}
	select {
	case c.streamErrCh <- msg:
	default:
	}
}

func (c *WsClient) enqueueRawSnapshot(item rawSnapshotItem) {
	select {
	case c.rawSnapCh <- item:
	default:
		select {
		case <-c.rawSnapCh:
		default:
		}
		select {
		case c.rawSnapCh <- item:
		default:
		}
	}
}

func (c *WsClient) enqueueStatus(st ConnectionStatus) {
	select {
	case c.statusCh <- st:
	default:
		select {
		case <-c.statusCh:
		default:
		}
		select {
		case c.statusCh <- st:
		default:
		}
	}
}

func (c *WsClient) enqueueSnapshot(snap Snapshot) {
	select {
	case c.snapCh <- snap:
	default:
		select {
		case <-c.snapCh:
		default:
		}
		select {
		case c.snapCh <- snap:
		default:
		}
	}
}

func (c *WsClient) failPendingLocked(msg string) {
	for id, ch := range c.pending {
		select {
		case ch <- CommandResult{OK: false, Message: msg}:
		default:
		}
		delete(c.pending, id)
	}
}

func (c *WsClient) settingsPath() string {
	return filepath.Join(c.settingsDir, "console-settings.json")
}

func (c *WsClient) loadSettings() {
	raw, err := os.ReadFile(c.settingsPath())
	if err != nil {
		return
	}
	var loaded ConnectionSettings
	if json.Unmarshal(raw, &loaded) == nil {
		c.mu.Lock()
		if loaded.WsURL != "" {
			c.settings.WsURL = loaded.WsURL
		}
		if loaded.Label != "" {
			c.settings.Label = loaded.Label
		}
		c.settings.Token = loaded.Token
		c.settings.UdpHost = loaded.UdpHost
		c.settings.UdpPort = loaded.UdpPort
		c.settings.StageID = loaded.StageID
		c.settings.Dimension = loaded.Dimension
		c.settings.AutoConnect = loaded.AutoConnect
		c.mu.Unlock()
	}
}

func (c *WsClient) persistSettings(s ConnectionSettings) error {
	c.settingsMu.Lock()
	defer c.settingsMu.Unlock()
	if err := os.MkdirAll(c.settingsDir, 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(c.settingsPath(), raw, 0o600)
}

func (c *WsClient) SaveSettings(s ConnectionSettings) error {
	c.mu.Lock()
	if s.Label == "" {
		s.Label = "MonoKit-Desktop"
	}
	c.settings = s
	c.mu.Unlock()
	return c.persistSettings(s)
}

func (c *WsClient) Settings() ConnectionSettings {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.settings
}

func (c *WsClient) Status() ConnectionStatus {
	c.mu.Lock()
	st := c.status
	udp := c.udp
	c.mu.Unlock()
	if udp != nil {
		ext, rtt, lastSeen, serverTime := udp.UdpStats()
		if lastSeen > 0 {
			st.UdpExtended = ext
			st.UdpRttMs = rtt
			st.LastUdpAt = lastSeen
			st.ServerTimeMs = serverTime
		}
	}
	return st
}

func (c *WsClient) Snapshot() *Snapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.snapshot
}

func (c *WsClient) UdpSnapshot() *UdpFramePayload {
	c.mu.Lock()
	udp := c.udp
	c.mu.Unlock()
	if udp == nil {
		return nil
	}
	snap := udp.Snapshot()
	return &snap
}

func (c *WsClient) emitStatus() {
	c.mu.Lock()
	st := c.status
	c.mu.Unlock()
	c.enqueueStatus(st)
}

func (c *WsClient) Connect(s ConnectionSettings) error {
	if err := c.SaveSettings(s); err != nil {
		return err
	}
	c.Disconnect()

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return errors.New("client closed")
	}
	c.wanted = true
	c.stopConn = make(chan struct{})
	stopCh := c.stopConn
	c.status.WsState = "connecting"
	c.status.WsError = ""
	c.status.UdpState = "idle"
	c.mu.Unlock()
	c.emitStatus()

	go c.runLoop(s, stopCh)
	return nil
}

func (c *WsClient) Disconnect() {
	c.mu.Lock()
	c.wanted = false
	if c.stopConn != nil {
		select {
		case <-c.stopConn:
		default:
			close(c.stopConn)
		}
		c.stopConn = nil
	}
	conn := c.conn
	c.conn = nil
	udp := c.udp
	c.udp = nil
	c.status.WsState = "disconnected"
	c.status.WsError = ""
	c.status.SessionID = ""
	c.status.UdpState = "idle"
	c.status.UdpEndpoint = ""
	c.status.UdpExtended = false
	c.failPendingLocked("connection closed")
	c.mu.Unlock()

	if udp != nil {
		udp.Close()
	}
	if conn != nil {
		_ = conn.Close()
	}
	c.emitStatus()
}

func (c *WsClient) Close() {
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	c.Disconnect()
	c.eventOnce.Do(func() {
		close(c.eventStop)
	})
}

func normalizeWsURL(raw string) (string, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", "", errors.New("WebSocket address is required")
	}
	if !strings.Contains(trimmed, "://") {
		trimmed = "ws://" + trimmed
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", "", err
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	case "ws", "wss":
	default:
		return "", "", fmt.Errorf("unsupported scheme: %s", u.Scheme)
	}
	if u.Path == "" || u.Path == "/" {
		u.Path = "/ws"
	}
	host := u.Hostname()
	return u.String(), host, nil
}

func (c *WsClient) runLoop(s ConnectionSettings, stopCh chan struct{}) {
	wsURL, parsedHost, err := normalizeWsURL(s.WsURL)
	if err != nil {
		c.mu.Lock()
		c.status.WsState = "error"
		c.status.WsError = err.Error()
		c.mu.Unlock()
		c.emitStatus()
		return
	}

	attempt := 0
	for {
		select {
		case <-stopCh:
			return
		default:
		}

		c.mu.Lock()
		c.status.WsState = "connecting"
		if attempt == 0 {
			c.status.WsError = ""
		}
		c.mu.Unlock()
		c.emitStatus()

		dialer := websocket.Dialer{
			HandshakeTimeout:  8 * time.Second,
			ReadBufferSize:    262144,
			WriteBufferSize:   262144,
			EnableCompression: true,
			NetDialContext: (&net.Dialer{
				Timeout:   8 * time.Second,
				KeepAlive: 15 * time.Second,
			}).DialContext,
		}
		conn, _, err := dialer.Dial(wsURL, nil)
		if err != nil {
			c.mu.Lock()
			c.status.WsState = "error"
			c.status.WsError = err.Error()
			c.mu.Unlock()
			c.emitStatus()
		} else {
			conn.SetReadLimit(16 * 1024 * 1024)
			attempt = 0
			err = c.handleSession(conn, s, parsedHost, stopCh)
			_ = conn.Close()
			c.mu.Lock()
			if c.conn == conn {
				c.conn = nil
			}
			if c.udp != nil {
				c.udp.Close()
				c.udp = nil
			}
			c.status.UdpState = "idle"
			c.failPendingLocked("connection lost")
			wanted := c.wanted
			if err != nil && wanted {
				c.status.WsState = "error"
				c.status.WsError = err.Error()
			}
			c.mu.Unlock()
			c.emitStatus()
			if !wanted {
				return
			}
		}

		select {
		case <-stopCh:
			return
		default:
		}
		attempt++
		backoff := time.Duration(min(attempt, 6)) * time.Second
		timer := time.NewTimer(backoff)
		select {
		case <-stopCh:
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func detectMessageType(payload []byte) string {
	trimmed := bytes.TrimSpace(payload)
	if bytes.HasPrefix(trimmed, []byte(`{"type":"state"`)) {
		return "state"
	}
	if bytes.HasPrefix(trimmed, []byte(`{"type":"result"`)) {
		return "result"
	}
	var env struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(trimmed, &env) == nil {
		return env.Type
	}
	return ""
}

func (c *WsClient) handleSession(conn *websocket.Conn, s ConnectionSettings, parsedHost string, stopCh chan struct{}) error {
	authFrame, _ := json.Marshal(map[string]any{
		"op":    "auth",
		"token": s.Token,
	})
	_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	err := conn.WriteMessage(websocket.TextMessage, authFrame)
	_ = conn.SetWriteDeadline(time.Time{})
	if err != nil {
		return err
	}

	_ = conn.SetReadDeadline(time.Now().Add(wsReadTimeout))
	conn.SetPongHandler(func(string) error {
		_ = conn.SetReadDeadline(time.Now().Add(wsReadTimeout))
		return nil
	})
	conn.SetPingHandler(func(appData string) error {
		_ = conn.SetReadDeadline(time.Now().Add(wsReadTimeout))
		c.writeMu.Lock()
		wErr := conn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(3*time.Second))
		c.writeMu.Unlock()
		return wErr
	})

	done := make(chan struct{})
	defer close(done)

	go func() {
		ticker := time.NewTicker(wsPingInterval)
		defer ticker.Stop()
		for {
			select {
			case <-stopCh:
				_ = conn.Close()
				return
			case <-done:
				return
			case <-ticker.C:
				c.writeMu.Lock()
				pErr := conn.WriteControl(websocket.PingMessage, []byte("mk"), time.Now().Add(3*time.Second))
				c.writeMu.Unlock()
				if pErr != nil {
					_ = conn.Close()
					return
				}
			}
		}
	}()

	for {
		_ = conn.SetReadDeadline(time.Now().Add(wsReadTimeout))
		mt, payload, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		if mt != websocket.TextMessage {
			continue
		}
		switch detectMessageType(payload) {
		case "authenticated":
			var authRes struct {
				SessionID string `json:"sessionId"`
			}
			_ = json.Unmarshal(payload, &authRes)
			c.rateMu.Lock()
			c.rateTokens = wsTokenBurst
			c.rateLast = time.Now()
			c.rateMu.Unlock()
			c.batchUnsupported.Store(false)
			c.sessionGen.Add(1)
			c.mu.Lock()
			c.conn = conn
			c.status.WsState = "connected"
			c.status.WsError = ""
			c.status.SessionID = authRes.SessionID
			c.mu.Unlock()
			c.emitStatus()
			go c.subscribeUdp(conn, parsedHost)

		case "auth_failed":
			c.mu.Lock()
			c.wanted = false
			c.status.WsState = "error"
			c.status.WsError = "认证失败，请检查控台访问密钥"
			c.mu.Unlock()
			c.emitStatus()
			return errors.New("auth_failed")

		case "state":
			c.enqueueRawSnapshot(rawSnapshotItem{
				conn:    conn,
				payload: payload,
			})

		case "result":
			var res struct {
				RequestID string           `json:"requestId"`
				OK        bool             `json:"ok"`
				Message   string           `json:"message"`
				Revision  int64            `json:"revision"`
				Udp       *json.RawMessage `json:"udp"`
			}
			if json.Unmarshal(payload, &res) == nil {
				var extra any
				if res.Udp != nil {
					var u UdpSessionPayload
					if json.Unmarshal(*res.Udp, &u) == nil {
						extra = u
					}
				}
				c.mu.Lock()
				ch := c.pending[res.RequestID]
				delete(c.pending, res.RequestID)
				c.mu.Unlock()
				if ch != nil {
					select {
					case ch <- CommandResult{
						OK:       res.OK,
						Message:  res.Message,
						Revision: res.Revision,
						Data:     extra,
					}:
					default:
					}
				} else if (strings.HasPrefix(res.RequestID, "msb-") || strings.HasPrefix(res.RequestID, "mss-")) && !res.OK {
					if c.batchUnsupported.CompareAndSwap(false, true) {
						c.batchFallbackGen.Add(1)
					}
				} else if strings.HasPrefix(res.RequestID, "ms-") && !res.OK && res.Message != "" {
					c.enqueueStreamError(res.Message)
				}
			}

		case "error":
			var errMsg struct {
				Message string `json:"message"`
			}
			_ = json.Unmarshal(payload, &errMsg)
			if errMsg.Message != "" {
				c.mu.Lock()
				c.status.WsError = errMsg.Message
				c.mu.Unlock()
				c.emitStatus()
			}
		}
	}
}

func (c *WsClient) subscribeUdp(conn *websocket.Conn, parsedHost string) {
	c.mu.Lock()
	s := c.settings
	c.mu.Unlock()

	var res CommandResult
	var err error
	for i := 0; i < 3; i++ {
		if !c.isConnActive(conn) {
			return
		}
		res, err = c.SendOpTimeout("udp.subscribe", map[string]any{
			"label":     s.Label,
			"stageId":   s.StageID,
			"dimension": s.Dimension,
		}, 3500*time.Millisecond)
		if err == nil {
			break
		}
		if !c.isConnActive(conn) {
			return
		}
		time.Sleep(350 * time.Millisecond)
	}
	if err != nil || !res.OK {
		c.mu.Lock()
		if c.conn == conn {
			c.status.UdpState = "ws_fallback"
			c.mu.Unlock()
			c.emitStatus()
			return
		}
		c.mu.Unlock()
		return
	}
	payload, ok := res.Data.(UdpSessionPayload)
	if !ok || payload.ID == "" || payload.Port <= 0 {
		c.mu.Lock()
		if c.conn == conn {
			c.status.UdpState = "ws_fallback"
			c.mu.Unlock()
			c.emitStatus()
			return
		}
		c.mu.Unlock()
		return
	}
	fallbackHost := strings.TrimSpace(s.UdpHost)
	if fallbackHost == "" {
		fallbackHost = parsedHost
	}
	if s.UdpPort > 0 {
		payload.Port = s.UdpPort
	}

	c.mu.Lock()
	if c.conn != conn {
		c.mu.Unlock()
		return
	}
	if c.udp != nil && c.udp.Matches(payload, fallbackHost) {
		c.mu.Unlock()
		return
	}
	c.mu.Unlock()

	udpClient, err := NewUdpClient(payload, fallbackHost, func(frame UdpFramePayload) {
		if c.callbacks.OnUdpFrame != nil {
			c.callbacks.OnUdpFrame(frame)
		}
	}, func(active, extended bool, rttMs, lastAt int64) {
		c.mu.Lock()
		if c.conn != conn {
			c.mu.Unlock()
			return
		}
		changed := false
		if active && c.status.UdpState != "active" {
			c.status.UdpState = "active"
			changed = true
		}
		if c.status.UdpExtended != extended {
			c.status.UdpExtended = extended
			changed = true
		}
		if c.status.UdpRttMs != rttMs {
			c.status.UdpRttMs = rttMs
			changed = true
		}
		c.status.LastUdpAt = lastAt
		if c.udp != nil {
			serverTime := int64(c.udp.ServerTimeMs())
			if c.status.ServerTimeMs == 0 && serverTime > 0 {
				changed = true
			}
			c.status.ServerTimeMs = serverTime
		}
		st := c.status
		c.mu.Unlock()
		if changed {
			c.enqueueStatus(st)
		}
	})
	if err != nil {
		c.mu.Lock()
		if c.conn == conn {
			c.status.UdpState = "ws_fallback"
			c.mu.Unlock()
			c.emitStatus()
			return
		}
		c.mu.Unlock()
		return
	}

	c.mu.Lock()
	if c.conn != conn {
		c.mu.Unlock()
		udpClient.Close()
		return
	}
	if c.udp != nil {
		c.udp.Close()
	}
	c.udp = udpClient
	c.status.UdpEndpoint = udpClient.Endpoint()
	c.status.UdpState = "connecting"
	c.mu.Unlock()
	c.emitStatus()
}

func (c *WsClient) UpdateUdpSubscription(stageID, dimension string) {
	c.mu.Lock()
	stageChanged := c.settings.StageID != stageID
	c.settings.StageID = stageID
	c.settings.Dimension = dimension
	s := c.settings
	conn := c.conn
	now := time.Now().UnixMilli()
	shouldSub := conn != nil && now-c.lastSubAt >= 250
	if shouldSub {
		c.lastSubAt = now
	}
	c.mu.Unlock()

	if stageChanged {
		_ = c.persistSettings(s)
	}
	if !shouldSub {
		return
	}

	_, parsedHost, _ := normalizeWsURL(s.WsURL)
	go c.subscribeUdp(conn, parsedHost)
}

func (c *WsClient) waitRateSlot(conn *websocket.Conn, deadline time.Time) error {
	for {
		if !c.isConnActive(conn) {
			return errors.New("connection lost")
		}
		now := time.Now()
		c.rateMu.Lock()
		if c.rateLast.IsZero() {
			c.rateTokens = wsTokenBurst
			c.rateLast = now
		} else {
			elapsed := now.Sub(c.rateLast).Seconds()
			if elapsed > 0 {
				c.rateTokens += elapsed * wsTokenRate
				if c.rateTokens > wsTokenBurst {
					c.rateTokens = wsTokenBurst
				}
				c.rateLast = now
			}
		}
		if c.rateTokens >= 1.0 {
			c.rateTokens -= 1.0
			c.rateMu.Unlock()
			return nil
		}
		needed := (1.0 - c.rateTokens) / wsTokenRate
		wait := time.Duration(needed*float64(time.Second)) + time.Millisecond
		c.rateMu.Unlock()

		if !deadline.IsZero() && now.Add(wait).After(deadline) {
			return errors.New("request timeout")
		}
		timer := time.NewTimer(wait)
		select {
		case <-c.eventStop:
			timer.Stop()
			return errors.New("client closed")
		case <-timer.C:
		}
	}
}

func (c *WsClient) writeOpFrame(conn *websocket.Conn, reqID, op string, data any, deadline time.Time) error {
	frame, err := json.Marshal(map[string]any{
		"version":   1,
		"requestId": reqID,
		"op":        op,
		"data":      data,
	})
	if err != nil {
		return err
	}
	if err := c.waitRateSlot(conn, deadline); err != nil {
		return err
	}
	if !c.isConnActive(conn) {
		return errors.New("connection lost")
	}
	c.writeMu.Lock()
	_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	err = conn.WriteMessage(websocket.TextMessage, frame)
	_ = conn.SetWriteDeadline(time.Time{})
	c.writeMu.Unlock()
	if err != nil {
		_ = conn.Close()
		return err
	}
	return nil
}

func (c *WsClient) SendOp(op string, data any) (CommandResult, error) {
	return c.SendOpTimeout(op, data, 10*time.Second)
}

func (c *WsClient) SendOpTimeout(op string, data any, timeout time.Duration) (CommandResult, error) {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	c.mu.Lock()
	conn := c.conn
	if conn == nil {
		c.mu.Unlock()
		return CommandResult{}, errors.New("not connected to server")
	}
	reqID := "mc-" + strconv.FormatInt(c.reqSeq.Add(1), 10)
	ch := make(chan CommandResult, 1)
	c.pending[reqID] = ch
	c.mu.Unlock()

	deadline := time.Now().Add(timeout)
	if err := c.writeOpFrame(conn, reqID, op, data, deadline); err != nil {
		c.mu.Lock()
		delete(c.pending, reqID)
		c.mu.Unlock()
		return CommandResult{}, err
	}

	remaining := time.Until(deadline)
	if remaining <= 0 {
		remaining = time.Millisecond
	}
	timer := time.NewTimer(remaining)
	defer timer.Stop()
	select {
	case res := <-ch:
		return res, nil
	case <-timer.C:
		c.mu.Lock()
		delete(c.pending, reqID)
		c.mu.Unlock()
		return CommandResult{}, errors.New("request timeout")
	}
}

func (c *WsClient) SupportsPatchBatch() bool {
	return !c.batchUnsupported.Load()
}

func (c *WsClient) BatchFallbackCount() uint64 {
	return c.batchFallbackGen.Load()
}

func (c *WsClient) SendOpNoWait(op string, data any) error {
	c.mu.Lock()
	conn := c.conn
	c.mu.Unlock()
	if conn == nil {
		return errors.New("not connected to server")
	}
	reqID := "ms-" + strconv.FormatInt(c.reqSeq.Add(1), 10)
	return c.writeOpFrame(conn, reqID, op, data, time.Now().Add(2*time.Second))
}

func (c *WsClient) SendOpNoWaitBatch(op string, data any) error {
	c.mu.Lock()
	conn := c.conn
	c.mu.Unlock()
	if conn == nil {
		return errors.New("not connected to server")
	}
	prefix := "msb-"
	if op != "fixture.patchBatch" {
		prefix = "mss-"
	}
	reqID := prefix + strconv.FormatInt(c.reqSeq.Add(1), 10)
	return c.writeOpFrame(conn, reqID, op, data, time.Now().Add(2*time.Second))
}

func (c *WsClient) SendOpBestEffort(op string, data any, ackTimeout time.Duration) (CommandResult, error) {
	if ackTimeout <= 0 {
		ackTimeout = 750 * time.Millisecond
	}
	c.mu.Lock()
	conn := c.conn
	if conn == nil {
		c.mu.Unlock()
		return CommandResult{}, errors.New("not connected to server")
	}
	reqID := "mc-" + strconv.FormatInt(c.reqSeq.Add(1), 10)
	ch := make(chan CommandResult, 1)
	c.pending[reqID] = ch
	c.mu.Unlock()

	deadline := time.Now().Add(ackTimeout)
	if err := c.writeOpFrame(conn, reqID, op, data, deadline); err != nil {
		c.mu.Lock()
		delete(c.pending, reqID)
		c.mu.Unlock()
		return CommandResult{}, err
	}

	remaining := time.Until(deadline)
	if remaining <= 0 {
		remaining = time.Millisecond
	}
	timer := time.NewTimer(remaining)
	defer timer.Stop()
	select {
	case res := <-ch:
		return res, nil
	case <-timer.C:
		c.mu.Lock()
		delete(c.pending, reqID)
		stillActive := c.conn == conn
		c.mu.Unlock()
		if stillActive {
			return CommandResult{OK: true}, nil
		}
		return CommandResult{}, errors.New("connection lost")
	}
}
