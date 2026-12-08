package show

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"monokit-console/internal/protocol"
)

func lerp(a, b, t float64) float64 {
	return a + (b-a)*t
}

func lerpAngle(a, b, t float64) float64 {
	d := b - a
	for d > 180 {
		d -= 360
	}
	for d < -180 {
		d += 360
	}
	return a + d*t
}

func lerpColor(c1, c2 int, t float64) int {
	r1, g1, b1 := float64((c1>>16)&0xff), float64((c1>>8)&0xff), float64(c1&0xff)
	r2, g2, b2 := float64((c2>>16)&0xff), float64((c2>>8)&0xff), float64(c2&0xff)
	r := int(math.Round(lerp(r1, r2, t)))
	g := int(math.Round(lerp(g1, g2, t)))
	b := int(math.Round(lerp(b1, b2, t)))
	if r < 0 {
		r = 0
	} else if r > 255 {
		r = 255
	}
	if g < 0 {
		g = 0
	} else if g > 255 {
		g = 255
	}
	if b < 0 {
		b = 0
	} else if b > 255 {
		b = 255
	}
	return (r << 16) | (g << 8) | b
}

func easeProgress(t float64, mode string) float64 {
	if t <= 0 {
		return 0
	}
	if t >= 1 {
		return 1
	}
	switch mode {
	case "step":
		if t < 1 {
			return 0
		}
		return 1
	case "easeIn":
		return t * t * t
	case "easeOut":
		inv := 1 - t
		return 1 - inv*inv*inv
	case "easeInOut":
		if t < 0.5 {
			return 4 * t * t * t
		}
		return 1 - math.Pow(-2*t+2, 3)/2
	default:
		return t
	}
}

