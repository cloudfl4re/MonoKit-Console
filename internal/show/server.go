package show

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"sort"

	"monokit-console/internal/protocol"
)

type serverHeader struct {
	Format      string   `json:"format"`
	ID          string   `json:"id"`
	StageID     string   `json:"stageId"`
	Name        string   `json:"name"`
	DurationMs  int64    `json:"durationMs"`
	StepMs      int      `json:"stepMs,omitempty"`
	Fixtures    []string `json:"fixtures"`
	PyroDevices []string `json:"pyroDevices,omitempty"`
}

type serverCue struct {
	TimeMs      int64          `json:"t"`
	SceneID     string         `json:"sceneId,omitempty"`
	Targets     []int          `json:"targets,omitempty"`
	Delay       int            `json:"delay,omitempty"`
	Patch       map[string]any `json:"patch,omitempty"`
	PyroTargets []int          `json:"pyroTargets,omitempty"`
	PyroAction  string         `json:"pyroAction,omitempty"`
	PyroPatch   map[string]any `json:"pyroPatch,omitempty"`
}

func CompileForServer(ctx context.Context, proj ShowProject, snapshot *protocol.Snapshot) ([]byte, error) {
	if proj.StageID == "" || proj.ID == "" || snapshot == nil {
		return nil, fmt.Errorf("请连接服务器并选择舞台")
	}
	const maxDuration = 6 * 60 * 60 * 1000
	if proj.DurationMs <= 0 || proj.DurationMs > maxDuration {
		return nil, fmt.Errorf("演出时长须在 6 小时以内")
	}
	for _, clip := range proj.Clips {
		if clip.StartMs < 0 || clip.DurationMs < 0 || clip.DurationMs > maxDuration || clip.StartMs > maxDuration-clip.DurationMs {
			return nil, fmt.Errorf("片段时间超出演出范围")
		}
	}

	prepared := PrepareShow(WithPyroKinds(proj, snapshot))
	prepared.FixtureSeqs = make(map[string]int)
	for _, fixture := range snapshot.Fixtures {
		if fixture.StageID == proj.StageID {
			prepared.FixtureSeqs[fixture.ID] = fixture.Seq
			prepared.FixtureKinds[fixture.ID] = fixture.Kind
		}
	}
	ids := make([]string, 0, len(prepared.Initial))
	for id := range prepared.Initial {
		if _, ok := prepared.FixtureSeqs[id]; !ok {
			return nil, fmt.Errorf("灯具 %s 不在当前舞台，请检查轨道绑定", id)
		}
		ids = append(ids, id)
	}
	pyroIDs := prepared.PyroDeviceIDs
	if len(ids) == 0 && len(prepared.SceneClips) == 0 && len(pyroIDs) == 0 {
		return nil, fmt.Errorf("演出没有灯具、场景或烟火设备")
	}
	sort.Strings(ids)
	pyroIndices := make(map[string]int, len(snapshot.PyroDevices))
	unboundPyro := make(map[string]bool)
	for _, device := range snapshot.PyroDevices {
		if device.StageID == proj.StageID {
			pyroIndices[device.ID] = -1
		} else if device.StageID == "" {
			unboundPyro[device.ID] = true
		}
	}
	for idx, id := range pyroIDs {
		if _, ok := pyroIndices[id]; !ok {
			if unboundPyro[id] {
				return nil, fmt.Errorf("烟火设备 %s 尚未绑定舞台（旧版烟火数据），请先在游戏内使用烟火绑定器绑定舞台后再上传", id)
			}
			return nil, fmt.Errorf("烟火设备 %s 不在当前舞台，请检查轨道绑定", id)
		}
		pyroIndices[id] = idx
	}

	var timed []serverCue
	for _, scene := range prepared.SceneClips {
		timed = append(timed, serverCue{TimeMs: scene.StartMs, SceneID: scene.SceneID})
	}
	for _, batch := range BatchPyroEvents(prepared.PyroEvents) {
		targets := make([]int, len(batch.DeviceIDs))
		for i, id := range batch.DeviceIDs {
			targets[i] = pyroIndices[id]
		}
		timed = append(timed, serverCue{
			TimeMs: batch.TimeMs, PyroTargets: targets, PyroAction: batch.Action, PyroPatch: batch.Patch,
		})
	}
	sort.SliceStable(timed, func(i, j int) bool { return timed[i].TimeMs < timed[j].TimeMs })

	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	write := func(value any) error {
		payload, err := json.Marshal(value)
		if err != nil {
			return err
		}
		if len(payload) > 256<<10 || buf.Len() > 16<<20 {
			return fmt.Errorf("编译数据过大，请缩短演出或减少轨道")
		}
		if err := binary.Write(zw, binary.BigEndian, uint32(len(payload))); err != nil {
			return err
		}
		_, err = zw.Write(payload)
		return err
	}
	step := int64(proj.StepMs)
	if step <= 0 {
		step = 50
	}
	step = max(10, step)
	headerStep := int(step)
	if len(ids) == 0 {
		step = prepared.DurationMs
	}
	header := serverHeader{
		Format: "monokit-stage-v1", ID: proj.ID, StageID: proj.StageID, Name: proj.Name,
		DurationMs: prepared.DurationMs, StepMs: headerStep, Fixtures: ids, PyroDevices: pyroIDs,
	}
	if err := write(header); err != nil {
		return nil, err
	}

	type stateGroupKey struct {
		state   protocol.LightingState
		instant bool
	}

	prev := make(map[string]protocol.LightingState, len(ids))
	lastEmittedAt := make(map[string]int64, len(ids))

	curT := int64(0)
	curStates, _, _, curStep := evaluatePreparedAtWithMeta(prepared, curT, -1)
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		for len(timed) > 0 && timed[0].TimeMs <= curT {
			if err := write(timed[0]); err != nil {
				return nil, err
			}
			timed = timed[1:]
		}

		var nextT int64
		var nextStates map[string]protocol.LightingState
		var nextStep map[string]bool
		hasNext := curT < prepared.DurationMs
		if hasNext {
			nextT = min(curT+step, prepared.DurationMs)
			nextStates, _, _, nextStep = evaluatePreparedAtWithMeta(prepared, nextT, curT)
		}

		groups := make(map[stateGroupKey][]int)
		for index, id := range ids {
			state := curStates[id]
			last, hasPrev := prev[id]
			changed := !hasPrev || !statesEqual(last, state)
			if changed {
				instant := curT == 0 || shouldSnapTransition(last, hasPrev, state, curStep[id])
				prev[id] = state
				lastEmittedAt[id] = curT
				key := stateGroupKey{state: state, instant: instant}
				groups[key] = append(groups[key], index)
				continue
			}
			// 1-step lookahead anchor cue: if a fixture held static for >1 step and is about to
			// smoothly ramp at nextT, emit a non-instant anchor at curT so server StageShow.sample()
			// interpolates seamlessly across [curT, nextT].
			if hasNext && hasPrev && curT > lastEmittedAt[id] {
				nextSt := nextStates[id]
				if !statesEqual(last, nextSt) && !shouldSnapTransition(last, true, nextSt, nextStep[id]) {
					lastEmittedAt[id] = curT
					key := stateGroupKey{state: last, instant: false}
					groups[key] = append(groups[key], index)
				}
			}
		}

		type groupedCue struct {
			first int
			cue   serverCue
		}
		batch := make([]groupedCue, 0, len(groups))
		for key, targets := range groups {
			batch = append(batch, groupedCue{
				first: targets[0],
				cue: serverCue{
					TimeMs:  curT,
					Targets: targets,
					Delay:   key.state.Effect.DelayTicks,
					Patch:   stateToPatchWithFlags(key.state, key.instant, false),
				},
			})
		}
		sort.Slice(batch, func(i, j int) bool { return batch[i].first < batch[j].first })
		for _, item := range batch {
			if err := write(item.cue); err != nil {
				return nil, err
			}
		}
		if !hasNext {
			break
		}
		curT = nextT
		curStates = nextStates
		curStep = nextStep
	}
	if err := binary.Write(zw, binary.BigEndian, uint32(0)); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	if buf.Len() > 16<<20 {
		return nil, fmt.Errorf("压缩后的演出超过 16 MiB")
	}
	return buf.Bytes(), nil
}
