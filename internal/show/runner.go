package show

import (
	"fmt"
	"sync"
	"time"

	"monokit-console/internal/protocol"
)

type RunnerCallbacks struct {
	OnState func(PlaybackState)
	OnFrame func(ShowFrameEvent)
	OnError func(string)
}

type Runner struct {
	ws *protocol.WsClient
	cb RunnerCallbacks

	mu             sync.Mutex
	prepared       *PreparedShow
	playing         bool
	liveSync        bool
	timeMs          int64
	playStartMono   time.Time
	playStartOffset int64
	lastTriggerMs   int64
	dispatched      int64
	dispatchGen    uint64
	lastEval       map[string]protocol.LightingState
	lastSent       map[string]protocol.LightingState
	lastGroupDelay map[string]int
	triggeredScene map[string]bool
	lastSessionGen uint64
	lastErrAt      time.Time
	closeOnce      sync.Once
	closeCh        chan struct{}
	dispatchWake   chan struct{}
	pendingGen     uint64
	pendingStageID string
	pendingScenes  []string
	pendingDelays  map[string]int
	pendingStates  map[string]protocol.LightingState
	pendingUrgent  bool
	stopCh         chan struct{}
}

func NewRunner(ws *protocol.WsClient, cb RunnerCallbacks) *Runner {
	r := &Runner{
		ws:             ws,
		cb:             cb,
		liveSync:       true,
		lastEval:       make(map[string]protocol.LightingState),
		lastSent:       make(map[string]protocol.LightingState),
		lastGroupDelay: make(map[string]int),
		triggeredScene: make(map[string]bool),
		closeCh:        make(chan struct{}),
		dispatchWake:   make(chan struct{}, 1),
		pendingDelays:  make(map[string]int),
		pendingStates:  make(map[string]protocol.LightingState),
	}
	go r.dispatchLoop()
	return r
}

func (r *Runner) Close() {
	r.Stop()
	r.closeOnce.Do(func() {
		close(r.closeCh)
	})
}

func (r *Runner) clearPendingLocked() {
	r.pendingScenes = nil
	r.pendingDelays = make(map[string]int)
	r.pendingStates = make(map[string]protocol.LightingState)
	r.pendingUrgent = false
}

func (r *Runner) LoadProject(proj ShowProject) CompileSummary {
	p := PrepareShow(proj)
	if r.ws != nil {
		if snap := r.ws.Snapshot(); snap != nil && len(snap.Fixtures) > 0 {
			seqs := make(map[string]int, len(snap.Fixtures))
			for _, f := range snap.Fixtures {
				seqs[f.ID] = f.Seq
			}
			p.FixtureSeqs = seqs
		}
	}

	r.mu.Lock()
	r.prepared = p
	wasPlaying := r.playing
	if r.timeMs > p.DurationMs {
		r.timeMs = p.DurationMs
	}
	if r.timeMs < 0 {
		r.timeMs = 0
	}
	curMs := r.timeMs
	live := r.liveSync
	gen := r.dispatchGen
	if !wasPlaying {
		r.lastEval = make(map[string]protocol.LightingState)
		r.lastSent = make(map[string]protocol.LightingState)
		r.lastGroupDelay = make(map[string]int)
		r.triggeredScene = make(map[string]bool)
	}
	r.mu.Unlock()

	states, gDelays := EvaluatePreparedAt(p, curMs)
	r.emitState()
	r.emitFrame(ShowFrameEvent{
		Reset:   !wasPlaying,
		Playing: wasPlaying,
		TimeMs:  curMs,
		Changes: states,
	})
	if wasPlaying && live {
		r.dispatchLive(gen, p.StageID, nil, gDelays, states, true)
	}
	return CompileSummary{
		ProjectID:  p.ProjectID,
		DurationMs: p.DurationMs,
		FrameCount: len(p.Clips),
		CompiledAt: time.Now().UnixMilli(),
	}
}

func (r *Runner) Load(c *CompiledShow) {
	if c == nil {
		return
	}
	r.Stop()
	r.mu.Lock()
	r.prepared = &PreparedShow{
		ProjectID:    c.ProjectID,
		Name:         c.Name,
		StageID:      c.StageID,
		DurationMs:   c.DurationMs,
		FixtureKinds: make(map[string]string),
		MutedTrack:   make(map[string]bool),
		TrackTargets: make(map[string][]string),
		Initial:      c.Initial,
	}
	r.timeMs = 0
	r.mu.Unlock()
	r.emitState()
}