func evalBoolChannel(cur bool, kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *bool) bool {
	var first, prev, next *bool
	var prevMs, nextMs int64
	var prevEasing string
	for i := range kfs {
		kf := &kfs[i]
		if kf.Patch == nil {
			continue
		}
		v := get(kf.Patch)
		if v == nil {
			continue
		}
		if first == nil {
			first = v
		}
		if kf.OffsetMs <= localMs {
			prev = v
			prevMs = kf.OffsetMs
			prevEasing = kf.Easing
		} else {
			next = v
			nextMs = kf.OffsetMs
			break
		}
	}
	if first == nil {
		return cur
	}
	if prev == nil {
		return *first
	}
	if next == nil {
		return *prev
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	if t >= 1 {
		return *next
	}
	if t < 0.5 {
		return *prev
	}
	return *next
}

func evalStrChannel(cur string, kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *string) string {
	var first, prev, next *string
	var prevMs, nextMs int64
	var prevEasing string
	for i := range kfs {
		kf := &kfs[i]
		if kf.Patch == nil {
			continue
		}
		v := get(kf.Patch)
		if v == nil {
			continue
		}
		if first == nil {
			first = v
		}
		if kf.OffsetMs <= localMs {
			prev = v
			prevMs = kf.OffsetMs
			prevEasing = kf.Easing
		} else {
			next = v
			nextMs = kf.OffsetMs
			break
		}
	}
	if first == nil {
		return cur
	}
	if prev == nil {
		return *first
	}
	if next == nil {
		return *prev
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	if t >= 0.5 {
		return *next
	}
	return *prev
}

func evalFloatChannel(cur float64, kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *float64) float64 {
	var first, prev, next *float64
	var prevMs, nextMs int64
	var prevEasing string
	for i := range kfs {
		kf := &kfs[i]
		if kf.Patch == nil {
			continue
		}
		v := get(kf.Patch)
		if v == nil {
			continue
		}
		if first == nil {
			first = v
		}
		if kf.OffsetMs <= localMs {
			prev = v
			prevMs = kf.OffsetMs
			prevEasing = kf.Easing
		} else {
			next = v
			nextMs = kf.OffsetMs
			break
		}
	}
	if first == nil {
		return cur
	}
	if prev == nil {
		return *first
	}
	if next == nil {
		return *prev
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return lerp(*prev, *next, t)
}

func evalIntChannel(cur int, kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *int) int {
	var first, prev, next *int
	var prevMs, nextMs int64
	var prevEasing string
	for i := range kfs {
		kf := &kfs[i]
		if kf.Patch == nil {
			continue
		}
		v := get(kf.Patch)
		if v == nil {
			continue
		}
		if first == nil {
			first = v
		}
		if kf.OffsetMs <= localMs {
			prev = v
			prevMs = kf.OffsetMs
			prevEasing = kf.Easing
		} else {
			next = v
			nextMs = kf.OffsetMs
			break
		}
	}
	if first == nil {
		return cur
	}
	if prev == nil {
		return *first
	}
	if next == nil {
		return *prev
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return int(math.Round(lerp(float64(*prev), float64(*next), t)))
}

func evalColorChannel(cur int, kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *int) int {
	var first, prev, next *int
	var prevMs, nextMs int64
	var prevEasing string
	for i := range kfs {
		kf := &kfs[i]
		if kf.Patch == nil {
			continue
		}
		v := get(kf.Patch)
		if v == nil {
			continue
		}
		if first == nil {
			first = v
		}
		if kf.OffsetMs <= localMs {
			prev = v
			prevMs = kf.OffsetMs
			prevEasing = kf.Easing
		} else {
			next = v
			nextMs = kf.OffsetMs
			break
		}
	}
	if first == nil {
		return cur
	}
	if prev == nil {
		return *first
	}
	if next == nil {
		return *prev
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return lerpColor(*prev, *next, t)
}

func evalAngleChannel(cur float64, kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *float64) float64 {
	var first, prev, next *float64
	var prevMs, nextMs int64
	var prevEasing string
	for i := range kfs {
		kf := &kfs[i]
		if kf.Patch == nil {
			continue
		}
		v := get(kf.Patch)
		if v == nil {
			continue
		}
		if first == nil {
			first = v
		}
		if kf.OffsetMs <= localMs {
			prev = v
			prevMs = kf.OffsetMs
			prevEasing = kf.Easing
		} else {
			next = v
			nextMs = kf.OffsetMs
			break
		}
	}
	if first == nil {
		return cur
	}
	if prev == nil {
		return *first
	}
	if next == nil {
		return *prev
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return lerpAngle(*prev, *next, t)
}

func applyClipAt(base protocol.LightingState, c TimelineClip, localMs int64, rawT float64) protocol.LightingState {
	out := applyPatch(base, c.StartPatch, c.EndPatch, rawT, c.Easing)
	kfs := c.Keyframes
	if len(kfs) == 0 {
		return out
	}
	defaultEasing := c.Easing
	if defaultEasing == "" {
		defaultEasing = "easeInOut"
	}
	out.Enabled = evalBoolChannel(out.Enabled, kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Enabled })
	out.Color = evalColorChannel(out.Color, kfs, localMs, defaultEasing, func(p *CuePatch) *int { return p.Color })
	out.Intensity = evalFloatChannel(out.Intensity, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Intensity })
	out.Pan = evalAngleChannel(out.Pan, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Pan })
	out.Tilt = evalFloatChannel(out.Tilt, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Tilt })
	out.Angle = evalFloatChannel(out.Angle, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Angle })
	out.Length = evalFloatChannel(out.Length, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Length })
	out.BeamCount = evalIntChannel(out.BeamCount, kfs, localMs, defaultEasing, func(p *CuePatch) *int { return p.BeamCount })
	out.FanAngle = evalFloatChannel(out.FanAngle, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FanAngle })
	out.FanRoll = evalFloatChannel(out.FanRoll, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FanRoll })
	out.Thickness = evalFloatChannel(out.Thickness, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Thickness })
	out.LaserSheet = evalBoolChannel(out.LaserSheet, kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.LaserSheet })
	out.FollowTarget = evalStrChannel(out.FollowTarget, kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.FollowTarget })

	out.Effect.Movement = evalStrChannel(out.Effect.Movement, kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.Movement })
	out.Effect.Amplitude = evalFloatChannel(out.Effect.Amplitude, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Amplitude })
	out.Effect.Freq = evalFloatChannel(out.Effect.Freq, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Freq })
	out.Effect.RotateSpeed = evalFloatChannel(out.Effect.RotateSpeed, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.RotateSpeed })
	out.Effect.ColorMode = evalStrChannel(out.Effect.ColorMode, kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.ColorMode })
	out.Effect.HsvSpeed = evalFloatChannel(out.Effect.HsvSpeed, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.HsvSpeed })
	out.Effect.Phase = evalFloatChannel(out.Effect.Phase, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Phase })
	out.Effect.Saturation = evalFloatChannel(out.Effect.Saturation, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Saturation })
	out.Effect.Value = evalFloatChannel(out.Effect.Value, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Value })
	out.Effect.Strobe = evalBoolChannel(out.Effect.Strobe, kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Strobe })
	out.Effect.StrobeTicks = evalIntChannel(out.Effect.StrobeTicks, kfs, localMs, defaultEasing, func(p *CuePatch) *int { return p.StrobeTicks })
	out.Effect.Breathe = evalBoolChannel(out.Effect.Breathe, kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Breathe })
	out.Effect.BreathePeriod = evalFloatChannel(out.Effect.BreathePeriod, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.BreathePeriod })
	out.Effect.Flow = evalBoolChannel(out.Effect.Flow, kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Flow })
	out.Effect.FlowDirection = evalStrChannel(out.Effect.FlowDirection, kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.FlowDirection })
	out.Effect.FlowSpeed = evalFloatChannel(out.Effect.FlowSpeed, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FlowSpeed })
	out.Effect.FlowWidth = evalFloatChannel(out.Effect.FlowWidth, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FlowWidth })
	out.Effect.FlowGap = evalFloatChannel(out.Effect.FlowGap, kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FlowGap })
	return out
}

func evalClipStaggerTicks(c TimelineClip, localMs int64) int {
	base := clampInt(c.StaggerTicks, 0, 40)
	if len(c.Keyframes) == 0 {
		return base
	}
	defaultEasing := c.Easing
	if defaultEasing == "" {
		defaultEasing = "easeInOut"
	}
	v := evalIntChannel(base, c.Keyframes, localMs, defaultEasing, func(p *CuePatch) *int { return p.StaggerTicks })
	return clampInt(v, 0, 40)
}

func cloneState(s protocol.LightingState) protocol.LightingState {
	return s
}

