package app

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/braheezy/shine-mp3/pkg/mp3"
	"github.com/mewkiz/flac"
	"monokit-console/internal/show"
)

const (
	maxTranscodeInputBytes = 256 << 20
	mp3StereoBitrateKbps   = 192
	mp3MonoBitrateKbps     = 128
	mp3FrameSamples        = 1152
)

func ptrBoolEqual(a, b *bool) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func ptrIntEqual(a, b *int) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func ptrFloatEqual(a, b *float64) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return math.Abs(*a-*b) <= 1e-9
}

func ptrStrEqual(a, b *string) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}

func cuePatchEqual(a, b *show.CuePatch) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return ptrBoolEqual(a.Enabled, b.Enabled) &&
		ptrIntEqual(a.Color, b.Color) &&
		ptrFloatEqual(a.Intensity, b.Intensity) &&
		ptrFloatEqual(a.Pan, b.Pan) &&
		ptrFloatEqual(a.Tilt, b.Tilt) &&
		ptrFloatEqual(a.Angle, b.Angle) &&
		ptrFloatEqual(a.Length, b.Length) &&
		ptrIntEqual(a.BeamCount, b.BeamCount) &&
		ptrFloatEqual(a.FanAngle, b.FanAngle) &&
		ptrFloatEqual(a.FanRoll, b.FanRoll) &&
		ptrFloatEqual(a.Thickness, b.Thickness) &&
		ptrBoolEqual(a.LaserSheet, b.LaserSheet) &&
		ptrStrEqual(a.Movement, b.Movement) &&
		ptrFloatEqual(a.Amplitude, b.Amplitude) &&
		ptrFloatEqual(a.Freq, b.Freq) &&
		ptrFloatEqual(a.RotateSpeed, b.RotateSpeed) &&
		ptrStrEqual(a.ColorMode, b.ColorMode) &&
		ptrFloatEqual(a.HsvSpeed, b.HsvSpeed) &&
		ptrFloatEqual(a.Phase, b.Phase) &&
		ptrFloatEqual(a.Saturation, b.Saturation) &&
		ptrFloatEqual(a.Value, b.Value) &&
		ptrBoolEqual(a.Strobe, b.Strobe) &&
		ptrIntEqual(a.StrobeTicks, b.StrobeTicks) &&
		ptrBoolEqual(a.Breathe, b.Breathe) &&
		ptrFloatEqual(a.BreathePeriod, b.BreathePeriod) &&
		ptrBoolEqual(a.Flow, b.Flow) &&
		ptrStrEqual(a.FlowDirection, b.FlowDirection) &&
		ptrFloatEqual(a.FlowSpeed, b.FlowSpeed) &&
		ptrFloatEqual(a.FlowWidth, b.FlowWidth) &&
		ptrFloatEqual(a.FlowGap, b.FlowGap) &&
		ptrStrEqual(a.FollowTarget, b.FollowTarget) &&
		ptrIntEqual(a.StaggerTicks, b.StaggerTicks)
}

func compactProjectForExport(proj show.ShowProject) show.ShowProject {
	out := proj
	trackTargets := make(map[string][]string, len(proj.Tracks))
	if len(proj.Tracks) > 0 {
		out.Tracks = make([]show.TimelineTrack, len(proj.Tracks))
		for i, tr := range proj.Tracks {
			cp := tr
			if len(tr.TargetIDs) > 0 {
				cp.TargetIDs = slices.Clone(tr.TargetIDs)
				trackTargets[tr.ID] = cp.TargetIDs
			}
			out.Tracks[i] = cp
		}
	}
	if len(proj.Clips) > 0 {
		out.Clips = make([]show.TimelineClip, len(proj.Clips))
		for i, c := range proj.Clips {
			cp := c
			if c.Kind == "patch" {
				if c.StartPatch != nil && c.EndPatch != nil && cuePatchEqual(c.StartPatch, c.EndPatch) {
					cp.EndPatch = nil
				}
				if len(c.TargetIDs) > 0 && slices.Equal(c.TargetIDs, trackTargets[c.TrackID]) {
					cp.TargetIDs = nil
				} else if len(c.TargetIDs) > 0 {
					cp.TargetIDs = slices.Clone(c.TargetIDs)
				}
			}
			out.Clips[i] = cp
		}
	}
	if proj.Audio != nil {
		a := *proj.Audio
		if len(a.ManualBeats) == 0 && a.BeatGear <= 1 && a.BeatPhase == 0 && len(a.RawBeats) > 0 && slices.Equal(a.RawBeats, a.Beats) {
			a.RawBeats = nil
		}
		out.Audio = &a
	}
	return out
}

