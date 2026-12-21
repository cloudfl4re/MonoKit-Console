package protocol

import (
	"encoding/binary"
	"math"
	"testing"
)

func buildExtRecord(id [16]byte, rev uint64, flags byte, intensity float32, packed uint64) []byte {
	buf := make([]byte, 2+UdpExtRecordSize)
	binary.BigEndian.PutUint16(buf[0:2], 1)
	off := 2
	copy(buf[off:off+16], id[:])
	off += 16
	binary.BigEndian.PutUint64(buf[off:off+8], rev)
	off += 8
	buf[off] = flags
	off++
	binary.BigEndian.PutUint32(buf[off:off+4], 0xFF8800)
	off += 4
	putF32 := func(v float32) {
		binary.BigEndian.PutUint32(buf[off:off+4], math.Float32bits(v))
		off += 4
	}
	putF32(intensity) // intensity
	putF32(15.0)      // pan
	putF32(30.0)      // tilt
	putF32(12.0)      // angle
	putF32(20.0)      // length
	buf[off] = 7      // beamCount
	off++
	putF32(60.0)   // fanAngle
	putF32(0.0)    // fanRoll
	putF32(0.0625) // thickness
	putF32(30.0)   // amplitude
	putF32(0.5)    // freq
	putF32(4.0)    // rotateSpeed
	putF32(3.0)    // hsvSpeed
	putF32(90.0)   // phase
	putF32(1.0)    // saturation
	putF32(1.0)    // value
	buf[off] = 4   // strobeTicks
	buf[off+1] = 5 // carouselTicks
	off += 2
	binary.BigEndian.PutUint16(buf[off:off+2], 0) // delayTicks
	binary.BigEndian.PutUint16(buf[off+2:off+4], 0)
	binary.BigEndian.PutUint16(buf[off+4:off+6], 0)
	off += 6
	binary.BigEndian.PutUint64(buf[off:off+8], packed)
	return buf
}

func TestDecodeUdpStatesStreamSmoothAndInstantBits(t *testing.T) {
	id, err := ParseUUIDBytes("11111111-2222-3333-4444-555555555555")
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name         string
		packed       uint64
		wantInstant  bool
		wantSmooth   bool
	}{
		{
			name:        "legacy_manual_both_zero",
			packed:      uint64(30) << 56,
			wantInstant: false,
			wantSmooth:  false,
		},
		{
			name:        "stream_smooth_bit9",
			packed:      (uint64(30) << 56) | (1 << 9),
			wantInstant: false,
			wantSmooth:  true,
		},
		{
			name:        "instant_switch_bit10",
			packed:      (uint64(30) << 56) | (1 << 10),
			wantInstant: true,
			wantSmooth:  false,
		},
		{
			name:        "both_bits_set",
			packed:      (uint64(30) << 56) | (1 << 10) | (1 << 9),
			wantInstant: true,
			wantSmooth:  true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := buildExtRecord(id, 42, 1, 0.75, tc.packed)
			if !IsExtendedStatePayload(raw) {
				t.Fatalf("expected extended payload")
			}
			updates := DecodeUdpStates(raw)
			if len(updates) != 1 {
				t.Fatalf("expected 1 update, got %d", len(updates))
			}
			got := updates[0].State.Effect
			if got.InstantSwitch != tc.wantInstant {
				t.Fatalf("InstantSwitch: got %v want %v", got.InstantSwitch, tc.wantInstant)
			}
			if got.StreamSmooth != tc.wantSmooth {
				t.Fatalf("StreamSmooth: got %v want %v", got.StreamSmooth, tc.wantSmooth)
			}
		})
	}
}