func (r *Runner) IsLiveSync() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.liveSync
}

func (r *Runner) SetLiveSync(enabled bool) {
	r.mu.Lock()
	r.liveSync = enabled
	r.mu.Unlock()
	r.emitState()
}

func (r *Runner) collectSceneTriggersLocked(p *PreparedShow, fromMs, toMs int64) []string {
	var out []string
	for _, c := range p.SceneClips {
		if c.StartMs >= fromMs && c.StartMs <= toMs && !r.triggeredScene[c.ID] {
			r.triggeredScene[c.ID] = true
			out = append(out, c.SceneID)
		}
	}
	return out
}

func (r *Runner) Play() error {
	r.mu.Lock()
	p := r.prepared
	if p == nil {
		r.mu.Unlock()
		return fmt.Errorf("no show loaded")
	}
	if r.playing {
		r.mu.Unlock()
		return nil
	}
	if r.timeMs >= p.DurationMs {
		r.timeMs = 0
	}
	r.dispatchGen++
	gen := r.dispatchGen
	r.clearPendingLocked()
	r.playing = true
	r.stopCh = make(chan struct{})
	stopCh := r.stopCh
	startOffset := r.timeMs
	startMono := time.Now()
	r.playStartMono = startMono
	r.playStartOffset = startOffset
	r.lastTriggerMs = startOffset
	live := r.liveSync
	r.lastEval = make(map[string]protocol.LightingState)
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[string]int)
	r.triggeredScene = make(map[string]bool)
	for _, c := range p.SceneClips {
		if c.StartMs < startOffset {
			r.triggeredScene[c.ID] = true
		}
	}
	sceneIDs := r.collectSceneTriggersLocked(p, startOffset, startOffset)
	r.mu.Unlock()

	states, gDelays := EvaluatePreparedAt(p, startOffset)

	r.mu.Lock()
	for id, st := range states {
		r.lastEval[id] = st
	}
	r.mu.Unlock()

	r.emitState()
	r.emitFrame(ShowFrameEvent{
		Reset:   true,
		Playing: true,
		TimeMs:  startOffset,
		Changes: states,
	})

	if live {
		r.dispatchLive(gen, p.StageID, sceneIDs, gDelays, states, true)
	}
	go r.loop(stopCh, gen)
	return nil
}

func (r *Runner) Pause() {
	r.mu.Lock()
	wasPlaying := r.playing
	p := r.prepared
	if wasPlaying {
		curMs := r.playStartOffset + time.Since(r.playStartMono).Milliseconds()
		if curMs < 0 {
			curMs = 0
		}
		if p != nil && curMs > p.DurationMs {
			curMs = p.DurationMs
		}
		r.timeMs = curMs
	}
	r.playing = false
	r.dispatchGen++
	gen := r.dispatchGen
	r.clearPendingLocked()
	if r.stopCh != nil {
		close(r.stopCh)
		r.stopCh = nil
	}
	pausedMs := r.timeMs
	live := r.liveSync
	prevSent := make(map[string]protocol.LightingState, len(r.lastSent))
	for id, st := range r.lastSent {
		prevSent[id] = st
	}
	r.lastSent = make(map[string]protocol.LightingState)
	r.mu.Unlock()

	if !wasPlaying {
		return
	}

	r.emitState()
	r.emitFrame(ShowFrameEvent{
		Reset:   false,
		Playing: false,
		TimeMs:  pausedMs,
	})

	if live && p != nil {
		states, _ := EvaluatePreparedAt(p, pausedMs)
		frozen := make(map[string]protocol.LightingState, len(states))
		for id, st := range states {
			wasOn := prevSent[id].Enabled
			if st.Enabled || wasOn {
				frozen[id] = EvaluateEffectFrozen(st, pausedMs)
			}
		}
		if len(frozen) > 0 {
			r.dispatchLive(gen, p.StageID, nil, nil, frozen, true)
		}
	}
}

