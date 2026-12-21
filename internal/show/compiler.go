package show

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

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

func evalBoolChannelOpt(kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *bool) (bool, bool) {
	var first, prev, next *bool
	var prevMs, nextMs int64
	var prevEasing string
	for _, kf := range kfs {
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
		return false, false
	}
	if prev == nil {
		return *first, true
	}
	if next == nil {
		return *prev, true
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next, true
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	if t >= 1 {
		return *next, true
	}
	if t < 0.5 {
		return *prev, true
	}
	return *next, true
}

func evalStrChannelOpt(kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *string) (string, bool) {
	var first, prev, next *string
	var prevMs, nextMs int64
	var prevEasing string
	for _, kf := range kfs {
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
		return "", false
	}
	if prev == nil {
		return *first, true
	}
	if next == nil {
		return *prev, true
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next, true
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	if t >= 0.5 {
		return *next, true
	}
	return *prev, true
}

func evalFloatChannelOpt(kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *float64) (float64, bool) {
	var first, prev, next *float64
	var prevMs, nextMs int64
	var prevEasing string
	for _, kf := range kfs {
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
		return 0, false
	}
	if prev == nil {
		return *first, true
	}
	if next == nil {
		return *prev, true
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next, true
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return lerp(*prev, *next, t), true
}

func evalIntChannelOpt(kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *int) (int, bool) {
	var first, prev, next *int
	var prevMs, nextMs int64
	var prevEasing string
	for _, kf := range kfs {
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
		return 0, false
	}
	if prev == nil {
		return *first, true
	}
	if next == nil {
		return *prev, true
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next, true
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return int(math.Round(lerp(float64(*prev), float64(*next), t))), true
}

func evalColorChannelOpt(kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *int) (int, bool) {
	var first, prev, next *int
	var prevMs, nextMs int64
	var prevEasing string
	for _, kf := range kfs {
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
		return 0, false
	}
	if prev == nil {
		return *first, true
	}
	if next == nil {
		return *prev, true
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next, true
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return lerpColor(*prev, *next, t), true
}

func evalAngleChannelOpt(kfs []ClipKeyframe, localMs int64, defaultEasing string, get func(*CuePatch) *float64) (float64, bool) {
	var first, prev, next *float64
	var prevMs, nextMs int64
	var prevEasing string
	for _, kf := range kfs {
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
		return 0, false
	}
	if prev == nil {
		return *first, true
	}
	if next == nil {
		return *prev, true
	}
	span := nextMs - prevMs
	if span <= 0 {
		return *next, true
	}
	mode := prevEasing
	if mode == "" {
		mode = defaultEasing
	}
	t := easeProgress(float64(localMs-prevMs)/float64(span), mode)
	return lerpAngle(*prev, *next, t), true
}

type resolvedKeyframes struct {
	mask          uint32
	enabled       bool
	color         int
	intensity     float64
	pan           float64
	tilt          float64
	angle         float64
	length        float64
	beamCount     int
	fanAngle      float64
	fanRoll       float64
	thickness     float64
	laserSheet    bool
	followTarget  string
	movement      string
	amplitude     float64
	freq          float64
	rotateSpeed   float64
	colorMode     string
	hsvSpeed      float64
	phase         float64
	saturation    float64
	value         float64
	strobe        bool
	strobeTicks   int
	breathe       bool
	breathePeriod float64
	flow          bool
	flowDirection string
	flowSpeed     float64
	flowWidth     float64
	flowGap       float64
}

func resolveClipKeyframes(c TimelineClip, localMs int64) resolvedKeyframes {
	var rk resolvedKeyframes
	kfs := c.Keyframes
	if len(kfs) == 0 {
		return rk
	}
	defaultEasing := c.Easing
	if defaultEasing == "" {
		defaultEasing = "easeInOut"
	}
	if v, ok := evalBoolChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Enabled }); ok {
		rk.mask |= 1 << 0
		rk.enabled = v
	}
	if v, ok := evalColorChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *int { return p.Color }); ok {
		rk.mask |= 1 << 1
		rk.color = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Intensity }); ok {
		rk.mask |= 1 << 2
		rk.intensity = v
	}
	if v, ok := evalAngleChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Pan }); ok {
		rk.mask |= 1 << 3
		rk.pan = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Tilt }); ok {
		rk.mask |= 1 << 4
		rk.tilt = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Angle }); ok {
		rk.mask |= 1 << 5
		rk.angle = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Length }); ok {
		rk.mask |= 1 << 6
		rk.length = v
	}
	if v, ok := evalIntChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *int { return p.BeamCount }); ok {
		rk.mask |= 1 << 7
		rk.beamCount = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FanAngle }); ok {
		rk.mask |= 1 << 8
		rk.fanAngle = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FanRoll }); ok {
		rk.mask |= 1 << 9
		rk.fanRoll = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Thickness }); ok {
		rk.mask |= 1 << 10
		rk.thickness = v
	}
	if v, ok := evalBoolChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.LaserSheet }); ok {
		rk.mask |= 1 << 11
		rk.laserSheet = v
	}
	if v, ok := evalStrChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.FollowTarget }); ok {
		rk.mask |= 1 << 12
		rk.followTarget = v
	}
	if v, ok := evalStrChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.Movement }); ok {
		rk.mask |= 1 << 13
		rk.movement = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Amplitude }); ok {
		rk.mask |= 1 << 14
		rk.amplitude = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Freq }); ok {
		rk.mask |= 1 << 15
		rk.freq = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.RotateSpeed }); ok {
		rk.mask |= 1 << 16
		rk.rotateSpeed = v
	}
	if v, ok := evalStrChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.ColorMode }); ok {
		rk.mask |= 1 << 17
		rk.colorMode = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.HsvSpeed }); ok {
		rk.mask |= 1 << 18
		rk.hsvSpeed = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Phase }); ok {
		rk.mask |= 1 << 19
		rk.phase = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Saturation }); ok {
		rk.mask |= 1 << 20
		rk.saturation = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.Value }); ok {
		rk.mask |= 1 << 21
		rk.value = v
	}
	if v, ok := evalBoolChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Strobe }); ok {
		rk.mask |= 1 << 22
		rk.strobe = v
	}
	if v, ok := evalIntChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *int { return p.StrobeTicks }); ok {
		rk.mask |= 1 << 23
		rk.strobeTicks = v
	}
	if v, ok := evalBoolChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Breathe }); ok {
		rk.mask |= 1 << 24
		rk.breathe = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.BreathePeriod }); ok {
		rk.mask |= 1 << 25
		rk.breathePeriod = v
	}
	if v, ok := evalBoolChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *bool { return p.Flow }); ok {
		rk.mask |= 1 << 26
		rk.flow = v
	}
	if v, ok := evalStrChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *string { return p.FlowDirection }); ok {
		rk.mask |= 1 << 27
		rk.flowDirection = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FlowSpeed }); ok {
		rk.mask |= 1 << 28
		rk.flowSpeed = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FlowWidth }); ok {
		rk.mask |= 1 << 29
		rk.flowWidth = v
	}
	if v, ok := evalFloatChannelOpt(kfs, localMs, defaultEasing, func(p *CuePatch) *float64 { return p.FlowGap }); ok {
		rk.mask |= 1 << 30
		rk.flowGap = v
	}
	return rk
}