func applyPatch(base protocol.LightingState, start, end *CuePatch, rawT float64, easing string) protocol.LightingState {
	out := base
	if start == nil && end == nil {
		return out
	}
	if start == nil {
		start = end
	}
	if end == nil {
		end = start
	}
	t := easeProgress(rawT, easing)

	pickBool := func(cur bool, a, b *bool) bool {
		if b != nil && t >= 1 {
			return *b
		}
		if a != nil && b != nil {
			if t < 0.5 {
				return *a
			}
			return *b
		}
		if a != nil {
			return *a
		}
		if b != nil {
			return *b
		}
		return cur
	}
	pickStr := func(cur string, a, b *string) string {
		if b != nil && t >= 0.5 {
			return *b
		}
		if a != nil {
			return *a
		}
		if b != nil {
			return *b
		}
		return cur
	}
	interpF := func(cur float64, a, b *float64) float64 {
		va := cur
		if a != nil {
			va = *a
		}
		vb := va
		if b != nil {
			vb = *b
		}
		return lerp(va, vb, t)
	}
	interpI := func(cur int, a, b *int) int {
		va := float64(cur)
		if a != nil {
			va = float64(*a)
		}
		vb := va
		if b != nil {
			vb = float64(*b)
		}
		return int(math.Round(lerp(va, vb, t)))
	}

	out.Enabled = pickBool(out.Enabled, start.Enabled, end.Enabled)
	if start.Color != nil || end.Color != nil {
		c1 := out.Color
		if start.Color != nil {
			c1 = *start.Color
		}
		c2 := c1
		if end.Color != nil {
			c2 = *end.Color
		}
		out.Color = lerpColor(c1, c2, t)
	}
	out.Intensity = interpF(out.Intensity, start.Intensity, end.Intensity)
	if start.Pan != nil || end.Pan != nil {
		p1 := out.Pan
		if start.Pan != nil {
			p1 = *start.Pan
		}
		p2 := p1
		if end.Pan != nil {
			p2 = *end.Pan
		}
		out.Pan = lerpAngle(p1, p2, t)
	}
	out.Tilt = interpF(out.Tilt, start.Tilt, end.Tilt)
	out.Angle = interpF(out.Angle, start.Angle, end.Angle)
	out.Length = interpF(out.Length, start.Length, end.Length)
	out.BeamCount = interpI(out.BeamCount, start.BeamCount, end.BeamCount)
	out.FanAngle = interpF(out.FanAngle, start.FanAngle, end.FanAngle)
	out.FanRoll = interpF(out.FanRoll, start.FanRoll, end.FanRoll)
	out.Thickness = interpF(out.Thickness, start.Thickness, end.Thickness)
	out.LaserSheet = pickBool(out.LaserSheet, start.LaserSheet, end.LaserSheet)

	out.Effect.Movement = pickStr(out.Effect.Movement, start.Movement, end.Movement)
	out.Effect.Amplitude = interpF(out.Effect.Amplitude, start.Amplitude, end.Amplitude)
	out.Effect.Freq = interpF(out.Effect.Freq, start.Freq, end.Freq)
	out.Effect.RotateSpeed = interpF(out.Effect.RotateSpeed, start.RotateSpeed, end.RotateSpeed)
	out.Effect.ColorMode = pickStr(out.Effect.ColorMode, start.ColorMode, end.ColorMode)
	out.Effect.HsvSpeed = interpF(out.Effect.HsvSpeed, start.HsvSpeed, end.HsvSpeed)
	out.Effect.Phase = interpF(out.Effect.Phase, start.Phase, end.Phase)
	out.Effect.Saturation = interpF(out.Effect.Saturation, start.Saturation, end.Saturation)
	out.Effect.Value = interpF(out.Effect.Value, start.Value, end.Value)
	out.Effect.Strobe = pickBool(out.Effect.Strobe, start.Strobe, end.Strobe)
	out.Effect.StrobeTicks = interpI(out.Effect.StrobeTicks, start.StrobeTicks, end.StrobeTicks)
	out.Effect.Breathe = pickBool(out.Effect.Breathe, start.Breathe, end.Breathe)
	out.Effect.BreathePeriod = interpF(out.Effect.BreathePeriod, start.BreathePeriod, end.BreathePeriod)
	out.Effect.Flow = pickBool(out.Effect.Flow, start.Flow, end.Flow)
	out.Effect.FlowDirection = pickStr(out.Effect.FlowDirection, start.FlowDirection, end.FlowDirection)
	out.Effect.FlowSpeed = interpF(out.Effect.FlowSpeed, start.FlowSpeed, end.FlowSpeed)
	out.Effect.FlowWidth = interpF(out.Effect.FlowWidth, start.FlowWidth, end.FlowWidth)
	out.Effect.FlowGap = interpF(out.Effect.FlowGap, start.FlowGap, end.FlowGap)
	out.FollowTarget = pickStr(out.FollowTarget, start.FollowTarget, end.FollowTarget)
	return out
}