func (r *Runner) Stop() {
	r.mu.Lock()
	r.playing = false
	r.dispatchGen++
	r.clearPendingLocked()
	if r.stopCh != nil {
		close(r.stopCh)
		r.stopCh = nil
	}
	p := r.prepared
	live := r.liveSync

	idSet := make(map[string]struct{})
	if p != nil {
		for id := range p.Initial {
			idSet[id] = struct{}{}
		}
	}
	for id := range r.lastSent {
		idSet[id] = struct{}{}
	}
	for id := range r.lastEval {
		idSet[id] = struct{}{}
	}
	r.timeMs = 0
	r.lastEval = make(map[string]protocol.LightingState)
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[string]int)
	r.triggeredScene = make(map[string]bool)
	r.mu.Unlock()

	var resetStates map[string]protocol.LightingState
	if p != nil {
		resetStates = make(map[string]protocol.LightingState, len(p.Initial))
		for id, st := range p.Initial {
			st.Enabled = false
			resetStates[id] = st
		}
	}

	r.emitState()
	r.emitFrame(ShowFrameEvent{
		Reset:   true,
		Playing: false,
		TimeMs:  0,
		Changes: resetStates,
	})

	if live && len(idSet) > 0 {
		ids := make([]string, 0, len(idSet))
		for id := range idSet {
			ids = append(ids, id)
		}
		r.BlackoutFixtures(ids)
	}
}

func (r *Runner) SeekTo(timeMs int64) {
	r.mu.Lock()
	p := r.prepared
	if timeMs < 0 {
		timeMs = 0
	}
	if p != nil && timeMs > p.DurationMs {
		timeMs = p.DurationMs
	}
	wasPlaying := r.playing
	if r.stopCh != nil {
		close(r.stopCh)
		r.stopCh = nil
	}
	r.dispatchGen++
	gen := r.dispatchGen
	r.clearPendingLocked()
	r.timeMs = timeMs
	r.lastEval = make(map[string]protocol.LightingState)
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[string]int)
	r.triggeredScene = make(map[string]bool)
	var newStopCh chan struct{}
	var sceneIDs []string
	if p != nil && wasPlaying {
		r.playing = true
		r.playStartMono = time.Now()
		r.playStartOffset = timeMs
		r.lastTriggerMs = timeMs
		newStopCh = make(chan struct{})
		r.stopCh = newStopCh
		for _, c := range p.SceneClips {
			if c.StartMs < timeMs {
				r.triggeredScene[c.ID] = true
			}
		}
		sceneIDs = r.collectSceneTriggersLocked(p, timeMs, timeMs)
	} else {
		r.playing = false
	}
	live := r.liveSync
	r.mu.Unlock()

	if p != nil {
		states, gDelays := EvaluatePreparedAt(p, timeMs)
		r.mu.Lock()
		for id, st := range states {
			r.lastEval[id] = st
		}
		r.mu.Unlock()
		r.emitFrame(ShowFrameEvent{
			Reset:   true,
			Playing: wasPlaying,
			TimeMs:  timeMs,
			Changes: states,
		})
		if wasPlaying && live {
			r.dispatchLive(gen, p.StageID, sceneIDs, gDelays, states, true)
		}
	}
	r.emitState()
	if wasPlaying && p != nil {
		go r.loop(newStopCh, gen)
	}
}

func (r *Runner) Nudge(deltaMs int64) int64 {
	r.mu.Lock()
	p := r.prepared
	now := time.Now()
	curMs := r.timeMs
	if r.playing {
		curMs = r.playStartOffset + now.Sub(r.playStartMono).Milliseconds()
	}
	targetMs := curMs + deltaMs
	if targetMs < 0 {
		targetMs = 0
	}
	if p != nil && targetMs > p.DurationMs {
		targetMs = p.DurationMs
	}
	r.timeMs = targetMs
	wasPlaying := r.playing
	var sceneIDs []string
	if wasPlaying {
		r.playStartMono = now
		r.playStartOffset = targetMs
		r.lastTriggerMs = targetMs
		if p != nil {
			if deltaMs < 0 {
				for _, c := range p.SceneClips {
					if c.StartMs > targetMs {
						delete(r.triggeredScene, c.ID)
					}
				}
			} else if deltaMs > 0 {
				sceneIDs = r.collectSceneTriggersLocked(p, curMs, targetMs)
			}
		}
	}
	live := r.liveSync
	gen := r.dispatchGen
	r.mu.Unlock()

	if p != nil {
		states, gDelays := EvaluatePreparedAt(p, targetMs)
		changed := make(map[string]protocol.LightingState)
		r.mu.Lock()
		if r.dispatchGen == gen {
			for id, next := range states {
				if prev, ok := r.lastEval[id]; !ok || !statesEqual(prev, next) {
					r.lastEval[id] = next
					changed[id] = next
				}
			}
		}
		r.mu.Unlock()

		r.emitFrame(ShowFrameEvent{
			Reset:   true,
			Playing: wasPlaying,
			TimeMs:  targetMs,
			Changes: states,
		})
		if wasPlaying && live && (len(sceneIDs) > 0 || len(changed) > 0 || len(gDelays) > 0) {
			r.dispatchLive(gen, p.StageID, sceneIDs, gDelays, changed, true)
		}
	}
	r.emitState()
	return targetMs
}

