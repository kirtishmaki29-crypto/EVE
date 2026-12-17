function makeBiquadCoeffs(type, freq, fs, q) {
  const w0 = (2 * Math.PI * freq) / fs;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * q);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'highpass') {
    b0 = (1 + cosw0) / 2;
    b1 = -(1 + cosw0);
    b2 = (1 + cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  } else {
    // lowpass
    b0 = (1 - cosw0) / 2;
    b1 = 1 - cosw0;
    b2 = (1 - cosw0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosw0;
    a2 = 1 - alpha;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

class BiquadState {
  constructor(coeffs) {
    this.c = coeffs;
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  step(x) {
    const y =
      this.c.b0 * x +
      this.c.b1 * this.x1 +
      this.c.b2 * this.x2 -
      this.c.a1 * this.y1 -
      this.c.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.chunkSamples = 1024; // ~64ms at 16kHz
    this.buffer = new Int16Array(this.chunkSamples);
    this.writeIndex = 0;
    this.srcPosition = 0;
    this.prevSample = 0;

    this.config = {
      enc: true,
      anc: true,
      noiseSuppression: true,
      voiceIsolation: true,
    };
    this.playbackLevel = 0;
    this.noiseFloor = 0.0022;
    this.encGain = 1.0;

    // 300 Hz - 3400 Hz speech core estimator for Voice Isolation
    this.speechHp = new BiquadState(makeBiquadCoeffs('highpass', 300, sampleRate, 0.707));
    this.speechLp = new BiquadState(makeBiquadCoeffs('lowpass', 3400, sampleRate, 0.707));

    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'config' && msg.config) {
        this.config = { ...this.config, ...msg.config };
      } else if (msg.type === 'playbackLevel' && typeof msg.level === 'number') {
        this.playbackLevel = msg.level;
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    let sumSq = 0;
    let speechSq = 0;
    let zeroCrossings = 0;
    let prevSign = channel[0] >= 0;

    for (let i = 0; i < channel.length; i++) {
      const s = channel[i];
      sumSq += s * s;

      const sp = this.speechLp.step(this.speechHp.step(s));
      speechSq += sp * sp;

      const sign = s >= 0;
      if (i > 0 && sign !== prevSign) {
        zeroCrossings++;
      }
      prevSign = sign;
    }

    const rms = Math.sqrt(sumSq / channel.length);
    const speechRms = Math.sqrt(speechSq / channel.length);
    const zcr = zeroCrossings / Math.max(1, channel.length - 1);
    const speechRatio = speechRms / Math.max(rms, 1e-6);

    // Environmental Noise Cancellation (ENC): adaptive ambient noise floor tracking
    const isLikelyBackground = speechRatio < 0.42 || rms < this.noiseFloor * 1.85;
    if (rms < this.noiseFloor) {
      this.noiseFloor = this.noiseFloor * 0.88 + rms * 0.12;
    } else if (isLikelyBackground) {
      this.noiseFloor = this.noiseFloor * 0.965 + rms * 0.035;
    }
    this.noiseFloor = Math.max(0.0005, Math.min(0.035, this.noiseFloor));

    const snr = rms / Math.max(this.noiseFloor, 0.0005);
    const snrDb = 20 * Math.log10(Math.max(snr, 1e-3));

    // Smooth downward expansion for stationary environmental noise
    let targetEncGain = 1.0;
    if (this.config.enc) {
      if (snr < 1.35) {
        targetEncGain = 0.08;
      } else if (snr < 2.35) {
        const t = (snr - 1.35) / 1.0;
        targetEncGain = 0.08 + t * 0.92;
      }
    }
    const alpha = targetEncGain > this.encGain ? 0.45 : 0.08;
    this.encGain += (targetEncGain - this.encGain) * alpha;

    // ANC playback echo-guard + Voice Isolation gating decision
    const echoGuardOffset =
      this.config.anc && this.playbackLevel > 0.025 ? this.playbackLevel * 0.22 : 0;
    const baseThreshold = this.config.voiceIsolation
      ? Math.max(0.0048, this.noiseFloor * 2.35)
      : Math.max(0.0032, this.noiseFloor * 1.5);
    const effectiveThreshold = baseThreshold + echoGuardOffset;

    const isSpeechTimbre = speechRatio >= 0.4 && zcr >= 0.012 && zcr <= 0.44;
    const isVoice =
      rms >= effectiveThreshold &&
      (!this.config.voiceIsolation || isSpeechTimbre || rms >= effectiveThreshold * 2.0);

    const ratio = sampleRate / this.targetSampleRate;
    const gain = this.config.enc ? this.encGain : 1.0;

    while (this.srcPosition < channel.length) {
      const idx = Math.floor(this.srcPosition);
      const frac = this.srcPosition - idx;
      const s0 = idx === 0 ? this.prevSample : channel[idx - 1];
      const s1 = channel[idx];
      const interpolated = (s0 + (s1 - s0) * frac) * gain;

      const clamped = Math.max(-1, Math.min(1, interpolated));
      this.buffer[this.writeIndex++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;

      if (this.writeIndex >= this.chunkSamples) {
        const out = this.buffer.slice().buffer;
        this.port.postMessage(
          {
            pcmBuffer: out,
            rms,
            noiseFloor: this.noiseFloor,
            speechRatio,
            snrDb,
            isVoice,
          },
          [out],
        );
        this.writeIndex = 0;
      }

      this.srcPosition += ratio;
    }

    this.srcPosition -= channel.length;
    this.prevSample = channel[channel.length - 1];
    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