func applyResolvedKeyframes(out protocol.LightingState, rk *resolvedKeyframes) protocol.LightingState {
	m := rk.mask
	if m == 0 {
		return out
	}
	if m&(1<<0) != 0 {
		out.Enabled = rk.enabled
	}
	if m&(1<<1) != 0 {
		out.Color = rk.color
	}
	if m&(1<<2) != 0 {
		out.Intensity = rk.intensity
	}
	if m&(1<<3) != 0 {
		out.Pan = rk.pan
	}
	if m&(1<<4) != 0 {
		out.Tilt = rk.tilt
	}
	if m&(1<<5) != 0 {
		out.Angle = rk.angle
	}
	if m&(1<<6) != 0 {
		out.Length = rk.length
	}
	if m&(1<<7) != 0 {
		out.BeamCount = rk.beamCount
	}
	if m&(1<<8) != 0 {
		out.FanAngle = rk.fanAngle
	}
	if m&(1<<9) != 0 {
		out.FanRoll = rk.fanRoll
	}
	if m&(1<<10) != 0 {
		out.Thickness = rk.thickness
	}
	if m&(1<<11) != 0 {
		out.LaserSheet = rk.laserSheet
	}
	if m&(1<<12) != 0 {
		out.FollowTarget = rk.followTarget
	}
	if m&(1<<13) != 0 {
		out.Effect.Movement = rk.movement
	}
	if m&(1<<14) != 0 {
		out.Effect.Amplitude = rk.amplitude
	}
	if m&(1<<15) != 0 {
		out.Effect.Freq = rk.freq
	}
	if m&(1<<16) != 0 {
		out.Effect.RotateSpeed = rk.rotateSpeed
	}
	if m&(1<<17) != 0 {
		out.Effect.ColorMode = rk.colorMode
	}
	if m&(1<<18) != 0 {
		out.Effect.HsvSpeed = rk.hsvSpeed
	}
	if m&(1<<19) != 0 {
		out.Effect.Phase = rk.phase
	}
	if m&(1<<20) != 0 {
		out.Effect.Saturation = rk.saturation
	}
	if m&(1<<21) != 0 {
		out.Effect.Value = rk.value
	}
	if m&(1<<22) != 0 {
		out.Effect.Strobe = rk.strobe
	}
	if m&(1<<23) != 0 {
		out.Effect.StrobeTicks = rk.strobeTicks
	}
	if m&(1<<24) != 0 {
		out.Effect.Breathe = rk.breathe
	}
	if m&(1<<25) != 0 {
		out.Effect.BreathePeriod = rk.breathePeriod
	}
	if m&(1<<26) != 0 {
		out.Effect.Flow = rk.flow
	}
	if m&(1<<27) != 0 {
		out.Effect.FlowDirection = rk.flowDirection
	}
	if m&(1<<28) != 0 {
		out.Effect.FlowSpeed = rk.flowSpeed
	}
	if m&(1<<29) != 0 {
		out.Effect.FlowWidth = rk.flowWidth
	}
	if m&(1<<30) != 0 {
		out.Effect.FlowGap = rk.flowGap
	}
	return out
}