func restoreCompactedProject(proj *show.ShowProject) {
	if proj == nil {
		return
	}
	trackTargets := make(map[string][]string, len(proj.Tracks))
	for _, tr := range proj.Tracks {
		if len(tr.TargetIDs) > 0 {
			trackTargets[tr.ID] = tr.TargetIDs
		}
	}
	for i := range proj.Clips {
		c := &proj.Clips[i]
		if c.Kind == "patch" && len(c.TargetIDs) == 0 {
			if tt := trackTargets[c.TrackID]; len(tt) > 0 {
				c.TargetIDs = slices.Clone(tt)
			}
		}
	}
	if proj.Audio != nil {
		a := proj.Audio
		if len(a.RawBeats) == 0 && len(a.Beats) > 0 && (a.BeatSource == "auto" || (a.BeatSource == "" && len(a.ManualBeats) == 0)) {
			a.RawBeats = slices.Clone(a.Beats)
		}
	}
}

func replaceExtToMP3(name string) string {
	ext := filepath.Ext(name)
	if ext == "" {
		return name + ".mp3"
	}
	return strings.TrimSuffix(name, ext) + ".mp3"
}

func isLosslessAudioExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".flac", ".wav":
		return true
	default:
		return false
	}
}

func transcodeAudioForExport(mediaPath string) ([]byte, bool) {
	ext := strings.ToLower(filepath.Ext(mediaPath))
	if !isLosslessAudioExt(ext) {
		return nil, false
	}
	st, err := os.Stat(mediaPath)
	if err != nil || st.IsDir() || st.Size() <= 0 || st.Size() > maxTranscodeInputBytes {
		return nil, false
	}
	var (
		samples    []int16
		sampleRate int
		channels   int
	)
	switch ext {
	case ".flac":
		samples, sampleRate, channels, err = decodeFlacToPCM16(mediaPath)
	case ".wav":
		samples, sampleRate, channels, err = decodeWavToPCM16(mediaPath)
	default:
		return nil, false
	}
	if err != nil || len(samples) == 0 || sampleRate <= 0 || (channels != 1 && channels != 2) {
		return nil, false
	}

	targetRate := selectMP3SampleRate(sampleRate)
	if targetRate != sampleRate {
		samples = resamplePCM16(samples, channels, sampleRate, targetRate)
		sampleRate = targetRate
	}

	mp3Data, err := encodePCM16ToMP3(samples, sampleRate, channels)
	if err != nil || len(mp3Data) == 0 || int64(len(mp3Data)) >= st.Size() {
		return nil, false
	}
	return mp3Data, true
}

func clampInt16(v int32) int16 {
	if v > 32767 {
		return 32767
	}
	if v < -32768 {
		return -32768
	}
	return int16(v)
}

func scaleSampleToInt16(s int32, bps uint8) int16 {
	switch {
	case bps == 16:
		return clampInt16(s)
	case bps > 16:
		shift := uint(bps - 16)
		round := int64(1) << (shift - 1)
		v := (int64(s) + round) >> shift
		if v > 32767 {
			return 32767
		}
		if v < -32768 {
			return -32768
		}
		return int16(v)
	case bps > 0:
		shift := uint(16 - bps)
		return clampInt16(s << shift)
	default:
		return 0
	}
}