func (r *Runner) BlackoutFixtures(ids []string) {
	if r.ws == nil || len(ids) == 0 {
		return
	}
	r.mu.Lock()
	live := r.liveSync
	defaultStage := ""
	if r.prepared != nil && r.prepared.StageID != "" {
		defaultStage = r.prepared.StageID
	}
	for _, id := range ids {
		delete(r.lastSent, id)
		delete(r.pendingStates, id)
	}
	r.mu.Unlock()
	if !live || r.ws.Status().WsState != "connected" {
		return
	}
	snap := r.ws.Snapshot()
	if snap == nil {
		return
	}
	if defaultStage == "" && len(snap.Stages) > 0 {
		defaultStage = snap.Stages[0].ID
	}
	known := make(map[string]bool, len(snap.Fixtures))
	stageOf := make(map[string]string, len(snap.Fixtures))
	for _, f := range snap.Fixtures {
		known[f.ID] = true
		sid := f.StageID
		if sid == "" {
			sid = defaultStage
		}
		stageOf[f.ID] = sid
	}
	byStage := make(map[string][]string)
	for _, id := range ids {
		if known[id] {
			sid := stageOf[id]
			byStage[sid] = append(byStage[sid], id)
		}
	}
	if len(byStage) == 0 {
		return
	}
	go func() {
		for sid, list := range byStage {
			if len(list) == 0 {
				continue
			}
			if err := r.ws.SendOpNoWait("fixture.patch", map[string]any{
				"stageId": sid,
				"ids":     list,
				"patch": map[string]any{
					"enabled": false,
					"instant": true,
				},
			}); err != nil {
				r.reportError(err.Error())
			}
		}
	}()
}

func (r *Runner) ReportStreamError(msg string) {
	r.reportError(msg)
}

func (r *Runner) HandleConnectionStatus(connected bool, sessionGen uint64) {
	if !connected || sessionGen == 0 {
		return
	}
	r.mu.Lock()
	if sessionGen == r.lastSessionGen {
		r.mu.Unlock()
		return
	}
	r.lastSessionGen = sessionGen
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[string]int)
	playing := r.playing
	live := r.liveSync
	p := r.prepared
	curMs := r.timeMs
	gen := r.dispatchGen
	r.mu.Unlock()

	if playing && live && p != nil {
		states, gDelays := EvaluatePreparedAt(p, curMs)
		r.dispatchLive(gen, p.StageID, nil, gDelays, states, true)
	}
}

func (r *Runner) State() PlaybackState {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.stateLocked()
}

func (r *Runner) stateLocked() PlaybackState {
	var st PlaybackState
	st.Playing = r.playing
	st.LiveSync = r.liveSync
	st.TimeMs = r.timeMs
	st.Dispatched = r.dispatched
	if r.prepared != nil {
		st.ProjectID = r.prepared.ProjectID
		st.Compiled = true
		st.DurationMs = r.prepared.DurationMs
	}
	return st
}

func (r *Runner) emitState() {
	if r.cb.OnState != nil {
		r.cb.OnState(r.State())
	}
}

func (r *Runner) emitFrame(ev ShowFrameEvent) {
	if r.cb.OnFrame != nil {
		r.cb.OnFrame(ev)
	}
}