func statesEqual(a, b protocol.LightingState) bool {
	return a.Enabled == b.Enabled &&
		a.Color == b.Color &&
		math.Abs(a.Intensity-b.Intensity) < 1e-4 &&
		math.Abs(a.Pan-b.Pan) < 1e-3 &&
		math.Abs(a.Tilt-b.Tilt) < 1e-3 &&
		math.Abs(a.Angle-b.Angle) < 1e-3 &&
		math.Abs(a.Length-b.Length) < 1e-3 &&
		a.BeamCount == b.BeamCount &&
		math.Abs(a.FanAngle-b.FanAngle) < 1e-3 &&
		math.Abs(a.FanRoll-b.FanRoll) < 1e-3 &&
		math.Abs(a.Thickness-b.Thickness) < 1e-4 &&
		a.LaserSheet == b.LaserSheet &&
		a.FollowTarget == b.FollowTarget &&
		a.Effect.Movement == b.Effect.Movement &&
		math.Abs(a.Effect.Amplitude-b.Effect.Amplitude) < 1e-3 &&
		math.Abs(a.Effect.Freq-b.Effect.Freq) < 1e-4 &&
		math.Abs(a.Effect.RotateSpeed-b.Effect.RotateSpeed) < 1e-3 &&
		a.Effect.ColorMode == b.Effect.ColorMode &&
		math.Abs(a.Effect.HsvSpeed-b.Effect.HsvSpeed) < 1e-3 &&
		math.Abs(a.Effect.Phase-b.Effect.Phase) < 1e-3 &&
		math.Abs(a.Effect.Saturation-b.Effect.Saturation) < 1e-4 &&
		math.Abs(a.Effect.Value-b.Effect.Value) < 1e-4 &&
		a.Effect.Strobe == b.Effect.Strobe &&
		a.Effect.StrobeTicks == b.Effect.StrobeTicks &&
		a.Effect.Breathe == b.Effect.Breathe &&
		math.Abs(a.Effect.BreathePeriod-b.Effect.BreathePeriod) < 1e-3 &&
		a.Effect.Flow == b.Effect.Flow &&
		a.Effect.FlowDirection == b.Effect.FlowDirection &&
		math.Abs(a.Effect.FlowSpeed-b.Effect.FlowSpeed) < 1e-3 &&
		math.Abs(a.Effect.FlowWidth-b.Effect.FlowWidth) < 1e-3 &&
		math.Abs(a.Effect.FlowGap-b.Effect.FlowGap) < 1e-3 &&
		a.Effect.DelayTicks == b.Effect.DelayTicks
}

func wireStatesEqual(a, b protocol.LightingState) bool {
	return a.Enabled == b.Enabled &&
		(a.Color&0xFFFFFF) == (b.Color&0xFFFFFF) &&
		math.Abs(a.Intensity-b.Intensity) < 1e-3 &&
		math.Abs(a.Pan-b.Pan) < 5e-2 &&
		math.Abs(a.Tilt-b.Tilt) < 5e-2 &&
		math.Abs(a.Angle-b.Angle) < 5e-2 &&
		math.Abs(a.Length-b.Length) < 5e-2 &&
		a.BeamCount == b.BeamCount &&
		math.Abs(a.FanAngle-b.FanAngle) < 5e-2 &&
		math.Abs(a.FanRoll-b.FanRoll) < 5e-2 &&
		math.Abs(a.Thickness-b.Thickness) < 1e-3 &&
		a.LaserSheet == b.LaserSheet &&
		a.FollowTarget == b.FollowTarget &&
		a.Effect.Movement == b.Effect.Movement &&
		math.Abs(a.Effect.Amplitude-b.Effect.Amplitude) < 5e-2 &&
		math.Abs(a.Effect.Freq-b.Effect.Freq) < 1e-3 &&
		math.Abs(a.Effect.RotateSpeed-b.Effect.RotateSpeed) < 5e-2 &&
		a.Effect.ColorMode == b.Effect.ColorMode &&
		math.Abs(a.Effect.HsvSpeed-b.Effect.HsvSpeed) < 5e-2 &&
		math.Abs(a.Effect.Phase-b.Effect.Phase) < 5e-2 &&
		math.Abs(a.Effect.Saturation-b.Effect.Saturation) < 1e-3 &&
		math.Abs(a.Effect.Value-b.Effect.Value) < 1e-3 &&
		a.Effect.Strobe == b.Effect.Strobe &&
		a.Effect.StrobeTicks == b.Effect.StrobeTicks &&
		a.Effect.Breathe == b.Effect.Breathe &&
		math.Abs(a.Effect.BreathePeriod-b.Effect.BreathePeriod) < 1e-2 &&
		a.Effect.Flow == b.Effect.Flow &&
		a.Effect.FlowDirection == b.Effect.FlowDirection &&
		math.Abs(a.Effect.FlowSpeed-b.Effect.FlowSpeed) < 1e-2 &&
		math.Abs(a.Effect.FlowWidth-b.Effect.FlowWidth) < 1e-2 &&
		math.Abs(a.Effect.FlowGap-b.Effect.FlowGap) < 1e-2
}

func defaultBlackoutState() protocol.LightingState {
	return protocol.LightingState{
		Enabled:   false,
		Color:     0xffffff,
		Intensity: 1.0,
		Angle:     16.0,
		Length:    28.0,
		BeamCount: 7,
		FanAngle:  60.0,
		Thickness: 0.0625,
		Effect: protocol.EffectSpec{
			Movement:         "STATIC",
			Amplitude:        35.0,
			Freq:             0.15,
			RotateSpeed:      4.0,
			ColorMode:        "MANUAL",
			HsvSpeed:         3.0,
			Saturation:       1.0,
			Value:            1.0,
			StrobeTicks:      4,
			BreathePeriod:    3.0,
			FlowDirection:    "FORWARD",
			FlowSpeed:        6.0,
			FlowWidth:        3.0,
			FlowGap:          2.0,
			CarouselTicks:    5,
		},
	}
}

