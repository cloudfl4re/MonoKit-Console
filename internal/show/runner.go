package show

import (
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"monokit-console/internal/protocol"
)

type runnerTransport interface {
	Snapshot() *protocol.Snapshot
	Status() protocol.ConnectionStatus
	SessionGen() uint64
	SendOpNoWait(op string, data any) error
}

type batchTransport interface {
	SupportsPatchBatch() bool
	BatchFallbackCount() uint64
	SendOpNoWaitBatch(op string, data any) error
}

var _ runnerTransport = (*protocol.WsClient)(nil)
var _ batchTransport = (*protocol.WsClient)(nil)

type stageKindKey struct {
	stageID string
	kind    string
}

type RunnerCallbacks struct {
	OnState func(PlaybackState)
	OnFrame func(ShowFrameEvent)
	OnError func(string)
}

type Runner struct {
	ws runnerTransport
	cb RunnerCallbacks

	mu               sync.Mutex
	prepared         *PreparedShow
	playing          bool
	liveSync         bool
	timeMs           int64
	playStartMono    time.Time
	playStartOffset  int64
	lastTriggerMs    int64
	pyroMu           sync.Mutex
	lastPyroMs       int64
	pyroSource       *PreparedShow
	pyroSession         uint64
	activePyroHolds     map[string]map[string]any
	reportedUnboundPyro bool
	dispatched       int64
	dispatchGen      uint64
	lastEval         map[string]protocol.LightingState
	lastEvalStaggers map[string]int
	lastSent         map[string]protocol.LightingState
	lastGroupDelay   map[stageKindKey]int
	triggeredScene   map[string]bool
	lastSessionGen   uint64
	lastBatchFailGen uint64
	rrCursor         int
	lastErrAt        time.Time
	closeOnce        sync.Once
	closeCh          chan struct{}
	dispatchWake     chan struct{}
	pendingGen       uint64
	pendingStageID   string
	pendingScenes    []string
	pendingDelays    map[string]int
	pendingStaggers  map[string]int
	pendingDelaysSet bool
	pendingStates    map[string]protocol.LightingState
	pendingStep      map[string]bool
	pendingSnap      bool
	pendingUrgent    bool
	stopCh           chan struct{}
}

func NewRunner(ws *protocol.WsClient, cb RunnerCallbacks) *Runner {
	var transport runnerTransport
	if ws != nil {
		transport = ws
	}
	return newRunnerWithTransport(transport, cb)
}