func applyClipAt(base protocol.LightingState, c TimelineClip, localMs int64, rawT float64) protocol.LightingState {
	out := applyPatch(base, c.StartPatch, c.EndPatch, rawT, c.Easing)
	if len(c.Keyframes) == 0 {
		return out
	}
	rk := resolveClipKeyframes(c, localMs)
	return applyResolvedKeyframes(out, &rk)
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
			Movement:      "STATIC",
			Amplitude:     35.0,
			Freq:          0.15,
			RotateSpeed:   4.0,
			ColorMode:     "MANUAL",
			HsvSpeed:      3.0,
			Saturation:    1.0,
			Value:         1.0,
			StrobeTicks:   4,
			BreathePeriod: 3.0,
			FlowDirection: "FORWARD",
			FlowSpeed:     6.0,
			FlowWidth:     3.0,
			FlowGap:       2.0,
			CarouselTicks: 5,
		},
	}
}

type PreparedPyroEvent struct {
	TimeMs   int64          `json:"timeMs"`
	DeviceID string         `json:"deviceId"`
	Action   string         `json:"action"`
	Patch    map[string]any `json:"patch,omitempty"`
}

type PreparedShow struct {
	ProjectID     string
	Name          string
	StageID       string
	DurationMs    int64
	FixtureKinds  map[string]string
	FixtureSeqs   map[string]int
	MutedTrack    map[string]bool
	TrackTargets  map[string][]string
	Clips         []TimelineClip
	SceneClips    []TimelineClip
	PyroEvents    []PreparedPyroEvent
	PyroDeviceIDs []string
	PatchBuckets  [][]int
	Initial       map[string]protocol.LightingState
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

func supportsMotion(kind string) bool {
	return kind == "profile" || kind == "follow" || kind == "laser"
}

func showDuration(proj ShowProject) int64 {
	dur := proj.DurationMs
	if dur <= 0 {
		dur = 60000
	}
	for _, c := range proj.Clips {
		if end := c.StartMs + c.DurationMs; c.Kind != "pyro" && end > dur {
			dur = end
		}
	}
	return dur
}

func PrepareShow(proj ShowProject) *PreparedShow {
	dur := showDuration(proj)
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
		if kind := fixtureKinds[id]; kind != "" && !supportsMotion(kind) {
			st.Effect.Movement = "STATIC"
		}
		initial[id] = sanitizeLightingState(st)
	}
	for _, tr := range proj.Tracks {
		if tr.Kind == "pyro" {
			continue
		}
		for _, id := range tr.TargetIDs {
			if _, ok := initial[id]; !ok {
				initial[id] = defaultBlackoutState()
			}
		}
	}
	for _, c := range clips {
		if c.Kind == "pyro" {
			continue
		}
		for _, id := range c.TargetIDs {
			if _, ok := initial[id]; !ok {
				initial[id] = defaultBlackoutState()
			}
		}
	}

	bucketCount := int(dur/1000) + 2
	if bucketCount < 2 {
		bucketCount = 2
	}
	patchBuckets := make([][]int, bucketCount)
	var sceneClips []TimelineClip
	for i, c := range clips {
		if c.Muted || mutedTrack[c.TrackID] {
			continue
		}
		if c.Kind == "scene" {
			if c.SceneID != "" {
				sceneClips = append(sceneClips, c)
			}
			continue
		}
		if c.Kind != "patch" {
			continue
		}
		startSec := int(c.StartMs / 1000)
		if startSec < 0 {
			startSec = 0
		}
		endMs := c.StartMs + max64(10, c.DurationMs)
		endSec := int(endMs / 1000)
		if endSec >= bucketCount {
			endSec = bucketCount - 1
		}
		for b := startSec; b <= endSec; b++ {
			patchBuckets[b] = append(patchBuckets[b], i)
		}
	}

	pyroEvents, pyroIDs := preparePyroEvents(proj, clips, trackTargets, mutedTrack, dur)
	return &PreparedShow{
		ProjectID:     proj.ID,
		Name:          proj.Name,
		StageID:       proj.StageID,
		DurationMs:    dur,
		FixtureKinds:  fixtureKinds,
		MutedTrack:    mutedTrack,
		TrackTargets:  trackTargets,
		Clips:         clips,
		SceneClips:    sceneClips,
		PyroEvents:    pyroEvents,
		PyroDeviceIDs: pyroIDs,
		PatchBuckets:  patchBuckets,
		Initial:       initial,
	}
}

