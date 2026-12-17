export interface VoiceDescriptor {
  mfccMean: number[];
  mfccStd: number[];
  f0Median: number;
  f0Low?: number;
  f0High?: number;
  f0Iqr: number;
  centroidMean: number;
  rolloffMean: number;
  frameCount: number;
  voicedPitchCount: number;
}

const SAMPLE_RATE = 16000;
const FRAME_SIZE = 512;
const HOP_SIZE = 256;
const NUM_MEL_FILTERS = 24;
const MFCC_DIMS = 13;

const HAMMING_WINDOW = (() => {
  const w = new Float32Array(FRAME_SIZE);
  for (let i = 0; i < FRAME_SIZE; i++) {
    w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME_SIZE - 1));
  }
  return w;
})();

const MEL_FILTERBANK = (() => {
  const hzToMel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
  const melToHz = (mel: number) => 700 * (Math.pow(10, mel / 2595) - 1);

  const minMel = hzToMel(100);
  const maxMel = hzToMel(7400);
  const melPoints = new Float64Array(NUM_MEL_FILTERS + 2);
  for (let i = 0; i < melPoints.length; i++) {
    melPoints[i] = minMel + ((maxMel - minMel) * i) / (NUM_MEL_FILTERS + 1);
  }

  const binCount = FRAME_SIZE / 2 + 1;
  const bins = Array.from(melPoints, (m) =>
    Math.min(binCount - 1, Math.floor(((FRAME_SIZE + 1) * melToHz(m)) / SAMPLE_RATE)),
  );

  const filters: Float32Array[] = [];
  for (let m = 1; m <= NUM_MEL_FILTERS; m++) {
    const f = new Float32Array(binCount);
    const left = bins[m - 1];
    const center = bins[m];
    const right = bins[m + 1];

    for (let k = left; k < center; k++) {
      if (center > left) {
        f[k] = (k - left) / (center - left);
      }
    }
    for (let k = center; k <= right; k++) {
      if (right > center) {
        f[k] = (right - k) / (right - center);
      }
    }
    filters.push(f);
  }
  return filters;
})();

const DCT_MATRIX = (() => {
  // Coefficients c1..c13 (skipping c0 loudness so speaking softer/louder does not break matching)
  const scale = Math.sqrt(2 / NUM_MEL_FILTERS);
  const mat: Float32Array[] = [];
  for (let c = 1; c <= MFCC_DIMS; c++) {
    const row = new Float32Array(NUM_MEL_FILTERS);
    for (let m = 0; m < NUM_MEL_FILTERS; m++) {
      row[m] = scale * Math.cos((Math.PI * c * (m + 0.5)) / NUM_MEL_FILTERS);
    }
    mat.push(row);
  }
  return mat;
})();

function fftPowerSpectrum(realInput: Float32Array): Float32Array {
  const n = FRAME_SIZE;
  const real = new Float32Array(realInput);
  const imag = new Float32Array(n);

  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wRealStep = Math.cos(angle);
    const wImagStep = Math.sin(angle);

    for (let start = 0; start < n; start += len) {
      let wReal = 1;
      let wImag = 0;
      for (let k = 0; k < half; k++) {
        const idx1 = start + k;
        const idx2 = idx1 + half;
        const tReal = wReal * real[idx2] - wImag * imag[idx2];
        const tImag = wReal * imag[idx2] + wImag * real[idx2];

        real[idx2] = real[idx1] - tReal;
        imag[idx2] = imag[idx1] - tImag;
        real[idx1] += tReal;
        imag[idx1] += tImag;

        const nextWReal = wReal * wRealStep - wImag * wImagStep;
        wImag = wReal * wImagStep + wImag * wRealStep;
        wReal = nextWReal;
      }
    }
  }

  const binCount = n / 2 + 1;
  const power = new Float32Array(binCount);
  for (let k = 0; k < binCount; k++) {
    power[k] = real[k] * real[k] + imag[k] * imag[k];
  }
  return power;
}

/**
 * Estimate fundamental pitch (F0 Hz) via Normalized Autocorrelation over 75 Hz - 380 Hz.
 */