func decodeFlacToPCM16(path string) ([]int16, int, int, error) {
	stream, err := flac.Open(path)
	if err != nil {
		return nil, 0, 0, err
	}
	defer stream.Close()

	info := stream.Info
	if info == nil || info.SampleRate == 0 || info.NChannels == 0 || info.BitsPerSample == 0 {
		return nil, 0, 0, fmt.Errorf("invalid flac stream info")
	}
	srcCh := int(info.NChannels)
	outCh := 2
	if srcCh == 1 {
		outCh = 1
	}
	bps := info.BitsPerSample

	var capHint int
	if info.NSamples > 0 && info.NSamples < 60_000_000 {
		capHint = int(info.NSamples) * outCh
	}
	out := make([]int16, 0, capHint)

	for {
		fr, err := stream.ParseNext()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, 0, 0, err
		}
		n := len(fr.Subframes[0].Samples)
		if n == 0 {
			continue
		}
		if outCh == 1 {
			s0 := fr.Subframes[0].Samples
			for i := 0; i < n; i++ {
				out = append(out, scaleSampleToInt16(s0[i], bps))
			}
		} else if srcCh == 2 {
			s0 := fr.Subframes[0].Samples
			s1 := fr.Subframes[1].Samples
			for i := 0; i < n; i++ {
				out = append(out, scaleSampleToInt16(s0[i], bps), scaleSampleToInt16(s1[i], bps))
			}
		} else {
			leftCount := (srcCh + 1) / 2
			rightCount := srcCh / 2
			for i := 0; i < n; i++ {
				var lSum, rSum int64
				for c := 0; c < srcCh; c++ {
					val := int64(scaleSampleToInt16(fr.Subframes[c].Samples[i], bps))
					if c%2 == 0 {
						lSum += val
					} else {
						rSum += val
					}
				}
				out = append(out, clampInt16(int32(lSum/int64(leftCount))), clampInt16(int32(rSum/int64(rightCount))))
			}
		}
	}
	return out, int(info.SampleRate), outCh, nil
}