func EvaluatePreparedAt(p *PreparedShow, tMs int64) (map[string]protocol.LightingState, map[string]int) {
	desired, groupDelays, _ := evaluatePreparedAtDetailed(p, tMs)
	return desired, groupDelays
}

func evaluatePreparedAtDetailed(p *PreparedShow, tMs int64) (map[string]protocol.LightingState, map[string]int, map[string]int) {
	desired, groupDelays, fixtureStaggers, _ := evaluatePreparedAtWithMeta(p, tMs, -1)
	return desired, groupDelays, fixtureStaggers
}

func clipCrossedStep(c TimelineClip, prevMs, tMs int64) bool {
	if prevMs < 0 {
		return false
	}
	if len(c.Keyframes) == 0 {
		if c.Easing == "step" {
			if prevMs < c.StartMs && c.StartMs <= tMs {
				return true
			}
			endAt := c.StartMs + c.DurationMs
			if c.EndPatch != nil && prevMs < endAt && endAt <= tMs {
				return true
			}
		}
		return false
	}
	defaultEasing := c.Easing
	if defaultEasing == "" {
		defaultEasing = "easeInOut"
	}
	for i := 1; i < len(c.Keyframes); i++ {
		kfAt := c.StartMs + c.Keyframes[i].OffsetMs
		if prevMs < kfAt && kfAt <= tMs {
			mode := c.Keyframes[i-1].Easing
			if mode == "" {
				mode = defaultEasing
			}
			if mode == "step" {
				return true
			}
		}
	}
	return false
}

func shouldSnapTransition(prev protocol.LightingState, hasPrev bool, next protocol.LightingState, isStep bool) bool {
	if !hasPrev || isStep {
		return true
	}
	if prev.Effect.Strobe != next.Effect.Strobe || next.Effect.Strobe {
		return true
	}
	if prev.Enabled != next.Enabled {
		if next.Enabled {
			return next.Intensity > 0.15
		}
		return prev.Intensity > 0.15
	}
	if prev.BeamCount != next.BeamCount || prev.LaserSheet != next.LaserSheet {
		return true
	}
	return false
}