func (r *Runner) reportError(msg string) {
	if r.cb.OnError == nil || msg == "" {
		return
	}
	r.mu.Lock()
	now := time.Now()
	if now.Sub(r.lastErrAt) < 2500*time.Millisecond {
		r.mu.Unlock()
		return
	}
	r.lastErrAt = now
	r.mu.Unlock()
	r.cb.OnError(msg)
}

func (r *Runner) isGenCurrent(gen uint64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.dispatchGen == gen
}

func (r *Runner) loop(stopCh chan struct{}, gen uint64) {
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()

	lastTimeBroadcast := time.Now()
	for {
		select {
		case <-stopCh:
			return
		case <-ticker.C:
			r.mu.Lock()
			p := r.prepared
			if !r.playing || p == nil || r.dispatchGen != gen {
				r.mu.Unlock()
				return
			}
			elapsed := r.playStartOffset + time.Since(r.playStartMono).Milliseconds()
			if elapsed < 0 {
				elapsed = 0
			}
			finished := elapsed >= p.DurationMs
			if finished {
				elapsed = p.DurationMs
			}
			prevMs := r.lastTriggerMs
			r.timeMs = elapsed
			r.lastTriggerMs = elapsed
			live := r.liveSync
			stageID := p.StageID
			sceneIDs := r.collectSceneTriggersLocked(p, prevMs, elapsed)
			r.mu.Unlock()

			states, gDelays := EvaluatePreparedAt(p, elapsed)

			changed := make(map[string]protocol.LightingState)
			r.mu.Lock()
			if r.dispatchGen != gen {
				r.mu.Unlock()
				return
			}
			for id, next := range states {
				if prev, ok := r.lastEval[id]; !ok || !statesEqual(prev, next) {
					r.lastEval[id] = next
					changed[id] = next
				}
			}
			r.mu.Unlock()

			now := time.Now()
			if len(changed) > 0 || finished || now.Sub(lastTimeBroadcast) >= 40*time.Millisecond {
				lastTimeBroadcast = now
				r.emitFrame(ShowFrameEvent{
					Reset:   false,
					Playing: !finished,
					TimeMs:  elapsed,
					Changes: changed,
				})
			}

			if live && (len(sceneIDs) > 0 || len(changed) > 0 || len(gDelays) > 0) {
				r.dispatchLive(gen, stageID, sceneIDs, gDelays, changed, false)
			}

			if finished {
				r.mu.Lock()
				if r.stopCh == stopCh {
					r.playing = false
					r.stopCh = nil
				}
				r.mu.Unlock()
				r.emitState()
				return
			}
		}
	}
}

func (r *Runner) dispatchLive(
	gen uint64,
	defaultStageID string,
	sceneIDs []string,
	groupDelays map[string]int,
	changes map[string]protocol.LightingState,
	urgent bool,
) {
	if r.ws == nil {
		return
	}
	r.mu.Lock()
	if gen != r.dispatchGen {
		r.mu.Unlock()
		return
	}
	if r.pendingGen != gen {
		r.clearPendingLocked()
		r.pendingGen = gen
	}
	r.pendingStageID = defaultStageID
	for _, sid := range sceneIDs {
		dup := false
		for _, existing := range r.pendingScenes {
			if existing == sid {
				dup = true
				break
			}
		}
		if !dup {
			r.pendingScenes = append(r.pendingScenes, sid)
		}
	}
	for k, v := range groupDelays {
		r.pendingDelays[k] = v
	}
	for id, st := range changes {
		r.pendingStates[id] = st
		if !urgent {
			prev, ok := r.lastSent[id]
			if (ok && prev.Enabled != st.Enabled) || (!ok && st.Enabled) {
				urgent = true
			}
		}
	}
	if len(sceneIDs) > 0 {
		urgent = true
	}
	r.pendingUrgent = r.pendingUrgent || urgent
	r.mu.Unlock()

	select {
	case r.dispatchWake <- struct{}{}:
	default:
	}
}

