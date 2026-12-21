package app

import (
	"context"
	"time"

	"monokit-console/internal/protocol"
)

type ConsoleService struct {
	ws *protocol.WsClient
}

func NewConsoleService(ws *protocol.WsClient) *ConsoleService {
	return &ConsoleService{ws: ws}
}

func (s *ConsoleService) GetSettings(_ context.Context) protocol.ConnectionSettings {
	return s.ws.Settings()
}

func (s *ConsoleService) SaveSettings(_ context.Context, next protocol.ConnectionSettings) error {
	return s.ws.SaveSettings(next)
}

func (s *ConsoleService) Connect(_ context.Context, next protocol.ConnectionSettings) error {
	return s.ws.Connect(next)
}

func (s *ConsoleService) Disconnect(_ context.Context) {
	s.ws.Disconnect()
}

func (s *ConsoleService) GetStatus(_ context.Context) protocol.ConnectionStatus {
	return s.ws.Status()
}

func (s *ConsoleService) GetSnapshot(_ context.Context) *protocol.Snapshot {
	return s.ws.Snapshot()
}

func (s *ConsoleService) GetUdpSnapshot(_ context.Context) *protocol.UdpFramePayload {
	return s.ws.UdpSnapshot()
}

func (s *ConsoleService) SendOp(_ context.Context, op string, data any) (protocol.CommandResult, error) {
	switch op {
	case "fixture.patch", "fixture.holdStrobe", "controller.groupDelay", "controller.carousel",
		"pyro.patch", "pyro.fire", "pyro.hold", "pyro.perform", "pyro.timing":
		return s.ws.SendOpBestEffort(op, data, 750*time.Millisecond)
	default:
		return s.ws.SendOpTimeout(op, data, 8*time.Second)
	}
}

func (s *ConsoleService) UpdateUdpScope(_ context.Context, stageID, dimension string) {
	s.ws.UpdateUdpSubscription(stageID, dimension)
}