func newRunnerWithTransport(ws runnerTransport, cb RunnerCallbacks) *Runner {
	r := &Runner{
		ws:               ws,
		cb:               cb,
		liveSync:         true,
		activePyroHolds:  make(map[string]map[string]any),
		lastEval:         make(map[string]protocol.LightingState),
		lastEvalStaggers: make(map[string]int),
		lastSent:         make(map[string]protocol.LightingState),
		lastGroupDelay:   make(map[stageKindKey]int),
		triggeredScene:   make(map[string]bool),
		closeCh:          make(chan struct{}),
		dispatchWake:     make(chan struct{}, 1),
		pendingDelays:    make(map[string]int),
		pendingStaggers:  make(map[string]int),
		pendingStates:    make(map[string]protocol.LightingState),
		pendingStep:      make(map[string]bool),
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
	r.pendingStaggers = make(map[string]int)
	r.pendingDelaysSet = false
	r.pendingStates = make(map[string]protocol.LightingState)
	r.pendingStep = make(map[string]bool)
	r.pendingSnap = false
	r.pendingUrgent = false
}

func cloneIntMap(src map[string]int) map[string]int {
	if len(src) == 0 {
		return make(map[string]int)
	}
	dst := make(map[string]int, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

func intMapsEqual(a, b map[string]int) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if bv, ok := b[k]; !ok || bv != v {
			return false
		}
	}
	return true
}

func hydratePreparedCopy(p *PreparedShow, snap *protocol.Snapshot) *PreparedShow {
	if p == nil || snap == nil || len(snap.Fixtures) == 0 {
		return p
	}
	cp := *p
	seqs := make(map[string]int, len(snap.Fixtures))
	kinds := make(map[string]string, len(p.FixtureKinds)+len(snap.Fixtures))
	for id, kind := range p.FixtureKinds {
		kinds[id] = kind
	}
	for _, f := range snap.Fixtures {
		seqs[f.ID] = f.Seq
		if f.Kind != "" {
			kinds[f.ID] = f.Kind
		}
	}
	cp.FixtureSeqs = seqs
	cp.FixtureKinds = kinds
	return &cp
}

func (r *Runner) LoadProject(proj ShowProject) CompileSummary {
	var snap *protocol.Snapshot
	if r.ws != nil {
		snap = r.ws.Snapshot()
	}
	p := hydratePreparedCopy(PrepareShow(WithPyroKinds(proj, snap)), snap)

	r.mu.Lock()
	prevPrepared := r.prepared
	prevTimeMs := r.timeMs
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
	metaChanged := prevPrepared == nil ||
		prevPrepared.ProjectID != p.ProjectID ||
		prevPrepared.DurationMs != p.DurationMs ||
		prevTimeMs != curMs
	if !wasPlaying {
		r.lastEval = make(map[string]protocol.LightingState)
		r.lastEvalStaggers = make(map[string]int)
		r.lastSent = make(map[string]protocol.LightingState)
		r.lastGroupDelay = make(map[stageKindKey]int)
		r.triggeredScene = make(map[string]bool)
	}
	r.mu.Unlock()

	if wasPlaying {
		states, gDelays, fStaggers := evaluatePreparedAtDetailed(p, curMs)
		r.mu.Lock()
		if r.dispatchGen == gen {
			r.lastEval = make(map[string]protocol.LightingState, len(states))
			for id, st := range states {
				r.lastEval[id] = st
			}
			r.lastEvalStaggers = cloneIntMap(fStaggers)
		}
		r.mu.Unlock()
		r.emitState()
		r.emitFrame(ShowFrameEvent{
			Reset:      false,
			Playing:    true,
			TimeMs:     curMs,
			Changes:    states,
			PyroActive: EvaluatePyroActiveAt(p, curMs),
			PyroCues:   EvaluatePyroCuesAt(p, curMs),
		})
		if live {
			r.dispatchLive(gen, p.StageID, nil, gDelays, fStaggers, true, states, nil, true, true)
		}
	} else if metaChanged {
		r.emitState()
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
		PyroEvents:   c.PyroEvents,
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
	r.pyroMu.Lock()
	r.mu.Lock()
	changed := r.liveSync != enabled
	r.liveSync = enabled
	curMs := r.timeMs
	if !enabled {
		r.clearPendingLocked()
	}
	r.mu.Unlock()
	if changed {
		r.lastPyroMs = curMs
		r.releasePyroLocked()
	}
	r.pyroMu.Unlock()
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
	var snap *protocol.Snapshot
	if r.ws != nil {
		snap = r.ws.Snapshot()
	}
	r.mu.Lock()
	p := hydratePreparedCopy(r.prepared, snap)
	if p == nil {
		r.mu.Unlock()
		return fmt.Errorf("no show loaded")
	}
	if r.playing {
		r.mu.Unlock()
		return nil
	}
	r.prepared = p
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
	r.lastEvalStaggers = make(map[string]int)
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[stageKindKey]int)
	r.triggeredScene = make(map[string]bool)
	for _, c := range p.SceneClips {
		if c.StartMs < startOffset {
			r.triggeredScene[c.ID] = true
		}
	}
	sceneIDs := r.collectSceneTriggersLocked(p, startOffset, startOffset)
	r.mu.Unlock()

	r.stepPyro(gen, p, startOffset, true)
	states, gDelays, fStaggers := evaluatePreparedAtDetailed(p, startOffset)

	r.mu.Lock()
	for id, st := range states {
		r.lastEval[id] = st
	}
	r.lastEvalStaggers = cloneIntMap(fStaggers)
	r.mu.Unlock()

	r.emitState()
	r.emitFrame(ShowFrameEvent{
		Reset:      true,
		Playing:    true,
		TimeMs:     startOffset,
		Changes:    states,
		PyroActive: EvaluatePyroActiveAt(p, startOffset),
		PyroCues:   EvaluatePyroCuesAt(p, startOffset),
	})

	if live {
		r.dispatchLive(gen, p.StageID, sceneIDs, gDelays, fStaggers, true, states, nil, true, true)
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

	r.resetPyro(pausedMs)
	if !wasPlaying {
		return
	}

	r.emitState()
	r.emitFrame(ShowFrameEvent{
		Reset:      false,
		Playing:    false,
		TimeMs:     pausedMs,
		PyroActive: EvaluatePyroActiveAt(p, pausedMs),
		PyroCues:   EvaluatePyroCuesAt(p, pausedMs),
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
			r.dispatchLive(gen, p.StageID, nil, nil, nil, false, frozen, nil, true, true)
		}
	}
}

func (r *Runner) UnloadIfProject(projectID string) bool {
	r.mu.Lock()
	matches := r.prepared != nil && r.prepared.ProjectID == projectID
	r.mu.Unlock()
	if !matches {
		return false
	}
	r.Stop()
	r.mu.Lock()
	if r.prepared != nil && r.prepared.ProjectID == projectID {
		r.prepared = nil
	}
	r.mu.Unlock()
	r.emitState()
	return true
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
	var resetDelays []GroupDelayAction
	for key, ticks := range r.lastGroupDelay {
		if ticks != 0 && key.stageID != "" && key.kind != "" {
			resetDelays = append(resetDelays, GroupDelayAction{StageID: key.stageID, Kind: key.kind, Ticks: 0})
		}
	}
	r.timeMs = 0
	r.lastEval = make(map[string]protocol.LightingState)
	r.lastEvalStaggers = make(map[string]int)
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[stageKindKey]int)
	r.triggeredScene = make(map[string]bool)
	r.mu.Unlock()

	r.resetPyro(0)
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

	if live && len(resetDelays) > 0 {
		r.resetGroupDelays(resetDelays)
	}
	if live && len(idSet) > 0 {
		ids := make([]string, 0, len(idSet))
		for id := range idSet {
			ids = append(ids, id)
		}
		r.BlackoutFixtures(ids)
	}
}

func (r *Runner) resetGroupDelays(actions []GroupDelayAction) {
	if r.ws == nil || len(actions) == 0 || r.ws.Status().WsState != "connected" {
		return
	}
	snap := r.ws.Snapshot()
	sort.Slice(actions, func(i, j int) bool {
		if actions[i].StageID != actions[j].StageID {
			return actions[i].StageID < actions[j].StageID
		}
		return actions[i].Kind < actions[j].Kind
	})
	go func() {
		for _, a := range actions {
			if serverControlsStage(snap, a.StageID) {
				continue
			}
			if err := r.ws.SendOpNoWait("controller.groupDelay", map[string]any{
				"stageId": a.StageID,
				"kind":    a.Kind,
				"ticks":   0,
			}); err != nil {
				r.reportError(err.Error())
				return
			}
		}
	}()
}

func (r *Runner) SeekTo(timeMs int64) {
	var snap *protocol.Snapshot
	if r.ws != nil {
		snap = r.ws.Snapshot()
	}
	r.mu.Lock()
	p := hydratePreparedCopy(r.prepared, snap)
	r.prepared = p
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
	r.lastEvalStaggers = make(map[string]int)
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[stageKindKey]int)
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

	r.resetPyro(timeMs)
	if p != nil {
		states, gDelays, fStaggers := evaluatePreparedAtDetailed(p, timeMs)
		r.mu.Lock()
		for id, st := range states {
			r.lastEval[id] = st
		}
		r.lastEvalStaggers = cloneIntMap(fStaggers)
		r.mu.Unlock()
		r.emitFrame(ShowFrameEvent{
			Reset:      true,
			Playing:    wasPlaying,
			TimeMs:     timeMs,
			Changes:    states,
			PyroActive: EvaluatePyroActiveAt(p, timeMs),
			PyroCues:   EvaluatePyroCuesAt(p, timeMs),
		})
		if wasPlaying && live {
			r.dispatchLive(gen, p.StageID, sceneIDs, gDelays, fStaggers, true, states, nil, true, true)
		}
	}
	r.emitState()
	if wasPlaying && p != nil {
		go r.loop(newStopCh, gen)
	}
}

