package app

import (
	"context"

	"monokit-console/internal/mcp"
)

type McpService struct {
	server *mcp.Server
}

func NewMcpService(server *mcp.Server) *McpService {
	return &McpService{server: server}
}

func (s *McpService) GetSettings(_ context.Context) mcp.Settings {
	return s.server.Settings()
}

func (s *McpService) SaveSettings(_ context.Context, next mcp.Settings) (mcp.Settings, error) {
	return s.server.UpdateAndApply(next)
}

func (s *McpService) Start(_ context.Context) error {
	return s.server.Start()
}

func (s *McpService) Stop(_ context.Context) {
	s.server.Stop()
}

func (s *McpService) Restart(_ context.Context) error {
	return s.server.Restart()
}

func (s *McpService) GetStatus(_ context.Context) mcp.Status {
	return s.server.Status()
}

func (s *McpService) GenerateToken(_ context.Context) (string, error) {
	return mcp.GenerateToken()
}