func decodeWavToPCM16(path string) ([]int16, int, int, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, 0, err
	}
	defer f.Close()

	var riffHdr [12]byte
	if _, err := io.ReadFull(f, riffHdr[:]); err != nil {
		return nil, 0, 0, err
	}
	if string(riffHdr[0:4]) != "RIFF" || string(riffHdr[8:12]) != "WAVE" {
		return nil, 0, 0, fmt.Errorf("not a valid RIFF WAVE file")
	}

	var (
		hasFmt     bool
		audioFmt   uint16
		numCh      int
		sampleRate int
		bps        int
		pcmRaw     []byte
	)

	var chunkHdr [8]byte
	for {
		_, err := io.ReadFull(f, chunkHdr[:])
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			break
		}
		if err != nil {
			return nil, 0, 0, err
		}
		id := string(chunkHdr[0:4])
		size := int64(binary.LittleEndian.Uint32(chunkHdr[4:8]))
		if size < 0 || size > maxTranscodeInputBytes {
			return nil, 0, 0, fmt.Errorf("wav chunk too large")
		}

		switch id {
		case "fmt ":
			buf := make([]byte, size)
			if _, err := io.ReadFull(f, buf); err != nil {
				return nil, 0, 0, err
			}
			if len(buf) < 16 {
				return nil, 0, 0, fmt.Errorf("invalid wav fmt chunk")
			}
			audioFmt = binary.LittleEndian.Uint16(buf[0:2])
			numCh = int(binary.LittleEndian.Uint16(buf[2:4]))
			sampleRate = int(binary.LittleEndian.Uint32(buf[4:8]))
			bps = int(binary.LittleEndian.Uint16(buf[14:16]))
			if audioFmt == 0xFFFE && len(buf) >= 40 {
				audioFmt = binary.LittleEndian.Uint16(buf[24:26])
			}
			hasFmt = true
		case "data":
			pcmRaw = make([]byte, size)
			n, rErr := io.ReadFull(f, pcmRaw)
			if rErr != nil && rErr != io.EOF && rErr != io.ErrUnexpectedEOF {
				return nil, 0, 0, rErr
			}
			pcmRaw = pcmRaw[:n]
		default:
			if _, err := f.Seek(size, io.SeekCurrent); err != nil {
				return nil, 0, 0, err
			}
		}
		if size%2 == 1 {
			_, _ = f.Seek(1, io.SeekCurrent)
		}
		if hasFmt && len(pcmRaw) > 0 {
			break
		}
	}

	if !hasFmt || len(pcmRaw) == 0 || numCh <= 0 || sampleRate <= 0 {
		return nil, 0, 0, fmt.Errorf("incomplete wav data")
	}
	if audioFmt != 1 && audioFmt != 3 {
		return nil, 0, 0, fmt.Errorf("unsupported wav format: %d", audioFmt)
	}
	bytesPerSample := bps / 8
	if bytesPerSample <= 0 || bps%8 != 0 {
		return nil, 0, 0, fmt.Errorf("unsupported wav bit depth: %d", bps)
	}
	frameBytes := bytesPerSample * numCh
	totalFrames := len(pcmRaw) / frameBytes
	if totalFrames == 0 {
		return nil, 0, 0, fmt.Errorf("empty wav frames")
	}

	outCh := 2
	if numCh == 1 {
		outCh = 1
	}
	out := make([]int16, 0, totalFrames*outCh)

	readSample := func(off int) int16 {
		if audioFmt == 3 {
			switch bytesPerSample {
			case 4:
				fv := math.Float32frombits(binary.LittleEndian.Uint32(pcmRaw[off : off+4]))
				if fv > 1 {
					fv = 1
				} else if fv < -1 {
					fv = -1
				}
				return clampInt16(int32(math.Round(float64(fv) * 32767.0)))
			case 8:
				fv := math.Float64frombits(binary.LittleEndian.Uint64(pcmRaw[off : off+8]))
				if fv > 1 {
					fv = 1
				} else if fv < -1 {
					fv = -1
				}
				return clampInt16(int32(math.Round(fv * 32767.0)))
			default:
				return 0
			}
		}
		switch bytesPerSample {
		case 1:
			return int16(int(pcmRaw[off])-128) << 8
		case 2:
			return int16(binary.LittleEndian.Uint16(pcmRaw[off : off+2]))
		case 3:
			u := uint32(pcmRaw[off]) | (uint32(pcmRaw[off+1]) << 8) | (uint32(pcmRaw[off+2]) << 16)
			if u&0x800000 != 0 {
				u |= 0xFF000000
			}
			return scaleSampleToInt16(int32(u), 24)
		case 4:
			v := int32(binary.LittleEndian.Uint32(pcmRaw[off : off+4]))
			return scaleSampleToInt16(v, 32)
		default:
			return 0
		}
	}

	leftCount := (numCh + 1) / 2
	rightCount := numCh / 2
	for fIdx := 0; fIdx < totalFrames; fIdx++ {
		base := fIdx * frameBytes
		if outCh == 1 {
			out = append(out, readSample(base))
		} else if numCh == 2 {
			out = append(out, readSample(base), readSample(base+bytesPerSample))
		} else {
			var lSum, rSum int64
			for c := 0; c < numCh; c++ {
				val := int64(readSample(base + c*bytesPerSample))
				if c%2 == 0 {
					lSum += val
				} else {
					rSum += val
				}
			}
			out = append(out, clampInt16(int32(lSum/int64(leftCount))), clampInt16(int32(rSum/int64(rightCount))))
		}
	}
	return out, sampleRate, outCh, nil
}

func selectMP3SampleRate(srcRate int) int {
	switch srcRate {
	case 44100, 48000, 32000:
		return srcRate
	}
	if srcRate > 48000 && srcRate%48000 == 0 {
		return 48000
	}
	if srcRate > 44100 && srcRate%44100 == 0 {
		return 44100
	}
	return 44100
}