func (r *Runner) dispatchLoop() {
	var lastSendAt time.Time
	lastGroupCount := 0
	lastFailed := false
	for {
		select {
		case <-r.closeCh:
			return
		case <-r.dispatchWake:
		}

		for {
			r.mu.Lock()
			hasWork := len(r.pendingScenes) > 0 || len(r.pendingDelays) > 0 || len(r.pendingStates) > 0
			urgent := r.pendingUrgent
			r.mu.Unlock()
			if !hasWork {
				break
			}

			var wait time.Duration
			if !lastSendAt.IsZero() {
				if lastFailed {
					wait = 200*time.Millisecond - time.Since(lastSendAt)
				} else if urgent {
					wait = 15*time.Millisecond - time.Since(lastSendAt)
				} else {
					interval := 50 * time.Millisecond
					if lastGroupCount > 2 {
						scaled := time.Duration(lastGroupCount) * 18 * time.Millisecond
						if scaled > interval {
							interval = scaled
						}
						if interval > 250*time.Millisecond {
							interval = 250 * time.Millisecond
						}
					}
					wait = interval - time.Since(lastSendAt)
				}
			}

			if wait > 0 {
				timer := time.NewTimer(wait)
				if lastFailed || urgent {
					select {
					case <-r.closeCh:
						timer.Stop()
						return
					case <-timer.C:
					}
				} else {
					select {
					case <-r.closeCh:
						timer.Stop()
						return
					case <-r.dispatchWake:
						timer.Stop()
						r.mu.Lock()
						urgent = r.pendingUrgent
						r.mu.Unlock()
						if !urgent {
							continue
						}
					case <-timer.C:
					}
				}
			}

			r.mu.Lock()
			gen := r.pendingGen
			stageID := r.pendingStageID
			scenes := r.pendingScenes
			delays := r.pendingDelays
			states := r.pendingStates
			r.clearPendingLocked()
			r.mu.Unlock()

			if !r.isGenCurrent(gen) {
				continue
			}
			sentCount, hadErr := r.flushPending(gen, stageID, scenes, delays, states)
			lastGroupCount = sentCount
			lastFailed = hadErr
			lastSendAt = time.Now()
		}
	}
}