type PreparedShow struct {
	ProjectID    string
	Name         string
	StageID      string
	DurationMs   int64
	FixtureKinds map[string]string
	FixtureSeqs  map[string]int
	MutedTrack   map[string]bool
	TrackTargets map[string][]string
	Clips        []TimelineClip
	Initial      map[string]protocol.LightingState
}

func clampFloat(v, lo, hi float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return lo
	}
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func sanitizeLightingState(s protocol.LightingState) protocol.LightingState {
	switch s.Effect.Movement {
	case "STATIC", "SWING_YAW", "SWING_PITCH", "ROTATE":
	default:
		s.Effect.Movement = "STATIC"
	}
	switch s.Effect.ColorMode {
	case "MANUAL", "HSV_GRADIENT":
	default:
		s.Effect.ColorMode = "MANUAL"
	}
	switch s.Effect.FlowDirection {
	case "FORWARD", "REVERSE", "CENTER_OUT", "CENTER_IN":
	default:
		s.Effect.FlowDirection = "FORWARD"
	}
	s.Color = clampInt(s.Color, 0, 0xffffff)
	s.Intensity = clampFloat(s.Intensity, 0, 1)
	s.Pan = clampFloat(s.Pan, -180, 180)
	s.Tilt = clampFloat(s.Tilt, -90, 90)
	s.Angle = clampFloat(s.Angle, 0.1, 90)
	s.Length = clampFloat(s.Length, 1, 64)
	s.BeamCount = clampInt(s.BeamCount, 1, 32)
	s.FanAngle = clampFloat(s.FanAngle, 0, 180)
	s.FanRoll = clampFloat(s.FanRoll, -360, 360)
	s.Thickness = clampFloat(s.Thickness, 0.005, 2.0)

	s.Effect.Amplitude = clampFloat(s.Effect.Amplitude, 0, 180)
	s.Effect.Freq = clampFloat(s.Effect.Freq, 0, 6.283)
	s.Effect.RotateSpeed = clampFloat(s.Effect.RotateSpeed, -45, 45)
	s.Effect.HsvSpeed = clampFloat(s.Effect.HsvSpeed, 0, 60)
	s.Effect.Phase = clampFloat(s.Effect.Phase, 0, 360)
	s.Effect.Saturation = clampFloat(s.Effect.Saturation, 0, 1)
	s.Effect.Value = clampFloat(s.Effect.Value, 0, 1)
	s.Effect.StrobeTicks = clampInt(s.Effect.StrobeTicks, 1, 100)
	s.Effect.BreathePeriod = clampFloat(s.Effect.BreathePeriod, 0.3, 20.0)
	s.Effect.FlowSpeed = clampFloat(s.Effect.FlowSpeed, 0.5, 20.0)
	s.Effect.FlowWidth = clampFloat(s.Effect.FlowWidth, 1.0, 12.0)
	s.Effect.FlowGap = clampFloat(s.Effect.FlowGap, 0.5, 12.0)
	return s
}

func PrepareShow(proj ShowProject) *PreparedShow {
	dur := proj.DurationMs
	if dur <= 0 {
		dur = 60000
	}
	for _, c := range proj.Clips {
		if end := c.StartMs + c.DurationMs; end > dur {
			dur = end
		}
	}

	mutedTrack := make(map[string]bool, len(proj.Tracks))
	trackTargets := make(map[string][]string, len(proj.Tracks))
	trackOrder := make(map[string]int, len(proj.Tracks))
	for idx, tr := range proj.Tracks {
		mutedTrack[tr.ID] = tr.Muted
		if len(tr.TargetIDs) > 0 {
			cp := make([]string, len(tr.TargetIDs))
			copy(cp, tr.TargetIDs)
			trackTargets[tr.ID] = cp
		}
		trackOrder[tr.ID] = idx
	}

	fixtureKinds := make(map[string]string, len(proj.FixtureKinds))
	for k, v := range proj.FixtureKinds {
		fixtureKinds[k] = v
	}

	clips := make([]TimelineClip, len(proj.Clips))
	copy(clips, proj.Clips)
	for i := range clips {
		if len(clips[i].Keyframes) > 1 {
			sortedKfs := make([]ClipKeyframe, len(clips[i].Keyframes))
			copy(sortedKfs, clips[i].Keyframes)
			sort.SliceStable(sortedKfs, func(a, b int) bool {
				return sortedKfs[a].OffsetMs < sortedKfs[b].OffsetMs
			})
			clips[i].Keyframes = sortedKfs
		}
	}
	sort.Slice(clips, func(i, j int) bool {
		ti, okI := trackOrder[clips[i].TrackID]
		tj, okJ := trackOrder[clips[j].TrackID]
		if okI && okJ && ti != tj {
			return ti < tj
		}
		if clips[i].StartMs != clips[j].StartMs {
			return clips[i].StartMs < clips[j].StartMs
		}
		return clips[i].ID < clips[j].ID
	})

	initial := make(map[string]protocol.LightingState, len(proj.BaseStates)+len(fixtureKinds))
	for id, st := range proj.BaseStates {
		initial[id] = sanitizeLightingState(st)
	}
	for _, tr := range proj.Tracks {
		for _, id := range tr.TargetIDs {
			if _, ok := initial[id]; !ok {
				initial[id] = defaultBlackoutState()
			}
		}
	}
	for _, c := range clips {
		for _, id := range c.TargetIDs {
			if _, ok := initial[id]; !ok {
				initial[id] = defaultBlackoutState()
			}
		}
	}

	return &PreparedShow{
		ProjectID:    proj.ID,
		Name:         proj.Name,
		StageID:      proj.StageID,
		DurationMs:   dur,
		FixtureKinds: fixtureKinds,
		MutedTrack:   mutedTrack,
		TrackTargets: trackTargets,
		Clips:        clips,
		Initial:      initial,
	}
}

