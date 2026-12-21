package protocol

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"math"
	"strconv"
	"strings"
)

const (
	UdpMagic            uint32 = 0x4d4b4d43
	UdpVersion          byte   = 1
	UdpTypeHello        byte   = 1
	UdpTypeAck          byte   = 2
	UdpTypeState        byte   = 3
	UdpTypeHelloExt     byte   = 4
	UdpHeaderSize              = 38
	UdpTagSize                 = 16
	UdpMaxPacket               = 1200
	UdpV1RecordSize            = 81
	UdpExtRecordSize           = 106
	UdpV1MaxRecords            = 14
	UdpExtMaxRecords           = 10
)

type DecodedPacket struct {
	Type    byte
	Session [16]byte
	Seq     int64
	TimeMs  int64
	Payload []byte
}

func ParseUUIDBytes(s string) ([16]byte, error) {
	var out [16]byte
	clean := strings.ReplaceAll(strings.TrimSpace(s), "-", "")
	if len(clean) != 32 {
		return out, errors.New("invalid uuid")
	}
	for i := 0; i < 16; i++ {
		v, err := strconv.ParseUint(clean[i*2:i*2+2], 16, 8)
		if err != nil {
			return out, err
		}
		out[i] = byte(v)
	}
	return out, nil
}

func FormatUUIDBytes(b [16]byte) string {
	const hex = "0123456789abcdef"
	var buf [36]byte
	pos := 0
	for i := 0; i < 16; i++ {
		if i == 4 || i == 6 || i == 8 || i == 10 {
			buf[pos] = '-'
			pos++
		}
		buf[pos] = hex[b[i]>>4]
		buf[pos+1] = hex[b[i]&0x0f]
		pos += 2
	}
	return string(buf[:])
}

func EncodeUdpPacket(pktType byte, session [16]byte, seq, timeMs int64, payload, key []byte) []byte {
	total := UdpHeaderSize + len(payload) + UdpTagSize
	out := make([]byte, total)
	binary.BigEndian.PutUint32(out[0:4], UdpMagic)
	out[4] = UdpVersion
	out[5] = pktType
	copy(out[6:22], session[:])
	binary.BigEndian.PutUint64(out[22:30], uint64(seq))
	binary.BigEndian.PutUint64(out[30:38], uint64(timeMs))
	copy(out[38:38+len(payload)], payload)
	mac := hmac.New(sha256.New, key)
	mac.Write(out[:UdpHeaderSize+len(payload)])
	sum := mac.Sum(nil)
	copy(out[UdpHeaderSize+len(payload):], sum[:UdpTagSize])
	return out
}

func DecodeUdpPacket(raw, key []byte) (*DecodedPacket, bool) {
	if len(raw) < UdpHeaderSize+UdpTagSize || len(raw) > UdpMaxPacket {
		return nil, false
	}
	if binary.BigEndian.Uint32(raw[0:4]) != UdpMagic || raw[4] != UdpVersion {
		return nil, false
	}
	payloadEnd := len(raw) - UdpTagSize
	mac := hmac.New(sha256.New, key)
	mac.Write(raw[:payloadEnd])
	sum := mac.Sum(nil)
	if !hmac.Equal(sum[:UdpTagSize], raw[payloadEnd:]) {
		return nil, false
	}
	var session [16]byte
	copy(session[:], raw[6:22])
	payload := make([]byte, payloadEnd-UdpHeaderSize)
	copy(payload, raw[UdpHeaderSize:payloadEnd])
	return &DecodedPacket{
		Type:    raw[5],
		Session: session,
		Seq:     int64(binary.BigEndian.Uint64(raw[22:30])),
		TimeMs:  int64(binary.BigEndian.Uint64(raw[30:38])),
		Payload: payload,
	}, true
}

func IsExtendedStatePayload(payload []byte) bool {
	if len(payload) < 2 {
		return false
	}
	count := int(binary.BigEndian.Uint16(payload[0:2]))
	return count > 0 && count <= UdpExtMaxRecords && len(payload) == 2+UdpExtRecordSize*count
}

