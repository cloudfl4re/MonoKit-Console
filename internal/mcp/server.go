package mcp

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	maxRequestBodyBytes = 8 << 20
	sessionTTL          = 24 * time.Hour
)

type mcpSession struct {
	id              string
	protocolVersion string
	clientName      string
	createdAt       time.Time
	lastSeen        time.Time
}

type Server struct {
	deps Dependencies

	mu             sync.Mutex
	settings       Settings
	running        bool
	lastError      string
	httpServer     *http.Server
	listener       net.Listener
	shutdownCtx    context.Context
	shutdownCancel context.CancelFunc
	sessions       map[string]*mcpSession

	tools     []registeredTool
	toolIndex map[string]ToolHandler

	reqCount atomic.Int64
}

func NewServer(deps Dependencies) *Server {
	s := &Server{
		deps:      deps,
		settings:  LoadSettings(deps.ConfigDir),
		sessions:  make(map[string]*mcpSession),
		toolIndex: make(map[string]ToolHandler),
	}
	s.registerConsoleTools()
	s.registerVenueTools()
	s.registerShowTools()
	return s
}

func (s *Server) registerTool(def ToolDefinition, handler ToolHandler) {
	s.tools = append(s.tools, registeredTool{def: def, handler: handler})
	s.toolIndex[def.Name] = handler
}

func (s *Server) Settings() Settings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.settings
}

func (s *Server) SaveSettings(next Settings) (Settings, error) {
	saved, err := SaveSettings(s.deps.ConfigDir, next)
	if err != nil {
		return saved, err
	}
	s.mu.Lock()
	s.settings = saved
	s.mu.Unlock()
	s.emitStatus()
	return saved, nil
}

func (s *Server) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneExpiredSessionsLocked(time.Now())
	return s.statusLocked()
}

func (s *Server) statusLocked() Status {
	host := s.settings.Host
	if host == "" {
		host = DefaultHost
	}
	port := s.settings.Port
	if port <= 0 {
		port = DefaultPort
	}
	return Status{
		Running:        s.running,
		Endpoint:       fmt.Sprintf("http://%s:%d/mcp", host, port),
		Host:           host,
		Port:           port,
		AuthEnabled:    strings.TrimSpace(s.settings.Token) != "",
		ActiveSessions: len(s.sessions),
		RequestCount:   s.reqCount.Load(),
		ToolCount:      len(s.tools),
		LastError:      s.lastError,
	}
}

func (s *Server) emitStatus() {
	if s.deps.Callbacks.OnStatus != nil {
		s.deps.Callbacks.OnStatus(s.Status())
	}
}

func (s *Server) Start() error {
	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		return nil
	}
	cfg, err := NormalizeSettings(s.settings)
	if err != nil {
		s.lastError = err.Error()
		s.mu.Unlock()
		s.emitStatus()
		return err
	}
	s.settings = cfg

	addr := fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		s.lastError = fmt.Sprintf("端口 %d 启动失败：%v", cfg.Port, err)
		s.mu.Unlock()
		s.emitStatus()
		return errors.New(s.lastError)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/mcp", s.handleMCP)

	ctx, cancel := context.WithCancel(context.Background())
	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	s.listener = ln
	s.httpServer = srv
	s.shutdownCtx = ctx
	s.shutdownCancel = cancel
	s.running = true
	s.lastError = ""
	s.mu.Unlock()

	s.emitStatus()

	go func(server *http.Server, l net.Listener) {
		serveErr := server.Serve(l)
		if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			s.mu.Lock()
			if s.httpServer == server {
				s.running = false
				s.httpServer = nil
				s.listener = nil
				s.lastError = serveErr.Error()
			}
			s.mu.Unlock()
			s.emitStatus()
		}
	}(srv, ln)

	return nil
}

