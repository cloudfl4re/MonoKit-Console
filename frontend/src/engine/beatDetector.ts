import type { BeatGear } from '../types/monokit'

export type BeatAnalysisStatus =
  | 'idle'
  | 'queued'
  | 'in_progress'
  | 'partially_completed'
  | 'completed'
  | 'failed'
  | 'stopped'

export const BEAT_STATUS_LABELS: Record<BeatAnalysisStatus, string> = {
  idle: '',
  queued: '等待分析节拍',
  in_progress: '正在分析节拍',
  partially_completed: '节拍分析已部分完成',
  completed: '已分析节拍',
  failed: '无法分析节拍',
  stopped: '已停止分析节拍',
}

export interface BeatProgressEvent {
  status: BeatAnalysisStatus
  percent: number
  partialBeats?: number[]
}

export interface BeatDetectResult {
  status: BeatAnalysisStatus
  rawBeats: number[]
  beats: number[]
  beatPhase: number
  bpm: number
  message?: string
}

export interface BeatDetectOptions {
  gear?: BeatGear
  signal?: AbortSignal
  onProgress?: (ev: BeatProgressEvent) => void
}

const yieldMacrotask = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

export function resampleBeatsByGear(
  rawBeats: number[],
  gear: BeatGear,
  phaseOffset = 0,
  manualBeats: number[] = [],
): number[] {
  const safeGear: BeatGear = gear === 2 || gear === 4 ? gear : 1
  const out: number[] = []
  if (rawBeats.length > 0) {
    if (safeGear === 1) {
      for (const b of rawBeats) out.push(b)
    } else {
      const startIdx = ((phaseOffset % safeGear) + safeGear) % safeGear
      for (let i = startIdx; i < rawBeats.length; i += safeGear) {
        out.push(rawBeats[i])
      }
    }
  }
  const combined = [...out, ...manualBeats]
    .map((n) => Math.max(0, Math.round(n / 10) * 10))
    .sort((a, b) => a - b)
  const deduped: number[] = []
  for (const t of combined) {
    if (deduped.length === 0 || t - deduped[deduped.length - 1] >= 35) {
      deduped.push(t)
    }
  }
  return deduped
}

function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length
  let j = 0
  for (let i = 1; i < n; i++) {
    let bit = n >> 1
    while (j & bit) {
      j ^= bit
      bit >>= 1
    }
    j ^= bit
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const ang = (-2 * Math.PI) / len
    const wStepR = Math.cos(ang)
    const wStepI = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let wr = 1
      let wi = 0
      for (let k = 0; k < half; k++) {
        const uIdx = i + k
        const vIdx = uIdx + half
        const vr = re[vIdx] * wr - im[vIdx] * wi
        const vi = re[vIdx] * wi + im[vIdx] * wr
        re[vIdx] = re[uIdx] - vr
        im[vIdx] = im[uIdx] - vi
        re[uIdx] += vr
        im[uIdx] += vi
        const nextWr = wr * wStepR - wi * wStepI
        wi = wr * wStepI + wi * wStepR
        wr = nextWr
      }
    }
  }
}

function downsampleMono(
  buf: AudioBuffer,
  targetSr = 11025,
): { samples: Float32Array; sampleRate: number; maxAmp: number; rms: number } {
  const numCh = Math.max(1, buf.numberOfChannels)
  const srcLen = buf.length
  const srcSr = buf.sampleRate
  const channels: Float32Array[] = []
  for (let c = 0; c < numCh; c++) {
    channels.push(buf.getChannelData(c))
  }
  const ratio = Math.max(1, Math.round(srcSr / targetSr))
  const outSr = srcSr / ratio
  const outLen = Math.floor(srcLen / ratio)
  const out = new Float32Array(outLen)
  let maxAmp = 0
  let sumSq = 0
  const invChRatio = 1 / (numCh * ratio)
  for (let i = 0; i < outLen; i++) {
    const base = i * ratio
    let sum = 0
    for (let r = 0; r < ratio; r++) {
      const idx = base + r
      for (let c = 0; c < numCh; c++) {
        sum += channels[c][idx]
      }
    }
    const v = sum * invChRatio
    out[i] = v
    const av = Math.abs(v)
    if (av > maxAmp) maxAmp = av
    sumSq += v * v
  }
  const rms = outLen > 0 ? Math.sqrt(sumSq / outLen) : 0
  return { samples: out, sampleRate: outSr, maxAmp, rms }
}