func (r *Runner) Nudge(deltaMs int64) int64 {
	r.pyroMu.Lock()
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

	r.lastPyroMs = targetMs
	r.releasePyroLocked()
	r.pyroMu.Unlock()
	if p != nil {
		states, gDelays, fStaggers := evaluatePreparedAtDetailed(p, targetMs)
		changed := make(map[string]protocol.LightingState)
		staggersChanged := false
		r.mu.Lock()
		if r.dispatchGen == gen {
			for id, next := range states {
				if prev, ok := r.lastEval[id]; !ok || !statesEqual(prev, next) {
					r.lastEval[id] = next
					changed[id] = next
				}
			}
			if !intMapsEqual(r.lastEvalStaggers, fStaggers) {
				r.lastEvalStaggers = cloneIntMap(fStaggers)
				staggersChanged = true
			}
		}
		r.mu.Unlock()

		r.emitFrame(ShowFrameEvent{
			Reset:      true,
			Playing:    wasPlaying,
			TimeMs:     targetMs,
			Changes:    states,
			PyroActive: EvaluatePyroActiveAt(p, targetMs),
			PyroCues:   EvaluatePyroCuesAt(p, targetMs),
		})
		if wasPlaying && live && (len(sceneIDs) > 0 || len(changed) > 0 || staggersChanged) {
			r.dispatchLive(gen, p.StageID, sceneIDs, gDelays, fStaggers, true, changed, nil, true, true)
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
		if known[id] && !serverControlsStage(snap, stageOf[id]) {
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
	var snap *protocol.Snapshot
	if r.ws != nil {
		snap = r.ws.Snapshot()
	}
	r.mu.Lock()
	if sessionGen == r.lastSessionGen {
		r.mu.Unlock()
		return
	}
	r.lastSessionGen = sessionGen
	r.lastSent = make(map[string]protocol.LightingState)
	r.lastGroupDelay = make(map[stageKindKey]int)
	r.lastEvalStaggers = make(map[string]int)
	playing := r.playing
	live := r.liveSync
	p := hydratePreparedCopy(r.prepared, snap)
	r.prepared = p
	curMs := r.timeMs
	gen := r.dispatchGen
	r.mu.Unlock()

	if playing && live && p != nil {
		states, gDelays, fStaggers := evaluatePreparedAtDetailed(p, curMs)
		r.mu.Lock()
		if r.dispatchGen == gen {
			r.lastEvalStaggers = cloneIntMap(fStaggers)
		}
		r.mu.Unlock()
		r.dispatchLive(gen, p.StageID, nil, gDelays, fStaggers, true, states, nil, true, true)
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
	var lastFrameEmit time.Time
	pendingFrameChanges := make(map[string]protocol.LightingState)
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

			r.stepPyro(gen, p, elapsed, false)
			states, gDelays, fStaggers, stepInstant := evaluatePreparedAtWithMeta(p, elapsed, prevMs)

			changed := make(map[string]protocol.LightingState)
			staggersChanged := false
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
			if !intMapsEqual(r.lastEvalStaggers, fStaggers) {
				r.lastEvalStaggers = cloneIntMap(fStaggers)
				staggersChanged = true
			}
			r.mu.Unlock()

			for id, next := range changed {
				pendingFrameChanges[id] = next
			}

			now := time.Now()
			hasPendingChanges := len(pendingFrameChanges) > 0
			shouldEmitFrame := finished ||
				len(stepInstant) > 0 ||
				(hasPendingChanges && (lastFrameEmit.IsZero() || now.Sub(lastFrameEmit) >= 25*time.Millisecond)) ||
				now.Sub(lastTimeBroadcast) >= 40*time.Millisecond
			if shouldEmitFrame {
				lastTimeBroadcast = now
				lastFrameEmit = now
				var frameChanges map[string]protocol.LightingState
				if hasPendingChanges {
					frameChanges = pendingFrameChanges
					pendingFrameChanges = make(map[string]protocol.LightingState)
				}
				r.emitFrame(ShowFrameEvent{
					Reset:      false,
					Playing:    !finished,
					TimeMs:     elapsed,
					Changes:    frameChanges,
					PyroActive: EvaluatePyroActiveAt(p, elapsed),
					PyroCues:   EvaluatePyroCuesAt(p, elapsed),
				})
			}

			if live && (len(sceneIDs) > 0 || len(changed) > 0 || staggersChanged) {
				r.dispatchLive(gen, stageID, sceneIDs, gDelays, fStaggers, true, changed, stepInstant, false, staggersChanged)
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
	fixtureStaggers map[string]int,
	reconcileDelays bool,
	changes map[string]protocol.LightingState,
	stepInstant map[string]bool,
	snap bool,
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
	if reconcileDelays {
		r.pendingDelays = cloneIntMap(groupDelays)
		r.pendingStaggers = cloneIntMap(fixtureStaggers)
		r.pendingDelaysSet = true
	}
	for id, st := range changes {
		r.pendingStates[id] = st
		isStep := stepInstant != nil && stepInstant[id]
		if isStep {
			r.pendingStep[id] = true
		}
		if !urgent {
			prev, ok := r.lastSent[id]
			if shouldSnapTransition(prev, ok, st, isStep) {
				urgent = true
			}
		}
	}
	if snap {
		r.pendingSnap = true
		urgent = true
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

func (r *Runner) supportsBatch() bool {
	if bt, ok := r.ws.(batchTransport); ok {
		return bt.SupportsPatchBatch()
	}
	return false
}

func (r *Runner) dispatchLoop() {
	var lastSendAt time.Time
	lastFailed := false
	for {
		select {
		case <-r.closeCh:
			return
		case <-r.dispatchWake:
		}

		for {
			r.mu.Lock()
			hasWork := len(r.pendingScenes) > 0 || r.pendingDelaysSet || len(r.pendingStates) > 0
			urgent := r.pendingUrgent
			r.mu.Unlock()
			if !hasWork {
				break
			}

			if !lastSendAt.IsZero() {
				interval := 33 * time.Millisecond
				if lastFailed {
					interval = 200 * time.Millisecond
				} else if urgent {
					interval = 15 * time.Millisecond
				} else if !r.supportsBatch() {
					interval = 40 * time.Millisecond
				}
				deadline := lastSendAt.Add(interval)
				for {
					wait := time.Until(deadline)
					if wait <= 0 {
						break
					}
					timer := time.NewTimer(wait)
					if lastFailed || urgent {
						select {
						case <-r.closeCh:
							timer.Stop()
							return
						case <-timer.C:
						}
						break
					}
					select {
					case <-r.closeCh:
						timer.Stop()
						return
					case <-r.dispatchWake:
						timer.Stop()
						r.mu.Lock()
						nowUrgent := r.pendingUrgent
						r.mu.Unlock()
						if nowUrgent {
							urgent = true
							deadline = lastSendAt.Add(15 * time.Millisecond)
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
			staggers := r.pendingStaggers
			reconcileDelays := r.pendingDelaysSet
			states := r.pendingStates
			stepMap := r.pendingStep
			snap := r.pendingSnap
			r.clearPendingLocked()
			r.mu.Unlock()

			if !r.isGenCurrent(gen) {
				continue
			}
			sentCount, hadErr := r.flushPending(gen, stageID, scenes, delays, staggers, reconcileDelays, states, stepMap, snap)
			lastFailed = hadErr
			if sentCount > 0 || hadErr {
				lastSendAt = time.Now()
			}
		}
	}
}

func serverControlsStage(snap *protocol.Snapshot, stageID string) bool {
	if snap != nil && stageID != "" {
		for _, show := range snap.Shows {
			if show.StageID == stageID && show.Status != "stopped" {
				return true
			}
		}
	}
	return false
}

func (r *Runner) flushPending(
	gen uint64,
	defaultStageID string,
	sceneIDs []string,
	groupDelays map[string]int,
	fixtureStaggers map[string]int,
	reconcileDelays bool,
	changes map[string]protocol.LightingState,
	stepMap map[string]bool,
	forceSnap bool,
) (int, bool) {
	if r.ws == nil || r.ws.Status().WsState != "connected" {
		return 0, false
	}
	curSessionGen := r.ws.SessionGen()
	bt, hasBatchIface := r.ws.(batchTransport)
	canBatch := hasBatchIface && bt.SupportsPatchBatch()
	var batchFailGen uint64
	if hasBatchIface {
		batchFailGen = bt.BatchFallbackCount()
	}

	r.mu.Lock()
	if curSessionGen != 0 && curSessionGen != r.lastSessionGen {
		r.lastSent = make(map[string]protocol.LightingState)
		r.lastGroupDelay = make(map[stageKindKey]int)
		r.lastSessionGen = curSessionGen
		r.lastBatchFailGen = batchFailGen
	} else if batchFailGen != r.lastBatchFailGen {
		r.lastBatchFailGen = batchFailGen
		r.lastSent = make(map[string]protocol.LightingState)
		for id, st := range r.lastEval {
			if _, ok := changes[id]; !ok {
				changes[id] = st
			}
		}
	}
	prepared := r.prepared
	r.mu.Unlock()

	snap := r.ws.Snapshot()
	validStages := make(map[string]bool)
	knownFixtures := make(map[string]bool)
	snapEnabled := make(map[string]bool)
	stageOf := make(map[string]string)
	kindOf := make(map[string]string)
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
			if f.Kind != "" {
				kindOf[f.ID] = f.Kind
			}
		}
	}

	targetStage := defaultStageID
	if targetStage != "" && len(validStages) > 0 && !validStages[targetStage] {
		targetStage = ""
	}
	if targetStage == "" && snap != nil && len(snap.Stages) > 0 {
		targetStage = snap.Stages[0].ID
	}

	sentCount := 0

	if targetStage != "" && !serverControlsStage(snap, targetStage) {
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
	}

	if reconcileDelays {
		desiredDelays := make(map[stageKindKey]int)
		resolvedKinds := make(map[string]bool)
		for id, ticks := range fixtureStaggers {
			if ticks <= 0 {
				continue
			}
			if len(knownFixtures) > 0 && !knownFixtures[id] {
				continue
			}
			sid := stageOf[id]
			if sid == "" {
				sid = targetStage
			}
			kind := kindOf[id]
			if kind == "" && prepared != nil {
				kind = prepared.FixtureKinds[id]
			}
			if sid == "" || kind == "" || serverControlsStage(snap, sid) {
				continue
			}
			key := stageKindKey{stageID: sid, kind: kind}
			resolvedKinds[kind] = true
			if ticks > desiredDelays[key] {
				desiredDelays[key] = ticks
			}
		}
		if targetStage != "" && !serverControlsStage(snap, targetStage) {
			for kind, ticks := range groupDelays {
				if kind == "" || ticks <= 0 || resolvedKinds[kind] {
					continue
				}
				key := stageKindKey{stageID: targetStage, kind: kind}
				if _, exists := desiredDelays[key]; !exists {
					desiredDelays[key] = ticks
				}
			}
		}

		touched := make(map[stageKindKey]struct{}, len(desiredDelays))
		for key := range desiredDelays {
			touched[key] = struct{}{}
		}
		if prepared != nil {
			for id := range prepared.Initial {
				if len(knownFixtures) > 0 && !knownFixtures[id] {
					continue
				}
				sid := stageOf[id]
				if sid == "" {
					sid = targetStage
				}
				kind := kindOf[id]
				if kind == "" {
					kind = prepared.FixtureKinds[id]
				}
				if sid != "" && kind != "" && !serverControlsStage(snap, sid) {
					touched[stageKindKey{stageID: sid, kind: kind}] = struct{}{}
				}
			}
		}

		var toSend []GroupDelayAction
		r.mu.Lock()
		for key := range r.lastGroupDelay {
			if key.stageID != "" && key.kind != "" && !serverControlsStage(snap, key.stageID) {
				touched[key] = struct{}{}
			}
		}
		for key := range touched {
			want := clampInt(desiredDelays[key], 0, 40)
			if prev, known := r.lastGroupDelay[key]; known {
				if prev != want {
					toSend = append(toSend, GroupDelayAction{StageID: key.stageID, Kind: key.kind, Ticks: want})
				}
				continue
			}
			serverDelay := 0
			if snap != nil && snap.StageControllers != nil {
				if ctrlMap := snap.StageControllers[key.stageID]; ctrlMap != nil {
					if ctrl, ok := ctrlMap[key.kind]; ok {
						serverDelay = ctrl.GroupDelay
					}
				}
			}
			if serverDelay == want {
				r.lastGroupDelay[key] = want
			} else {
				toSend = append(toSend, GroupDelayAction{StageID: key.stageID, Kind: key.kind, Ticks: want})
			}
		}
		r.mu.Unlock()

		sort.Slice(toSend, func(i, j int) bool {
			if toSend[i].StageID != toSend[j].StageID {
				return toSend[i].StageID < toSend[j].StageID
			}
			return toSend[i].Kind < toSend[j].Kind
		})

		for _, a := range toSend {
			if !r.isGenCurrent(gen) {
				return sentCount, false
			}
			ticks := clampInt(a.Ticks, 0, 40)
			if err := r.ws.SendOpNoWait("controller.groupDelay", map[string]any{
				"stageId": a.StageID,
				"kind":    a.Kind,
				"ticks":   ticks,
			}); err != nil {
				r.reportError(err.Error())
				return sentCount, true
			}
			r.mu.Lock()
			if r.dispatchGen == gen {
				r.lastGroupDelay[stageKindKey{stageID: a.StageID, kind: a.Kind}] = ticks
			}
			r.mu.Unlock()
			sentCount++
		}
	}

	if len(changes) > 0 {
		type batch struct {
			stageID  string
			ids      []string
			prevs    []protocol.LightingState
			hasPrevs []bool
			state    protocol.LightingState
			instant  bool
			urgent   bool
		}
		useMicroCluster := !canBatch && len(changes) > 12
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
			if serverControlsStage(snap, sid) {
				continue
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
			isStep := stepMap != nil && stepMap[id]
			isInstant := forceSnap || shouldSnapTransition(prev, sent, st, isStep)
			isUrgent := isInstant || (sent && prev.Enabled != st.Enabled) || (!sent && st.Enabled)
			groupState := st
			if useMicroCluster && !isUrgent {
				groupState = quantizeStateForCluster(st)
				if sent && wireStatesEqual(prev, groupState) {
					continue
				}
			}
			placed := false
			for gi := range groups {
				if groups[gi].stageID == sid && groups[gi].instant == isInstant && wireStatesEqual(groups[gi].state, groupState) {
					groups[gi].ids = append(groups[gi].ids, id)
					groups[gi].prevs = append(groups[gi].prevs, prev)
					groups[gi].hasPrevs = append(groups[gi].hasPrevs, sent)
					if isUrgent {
						groups[gi].urgent = true
					}
					placed = true
					break
				}
			}
			if !placed {
				groups = append(groups, batch{
					stageID:  sid,
					ids:      []string{id},
					prevs:    []protocol.LightingState{prev},
					hasPrevs: []bool{sent},
					state:    groupState,
					instant:  isInstant,
					urgent:   isUrgent,
				})
			}
		}
		r.mu.Unlock()

		var urgentGroups []batch
		var smoothGroups []batch
		for _, g := range groups {
			sort.Strings(g.ids)
			if g.urgent {
				urgentGroups = append(urgentGroups, g)
			} else {
				smoothGroups = append(smoothGroups, g)
			}
		}
		sort.Slice(urgentGroups, func(i, j int) bool { return urgentGroups[i].ids[0] < urgentGroups[j].ids[0] })
		sort.Slice(smoothGroups, func(i, j int) bool { return smoothGroups[i].ids[0] < smoothGroups[j].ids[0] })

		// Fast path: send all groups per stage atomically in a single fixture.patchBatch frame.
		if canBatch && len(urgentGroups)+len(smoothGroups) > 1 {
			allOrdered := append(urgentGroups, smoothGroups...)
			byStage := make(map[string][]batch)
			var stageOrder []string
			for _, g := range allOrdered {
				if _, ok := byStage[g.stageID]; !ok {
					stageOrder = append(stageOrder, g.stageID)
				}
				byStage[g.stageID] = append(byStage[g.stageID], g)
			}
			sort.Strings(stageOrder)
			for _, sid := range stageOrder {
				stageGroups := byStage[sid]
				for offset := 0; offset < len(stageGroups); offset += 128 {
					if !r.isGenCurrent(gen) {
						return sentCount, false
					}
					end := min(offset+128, len(stageGroups))
					chunk := stageGroups[offset:end]
					if len(chunk) == 1 {
						g := chunk[0]
						patch := buildGroupDeltaPatch(g.prevs, g.hasPrevs, g.state, g.instant, canBatch)
						sendFn := r.ws.SendOpNoWait
						if canBatch && !g.instant {
							sendFn = bt.SendOpNoWaitBatch
						}
						if err := sendFn("fixture.patch", map[string]any{
							"stageId": g.stageID,
							"ids":     g.ids,
							"patch":   patch,
						}); err != nil {
							r.reportError(err.Error())
							return sentCount, true
						}
					} else {
						entries := make([]map[string]any, len(chunk))
						for i, g := range chunk {
							entries[i] = map[string]any{
								"ids":   g.ids,
								"patch": buildGroupDeltaPatch(g.prevs, g.hasPrevs, g.state, g.instant, canBatch),
							}
						}
						if err := bt.SendOpNoWaitBatch("fixture.patchBatch", map[string]any{
							"stageId": sid,
							"entries": entries,
						}); err != nil {
							r.reportError(err.Error())
							return sentCount, true
						}
					}
					r.mu.Lock()
					for _, g := range chunk {
						for _, id := range g.ids {
							r.lastSent[id] = g.state
						}
					}
					r.dispatched++
					r.mu.Unlock()
					sentCount++
				}
			}
			return sentCount, false
		}

		// Single-group or legacy fallback path with fair round-robin + re-queueing.
		if len(smoothGroups) > 1 {
			r.mu.Lock()
			start := r.rrCursor % len(smoothGroups)
			r.mu.Unlock()
			rotated := make([]batch, 0, len(smoothGroups))
			rotated = append(rotated, smoothGroups[start:]...)
			rotated = append(rotated, smoothGroups[:start]...)
			smoothGroups = rotated
		}
		ordered := append(urgentGroups, smoothGroups...)
		const maxFallbackGroups = 8
		limit := len(ordered)
		if !canBatch && limit > maxFallbackGroups {
			limit = maxFallbackGroups
		}
		smoothSent := 0
		for idx := 0; idx < limit; idx++ {
			g := ordered[idx]
			if !r.isGenCurrent(gen) {
				return sentCount, false
			}
			patch := buildGroupDeltaPatch(g.prevs, g.hasPrevs, g.state, g.instant, canBatch)
			sendFn := r.ws.SendOpNoWait
			if canBatch && !g.instant {
				sendFn = bt.SendOpNoWaitBatch
			}
			if err := sendFn("fixture.patch", map[string]any{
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
			if !g.urgent {
				smoothSent++
			}
			sentCount++
		}
		if smoothSent > 0 {
			r.mu.Lock()
			r.rrCursor += smoothSent
			r.mu.Unlock()
		}
		if limit < len(ordered) {
			requeued := false
			r.mu.Lock()
			if r.dispatchGen == gen {
				if r.pendingGen != gen {
					r.clearPendingLocked()
					r.pendingGen = gen
					r.pendingStageID = defaultStageID
				}
				for _, g := range ordered[limit:] {
					for _, id := range g.ids {
						if _, newer := r.pendingStates[id]; !newer {
							r.pendingStates[id] = changes[id]
							if stepMap != nil && stepMap[id] {
								r.pendingStep[id] = true
							}
							requeued = true
						}
					}
				}
			}
			r.mu.Unlock()
			if requeued {
				select {
				case r.dispatchWake <- struct{}{}:
				default:
				}
			}
		}
	}
	return sentCount, false
}

func quantizeStateForCluster(s protocol.LightingState) protocol.LightingState {
	s.Intensity = math.Round(s.Intensity*50) / 50
	s.Pan = math.Round(s.Pan/1.5) * 1.5
	s.Tilt = math.Round(s.Tilt/1.5) * 1.5
	s.Angle = math.Round(s.Angle)
	s.Length = math.Round(s.Length)
	s.FanAngle = math.Round(s.FanAngle)
	s.FanRoll = math.Round(s.FanRoll)
	return sanitizeLightingState(s)
}

func buildGroupDeltaPatch(prevs []protocol.LightingState, hasPrevs []bool, rawNext protocol.LightingState, instant, stream bool) map[string]any {
	next := sanitizeLightingState(rawNext)
	for _, ok := range hasPrevs {
		if !ok {
			return stateToPatchWithFlags(next, instant, stream)
		}
	}
	if len(prevs) == 0 {
		return stateToPatchWithFlags(next, instant, stream)
	}
	patch := map[string]any{
		"instant": instant,
	}
	if !instant && stream {
		patch["stream"] = true
	}
	var eff map[string]any
	putEff := func(k string, v any) {
		if eff == nil {
			eff = make(map[string]any)
		}
		eff[k] = v
	}
	var (
		dEnabled, dColor, dIntensity, dPan, dTilt, dAngle, dLength       bool
		dBeamCount, dFanAngle, dFanRoll, dThickness, dLaserSheet, dFollow bool
		eMov, eAmp, eFreq, eRot, eColMode, eHsv, ePhase, eSat, eVal      bool
		eStrobe, eStrobeT, eBreathe, eBreatheP                           bool
		eFlow, eFlowDir, eFlowSpd, eFlowW, eFlowG                        bool
	)
	for _, p := range prevs {
		prev := sanitizeLightingState(p)
		if prev.Enabled != next.Enabled {
			dEnabled = true
		}
		if (prev.Color & 0xFFFFFF) != (next.Color & 0xFFFFFF) {
			dColor = true
		}
		if math.Abs(prev.Intensity-next.Intensity) > 1e-4 {
			dIntensity = true
		}
		if math.Abs(prev.Pan-next.Pan) > 1e-3 {
			dPan = true
		}
		if math.Abs(prev.Tilt-next.Tilt) > 1e-3 {
			dTilt = true
		}
		if math.Abs(prev.Angle-next.Angle) > 1e-3 {
			dAngle = true
		}
		if math.Abs(prev.Length-next.Length) > 1e-3 {
			dLength = true
		}
		if prev.BeamCount != next.BeamCount {
			dBeamCount = true
		}
		if math.Abs(prev.FanAngle-next.FanAngle) > 1e-3 {
			dFanAngle = true
		}
		if math.Abs(prev.FanRoll-next.FanRoll) > 1e-3 {
			dFanRoll = true
		}
		if math.Abs(prev.Thickness-next.Thickness) > 1e-4 {
			dThickness = true
		}
		if prev.LaserSheet != next.LaserSheet {
			dLaserSheet = true
		}
		if prev.FollowTarget != next.FollowTarget {
			dFollow = true
		}
		if prev.Effect.Movement != next.Effect.Movement {
			eMov = true
		}
		if math.Abs(prev.Effect.Amplitude-next.Effect.Amplitude) > 1e-3 {
			eAmp = true
		}
		if math.Abs(prev.Effect.Freq-next.Effect.Freq) > 1e-4 {
			eFreq = true
		}
		if math.Abs(prev.Effect.RotateSpeed-next.Effect.RotateSpeed) > 1e-3 {
			eRot = true
		}
		if prev.Effect.ColorMode != next.Effect.ColorMode {
			eColMode = true
		}
		if math.Abs(prev.Effect.HsvSpeed-next.Effect.HsvSpeed) > 1e-3 {
			eHsv = true
		}
		if math.Abs(prev.Effect.Phase-next.Effect.Phase) > 1e-3 {
			ePhase = true
		}
		if math.Abs(prev.Effect.Saturation-next.Effect.Saturation) > 1e-4 {
			eSat = true
		}
		if math.Abs(prev.Effect.Value-next.Effect.Value) > 1e-4 {
			eVal = true
		}
		if prev.Effect.Strobe != next.Effect.Strobe {
			eStrobe = true
		}
		if prev.Effect.StrobeTicks != next.Effect.StrobeTicks {
			eStrobeT = true
		}
		if prev.Effect.Breathe != next.Effect.Breathe {
			eBreathe = true
		}
		if math.Abs(prev.Effect.BreathePeriod-next.Effect.BreathePeriod) > 1e-3 {
			eBreatheP = true
		}
		if prev.Effect.Flow != next.Effect.Flow {
			eFlow = true
		}
		if prev.Effect.FlowDirection != next.Effect.FlowDirection {
			eFlowDir = true
		}
		if math.Abs(prev.Effect.FlowSpeed-next.Effect.FlowSpeed) > 1e-3 {
			eFlowSpd = true
		}
		if math.Abs(prev.Effect.FlowWidth-next.Effect.FlowWidth) > 1e-3 {
			eFlowW = true
		}
		if math.Abs(prev.Effect.FlowGap-next.Effect.FlowGap) > 1e-3 {
			eFlowG = true
		}
	}
	if dEnabled {
		patch["enabled"] = next.Enabled
	}
	if dColor {
		patch["color"] = next.Color & 0xFFFFFF
	}
	if dIntensity {
		patch["intensity"] = next.Intensity
	}
	if dPan {
		patch["pan"] = next.Pan
	}
	if dTilt {
		patch["tilt"] = next.Tilt
	}
	if dAngle {
		patch["angle"] = next.Angle
	}
	if dLength {
		patch["length"] = next.Length
	}
	if dBeamCount {
		patch["beamCount"] = next.BeamCount
	}
	if dFanAngle {
		patch["fanAngle"] = next.FanAngle
	}
	if dFanRoll {
		patch["fanRoll"] = next.FanRoll
	}
	if dThickness {
		patch["thickness"] = next.Thickness
	}
	if dLaserSheet {
		patch["laserSheet"] = next.LaserSheet
	}
	if dFollow {
		patch["followTarget"] = next.FollowTarget
	}
	if eMov {
		putEff("movement", next.Effect.Movement)
	}
	if eAmp {
		putEff("amplitude", next.Effect.Amplitude)
	}
	if eFreq {
		putEff("freq", next.Effect.Freq)
	}
	if eRot {
		putEff("rotateSpeed", next.Effect.RotateSpeed)
	}
	if eColMode {
		putEff("colorMode", next.Effect.ColorMode)
	}
	if eHsv {
		putEff("hsvSpeed", next.Effect.HsvSpeed)
	}
	if ePhase {
		putEff("phase", next.Effect.Phase)
	}
	if eSat {
		putEff("saturation", next.Effect.Saturation)
	}
	if eVal {
		putEff("value", next.Effect.Value)
	}
	if eStrobe {
		putEff("strobe", next.Effect.Strobe)
	}
	if eStrobeT {
		putEff("strobeTicks", next.Effect.StrobeTicks)
	}
	if eBreathe {
		putEff("breathe", next.Effect.Breathe)
	}
	if eBreatheP {
		putEff("breathePeriod", next.Effect.BreathePeriod)
	}
	if eFlow {
		putEff("flow", next.Effect.Flow)
	}
	if eFlowDir {
		putEff("flowDirection", next.Effect.FlowDirection)
	}
	if eFlowSpd {
		putEff("flowSpeed", next.Effect.FlowSpeed)
	}
	if eFlowW {
		putEff("flowWidth", next.Effect.FlowWidth)
	}
	if eFlowG {
		putEff("flowGap", next.Effect.FlowGap)
	}
	if eff != nil {
		patch["effect"] = eff
	}
	return patch
}

func stateToPatch(raw protocol.LightingState) map[string]any {
	return stateToPatchWithFlags(raw, true, false)
}

func stateToPatchWithFlags(raw protocol.LightingState, instant, stream bool) map[string]any {
	s := sanitizeLightingState(raw)
	patch := map[string]any{
		"enabled":      s.Enabled,
		"instant":      instant,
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
			"movement":      s.Effect.Movement,
			"amplitude":     s.Effect.Amplitude,
			"freq":          s.Effect.Freq,
			"rotateSpeed":   s.Effect.RotateSpeed,
			"colorMode":     s.Effect.ColorMode,
			"hsvSpeed":      s.Effect.HsvSpeed,
			"phase":         s.Effect.Phase,
			"saturation":    s.Effect.Saturation,
			"value":         s.Effect.Value,
			"strobe":        s.Effect.Strobe,
			"strobeTicks":   s.Effect.StrobeTicks,
			"breathe":       s.Effect.Breathe,
			"breathePeriod": s.Effect.BreathePeriod,
			"flow":          s.Effect.Flow,
			"flowDirection": s.Effect.FlowDirection,
			"flowSpeed":     s.Effect.FlowSpeed,
			"flowWidth":     s.Effect.FlowWidth,
			"flowGap":       s.Effect.FlowGap,
		},
	}
	if !instant && stream {
		patch["stream"] = true
	}
	return patch
}