func EvaluatePreparedAt(p *PreparedShow, tMs int64) (map[string]protocol.LightingState, map[string]int) {
	desired := make(map[string]protocol.LightingState, len(p.Initial))
	for id, st := range p.Initial {
		desired[id] = st
	}
	groupDelays := make(map[string]int)

	for _, c := range p.Clips {
		if p.MutedTrack[c.TrackID] || c.Kind != "patch" {
			continue
		}
		endMs := c.StartMs + max64(10, c.DurationMs)
		if tMs < c.StartMs || (tMs >= endMs && !(tMs == p.DurationMs && endMs >= p.DurationMs)) {
			continue
		}
		targets := c.TargetIDs
		if len(targets) == 0 {
			targets = p.TrackTargets[c.TrackID]
		}
		localMs := tMs - c.StartMs
		rawT := 1.0
		if c.DurationMs > 0 {
			rawT = clampFloat(float64(localMs)/float64(c.DurationMs), 0, 1)
		}
		staggerTicks := evalClipStaggerTicks(c, localMs)
		for idx, id := range targets {
			base, ok := desired[id]
			if !ok {
				base = p.Initial[id]
			}
			next := applyClipAt(base, c, localMs, rawT)
			kind := p.FixtureKinds[id]
			if staggerTicks > 0 {
				seq := idx
				if p.FixtureSeqs != nil {
					if s, ok := p.FixtureSeqs[id]; ok {
						seq = s
					}
				}
				next.Effect.DelayTicks = seq * staggerTicks
				if kind != "" {
					groupDelays[kind] = staggerTicks
				}
			} else {
				next.Effect.DelayTicks = 0
			}
			if kind == "q7" || kind == "line" {
				next.Effect.Movement = "STATIC"
			}
			desired[id] = sanitizeLightingState(next)
		}
	}
	return desired, groupDelays
}

func floorModInt(a, b int) int {
	return ((a % b) + b) % b
}

func wrap180(deg float64) float64 {
	wrapped := math.Mod(math.Mod(deg+180, 360)+360, 360) - 180
	if wrapped == -180 && deg > 0 {
		return 180
	}
	return wrapped
}

func hsvToRgbGo(hDeg, s, v float64) int {
	h := math.Mod(math.Mod(hDeg, 360)+360, 360) / 60.0
	c := v * s
	x := c * (1 - math.Abs(math.Mod(h, 2)-1))
	var r, g, b float64
	switch {
	case h < 1:
		r, g = c, x
	case h < 2:
		r, g = x, c
	case h < 3:
		g, b = c, x
	case h < 4:
		g, b = x, c
	case h < 5:
		r, b = x, c
	default:
		r, b = c, x
	}
	m := v - c
	ri := clampInt(int(math.Round((r+m)*255)), 0, 255)
	gi := clampInt(int(math.Round((g+m)*255)), 0, 255)
	bi := clampInt(int(math.Round((b+m)*255)), 0, 255)
	return (ri << 16) | (gi << 8) | bi
}

func EvaluateEffectFrozen(st protocol.LightingState, showTimeMs int64) protocol.LightingState {
	const deg2rad = math.Pi / 180.0
	const rad2deg = 180.0 / math.Pi
	ticks := float64(showTimeMs) / 50.0
	effTick := ticks + float64(st.Effect.DelayTicks)

	visible := st.Enabled
	if visible && st.Effect.Strobe {
		sb := max(1, st.Effect.StrobeTicks)
		step := int(math.Floor(effTick))
		if floorModInt(step, 2*sb) >= sb {
			visible = false
		}
	}

	brightness := 0.0
	if visible {
		brightness = st.Intensity
	}
	if visible && st.Effect.Breathe {
		periodTicks := math.Max(0.3, st.Effect.BreathePeriod) * 20.0
		wave := 0.5 - 0.5*math.Cos((effTick/periodTicks)*math.Pi*2)
		smooth := wave * wave * (3 - 2*wave)
		brightness *= 0.06 + 0.94*smooth
	}

	color := st.Color
	if st.Effect.ColorMode == "HSV_GRADIENT" {
		hue := math.Mod(math.Mod(effTick*st.Effect.HsvSpeed+st.Effect.Phase, 360)+360, 360)
		color = hsvToRgbGo(hue, st.Effect.Saturation, st.Effect.Value)
	}

	pan := st.Pan
	tilt := st.Tilt
	switch st.Effect.Movement {
	case "SWING_YAW":
		pan = wrap180(pan + st.Effect.Amplitude*math.Sin(effTick*st.Effect.Freq))
	case "SWING_PITCH":
		tilt = clampFloat(tilt+st.Effect.Amplitude*math.Sin(effTick*st.Effect.Freq), -90, 90)
	case "ROTATE":
		yawRad := pan * deg2rad
		tiltRad := tilt * deg2rad
		ax := math.Sin(yawRad) * math.Cos(tiltRad)
		ay := math.Sin(tiltRad)
		az := -math.Cos(yawRad) * math.Cos(tiltRad)
		var ux, uy, uz float64
		if math.Abs(ay) < 0.99 {
			ux, uy, uz = az, 0, -ax
		} else {
			ux, uy, uz = -ay, ax, 0
		}
		uLen := math.Sqrt(ux*ux + uy*uy + uz*uz)
		if uLen > 1e-6 {
			ux /= uLen
			uy /= uLen
			uz /= uLen
		}
		vx := ay*uz - az*uy
		vy := az*ux - ax*uz
		vz := ax*uy - ay*ux
		phi := math.Mod(math.Mod(effTick*st.Effect.RotateSpeed, 360)+360, 360) * deg2rad
		theta := st.Effect.Amplitude * deg2rad
		ct, stSin := math.Cos(theta), math.Sin(theta)
		cp, sp := math.Cos(phi), math.Sin(phi)
		dx := ct*ax + stSin*(cp*ux+sp*vx)
		dy := ct*ay + stSin*(cp*uy+sp*vy)
		dz := ct*az + stSin*(cp*uz+sp*vz)
		dLen := math.Sqrt(dx*dx + dy*dy + dz*dz)
		if dLen > 1e-6 {
			dx /= dLen
			dy /= dLen
			dz /= dLen
			tilt = math.Asin(clampFloat(dy, -1, 1)) * rad2deg
			pan = math.Atan2(dx, -dz) * rad2deg
		}
	}

	out := st
	out.Enabled = visible && brightness > 0.001
	out.Intensity = clampFloat(brightness, 0, 1)
	out.Color = color
	out.Pan = clampFloat(pan, -180, 180)
	out.Tilt = clampFloat(tilt, -90, 90)
	out.Effect.Movement = "STATIC"
	out.Effect.ColorMode = "MANUAL"
	out.Effect.Strobe = false
	out.Effect.Breathe = false
	out.Effect.Flow = false
	return sanitizeLightingState(out)
}