function estimatePitchHz(frame: Float32Array): number | null {
  const minLag = Math.floor(SAMPLE_RATE / 380); // ~42 samples
  const maxLag = Math.min(FRAME_SIZE - 16, Math.floor(SAMPLE_RATE / 75)); // ~213 samples

  const corrs = new Float32Array(maxLag + 1);
  let bestLag = -1;
  let bestCorr = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0;
    let denA = 0;
    let denB = 0;
    const limit = FRAME_SIZE - lag;
    for (let i = 0; i < limit; i++) {
      const a = frame[i];
      const b = frame[i + lag];
      num += a * b;
      denA += a * a;
      denB += b * b;
    }
    const denom = Math.sqrt(denA * denB);
    if (denom < 1e-6) continue;
    const corr = num / denom;
    corrs[lag] = corr;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  if (bestCorr >= 0.44 && bestLag > 0) {
    // Reject 1/2 octave subharmonic aliasing (e.g. reporting ~102 Hz for a ~205 Hz voice)
    const halfLag = Math.round(bestLag / 2);
    if (halfLag >= minLag + 2) {
      let peakHalfLag = halfLag;
      let peakHalfCorr = corrs[halfLag];
      for (let k = Math.max(minLag, halfLag - 2); k <= Math.min(maxLag, halfLag + 2); k++) {
        if (corrs[k] > peakHalfCorr) {
          peakHalfCorr = corrs[k];
          peakHalfLag = k;
        }
      }
      if (peakHalfCorr >= bestCorr * 0.88 && peakHalfCorr >= 0.44) {
        bestLag = peakHalfLag;
      }
    }
    return SAMPLE_RATE / bestLag;
  }
  return null;
}

/**
 * Extracts speaker timbre (MFCCs concentrated on voiced vowel/sonorant frames)
 * plus expressive pitch range (f0Low..f0High) from 16 kHz Int16 PCM samples.
 */