func (r *Runner) flushPending(
	gen uint64,
	defaultStageID string,
	sceneIDs []string,
	groupDelays map[string]int,
	changes map[string]protocol.LightingState,
) (int, bool) {
	if r.ws == nil || r.ws.Status().WsState != "connected" {
		return 0, false
	}
	curSessionGen := r.ws.SessionGen()
	if curSessionGen != 0 {
		r.mu.Lock()
		if curSessionGen != r.lastSessionGen {
			r.lastSent = make(map[string]protocol.LightingState)
			r.lastGroupDelay = make(map[string]int)
			r.lastSessionGen = curSessionGen
		}
		r.mu.Unlock()
	}

	snap := r.ws.Snapshot()
	validStages := make(map[string]bool)
	knownFixtures := make(map[string]bool)
	snapEnabled := make(map[string]bool)
	stageOf := make(map[string]string)
	if snap != nil {
		for _, st := range snap.Stages {
			validStages[st.ID] = true
		}
		for _, f := range snap.Fixtures {
			knownFixtures[f.ID] = true
			snapEnabled[f.ID] = f.State.Enabled
			if f.StageID != "" && (len(validStages) == 0 || validStages[f.StageID]) {
				stageOf[f.ID] = f.StageID
			}
		}
	}

	targetStage := defaultStageID
	if targetStage == "" && snap != nil && len(snap.Stages) > 0 {
		targetStage = snap.Stages[0].ID
	}

	sentCount := 0

	for _, sid := range sceneIDs {
		if !r.isGenCurrent(gen) {
			return sentCount, false
		}
		if err := r.ws.SendOpNoWait("scene.apply", map[string]any{
			"id":      sid,
			"stageId": targetStage,
		}); err != nil {
			r.reportError(err.Error())
			return sentCount, true
		}
		sentCount++
	}

	if len(changes) > 0 {
		type batch struct {
			stageID string
			ids     []string
			state   protocol.LightingState
			urgent  bool
		}
		var groups []batch
		r.mu.Lock()
		for id, rawSt := range changes {
			if len(knownFixtures) > 0 && !knownFixtures[id] {
				continue
			}
			sid := stageOf[id]
			if sid == "" {
				sid = targetStage
			}
			st := sanitizeLightingState(rawSt)
			prev, sent := r.lastSent[id]
			if sent && wireStatesEqual(prev, st) {
				continue
			}
			if !sent && !st.Enabled && snap != nil && !snapEnabled[id] {
				r.lastSent[id] = st
				continue
			}
			isUrgent := (sent && prev.Enabled != st.Enabled) || (!sent && st.Enabled)
			placed := false
			for gi := range groups {
				if groups[gi].stageID == sid && wireStatesEqual(groups[gi].state, st) {
					groups[gi].ids = append(groups[gi].ids, id)
					if isUrgent {
						groups[gi].urgent = true
					}
					placed = true
					break
				}
			}
			if !placed {
				groups = append(groups, batch{stageID: sid, ids: []string{id}, state: st, urgent: isUrgent})
			}
		}
		r.mu.Unlock()

		var ordered []batch
		for _, g := range groups {
			if g.urgent {
				ordered = append(ordered, g)
			}
		}
		for _, g := range groups {
			if !g.urgent {
				ordered = append(ordered, g)
			}
		}

		for _, g := range ordered {
			if !r.isGenCurrent(gen) {
				return sentCount, false
			}
			patch := stateToPatch(g.state)
			if err := r.ws.SendOpNoWait("fixture.patch", map[string]any{
				"stageId": g.stageID,
				"ids":     g.ids,
				"patch":   patch,
			}); err != nil {
				r.reportError(err.Error())
				return sentCount, true
			}
			r.mu.Lock()
			for _, id := range g.ids {
				r.lastSent[id] = g.state
			}
			r.dispatched++
			r.mu.Unlock()
			sentCount++
		}
	}

	if targetStage != "" {
		var toSend []GroupDelayAction
		r.mu.Lock()
		for kind, ticks := range groupDelays {
			if prev, ok := r.lastGroupDelay[kind]; !ok || prev != ticks {
				r.lastGroupDelay[kind] = ticks
				toSend = append(toSend, GroupDelayAction{StageID: targetStage, Kind: kind, Ticks: ticks})
			}
		}
		for kind, prev := range r.lastGroupDelay {
			if prev != 0 {
				if _, active := groupDelays[kind]; !active {
					r.lastGroupDelay[kind] = 0
					toSend = append(toSend, GroupDelayAction{StageID: targetStage, Kind: kind, Ticks: 0})
				}
			}
		}
		r.mu.Unlock()
		for _, a := range toSend {
			if !r.isGenCurrent(gen) {
				return sentCount, false
			}
			if err := r.ws.SendOpNoWait("controller.groupDelay", map[string]any{
				"stageId": a.StageID,
				"kind":    a.Kind,
				"ticks":   clampInt(a.Ticks, 0, 40),
			}); err != nil {
				r.reportError(err.Error())
				return sentCount, true
			}
			sentCount++
		}
	}
	return sentCount, false
}

func stateToPatch(raw protocol.LightingState) map[string]any {
	s := sanitizeLightingState(raw)
	return map[string]any{
		"enabled":      s.Enabled,
		"instant":      true,
		"color":        s.Color & 0xFFFFFF,
		"intensity":    s.Intensity,
		"pan":          s.Pan,
		"tilt":         s.Tilt,
		"angle":        s.Angle,
		"length":       s.Length,
		"beamCount":    s.BeamCount,
		"fanAngle":     s.FanAngle,
		"fanRoll":      s.FanRoll,
		"thickness":    s.Thickness,
		"laserSheet":   s.LaserSheet,
		"followTarget": s.FollowTarget,
		"effect": map[string]any{
			"movement":         s.Effect.Movement,
			"amplitude":        s.Effect.Amplitude,
			"freq":             s.Effect.Freq,
			"rotateSpeed":      s.Effect.RotateSpeed,
			"colorMode":        s.Effect.ColorMode,
			"hsvSpeed":         s.Effect.HsvSpeed,
			"phase":            s.Effect.Phase,
			"saturation":       s.Effect.Saturation,
			"value":            s.Effect.Value,
			"strobe":           s.Effect.Strobe,
			"strobeTicks":      s.Effect.StrobeTicks,
			"breathe":          s.Effect.Breathe,
			"breathePeriod":    s.Effect.BreathePeriod,
			"flow":             s.Effect.Flow,
			"flowDirection":    s.Effect.FlowDirection,
			"flowSpeed":        s.Effect.FlowSpeed,
			"flowWidth":        s.Effect.FlowWidth,
			"flowGap":          s.Effect.FlowGap,
		},
	}
}
