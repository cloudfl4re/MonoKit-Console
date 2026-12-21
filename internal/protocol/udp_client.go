package protocol

import (
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math"
	"net"
	"sync"
	"time"
)

type UdpClient struct {
	session    UdpSessionPayload
	sessionID  [16]byte
	key        []byte
	host       string
	endpoint   string
	onFrame    func(UdpFramePayload)
	onStatus   func(active bool, extended bool, rttMs int64, lastAt int64)

	mu            sync.RWMutex
	conn          *net.UDPConn
	closed        bool
	lastSeenMs    int64
	clockOffsetMs float64
	syncClock     bool
	extended      bool
	rttMs         int64
	highestSeq    int64
	seqWindow     uint64
	outgoing         int64
	states           map[string]LightingState
	stateIsExt       map[string]bool
	dirtyIDs         map[string]struct{}
	lastStatusEmitMs int64
	prevActive       bool
	prevExt          bool
	prevRtt          int64
	prevSyncClock    bool
	flushCh          chan struct{}
	stopCh           chan struct{}
}

var (
	wallOriginMs = time.Now().UnixMilli()
	monoOrigin   = time.Now()
)

func SmoothNowMs() float64 {
	return float64(wallOriginMs) + float64(time.Since(monoOrigin).Nanoseconds())*1e-6
}

func NewUdpClient(session UdpSessionPayload, fallbackHost string, onFrame func(UdpFramePayload), onStatus func(bool, bool, int64, int64)) (*UdpClient, error) {
	sid, err := ParseUUIDBytes(session.ID)
	if err != nil {
		return nil, err
	}
	key, err := base64.StdEncoding.DecodeString(session.Key)
	if err != nil || len(key) == 0 {
		return nil, fmt.Errorf("invalid udp session key")
	}
	host := session.Host
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = fallbackHost
	}
	if host == "" {
		host = "127.0.0.1"
	}
	outgoing := session.LastClientSequence
	if outgoing < 0 {
		outgoing = 0
	}
	c := &UdpClient{
		session:    session,
		sessionID:  sid,
		key:        key,
		host:       host,
		endpoint:   fmt.Sprintf("%s:%d", host, session.Port),
		onFrame:    onFrame,
		onStatus:   onStatus,
		highestSeq: -1,
		outgoing:   outgoing,
		states:     make(map[string]LightingState),
		stateIsExt: make(map[string]bool),
		dirtyIDs:   make(map[string]struct{}),
		flushCh:    make(chan struct{}, 1),
		stopCh:     make(chan struct{}),
	}
	addr, err := net.ResolveUDPAddr("udp", c.endpoint)
	if err != nil {
		return nil, err
	}
	conn, err := net.DialUDP("udp", nil, addr)
	if err != nil {
		return nil, err
	}
	_ = conn.SetReadBuffer(2 * 1024 * 1024)
	c.conn = conn
	go c.recvLoop()
	go c.flushLoop()
	return c, nil
}

func (c *UdpClient) Matches(next UdpSessionPayload, host string) bool {
	return c.session.ID == next.ID && c.session.Key == next.Key && c.host == host && c.session.Port == next.Port
}

func (c *UdpClient) Endpoint() string {
	return c.endpoint
}

func (c *UdpClient) ServerTimeMs() float64 {
	c.mu.RLock()
	off := c.clockOffsetMs
	c.mu.RUnlock()
	return SmoothNowMs() + off
}

func (c *UdpClient) UdpStats() (extended bool, rttMs int64, lastSeenMs int64, serverTimeMs int64) {
	c.mu.RLock()
	extended = c.extended
	rttMs = c.rttMs
	lastSeenMs = c.lastSeenMs
	off := c.clockOffsetMs
	c.mu.RUnlock()
	serverTimeMs = int64(SmoothNowMs() + off)
	return
}

func (c *UdpClient) Snapshot() UdpFramePayload {
	c.mu.RLock()
	copied := make(map[string]LightingState, len(c.states))
	for k, v := range c.states {
		copied[k] = v
	}
	connected := c.lastSeenMs > 0 && time.Now().UnixMilli()-c.lastSeenMs <= 3000
	serverTime := SmoothNowMs() + c.clockOffsetMs
	c.mu.RUnlock()
	return UdpFramePayload{
		ServerTimeMs: serverTime,
		Connected:    connected,
		Updates:      copied,
	}
}

func (c *UdpClient) Close() {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	conn := c.conn
	close(c.stopCh)
	c.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
	}
}

func (c *UdpClient) sendHello() {
	c.mu.Lock()
	if c.closed || c.conn == nil {
		c.mu.Unlock()
		return
	}
	now := time.Now().UnixMilli()
	smooth := int64(math.Round(SmoothNowMs()))
	var payload [8]byte
	binary.BigEndian.PutUint64(payload[:], uint64(smooth))
	c.outgoing++
	seq := c.outgoing
	conn := c.conn
	c.mu.Unlock()

	pkt := EncodeUdpPacket(UdpTypeHelloExt, c.sessionID, seq, now, payload[:], c.key)
	_, _ = conn.Write(pkt)
}