function extractQuickPeaks(
  odf: Float32Array,
  count: number,
  hopSec: number,
  minGapSec = 0.28,
): number[] {
  if (count < 16) return []
  let sum = 0
  for (let i = 0; i < count; i++) sum += odf[i]
  const mean = sum / count
  let sq = 0
  for (let i = 0; i < count; i++) {
    const d = odf[i] - mean
    sq += d * d
  }
  const std = Math.sqrt(sq / count)
  const thresh = mean + std * 1.15
  const minGapFrames = Math.max(4, Math.round(minGapSec / hopSec))
  const peaks: number[] = []
  let lastFrame = -minGapFrames
  for (let i = 1; i < count - 1; i++) {
    if (odf[i] >= thresh && odf[i] >= odf[i - 1] && odf[i] > odf[i + 1]) {
      if (i - lastFrame >= minGapFrames) {
        lastFrame = i
        peaks.push(Math.round((i * hopSec * 1000) / 10) * 10)
      } else if (peaks.length > 0 && odf[i] > odf[lastFrame]) {
        lastFrame = i
        peaks[peaks.length - 1] = Math.round((i * hopSec * 1000) / 10) * 10
      }
    }
  }
  return peaks
}

export async function detectAudioBeats(
  audioBuffer: AudioBuffer,
  opts: BeatDetectOptions = {},
): Promise<BeatDetectResult> {
  const gear: BeatGear = opts.gear ?? 1
  const signal = opts.signal
  const onProgress = opts.onProgress

  onProgress?.({ status: 'queued', percent: 0 })
  await yieldMacrotask()
  if (signal?.aborted) {
    return { status: 'stopped', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: BEAT_STATUS_LABELS.stopped }
  }

  onProgress?.({ status: 'in_progress', percent: 2 })
  const { samples, sampleRate, maxAmp, rms } = downsampleMono(audioBuffer, 11025)
  if (samples.length < 2048 || maxAmp < 1e-4 || rms < 1e-5) {
    return { status: 'failed', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: '该音频无踩点可生成' }
  }

  const frameSize = 512
  const hopSize = 128
  const hopSec = hopSize / sampleRate
  const fps = 1 / hopSec
  const numFrames = Math.max(0, Math.floor((samples.length - frameSize) / hopSize) + 1)
  if (numFrames < 32) {
    return { status: 'failed', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: '该音频无踩点可生成' }
  }

  const halfBins = (frameSize >> 1) + 1
  const hann = new Float32Array(frameSize)
  for (let i = 0; i < frameSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameSize - 1)))
  }
  const binWeights = new Float32Array(halfBins)
  for (let k = 0; k < halfBins; k++) {
    const hz = (k * sampleRate) / frameSize
    if (hz >= 40 && hz <= 250) {
      binWeights[k] = 1.65
    } else if (hz > 250 && hz <= 2000) {
      binWeights[k] = 1.15
    } else if (hz > 2000 && hz <= 4800) {
      binWeights[k] = 0.75
    } else {
      binWeights[k] = 0.35
    }
  }

  const re = new Float32Array(frameSize)
  const im = new Float32Array(frameSize)
  const prevLogMag = new Float32Array(halfBins)
  const odf = new Float32Array(numFrames)
  const gamma = 10
  const chunkFrames = 240

  for (let fStart = 0; fStart < numFrames; fStart += chunkFrames) {
    if (signal?.aborted) {
      const partial = extractQuickPeaks(odf, fStart, hopSec)
      if (partial.length >= 2) {
        return {
          status: 'partially_completed',
          rawBeats: partial,
          beats: resampleBeatsByGear(partial, gear),
          beatPhase: 0,
          bpm: 0,
          message: BEAT_STATUS_LABELS.partially_completed,
        }
      }
      return {
        status: 'stopped',
        rawBeats: [],
        beats: [],
        beatPhase: 0,
        bpm: 0,
        message: BEAT_STATUS_LABELS.stopped,
      }
    }

    const fEnd = Math.min(numFrames, fStart + chunkFrames)
    for (let f = fStart; f < fEnd; f++) {
      const sBase = f * hopSize
      for (let i = 0; i < frameSize; i++) {
        re[i] = samples[sBase + i] * hann[i]
        im[i] = 0
      }
      fftInPlace(re, im)
      let flux = 0
      for (let k = 1; k < halfBins; k++) {
        const mag = Math.hypot(re[k], im[k])
        const logM = Math.log1p(gamma * mag)
        const diff = logM - prevLogMag[k]
        if (diff > 0) {
          flux += diff * binWeights[k]
        }
        prevLogMag[k] = logM
      }
      odf[f] = flux
    }

    const frac = fEnd / numFrames
    const partial = frac >= 0.2 ? extractQuickPeaks(odf, fEnd, hopSec) : undefined
    onProgress?.({
      status: 'in_progress',
      percent: Math.min(72, Math.round(5 + frac * 67)),
      partialBeats: partial && partial.length >= 2 ? resampleBeatsByGear(partial, gear) : undefined,
    })
    await yieldMacrotask()
  }

  const winRadius = Math.max(6, Math.round(0.35 * fps))
  const normOdf = new Float32Array(numFrames)
  const prefix = new Float64Array(numFrames + 1)
  for (let i = 0; i < numFrames; i++) {
    prefix[i + 1] = prefix[i] + odf[i]
  }
  let nSum = 0
  for (let i = 0; i < numFrames; i++) {
    const a = Math.max(0, i - winRadius)
    const b = Math.min(numFrames - 1, i + winRadius)
    const localMean = (prefix[b + 1] - prefix[a]) / (b - a + 1)
    const v = Math.max(0, odf[i] - localMean * 1.05)
    normOdf[i] = v
    nSum += v
  }
  const nMean = nSum / numFrames
  let nSq = 0
  let salientCount = 0
  for (let i = 0; i < numFrames; i++) {
    const d = normOdf[i] - nMean
    nSq += d * d
  }
  const nStd = Math.sqrt(nSq / numFrames)
  if (nStd < 1e-4) {
    return { status: 'failed', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: '该音频无踩点可生成' }
  }
  for (let i = 0; i < numFrames; i++) {
    normOdf[i] /= nStd
    if (normOdf[i] > 1.2) salientCount++
  }
  if (salientCount < 3) {
    return { status: 'failed', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: '该音频无踩点可生成' }
  }

  onProgress?.({ status: 'in_progress', percent: 80 })
  await yieldMacrotask()
  if (signal?.aborted) {
    const partial = extractQuickPeaks(odf, numFrames, hopSec)
    return partial.length >= 2
      ? {
          status: 'partially_completed',
          rawBeats: partial,
          beats: resampleBeatsByGear(partial, gear),
          beatPhase: 0,
          bpm: 0,
          message: BEAT_STATUS_LABELS.partially_completed,
        }
      : { status: 'stopped', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: BEAT_STATUS_LABELS.stopped }
  }

  const minLag = Math.max(12, Math.floor((60 * fps) / 185))
  const maxLag = Math.min(numFrames - 4, Math.ceil((60 * fps) / 60))
  const acfScores = new Float64Array(maxLag + 1)
  const rawAcf = new Float64Array(maxLag + 1)
  let bestLag = Math.round((60 * fps) / 120)
  let bestScore = -1

  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0
    const limit = numFrames - lag
    for (let i = 0; i < limit; i++) {
      dot += normOdf[i] * normOdf[i + lag]
    }
    const avg = limit > 0 ? dot / limit : 0
    rawAcf[lag] = avg
    const candBpm = (60 * fps) / lag
    const prior = Math.exp(-0.5 * (Math.log2(candBpm / 120) / 0.55) ** 2)
    const weighted = avg * prior
    acfScores[lag] = weighted
    if (weighted > bestScore) {
      bestScore = weighted
      bestLag = lag
    }
  }

  const rawVals: number[] = []
  for (let lag = minLag; lag <= maxLag; lag++) rawVals.push(rawAcf[lag])
  rawVals.sort((a, b) => a - b)
  const medianAcf = rawVals.length > 0 ? rawVals[rawVals.length >> 1] : 0
  if (bestScore <= 0 || rawAcf[bestLag] / Math.max(1e-6, medianAcf) < 1.12) {
    return { status: 'failed', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: '该音频无踩点可生成' }
  }

  let periodFrames = bestLag
  if (bestLag > minLag && bestLag < maxLag) {
    const y1 = acfScores[bestLag - 1]
    const y2 = acfScores[bestLag]
    const y3 = acfScores[bestLag + 1]
    const denom = y1 - 2 * y2 + y3
    if (Math.abs(denom) > 1e-9) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y1 - y3)) / denom))
      periodFrames = bestLag + delta
    }
  }
  const bpm = Math.round(((60 * fps) / periodFrames) * 10) / 10

  onProgress?.({ status: 'in_progress', percent: 88 })
  await yieldMacrotask()
  if (signal?.aborted) {
    const partial = extractQuickPeaks(odf, numFrames, hopSec)
    return partial.length >= 2
      ? {
          status: 'partially_completed',
          rawBeats: partial,
          beats: resampleBeatsByGear(partial, gear),
          beatPhase: 0,
          bpm: 0,
          message: BEAT_STATUS_LABELS.partially_completed,
        }
      : { status: 'stopped', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: BEAT_STATUS_LABELS.stopped }
  }

  const dpScore = new Float64Array(numFrames)
  const backPtr = new Int32Array(numFrames)
  backPtr.fill(-1)
  const minStep = Math.max(4, Math.round(periodFrames * 0.55))
  const maxStep = Math.max(minStep + 2, Math.round(periodFrames * 1.95))
  const logP = Math.log(periodFrames)
  const alpha = 18

  for (let t = 0; t < numFrames; t++) {
    let bestPrevScore = 0
    let bestPrev = -1
    const dMax = Math.min(t, maxStep)
    for (let d = minStep; d <= dMax; d++) {
      const prevIdx = t - d
      const ratio = Math.log(d) - logP
      const candidate = dpScore[prevIdx] - alpha * ratio * ratio
      if (bestPrev === -1 || candidate > bestPrevScore) {
        bestPrevScore = candidate
        bestPrev = prevIdx
      }
    }
    dpScore[t] = normOdf[t] + (bestPrev >= 0 ? bestPrevScore : 0)
    backPtr[t] = bestPrev
    if (t > 0 && t % 1400 === 0) {
      await yieldMacrotask()
      if (signal?.aborted) {
        const partial = extractQuickPeaks(odf, numFrames, hopSec)
        return partial.length >= 2
          ? {
              status: 'partially_completed',
              rawBeats: partial,
              beats: resampleBeatsByGear(partial, gear),
              beatPhase: 0,
              bpm: 0,
              message: BEAT_STATUS_LABELS.partially_completed,
            }
          : { status: 'stopped', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: BEAT_STATUS_LABELS.stopped }
      }
    }
  }

  const tailStart = Math.max(0, numFrames - Math.round(periodFrames * 2))
  let endFrame = numFrames - 1
  for (let t = tailStart; t < numFrames; t++) {
    if (dpScore[t] > dpScore[endFrame]) {
      endFrame = t
    }
  }

  const trackFrames: number[] = []
  let cursor = endFrame
  while (cursor >= 0) {
    let bestSnap = cursor
    const lo = Math.max(0, cursor - 3)
    const hi = Math.min(numFrames - 1, cursor + 3)
    for (let k = lo; k <= hi; k++) {
      if (normOdf[k] > normOdf[bestSnap]) bestSnap = k
    }
    trackFrames.push(bestSnap)
    cursor = backPtr[cursor]
  }
  trackFrames.reverse()

  const rawBeats: number[] = []
  for (const fr of trackFrames) {
    const ms = Math.max(0, Math.round((fr * hopSec * 1000) / 10) * 10)
    if (rawBeats.length === 0 || ms - rawBeats[rawBeats.length - 1] >= 120) {
      rawBeats.push(ms)
    }
  }

  if (rawBeats.length < 2) {
    return { status: 'failed', rawBeats: [], beats: [], beatPhase: 0, bpm: 0, message: '该音频无踩点可生成' }
  }

  const phaseEnergy = [0, 0, 0, 0]
  const phaseCount = [0, 0, 0, 0]
  for (let i = 0; i < rawBeats.length; i++) {
    const fr = Math.min(numFrames - 1, Math.max(0, Math.round(rawBeats[i] / 1000 / hopSec)))
    const p = i & 3
    phaseEnergy[p] += normOdf[fr]
    phaseCount[p]++
  }
  let beatPhase = 0
  let bestPhaseAvg = -1
  for (let p = 0; p < 4; p++) {
    const avg = phaseCount[p] > 0 ? phaseEnergy[p] / phaseCount[p] : 0
    if (avg > bestPhaseAvg) {
      bestPhaseAvg = avg
      beatPhase = p
    }
  }

  const beats = resampleBeatsByGear(rawBeats, gear, beatPhase)
  onProgress?.({ status: 'completed', percent: 100, partialBeats: beats })
  return { status: 'completed', rawBeats, beats, beatPhase, bpm }
}