func Compile(proj ShowProject) (*CompiledShow, error) {
	if proj.StepMs <= 0 {
		proj.StepMs = 50
	} else if proj.StepMs < 10 {
		proj.StepMs = 10
	}
	if proj.DurationMs <= 0 {
		proj.DurationMs = 60000
	}
	for _, c := range proj.Clips {
		if end := c.StartMs + c.DurationMs; end > proj.DurationMs {
			proj.DurationMs = end
		}
	}

	mutedTrack := make(map[string]bool, len(proj.Tracks))
	trackTargets := make(map[string][]string, len(proj.Tracks))
	trackOrder := make(map[string]int, len(proj.Tracks))
	for idx, tr := range proj.Tracks {
		mutedTrack[tr.ID] = tr.Muted
		trackTargets[tr.ID] = tr.TargetIDs
		trackOrder[tr.ID] = idx
	}

	clips := make([]TimelineClip, len(proj.Clips))
	copy(clips, proj.Clips)
	for i := range clips {
		if len(clips[i].Keyframes) > 1 {
			sortedKfs := make([]ClipKeyframe, len(clips[i].Keyframes))
			copy(sortedKfs, clips[i].Keyframes)
			sort.SliceStable(sortedKfs, func(a, b int) bool {
				return sortedKfs[a].OffsetMs < sortedKfs[b].OffsetMs
			})
			clips[i].Keyframes = sortedKfs
		}
	}
	sort.Slice(clips, func(i, j int) bool {
		ti, okI := trackOrder[clips[i].TrackID]
		tj, okJ := trackOrder[clips[j].TrackID]
		if okI && okJ && ti != tj {
			return ti < tj
		}
		if clips[i].StartMs != clips[j].StartMs {
			return clips[i].StartMs < clips[j].StartMs
		}
		return clips[i].ID < clips[j].ID
	})

	cur := make(map[string]protocol.LightingState, len(proj.BaseStates))
	initial := make(map[string]protocol.LightingState, len(proj.BaseStates))
	for id, st := range proj.BaseStates {
		cur[id] = cloneState(st)
		initial[id] = cloneState(st)
	}
	for _, tr := range proj.Tracks {
		for _, id := range tr.TargetIDs {
			if _, ok := initial[id]; !ok {
				def := defaultBlackoutState()
				initial[id] = def
				cur[id] = def
			}
		}
	}
	for _, c := range clips {
		for _, id := range c.TargetIDs {
			if _, ok := initial[id]; !ok {
				def := defaultBlackoutState()
				initial[id] = def
				cur[id] = def
			}
		}
	}

	checkpoints := make(map[int64]map[string]protocol.LightingState)
	var frames []CompiledFrame
	triggeredScene := make(map[string]bool)
	stepMs := int64(proj.StepMs)
	steps := int(proj.DurationMs/stepMs) + 1
	desired := make(map[string]protocol.LightingState, len(initial))

	for i := 0; i <= steps; i++ {
		tMs := int64(i) * stepMs
		if tMs > proj.DurationMs {
			tMs = proj.DurationMs
		}
		for id, st := range initial {
			desired[id] = cloneState(st)
		}
		var sceneTriggers []string
		changed := make(map[string]protocol.LightingState)

		for _, c := range clips {
			if mutedTrack[c.TrackID] {
				continue
			}
			if c.Kind == "scene" {
				if !triggeredScene[c.ID] && tMs >= c.StartMs && c.SceneID != "" {
					triggeredScene[c.ID] = true
					sceneTriggers = append(sceneTriggers, c.SceneID)
				}
				continue
			}
			if c.Kind != "patch" {
				continue
			}
			endMs := c.StartMs + max64(stepMs, c.DurationMs)
			if tMs < c.StartMs || (tMs >= endMs && !(tMs == proj.DurationMs && endMs >= proj.DurationMs)) {
				continue
			}
			var rawT float64
			if c.DurationMs <= 0 {
				rawT = 1
			} else {
				rawT = float64(tMs-c.StartMs) / float64(c.DurationMs)
				if rawT < 0 {
					rawT = 0
				} else if rawT > 1 {
					rawT = 1
				}
			}
			targets := c.TargetIDs
			if len(targets) == 0 {
				targets = trackTargets[c.TrackID]
			}
			staggerTicks := evalClipStaggerTicks(c, tMs-c.StartMs)
			for idx, id := range targets {
				base, ok := desired[id]
				if !ok {
					base = initial[id]
				}
				next := applyClipAt(base, c, tMs-c.StartMs, rawT)
				if staggerTicks > 0 {
					next.Effect.DelayTicks = idx * staggerTicks
				} else {
					next.Effect.DelayTicks = 0
				}
				if kind := proj.FixtureKinds[id]; kind == "q7" || kind == "line" {
					next.Effect.Movement = "STATIC"
				}
				desired[id] = next
			}
		}

		for id, next := range desired {
			if i == 0 || !statesEqual(cur[id], next) {
				cur[id] = next
				changed[id] = next
			}
		}

		if tMs%5000 == 0 || i == 0 {
			snap := make(map[string]protocol.LightingState, len(cur))
			for id, st := range cur {
				snap[id] = cloneState(st)
			}
			checkpoints[tMs] = snap
		}
		if len(sceneTriggers) > 0 || len(changed) > 0 || i == 0 {
			frames = append(frames, CompiledFrame{
				TimeMs:   tMs,
				SceneIDs: sceneTriggers,
				Fixtures: changed,
			})
		}
		if tMs == proj.DurationMs {
			break
		}
	}

	return &CompiledShow{
		Format:      "monokit-compiled-show",
		Version:     1,
		ProjectID:   proj.ID,
		Name:        proj.Name,
		StageID:     proj.StageID,
		SceneName:   proj.SceneName,
		CompiledAt:  time.Now().UnixMilli(),
		DurationMs:  proj.DurationMs,
		StepMs:      proj.StepMs,
		BPM:         proj.BPM,
		Audio:       proj.Audio,
		Initial:     initial,
		Checkpoints: checkpoints,
		Frames:      frames,
	}, nil
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

type Store struct {
	dir string
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	return &Store{dir: dir}, nil
}

func (s *Store) Dir() string {
	return s.dir
}

func sanitizeID(id string) (string, error) {
	clean := filepath.Base(strings.TrimSpace(id))
	clean = strings.TrimSuffix(clean, ".mkproj.json")
	clean = strings.TrimSuffix(clean, ".mkshow.json")
	if clean == "" || clean == "." || clean == ".." {
		return "", fmt.Errorf("invalid show id")
	}
	return clean, nil
}

func (s *Store) ListProjects() ([]ShowProject, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var out []ShowProject
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".mkproj.json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(s.dir, e.Name()))
		if err != nil {
			continue
		}
		var proj ShowProject
		if json.Unmarshal(raw, &proj) == nil {
			out = append(out, proj)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].UpdatedAt > out[j].UpdatedAt
	})
	return out, nil
}