export function extractVoiceDescriptor(
  int16Samples: Int16Array,
  minFrames = 10,
): VoiceDescriptor | null {
  if (int16Samples.length < FRAME_SIZE * 3) {
    return null;
  }

  const floatSamples = new Float32Array(int16Samples.length);
  for (let i = 0; i < int16Samples.length; i++) {
    floatSamples[i] = int16Samples[i] / 32768;
  }

  const voicedMfccFrames: Float32Array[] = [];
  const allSpeechMfccFrames: Float32Array[] = [];
  const f0Values: number[] = [];
  let voicedCentroidSum = 0;
  let voicedRolloffSum = 0;
  let allCentroidSum = 0;
  let allRolloffSum = 0;

  const rawFrame = new Float32Array(FRAME_SIZE);
  const preEmphFrame = new Float32Array(FRAME_SIZE);
  const melEnergies = new Float32Array(NUM_MEL_FILTERS);

  for (let start = 0; start + FRAME_SIZE <= floatSamples.length; start += HOP_SIZE) {
    let sumSq = 0;
    for (let i = 0; i < FRAME_SIZE; i++) {
      const s = floatSamples[start + i];
      rawFrame[i] = s;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / FRAME_SIZE);
    if (rms < 0.013) continue;

    for (let i = 0; i < FRAME_SIZE; i++) {
      const prev = i === 0 ? (start > 0 ? floatSamples[start - 1] : 0) : rawFrame[i - 1];
      preEmphFrame[i] = (rawFrame[i] - 0.97 * prev) * HAMMING_WINDOW[i];
    }

    const power = fftPowerSpectrum(preEmphFrame);
    const binHz = SAMPLE_RATE / FRAME_SIZE;

    let totalPower = 0;
    let weightedHz = 0;
    for (let k = 1; k < power.length; k++) {
      totalPower += power[k];
      weightedHz += k * binHz * power[k];
    }
    if (totalPower <= 1e-10) continue;

    const centroidNorm = Math.min(2, weightedHz / totalPower / 4000);

    const rolloffTarget = totalPower * 0.85;
    let accum = 0;
    let rolloffBin = power.length - 1;
    for (let k = 1; k < power.length; k++) {
      accum += power[k];
      if (accum >= rolloffTarget) {
        rolloffBin = k;
        break;
      }
    }
    const rolloffNorm = Math.min(2, (rolloffBin * binHz) / 8000);

    for (let m = 0; m < NUM_MEL_FILTERS; m++) {
      const filter = MEL_FILTERBANK[m];
      let e = 0;
      for (let k = 0; k < power.length; k++) {
        e += power[k] * filter[k];
      }
      melEnergies[m] = Math.log(e + 1e-9);
    }

    const mfcc = new Float32Array(MFCC_DIMS);
    for (let c = 0; c < MFCC_DIMS; c++) {
      const row = DCT_MATRIX[c];
      let val = 0;
      for (let m = 0; m < NUM_MEL_FILTERS; m++) {
        val += melEnergies[m] * row[m];
      }
      mfcc[c] = val;
    }

    allSpeechMfccFrames.push(mfcc);
    allCentroidSum += centroidNorm;
    allRolloffSum += rolloffNorm;

    const f0 = estimatePitchHz(rawFrame);
    if (f0 !== null) {
      f0Values.push(f0);
      voicedMfccFrames.push(mfcc);
      voicedCentroidSum += centroidNorm;
      voicedRolloffSum += rolloffNorm;
    }
  }

  // Prefer strongly voiced vowel/sonorant frames so consonants ('s', 'sh', 't', 'k') do not blur timbre
  const useVoicedOnly = voicedMfccFrames.length >= Math.max(6, Math.floor(minFrames * 0.65));
  const selectedFrames = useVoicedOnly ? voicedMfccFrames : allSpeechMfccFrames;
  const frameCount = selectedFrames.length;
  if (frameCount < Math.min(minFrames, 6)) {
    return null;
  }

  const centroidSum = useVoicedOnly ? voicedCentroidSum : allCentroidSum;
  const rolloffSum = useVoicedOnly ? voicedRolloffSum : allRolloffSum;

  const mfccMean = new Array<number>(MFCC_DIMS).fill(0);
  for (const frame of selectedFrames) {
    for (let c = 0; c < MFCC_DIMS; c++) {
      mfccMean[c] += frame[c];
    }
  }
  for (let c = 0; c < MFCC_DIMS; c++) {
    mfccMean[c] /= frameCount;
  }

  const mfccStd = new Array<number>(MFCC_DIMS).fill(0);
  for (const frame of selectedFrames) {
    for (let c = 0; c < MFCC_DIMS; c++) {
      const d = frame[c] - mfccMean[c];
      mfccStd[c] += d * d;
    }
  }
  for (let c = 0; c < MFCC_DIMS; c++) {
    mfccStd[c] = Math.sqrt(mfccStd[c] / frameCount);
  }

  f0Values.sort((a, b) => a - b);
  let f0Median = 0;
  let f0Low = 0;
  let f0High = 0;
  let f0Iqr = 25;
  if (f0Values.length > 0) {
    const mid = Math.floor(f0Values.length / 2);
    f0Median =
      f0Values.length % 2 === 1
        ? f0Values[mid]
        : (f0Values[mid - 1] + f0Values[mid]) / 2;

    const filteredF0 = f0Values.filter(
      (v) => v >= f0Median * 0.64 && v <= f0Median * 1.52,
    );
    const bandSource = filteredF0.length >= 4 ? filteredF0 : f0Values;
    f0Low = bandSource[Math.floor(bandSource.length * 0.15)];
    f0High = bandSource[Math.min(bandSource.length - 1, Math.floor(bandSource.length * 0.85))];
    if (bandSource.length >= 4) {
      const q1 = bandSource[Math.floor(bandSource.length * 0.25)];
      const q3 = bandSource[Math.floor(bandSource.length * 0.75)];
      f0Iqr = Math.max(14, q3 - q1);
    }
  }

  return {
    mfccMean: mfccMean.map((v) => Number(v.toFixed(4))),
    mfccStd: mfccStd.map((v) => Number(v.toFixed(4))),
    f0Median: Number(f0Median.toFixed(2)),
    f0Low: Number(f0Low.toFixed(2)),
    f0High: Number(f0High.toFixed(2)),
    f0Iqr: Number(f0Iqr.toFixed(2)),
    centroidMean: Number((centroidSum / frameCount).toFixed(4)),
    rolloffMean: Number((rolloffSum / frameCount).toFixed(4)),
    frameCount,
    voicedPitchCount: f0Values.length,
  };
}

/**
 * Rolling accumulator that collects 16 kHz voiced PCM chunks and yields a VoiceDescriptor
 * once enough voiced audio (~0.9-1.1s) is ready.
 */
export class VoiceprintAccumulator {
  private chunks: Int16Array[] = [];
  private sampleCount = 0;

  push(chunk: Int16Array): void {
    this.chunks.push(chunk);
    this.sampleCount += chunk.length;
    while (this.sampleCount > SAMPLE_RATE * 2.5 && this.chunks.length > 1) {
      const removed = this.chunks.shift();
      if (removed) this.sampleCount -= removed.length;
    }
  }

  durationSeconds(): number {
    return this.sampleCount / SAMPLE_RATE;
  }

  flush(minSeconds = 0.65): VoiceDescriptor | null {
    if (this.sampleCount < SAMPLE_RATE * minSeconds) {
      return null;
    }
    const merged = new Int16Array(this.sampleCount);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    this.clear();
    return extractVoiceDescriptor(merged, 8);
  }

  clear(): void {
    this.chunks = [];
    this.sampleCount = 0;
  }
}