func evaluatePreparedAtWithMeta(p *PreparedShow, tMs, prevMs int64) (map[string]protocol.LightingState, map[string]int, map[string]int, map[string]bool) {
	desired := make(map[string]protocol.LightingState, len(p.Initial))
	for id, st := range p.Initial {
		desired[id] = st
	}
	groupDelays := make(map[string]int)
	fixtureStaggers := make(map[string]int)
	stepInstant := make(map[string]bool)
	if len(p.PatchBuckets) == 0 {
		return desired, groupDelays, fixtureStaggers, stepInstant
	}
	bucketIdx := int(tMs / 1000)
	if bucketIdx < 0 {
		bucketIdx = 0
	} else if bucketIdx >= len(p.PatchBuckets) {
		bucketIdx = len(p.PatchBuckets) - 1
	}

	var staggerOrder []string
	for _, clipIdx := range p.PatchBuckets[bucketIdx] {
		c := p.Clips[clipIdx]
		endMs := c.StartMs + max64(10, c.DurationMs)
		if tMs < c.StartMs || (tMs >= endMs && !(tMs == p.DurationMs && endMs >= p.DurationMs)) {
			continue
		}
		targets := c.TargetIDs
		if len(targets) == 0 {
			targets = p.TrackTargets[c.TrackID]
		}
		if len(targets) == 0 {
			continue
		}
		localMs := tMs - c.StartMs
		rawT := 1.0
		if c.DurationMs > 0 {
			rawT = clampFloat(float64(localMs)/float64(c.DurationMs), 0, 1)
		}
		staggerTicks := evalClipStaggerTicks(c, localMs)
		crossedStep := clipCrossedStep(c, prevMs, tMs)
		var rk resolvedKeyframes
		hasKfs := len(c.Keyframes) > 0
		if hasKfs {
			rk = resolveClipKeyframes(c, localMs)
		}
		for idx, id := range targets {
			base, ok := desired[id]
			if !ok {
				base = p.Initial[id]
			}
			next := applyPatch(base, c.StartPatch, c.EndPatch, rawT, c.Easing)
			if hasKfs && rk.mask != 0 {
				next = applyResolvedKeyframes(next, &rk)
			}
			kind := p.FixtureKinds[id]
			if staggerTicks > 0 {
				seq := idx
				if p.FixtureSeqs != nil {
					if s, ok := p.FixtureSeqs[id]; ok {
						seq = s
					}
				}
				next.Effect.DelayTicks = seq * staggerTicks
				fixtureStaggers[id] = staggerTicks
				staggerOrder = append(staggerOrder, id)
			} else {
				next.Effect.DelayTicks = 0
				delete(fixtureStaggers, id)
			}
			if kind != "" && !supportsMotion(kind) {
				next.Effect.Movement = "STATIC"
			}
			if crossedStep {
				stepInstant[id] = true
			}
			desired[id] = sanitizeLightingState(next)
		}
	}
	for _, id := range staggerOrder {
		ticks, ok := fixtureStaggers[id]
		if !ok || ticks <= 0 {
			continue
		}
		if kind := p.FixtureKinds[id]; kind != "" {
			groupDelays[kind] = ticks
		}
	}
	return desired, groupDelays, fixtureStaggers, stepInstant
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
	proj.DurationMs = showDuration(proj)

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
		if kind := proj.FixtureKinds[id]; kind != "" && !supportsMotion(kind) {
			st.Effect.Movement = "STATIC"
		}
		cur[id] = cloneState(st)
		initial[id] = cloneState(st)
	}
	for _, tr := range proj.Tracks {
		if tr.Kind == "pyro" {
			continue
		}
		for _, id := range tr.TargetIDs {
			if _, ok := initial[id]; !ok {
				def := defaultBlackoutState()
				initial[id] = def
				cur[id] = def
			}
		}
	}
	for _, c := range clips {
		if c.Kind == "pyro" {
			continue
		}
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
			if c.Muted || mutedTrack[c.TrackID] {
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
				if kind := proj.FixtureKinds[id]; kind != "" && !supportsMotion(kind) {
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

	pyroEvents, _ := preparePyroEvents(proj, clips, trackTargets, mutedTrack, proj.DurationMs)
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
		PyroEvents:  pyroEvents,
	}, nil
}

func max64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}

type Store struct {
	dir    string
	saveMu sync.Mutex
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
	if strings.ContainsAny(id, `<>:"/\|?*`) || strings.IndexFunc(id, unicode.IsControl) >= 0 {
		return "", fmt.Errorf("invalid show id")
	}
	clean := strings.TrimSpace(id)
	clean = strings.TrimSuffix(clean, ".mkproj.json")
	clean = strings.TrimSuffix(clean, ".mkshow.json")
	if clean == "" || clean == "." || clean == ".." || !filepath.IsLocal(clean+".mkproj.json") {
		return "", fmt.Errorf("invalid show id")
	}
	return clean, nil
}