func DecodeUdpStates(payload []byte) []UdpStateUpdate {
	if len(payload) < 2 {
		return nil
	}
	count := int(binary.BigEndian.Uint16(payload[0:2]))
	if count == 0 {
		return nil
	}
	if count <= UdpExtMaxRecords && len(payload) == 2+UdpExtRecordSize*count {
		return readExtStates(payload[2:], count)
	}
	if count <= UdpV1MaxRecords && len(payload) == 2+UdpV1RecordSize*count {
		return readV1States(payload[2:], count)
	}
	return nil
}

func readFloat32(b []byte) float64 {
	return float64(math.Float32frombits(binary.BigEndian.Uint32(b)))
}

func clampF(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func readV1States(data []byte, count int) []UdpStateUpdate {
	out := make([]UdpStateUpdate, 0, count)
	off := 0
	for i := 0; i < count; i++ {
		var uuid [16]byte
		copy(uuid[:], data[off:off+16])
		off += 16
		revision := int64(binary.BigEndian.Uint64(data[off : off+8]))
		off += 8
		enabled := data[off] != 0
		off++
		color := int32(binary.BigEndian.Uint32(data[off : off+4]))
		off += 4
		intensity := readFloat32(data[off : off+4])
		pan := readFloat32(data[off+4 : off+8])
		tilt := readFloat32(data[off+8 : off+12])
		angle := readFloat32(data[off+12 : off+16])
		length := readFloat32(data[off+16 : off+20])
		off += 20
		brightness := int(int8(data[off]))
		flags := int(int8(data[off+1]))
		off += 2
		period := readFloat32(data[off : off+4])
		frequency := readFloat32(data[off+4 : off+8])
		panAmp := readFloat32(data[off+8 : off+12])
		tiltAmp := readFloat32(data[off+12 : off+16])
		phase := readFloat32(data[off+16 : off+20])
		off += 20
		chaseCount := int(binary.BigEndian.Uint16(data[off : off+2]))
		off += 2
		start := int64(binary.BigEndian.Uint64(data[off : off+8]))
		off += 8

		if !(intensity >= 0 && intensity <= 1 && pan >= -180 && pan <= 180 && tilt >= -90 && tilt <= 90 &&
			angle >= 0.1 && angle <= 90 && length >= 1 && length <= 64 && period >= 0.2 && period <= 60 &&
			frequency >= 0.1 && frequency <= 20 && panAmp >= 0 && panAmp <= 180 && tiltAmp >= 0 && tiltAmp <= 90 &&
			phase >= 0 && phase <= 1 && chaseCount >= 1 && chaseCount <= 4096) {
			return nil
		}

		rainbow := (flags & 1) != 0
		swing := (flags & 2) != 0
		strobe := brightness == 1
		breathe := brightness == 2
		breathePeriod := 3.0
		if breathe {
			breathePeriod = clampF(period, 0.3, 20.0)
		}
		movement := "STATIC"
		if swing {
			if panAmp >= tiltAmp {
				movement = "SWING_YAW"
			} else {
				movement = "SWING_PITCH"
			}
		}
		amp := panAmp
		if movement == "SWING_PITCH" {
			amp = tiltAmp
		}
		if period < 0.2 {
			period = 0.2
		}
		freq := clampF((2.0*math.Pi)/(period*20.0), 0.0, 6.283)
		if frequency < 0.1 {
			frequency = 0.1
		}
		strobeTicks := int(math.Round(10.0 / frequency))
		if strobeTicks < 1 {
			strobeTicks = 1
		} else if strobeTicks > 100 {
			strobeTicks = 100
		}
		colorMode := "MANUAL"
		if rainbow {
			colorMode = "HSV_GRADIENT"
		}
		out = append(out, UdpStateUpdate{
			ID: FormatUUIDBytes(uuid),
			State: LightingState{
				Enabled:    enabled,
				Color:      int(color) & 0xFFFFFF,
				Intensity:  intensity,
				Pan:        pan,
				Tilt:       tilt,
				Angle:      angle,
				Length:     length,
				BeamCount:  7,
				FanAngle:   60.0,
				FanRoll:    0.0,
				Thickness:  0.0625,
				LaserSheet: false,
				Revision:   revision,
				Effect: EffectSpec{
					Movement:         movement,
					Amplitude:        amp,
					Freq:             freq,
					RotateSpeed:      4.0,
					ColorMode:        colorMode,
					HsvSpeed:         3.0,
					Phase:            phase * 360.0,
					Saturation:       1.0,
					Value:            1.0,
					Strobe:           strobe,
					StrobeTicks:      strobeTicks,
					HoldStrobe:       false,
					Breathe:          breathe,
					BreathePeriod:    breathePeriod,
					Flow:             brightness == 3,
					FlowDirection:    "FORWARD",
					FlowSpeed:        4.0,
					FlowWidth:        3.0,
					FlowGap:          2.0,
					FlowSlot:         0,
					FlowCount:        0,
					DelayTicks:       0,
					CarouselSlot:     0,
					CarouselCount:    0,
					CarouselTicks:    5,
					InstantSwitch:    false,
					Start:            start,
				},
			},
		})
	}
	return out
}

func readExtStates(data []byte, count int) []UdpStateUpdate {
	out := make([]UdpStateUpdate, 0, count)
	off := 0
	for i := 0; i < count; i++ {
		var uuid [16]byte
		copy(uuid[:], data[off:off+16])
		off += 16
		revision := int64(binary.BigEndian.Uint64(data[off : off+8]))
		off += 8
		flags := data[off]
		off++
		enabled := (flags & 1) != 0
		laserSheet := (flags & 2) != 0
		strobe := (flags & 4) != 0
		holdStrobe := (flags & 8) != 0
		breathe := (flags & 128) != 0
		colorMode := "MANUAL"
		if (flags & 16) != 0 {
			colorMode = "HSV_GRADIENT"
		}
		var movement string
		switch (flags >> 5) & 3 {
		case 1:
			movement = "SWING_YAW"
		case 2:
			movement = "SWING_PITCH"
		case 3:
			movement = "ROTATE"
		default:
			movement = "STATIC"
		}
		color := int32(binary.BigEndian.Uint32(data[off : off+4]))
		off += 4
		intensity := readFloat32(data[off : off+4])
		pan := readFloat32(data[off+4 : off+8])
		tilt := readFloat32(data[off+8 : off+12])
		angle := readFloat32(data[off+12 : off+16])
		length := readFloat32(data[off+16 : off+20])
		off += 20
		beamCount := int(data[off])
		off++
		fanAngle := readFloat32(data[off : off+4])
		fanRoll := readFloat32(data[off+4 : off+8])
		thickness := readFloat32(data[off+8 : off+12])
		amplitude := readFloat32(data[off+12 : off+16])
		freq := readFloat32(data[off+16 : off+20])
		rotateSpeed := readFloat32(data[off+20 : off+24])
		hsvSpeed := readFloat32(data[off+24 : off+28])
		phase := readFloat32(data[off+28 : off+32])
		saturation := readFloat32(data[off+32 : off+36])
		value := readFloat32(data[off+36 : off+40])
		off += 40
		strobeTicks := int(data[off])
		carouselTicks := int(data[off+1])
		off += 2
		delayTicks := int(binary.BigEndian.Uint16(data[off : off+2]))
		carouselSlot := int(binary.BigEndian.Uint16(data[off+2 : off+4]))
		carouselCount := int(binary.BigEndian.Uint16(data[off+4 : off+6]))
		off += 6
		packed := binary.BigEndian.Uint64(data[off : off+8])
		off += 8

		if !(intensity >= 0 && intensity <= 1 && pan >= -180 && pan <= 180 && tilt >= -90 && tilt <= 90 &&
			angle >= 0.1 && angle <= 90 && length >= 0.5 && length <= 128 &&
			beamCount >= 1 && beamCount <= 32 && fanAngle >= 0 && fanAngle <= 180 &&
			fanRoll >= -360 && fanRoll <= 360 && thickness >= 0.005 && thickness <= 2.0 &&
			amplitude >= 0 && amplitude <= 180 && freq >= 0 && freq <= 6.284 &&
			rotateSpeed >= -45 && rotateSpeed <= 45 && hsvSpeed >= 0 && hsvSpeed <= 60 &&
			phase >= 0 && phase <= 360 && saturation >= 0 && saturation <= 1 && value >= 0 && value <= 1 &&
			strobeTicks >= 1 && strobeTicks <= 100 && carouselTicks >= 1 && carouselTicks <= 100) {
			return nil
		}

		breatheTenths := int((packed >> 56) & 0xff)
		breathePeriod := 3.0
		if breatheTenths >= 3 && breatheTenths <= 200 {
			breathePeriod = float64(breatheTenths) / 10.0
		}
		flow := ((packed >> 55) & 1) != 0
		var flowDirection string
		switch (packed >> 53) & 3 {
		case 1:
			flowDirection = "REVERSE"
		case 2:
			flowDirection = "CENTER_OUT"
		case 3:
			flowDirection = "CENTER_IN"
		default:
			flowDirection = "FORWARD"
		}
		flowSpeedTenths := int((packed >> 45) & 0xff)
		flowSpeed := 4.0
		if flowSpeedTenths >= 5 && flowSpeedTenths <= 200 {
			flowSpeed = float64(flowSpeedTenths) / 10.0
		}
		flowWidthQ := int((packed >> 39) & 0x3f)
		flowWidth := 3.0
		if flowWidthQ >= 4 && flowWidthQ <= 48 {
			flowWidth = float64(flowWidthQ) / 4.0
		}
		flowGapQ := int((packed >> 33) & 0x3f)
		flowGap := 2.0
		if flowGapQ >= 2 && flowGapQ <= 48 {
			flowGap = float64(flowGapQ) / 4.0
		}
		flowSlot := 0
		flowCount := 0
		if flow {
			flowSlot = int((packed >> 22) & 0x7ff)
			flowCount = int((packed >> 11) & 0x7ff)
		}
		instantSwitch := ((packed >> 10) & 1) != 0
		streamSmooth := ((packed >> 9) & 1) != 0

		out = append(out, UdpStateUpdate{
			ID: FormatUUIDBytes(uuid),
			State: LightingState{
				Enabled:    enabled,
				Color:      int(color) & 0xFFFFFF,
				Intensity:  intensity,
				Pan:        pan,
				Tilt:       tilt,
				Angle:      angle,
				Length:     length,
				BeamCount:  beamCount,
				FanAngle:   fanAngle,
				FanRoll:    fanRoll,
				Thickness:  thickness,
				LaserSheet: laserSheet,
				Revision:   revision,
				Effect: EffectSpec{
					Movement:         movement,
					Amplitude:        amplitude,
					Freq:             freq,
					RotateSpeed:      rotateSpeed,
					ColorMode:        colorMode,
					HsvSpeed:         hsvSpeed,
					Phase:            phase,
					Saturation:       saturation,
					Value:            value,
					Strobe:           strobe,
					StrobeTicks:      strobeTicks,
					HoldStrobe:       holdStrobe,
					Breathe:          breathe,
					BreathePeriod:    breathePeriod,
					Flow:             flow,
					FlowDirection:    flowDirection,
					FlowSpeed:        flowSpeed,
					FlowWidth:        flowWidth,
					FlowGap:          flowGap,
					FlowSlot:         flowSlot,
					FlowCount:        flowCount,
					DelayTicks:       delayTicks,
					CarouselSlot:     carouselSlot,
					CarouselCount:    carouselCount,
					CarouselTicks:    carouselTicks,
					InstantSwitch:    instantSwitch,
					StreamSmooth:     streamSmooth,
					Start:            0,
				},
			},
		})
	}
	return out
}