func (c *UdpClient) recvLoop() {
	buf := make([]byte, UdpMaxPacket+1)
	c.sendHello()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()

	go func() {
		for {
			select {
			case <-c.stopCh:
				return
			case <-ticker.C:
				c.sendHello()
			}
		}
	}()

	for {
		c.mu.RLock()
		closed := c.closed
		conn := c.conn
		c.mu.RUnlock()
		if closed || conn == nil {
			return
		}
		_ = conn.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
		n, err := conn.Read(buf)
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			c.mu.RLock()
			isClosed := c.closed
			c.mu.RUnlock()
			if isClosed {
				return
			}
			continue
		}
		pkt, ok := DecodeUdpPacket(buf[:n], c.key)
		if !ok || pkt.Session != c.sessionID {
			continue
		}
		c.mu.Lock()
		if !c.acceptSeqLocked(pkt.Seq) {
			c.mu.Unlock()
			continue
		}
		receivedMs := time.Now().UnixMilli()
		receivedSmooth := SmoothNowMs()
		if pkt.Type == UdpTypeAck && len(pkt.Payload) == 8 {
			sent := float64(int64(binary.BigEndian.Uint64(pkt.Payload)))
			rtt := receivedSmooth - sent
			if rtt >= -5.0 && rtt <= 2000.0 {
				safeRtt := math.Max(0, rtt)
				offset := float64(pkt.TimeMs) - (sent + safeRtt*0.5)
				if !c.syncClock {
					c.clockOffsetMs = offset
				} else {
					diff := offset - c.clockOffsetMs
					if math.Abs(diff) > 250.0 {
						c.clockOffsetMs = offset
					} else {
						c.clockOffsetMs += clampF(diff*0.12, -4.0, 4.0)
					}
				}
				c.syncClock = true
				c.rttMs = int64(math.Round(safeRtt))
				c.lastSeenMs = receivedMs
			}
		} else if pkt.Type == UdpTypeState {
			isExt := IsExtendedStatePayload(pkt.Payload)
			if isExt {
				c.extended = true
			}
			updates := DecodeUdpStates(pkt.Payload)
			if len(updates) > 0 {
				c.lastSeenMs = receivedMs
				if c.applyDecodedStatesLocked(updates, isExt) {
					select {
					case c.flushCh <- struct{}{}:
					default:
					}
				}
			}
		}
		ext := c.extended
		rtt := c.rttMs
		lastSeen := c.lastSeenMs
		active := lastSeen > 0
		rttDelta := rtt - c.prevRtt
		if rttDelta < 0 {
			rttDelta = -rttDelta
		}
		syncClock := c.syncClock
		emitStatus := active && (active != c.prevActive ||
			ext != c.prevExt ||
			(syncClock && !c.prevSyncClock) ||
			(pkt.Type == UdpTypeAck && rttDelta >= 3 && receivedMs-c.lastStatusEmitMs >= 3000))
		if emitStatus {
			c.prevActive = active
			c.prevExt = ext
			c.prevRtt = rtt
			c.prevSyncClock = syncClock
			c.lastStatusEmitMs = receivedMs
		}
		c.mu.Unlock()

		if emitStatus && c.onStatus != nil {
			c.onStatus(true, ext, rtt, lastSeen)
		}
	}
}

func (c *UdpClient) applyDecodedStatesLocked(updates []UdpStateUpdate, isExt bool) bool {
	dirtied := false
	for _, u := range updates {
		prev, exists := c.states[u.ID]
		prevExt := c.stateIsExt[u.ID]
		if !exists || u.State.Revision > prev.Revision || (u.State.Revision == prev.Revision && ((isExt && !prevExt) || (isExt == prevExt && u.State != prev))) {
			c.states[u.ID] = u.State
			c.stateIsExt[u.ID] = isExt
			c.dirtyIDs[u.ID] = struct{}{}
			dirtied = true
		}
	}
	return dirtied
}

func (c *UdpClient) drainDirtyLocked() map[string]LightingState {
	if len(c.dirtyIDs) == 0 {
		return nil
	}
	copied := make(map[string]LightingState, len(c.dirtyIDs))
	for id := range c.dirtyIDs {
		if st, ok := c.states[id]; ok {
			copied[id] = st
		}
	}
	clear(c.dirtyIDs)
	return copied
}

func (c *UdpClient) flushLoop() {
	const minInterval = 16 * time.Millisecond
	var lastEmit time.Time
	ticker := time.NewTicker(45 * time.Millisecond)
	defer ticker.Stop()

	emitIfDirty := func() {
		c.mu.Lock()
		copied := c.drainDirtyLocked()
		if len(copied) == 0 {
			c.mu.Unlock()
			return
		}
		connected := c.lastSeenMs > 0 && time.Now().UnixMilli()-c.lastSeenMs <= 3000
		serverTime := SmoothNowMs() + c.clockOffsetMs
		c.mu.Unlock()

		lastEmit = time.Now()
		if c.onFrame != nil {
			c.onFrame(UdpFramePayload{
				ServerTimeMs: serverTime,
				Connected:    connected,
				Updates:      copied,
			})
		}
	}

	for {
		select {
		case <-c.stopCh:
			return
		case <-c.flushCh:
			if !lastEmit.IsZero() {
				if wait := minInterval - time.Since(lastEmit); wait > 0 {
					timer := time.NewTimer(wait)
					select {
					case <-c.stopCh:
						timer.Stop()
						return
					case <-timer.C:
					}
				}
			}
			emitIfDirty()
		case <-ticker.C:
			emitIfDirty()
		}
	}
}

func (c *UdpClient) acceptSeqLocked(seq int64) bool {
	if seq < 0 {
		return false
	}
	if seq > c.highestSeq {
		dist := seq - c.highestSeq
		if dist >= 64 {
			c.seqWindow = 1
		} else {
			c.seqWindow = (c.seqWindow << dist) | 1
		}
		c.highestSeq = seq
		return true
	}
	dist := c.highestSeq - seq
	if dist >= 64 || (c.seqWindow&(1<<dist)) != 0 {
		return false
	}
	c.seqWindow |= 1 << dist
	return true
}