func resamplePCM16(in []int16, channels, srcRate, dstRate int) []int16 {
	if srcRate == dstRate || len(in) == 0 || channels <= 0 {
		return in
	}
	srcFrames := len(in) / channels
	if srcFrames == 0 {
		return in
	}
	if srcRate > dstRate && srcRate%dstRate == 0 {
		factor := srcRate / dstRate
		dstFrames := srcFrames / factor
		out := make([]int16, dstFrames*channels)
		for i := 0; i < dstFrames; i++ {
			for ch := 0; ch < channels; ch++ {
				var sum int64
				for k := 0; k < factor; k++ {
					sum += int64(in[(i*factor+k)*channels+ch])
				}
				out[i*channels+ch] = clampInt16(int32(sum / int64(factor)))
			}
		}
		return out
	}

	dstFrames := int(math.Round(float64(srcFrames) * float64(dstRate) / float64(srcRate)))
	if dstFrames <= 0 {
		return nil
	}
	out := make([]int16, dstFrames*channels)
	ratio := float64(srcRate) / float64(dstRate)
	for i := 0; i < dstFrames; i++ {
		pos := float64(i) * ratio
		idx0 := int(pos)
		frac := pos - float64(idx0)
		idx1 := idx0 + 1
		if idx0 >= srcFrames {
			idx0 = srcFrames - 1
		}
		if idx1 >= srcFrames {
			idx1 = srcFrames - 1
		}
		for ch := 0; ch < channels; ch++ {
			v0 := float64(in[idx0*channels+ch])
			v1 := float64(in[idx1*channels+ch])
			out[i*channels+ch] = clampInt16(int32(math.Round(v0 + (v1-v0)*frac)))
		}
	}
	return out
}

func encodePCM16ToMP3(samples []int16, sampleRate, channels int) ([]byte, error) {
	if channels != 1 && channels != 2 {
		return nil, fmt.Errorf("unsupported channel count: %d", channels)
	}
	bitrate := mp3StereoBitrateKbps
	bitrateIdx := int64(11)
	if channels == 1 {
		bitrate = mp3MonoBitrateKbps
		bitrateIdx = int64(9)
	}
	if _, err := mp3.CheckConfig(sampleRate, bitrate); err != nil {
		return nil, err
	}

	enc := mp3.NewEncoder(sampleRate, channels)
	if bitrate != 128 {
		enc.Mpeg.Bitrate = int64(bitrate)
		enc.Mpeg.BitrateIndex = bitrateIdx
		avgSlots := (float64(enc.Mpeg.GranulesPerFrame) * mp3.GRANULE_SIZE / float64(enc.Wave.SampleRate)) *
			(float64(enc.Mpeg.Bitrate) * 1000 / float64(enc.Mpeg.BitsPerSlot))
		enc.Mpeg.WholeSlotsPerFrame = int64(avgSlots)
		enc.Mpeg.FracSlotsPerFrame = avgSlots - float64(enc.Mpeg.WholeSlotsPerFrame)
		enc.Mpeg.SlotLag = -enc.Mpeg.FracSlotsPerFrame
		if enc.Mpeg.FracSlotsPerFrame == 0 {
			enc.Mpeg.Padding = 0
		}
	}

	chunkLen := mp3FrameSamples * channels
	frameBuf := make([]int16, chunkLen)
	estBytes := (len(samples) / channels) * bitrate * 1000 / (8 * sampleRate)
	var out bytes.Buffer
	if estBytes > 0 {
		out.Grow(estBytes + 8192)
	}

	expectedBytes := 0
	for off := 0; off < len(samples); off += chunkLen {
		end := off + chunkLen
		var encoded []uint8
		var n int
		if end <= len(samples) {
			encoded, n = enc.EncodeBufferInterleaved(samples[off:end])
		} else {
			nCopy := copy(frameBuf, samples[off:])
			clear(frameBuf[nCopy:])
			encoded, n = enc.EncodeBufferInterleaved(frameBuf)
		}
		expectedBytes += int(enc.Mpeg.WholeSlotsPerFrame + enc.Mpeg.Padding)
		if n > 0 {
			out.Write(encoded[:n])
		}
	}
	if rem := expectedBytes - out.Len(); rem > 0 && rem < 4 {
		clear(frameBuf)
		flushData, flushN := enc.EncodeBufferInterleaved(frameBuf)
		if flushN >= rem {
			out.Write(flushData[:rem])
		}
	}
	return out.Bytes(), nil
}