func (s *Server) Stop() {
	s.mu.Lock()
	srv := s.httpServer
	cancel := s.shutdownCancel
	s.httpServer = nil
	s.listener = nil
	s.shutdownCancel = nil
	s.shutdownCtx = nil
	s.running = false
	s.sessions = make(map[string]*mcpSession)
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if srv != nil {
		ctx, c := context.WithTimeout(context.Background(), 2*time.Second)
		_ = srv.Shutdown(ctx)
		c()
	}
	s.emitStatus()
}

func (s *Server) Restart() error {
	s.Stop()
	return s.Start()
}

func (s *Server) UpdateAndApply(next Settings) (Settings, error) {
	s.mu.Lock()
	wasRunning := s.running
	s.mu.Unlock()
	saved, err := s.SaveSettings(next)
	if err != nil {
		return saved, err
	}
	if wasRunning {
		if err := s.Restart(); err != nil {
			return saved, err
		}
	}
	return saved, nil
}

func (s *Server) pruneExpiredSessionsLocked(now time.Time) {
	for id, sess := range s.sessions {
		if now.Sub(sess.lastSeen) > sessionTTL {
			delete(s.sessions, id)
		}
	}
}

func isAllowedLoopbackOrigin(origin string) bool {
	origin = strings.TrimSpace(origin)
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return h == "localhost" || h == "127.0.0.1" || h == "::1"
}

func (s *Server) authorize(r *http.Request) bool {
	s.mu.Lock()
	expected := s.settings.Token
	s.mu.Unlock()
	if expected == "" {
		return true
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	const prefix = "Bearer "
	if len(auth) <= len(prefix) || !strings.EqualFold(auth[:len(prefix)], prefix) {
		return false
	}
	provided := strings.TrimSpace(auth[len(prefix):])
	return subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) == 1
}

func (s *Server) writeCORSHeaders(w http.ResponseWriter, r *http.Request) {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin != "" && isAllowedLoopbackOrigin(origin) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version")
		w.Header().Set("Access-Control-Expose-Headers", "Mcp-Session-Id, MCP-Protocol-Version")
	}
}

