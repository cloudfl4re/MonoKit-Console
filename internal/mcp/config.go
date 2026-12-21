package mcp

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	DefaultHost = "127.0.0.1"
	DefaultPort = 25581
	MinPort     = 1024
	MaxPort     = 65535
)

type Settings struct {
	Enabled   bool   `json:"enabled"`
	Host      string `json:"host"`
	Port      int    `json:"port"`
	Token     string `json:"token"`
	AutoStart bool   `json:"autoStart"`
}

type Status struct {
	Running        bool   `json:"running"`
	Endpoint       string `json:"endpoint"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	AuthEnabled    bool   `json:"authEnabled"`
	ActiveSessions int    `json:"activeSessions"`
	RequestCount   int64  `json:"requestCount"`
	ToolCount      int    `json:"toolCount"`
	LastError      string `json:"lastError"`
}

func DefaultSettings() Settings {
	return Settings{
		Enabled:   true,
		Host:      DefaultHost,
		Port:      DefaultPort,
		Token:     "",
		AutoStart: true,
	}
}

func NormalizeSettings(s Settings) (Settings, error) {
	host := strings.TrimSpace(s.Host)
	switch strings.ToLower(host) {
	case "", "127.0.0.1", "localhost":
		s.Host = DefaultHost
	default:
		return s, fmt.Errorf("MCP 仅允许本机监听（127.0.0.1），不支持地址：%s", host)
	}
	if s.Port == 0 {
		s.Port = DefaultPort
	}
	if s.Port < MinPort || s.Port > MaxPort {
		return s, fmt.Errorf("端口范围应为 %d-%d", MinPort, MaxPort)
	}
	s.Token = strings.TrimSpace(s.Token)
	return s, nil
}

func GenerateToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return "mk_" + hex.EncodeToString(buf), nil
}

func settingsFilePath(configDir string) string {
	return filepath.Join(configDir, "mcp-settings.json")
}

func LoadSettings(configDir string) Settings {
	def := DefaultSettings()
	if strings.TrimSpace(configDir) == "" {
		return def
	}
	raw, err := os.ReadFile(settingsFilePath(configDir))
	if err != nil {
		return def
	}
	var loaded Settings
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return def
	}
	norm, err := NormalizeSettings(loaded)
	if err != nil {
		loaded.Host = DefaultHost
		if loaded.Port < MinPort || loaded.Port > MaxPort {
			loaded.Port = DefaultPort
		}
		loaded.Token = strings.TrimSpace(loaded.Token)
		return loaded
	}
	return norm
}

func SaveSettings(configDir string, s Settings) (Settings, error) {
	norm, err := NormalizeSettings(s)
	if err != nil {
		return norm, err
	}
	if strings.TrimSpace(configDir) == "" {
		return norm, nil
	}
	if err := os.MkdirAll(configDir, 0o755); err != nil {
		return norm, err
	}
	raw, err := json.MarshalIndent(norm, "", "  ")
	if err != nil {
		return norm, err
	}
	if err := os.WriteFile(settingsFilePath(configDir), raw, 0o600); err != nil {
		return norm, err
	}
	return norm, nil
}