func (s *Store) SaveProject(proj ShowProject) (ShowProject, error) {
	clean, err := sanitizeID(proj.ID)
	if err != nil {
		clean = fmt.Sprintf("show-%d", time.Now().UnixMilli())
		proj.ID = clean
	}
	if proj.Format == "" {
		proj.Format = "monokit-show-project"
	}
	if proj.Version == 0 {
		proj.Version = 1
	}
	if proj.StepMs < 20 {
		proj.StepMs = 50
	}
	if proj.BPM <= 0 {
		proj.BPM = 120
	}
	proj.UpdatedAt = time.Now().UnixMilli()
	raw, err := json.MarshalIndent(proj, "", "  ")
	if err != nil {
		return proj, err
	}
	path := filepath.Join(s.dir, clean+".mkproj.json")
	return proj, os.WriteFile(path, raw, 0o644)
}

func (s *Store) LoadProject(id string) (*ShowProject, error) {
	clean, err := sanitizeID(id)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(s.dir, clean+".mkproj.json"))
	if err != nil {
		return nil, err
	}
	var proj ShowProject
	if err := json.Unmarshal(raw, &proj); err != nil {
		return nil, err
	}
	return &proj, nil
}

func (s *Store) SaveCompiled(c *CompiledShow) (string, error) {
	clean, err := sanitizeID(c.ProjectID)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	path := filepath.Join(s.dir, clean+".mkshow.json")
	return path, os.WriteFile(path, raw, 0o644)
}

func (s *Store) LoadCompiled(id string) (*CompiledShow, error) {
	clean, err := sanitizeID(id)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(s.dir, clean+".mkshow.json"))
	if err != nil {
		return nil, err
	}
	var c CompiledShow
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

func (s *Store) DeleteProject(id string) error {
	clean, err := sanitizeID(id)
	if err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(s.dir, clean+".mkshow.json"))
	return os.Remove(filepath.Join(s.dir, clean+".mkproj.json"))
}