func (s *Server) handleMCP(w http.ResponseWriter, r *http.Request) {
	if !isAllowedLoopbackOrigin(r.Header.Get("Origin")) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	s.writeCORSHeaders(w, r)

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if !s.authorize(r) {
		w.Header().Set("WWW-Authenticate", `Bearer realm="monokit-console-mcp"`)
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	switch r.Method {
	case http.MethodPost:
		s.handlePost(w, r)
	case http.MethodGet:
		s.handleGetSSE(w, r)
	case http.MethodDelete:
		s.handleDeleteSession(w, r)
	default:
		w.Header().Set("Allow", "POST, GET, DELETE, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleDeleteSession(w http.ResponseWriter, r *http.Request) {
	sid := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
	if sid == "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.mu.Lock()
	_, exists := s.sessions[sid]
	delete(s.sessions, sid)
	s.mu.Unlock()
	if !exists {
		http.Error(w, "session not found", http.StatusNotFound)
		return
	}
	s.emitStatus()
	w.WriteHeader(http.StatusOK)
}

func (s *Server) handleGetSSE(w http.ResponseWriter, r *http.Request) {
	accept := strings.ToLower(r.Header.Get("Accept"))
	if !strings.Contains(accept, "text/event-stream") {
		w.Header().Set("Allow", "POST, GET, DELETE, OPTIONS")
		http.Error(w, "Accept header must include text/event-stream for GET", http.StatusMethodNotAllowed)
		return
	}
	sid := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
	if sid != "" {
		s.mu.Lock()
		sess, ok := s.sessions[sid]
		if ok {
			sess.lastSeen = time.Now()
		}
		s.mu.Unlock()
		if !ok {
			http.Error(w, "session not found", http.StatusNotFound)
			return
		}
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	if sid != "" {
		w.Header().Set("Mcp-Session-Id", sid)
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, ": monokit-mcp-stream\n\n")
	flusher.Flush()

	s.mu.Lock()
	stopCtx := s.shutdownCtx
	s.mu.Unlock()
	if stopCtx == nil {
		return
	}

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-stopCtx.Done():
			return
		case <-ticker.C:
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (s *Server) handlePost(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBodyBytes))
	if err != nil {
		writeJSONRPCError(w, http.StatusBadRequest, nil, ErrCodeParse, "failed to read body")
		return
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		writeJSONRPCError(w, http.StatusBadRequest, nil, ErrCodeInvalidRequest, "empty JSON-RPC payload")
		return
	}

	var requests []rpcRequest
	isBatch := trimmed[0] == '['
	if isBatch {
		if err := json.Unmarshal(trimmed, &requests); err != nil {
			writeJSONRPCError(w, http.StatusBadRequest, nil, ErrCodeParse, "invalid JSON-RPC batch")
			return
		}
		if len(requests) == 0 {
			writeJSONRPCError(w, http.StatusBadRequest, nil, ErrCodeInvalidRequest, "empty JSON-RPC batch")
			return
		}
	} else {
		var req rpcRequest
		if err := json.Unmarshal(trimmed, &req); err != nil {
			writeJSONRPCError(w, http.StatusBadRequest, nil, ErrCodeParse, "invalid JSON-RPC request")
			return
		}
		requests = []rpcRequest{req}
	}

	hasInit := false
	for _, req := range requests {
		if req.Method == "initialize" {
			hasInit = true
			break
		}
	}

	sid := strings.TrimSpace(r.Header.Get("Mcp-Session-Id"))
	protoVersion := strings.TrimSpace(r.Header.Get("MCP-Protocol-Version"))
	if !hasInit && sid != "" {
		s.mu.Lock()
		now := time.Now()
		s.pruneExpiredSessionsLocked(now)
		sess, ok := s.sessions[sid]
		if ok {
			sess.lastSeen = now
			if protoVersion == "" {
				protoVersion = sess.protocolVersion
			}
		}
		s.mu.Unlock()
		if !ok {
			http.Error(w, "session not found", http.StatusNotFound)
			return
		}
	}

	var responses []rpcResponse
	var assignedSessionID string
	var assignedProto string

	for _, req := range requests {
		s.reqCount.Add(1)
		if req.JSONRPC != "" && req.JSONRPC != "2.0" {
			if len(req.ID) > 0 && string(req.ID) != "null" {
				responses = append(responses, rpcResponse{
					JSONRPC: "2.0",
					ID:      req.ID,
					Error:   &rpcError{Code: ErrCodeInvalidRequest, Message: "jsonrpc must be 2.0"},
				})
			}
			continue
		}
		resp, newSID, negotiatedProto := s.dispatchRequest(req)
		if newSID != "" {
			assignedSessionID = newSID
		}
		if negotiatedProto != "" {
			assignedProto = negotiatedProto
		}
		if resp != nil {
			responses = append(responses, *resp)
		}
	}

	if assignedSessionID != "" {
		w.Header().Set("Mcp-Session-Id", assignedSessionID)
	} else if sid != "" {
		w.Header().Set("Mcp-Session-Id", sid)
	}
	if assignedProto != "" {
		w.Header().Set("MCP-Protocol-Version", assignedProto)
	} else if protoVersion != "" {
		w.Header().Set("MCP-Protocol-Version", protoVersion)
	} else {
		w.Header().Set("MCP-Protocol-Version", DefaultProtocolVersion)
	}

	if len(responses) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	if isBatch {
		_ = json.NewEncoder(w).Encode(responses)
	} else {
		_ = json.NewEncoder(w).Encode(responses[0])
	}
}

func (s *Server) createSession(protocolVersion, clientName string) string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	sid := hex.EncodeToString(buf)
	now := time.Now()
	s.mu.Lock()
	s.pruneExpiredSessionsLocked(now)
	s.sessions[sid] = &mcpSession{
		id:              sid,
		protocolVersion: protocolVersion,
		clientName:      clientName,
		createdAt:       now,
		lastSeen:        now,
	}
	s.mu.Unlock()
	s.emitStatus()
	return sid
}

func (s *Server) dispatchRequest(req rpcRequest) (*rpcResponse, string, string) {
	isNotification := len(req.ID) == 0 || string(bytes.TrimSpace(req.ID)) == "null"

	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
			ClientInfo      struct {
				Name    string `json:"name"`
				Version string `json:"version"`
			} `json:"clientInfo"`
		}
		_ = decodeArgs(req.Params, &params)
		ver := DefaultProtocolVersion
		if supportedProtocolVersions[params.ProtocolVersion] {
			ver = params.ProtocolVersion
		}
		sid := s.createSession(ver, params.ClientInfo.Name)
		res := map[string]any{
			"protocolVersion": ver,
			"capabilities": map[string]any{
				"tools":     map[string]any{"listChanged": false},
				"resources": map[string]any{"subscribe": false, "listChanged": false},
				"prompts":   map[string]any{"listChanged": false},
			},
			"serverInfo": map[string]any{
				"name":    ServerName,
				"version": ServerVersion,
			},
			"instructions": "MonoKit Console MCP server. Supports both real-time stage lighting control (console_* tools), offline/online 3D venue inspection (venue_* tools), and pre-compiled show timeline authoring, compilation, evaluation, and playback (show_* tools). Colors accept integer 0..16777215 or hex strings like '#FF6600'.",
		}
		if isNotification {
			return nil, sid, ver
		}
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: res}, sid, ver

	case "notifications/initialized", "notifications/cancelled", "notifications/roots/list_changed":
		return nil, "", ""

	case "ping":
		if isNotification {
			return nil, "", ""
		}
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: map[string]any{}}, "", ""

	case "tools/list":
		defs := make([]ToolDefinition, 0, len(s.tools))
		for _, t := range s.tools {
			defs = append(defs, t.def)
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"tools": defs},
		}, "", ""

	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := decodeArgs(req.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: ErrCodeInvalidParams, Message: "tools/call requires tool name"},
			}, "", ""
		}
		handler, ok := s.toolIndex[params.Name]
		if !ok {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: ErrCodeInvalidParams, Message: fmt.Sprintf("unknown tool: %s", params.Name)},
			}, "", ""
		}
		result := handler(params.Arguments)
		return &rpcResponse{JSONRPC: "2.0", ID: req.ID, Result: result}, "", ""

	case "resources/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"resources": s.listResources()},
		}, "", ""

	case "resources/templates/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"resourceTemplates": s.listResourceTemplates()},
		}, "", ""

	case "resources/read":
		var params struct {
			URI string `json:"uri"`
		}
		if err := decodeArgs(req.Params, &params); err != nil || strings.TrimSpace(params.URI) == "" {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: ErrCodeInvalidParams, Message: "resources/read requires uri"},
			}, "", ""
		}
		contents, err := s.readResource(params.URI)
		if err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: ErrCodeInvalidParams, Message: err.Error()},
			}, "", ""
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"contents": contents},
		}, "", ""

	case "prompts/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"prompts": s.listPrompts()},
		}, "", ""

	case "prompts/get":
		var params struct {
			Name      string            `json:"name"`
			Arguments map[string]string `json:"arguments"`
		}
		if err := decodeArgs(req.Params, &params); err != nil || strings.TrimSpace(params.Name) == "" {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: ErrCodeInvalidParams, Message: "prompts/get requires name"},
			}, "", ""
		}
		desc, msgs, err := s.getPrompt(params.Name, params.Arguments)
		if err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: ErrCodeInvalidParams, Message: err.Error()},
			}, "", ""
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"description": desc,
				"messages":    msgs,
			},
		}, "", ""

	default:
		if isNotification {
			return nil, "", ""
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: ErrCodeMethodNotFound, Message: fmt.Sprintf("method not found: %s", req.Method)},
		}, "", ""
	}
}

func writeJSONRPCError(w http.ResponseWriter, statusCode int, id json.RawMessage, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(statusCode)
	_ = json.NewEncoder(w).Encode(rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error:   &rpcError{Code: code, Message: msg},
	})
}