func DecodeProject(raw []byte) (ShowProject, error) {
	var proj ShowProject
	if err := json.Unmarshal(bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf")), &proj); err != nil {
		return ShowProject{}, err
	}
	if proj.BaseStates == nil {
		proj.BaseStates = make(map[string]protocol.LightingState)
	}
	if proj.Tracks == nil {
		proj.Tracks = []TimelineTrack{}
	}
	if proj.Clips == nil {
		proj.Clips = []TimelineClip{}
	}
	for i := range proj.Tracks {
		if proj.Tracks[i].Kind == "" {
			proj.Tracks[i].Kind = "fixture"
		}
	}
	for i := range proj.Clips {
		c := &proj.Clips[i]
		if c.Kind == "" {
			if c.SceneID != "" {
				c.Kind = "scene"
			} else {
				c.Kind = "patch"
			}
		}
	}
	return proj, nil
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
		if proj, err := DecodeProject(raw); err == nil {
			out = append(out, proj)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].UpdatedAt > out[j].UpdatedAt
	})
	return out, nil
}

var importIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

func (s *Store) unusedProjectID(id string) (string, error) {
	next := time.Now().UnixMilli()
	if !importIDPattern.MatchString(id) || !filepath.IsLocal(id+".mkproj.json") {
		id = ""
	}
	for {
		if id == "" {
			id = fmt.Sprintf("show-%d", next)
			next++
		}
		_, err := os.Stat(filepath.Join(s.dir, id+".mkproj.json"))
		if os.IsNotExist(err) {
			return id, nil
		}
		if err != nil {
			return "", err
		}
		id = ""
	}
}

func (s *Store) SaveImportedProject(proj ShowProject) (ShowProject, error) {
	return s.saveProject(proj, true)
}

func (s *Store) SaveProject(proj ShowProject) (ShowProject, error) {
	return s.saveProject(proj, false)
}

func (s *Store) saveProject(proj ShowProject, importing bool) (ShowProject, error) {
	s.saveMu.Lock()
	defer s.saveMu.Unlock()
	clean, err := sanitizeID(proj.ID)
	if importing || err != nil {
		clean, err = s.unusedProjectID(proj.ID)
		if err != nil {
			return proj, err
		}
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
	pending, err := os.CreateTemp(s.dir, ".mkproj-*.tmp")
	if err != nil {
		return proj, err
	}
	defer os.Remove(pending.Name())
	_, writeErr := pending.Write(raw)
	closeErr := pending.Close()
	if writeErr != nil {
		return proj, writeErr
	}
	if closeErr != nil {
		return proj, closeErr
	}
	return proj, os.Rename(pending.Name(), path)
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
	proj, err := DecodeProject(raw)
	if err != nil {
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
	s.saveMu.Lock()
	defer s.saveMu.Unlock()

	projPath := filepath.Join(s.dir, clean+".mkproj.json")
	var mediaBase string
	if raw, readErr := os.ReadFile(projPath); readErr == nil {
		if proj, decErr := DecodeProject(raw); decErr == nil && proj.Audio != nil {
			base := filepath.Base(strings.TrimSpace(proj.Audio.MediaKey))
			if base != "" && base != "." && base != "/" {
				mediaBase = base
			}
		}
	}

	_ = os.Remove(filepath.Join(s.dir, clean+".mkshow.json"))
	if err := os.Remove(projPath); err != nil && !os.IsNotExist(err) {
		return err
	}
	if mediaBase != "" && !s.isMediaReferencedLocked(mediaBase) {
		_ = os.Remove(filepath.Join(s.dir, "media", mediaBase))
	}
	return nil
}

func (s *Store) isMediaReferencedLocked(mediaBase string) bool {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return true
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".mkproj.json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(s.dir, e.Name()))
		if err != nil {
			continue
		}
		proj, err := DecodeProject(raw)
		if err != nil || proj.Audio == nil {
			continue
		}
		if filepath.Base(strings.TrimSpace(proj.Audio.MediaKey)) == mediaBase {
			return true
		}
	}
	return false
}
