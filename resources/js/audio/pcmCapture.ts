export interface AudioDspConfig {
  enc: boolean;
  anc: boolean;
  noiseSuppression: boolean;
  voiceIsolation: boolean;
}

export interface AudioDspTelemetry {
  rms: number;
  noiseFloor: number;
  snrDb: number;
  speechRatio: number;
  isVoice: boolean;
}

export interface PcmCaptureCallbacks {
  onChunk: (base64Pcm: string, telemetry: AudioDspTelemetry, rawInt16: Int16Array) => void;
  onLevel?: (rms: number, telemetry?: AudioDspTelemetry) => void;
  onGateSilence?: () => void;
}

const PRE_ROLL_CHUNKS = 5; // ~320ms pre-roll so opening words like "Hey Eve" or "Eve yaar" are never clipped

export class PcmAudioCapture {
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highpassNode: BiquadFilterNode | null = null;
  private notch50Node: BiquadFilterNode | null = null;
  private notch60Node: BiquadFilterNode | null = null;
  private presenceNode: BiquadFilterNode | null = null;
  private lowpassNode: BiquadFilterNode | null = null;
  private workletNode: AudioWorkletNode | null = null;

  private muted = false;
  private dspConfig: AudioDspConfig = {
    enc: true,
    anc: true,
    noiseSuppression: true,
    voiceIsolation: true,
  };
  private lastVoiceAt = 0;
  private gateWasOpen = false;
  private preRoll: Array<{ base64: string; telemetry: AudioDspTelemetry; int16: Int16Array }> = [];

  async start(callbacks: PcmCaptureCallbacks, initialDsp?: AudioDspConfig): Promise<void> {
    if (this.audioCtx) return;

    if (initialDsp) {
      this.dspConfig = { ...initialDsp };
    }

    this.mediaStream = await this.openMicStream(this.dspConfig);
    this.audioCtx = new AudioContext();
    await this.audioCtx.audioWorklet.addModule('/pcm-capture-worklet.js');

    this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);

    // Stage 1 (ANC / Rumble Cut): remove sub-bass AC/fan/wind rumble below 105 Hz
    this.highpassNode = this.audioCtx.createBiquadFilter();
    this.highpassNode.type = 'highpass';
    this.highpassNode.frequency.value = this.dspConfig.anc ? 105 : 40;
    this.highpassNode.Q.value = 0.8;

    // Stage 2 (ANC / Electrical Hum Cancellation): 50 Hz & 60 Hz mains notch filters
    this.notch50Node = this.audioCtx.createBiquadFilter();
    this.notch50Node.type = 'notch';
    this.notch50Node.frequency.value = 50;
    this.notch50Node.Q.value = this.dspConfig.anc ? 8 : 0.1;

    this.notch60Node = this.audioCtx.createBiquadFilter();
    this.notch60Node.type = 'notch';
    this.notch60Node.frequency.value = 60;
    this.notch60Node.Q.value = this.dspConfig.anc ? 8 : 0.1;

    // Stage 3 (Voice Isolation): gentle 2.6 kHz presence boost for consonant intelligibility
    this.presenceNode = this.audioCtx.createBiquadFilter();
    this.presenceNode.type = 'peaking';
    this.presenceNode.frequency.value = 2600;
    this.presenceNode.Q.value = 1.0;
    this.presenceNode.gain.value = this.dspConfig.voiceIsolation ? 2.2 : 0;

    // Stage 4 (Noise Suppression): trim upper broadband hiss above 7.4 kHz
    this.lowpassNode = this.audioCtx.createBiquadFilter();
    this.lowpassNode.type = 'lowpass';
    this.lowpassNode.frequency.value = this.dspConfig.noiseSuppression ? 7400 : 12000;

    this.workletNode = new AudioWorkletNode(this.audioCtx, 'pcm-capture-processor');
    this.workletNode.port.postMessage({ type: 'config', config: this.dspConfig });

    this.workletNode.port.onmessage = (
      event: MessageEvent<{
        pcmBuffer: ArrayBuffer;
        rms: number;
        noiseFloor: number;
        speechRatio: number;
        snrDb: number;
        isVoice: boolean;
      }>,
    ) => {
      const { pcmBuffer, rms, noiseFloor, speechRatio, snrDb, isVoice } = event.data;
      const telemetry: AudioDspTelemetry = {
        rms: this.muted ? 0 : rms,
        noiseFloor,
        snrDb,
        speechRatio,
        isVoice: this.muted ? false : isVoice,
      };
      callbacks.onLevel?.(this.muted ? 0 : rms, telemetry);
      if (this.muted) return;

      const int16 = new Int16Array(pcmBuffer);
      const base64 = arrayBufferToBase64(pcmBuffer);

      const strictIsolation = this.dspConfig.voiceIsolation || this.dspConfig.enc;
      if (strictIsolation) {
        const now = performance.now();
        const holdMs = 1250;

        if (isVoice) {
          if (!this.gateWasOpen && this.preRoll.length > 0) {
            for (const buffered of this.preRoll) {
              callbacks.onChunk(buffered.base64, buffered.telemetry, buffered.int16);
            }
            this.preRoll = [];
          }
          this.lastVoiceAt = now;
          this.gateWasOpen = true;
          callbacks.onChunk(base64, telemetry, int16);
        } else if (now - this.lastVoiceAt < holdMs && this.gateWasOpen) {
          callbacks.onChunk(base64, telemetry, int16);
        } else {
          if (this.gateWasOpen) {
            this.gateWasOpen = false;
            callbacks.onGateSilence?.();
          }
          this.preRoll.push({ base64, telemetry, int16 });
          if (this.preRoll.length > PRE_ROLL_CHUNKS) {
            this.preRoll.shift();
          }
        }
        return;
      }

      callbacks.onChunk(base64, telemetry, int16);
    };

    this.sourceNode.connect(this.highpassNode);
    this.highpassNode.connect(this.notch50Node);
    this.notch50Node.connect(this.notch60Node);
    this.notch60Node.connect(this.presenceNode);
    this.presenceNode.connect(this.lowpassNode);
    this.lowpassNode.connect(this.workletNode);
  }

  private async openMicStream(dsp: AudioDspConfig): Promise<MediaStream> {
    const enhancedConstraints: MediaTrackConstraints & Record<string, unknown> = {
      channelCount: 1,
      echoCancellation: dsp.anc,
      noiseSuppression: dsp.noiseSuppression || dsp.enc,
      autoGainControl: true,
      voiceIsolation: dsp.voiceIsolation,
    };

    try {
      return await navigator.mediaDevices.getUserMedia({ audio: enhancedConstraints });
    } catch {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: dsp.anc,
          noiseSuppression: dsp.noiseSuppression || dsp.enc,
          autoGainControl: true,
        },
      });
    }
  }

  setDspConfig(next: AudioDspConfig): void {
    this.dspConfig = { ...next };

    if (this.highpassNode) {
      this.highpassNode.frequency.value = next.anc ? 105 : 40;
    }
    if (this.notch50Node) {
      this.notch50Node.Q.value = next.anc ? 8 : 0.1;
    }
    if (this.notch60Node) {
      this.notch60Node.Q.value = next.anc ? 8 : 0.1;
    }
    if (this.presenceNode) {
      this.presenceNode.gain.value = next.voiceIsolation ? 2.2 : 0;
    }
    if (this.lowpassNode) {
      this.lowpassNode.frequency.value = next.noiseSuppression ? 7400 : 12000;
    }

    this.workletNode?.port.postMessage({ type: 'config', config: this.dspConfig });

    const track = this.mediaStream?.getAudioTracks()[0];
    if (track && typeof track.applyConstraints === 'function') {
      const updated: MediaTrackConstraints & Record<string, unknown> = {
        echoCancellation: next.anc,
        noiseSuppression: next.noiseSuppression || next.enc,
        autoGainControl: true,
        voiceIsolation: next.voiceIsolation,
      };
      void track.applyConstraints(updated).catch(() => {
        void track
          .applyConstraints({
            echoCancellation: next.anc,
            noiseSuppression: next.noiseSuppression || next.enc,
            autoGainControl: true,
          })
          .catch(() => {});
      });
    }
  }

  setPlaybackLevel(level: number): void {
    this.workletNode?.port.postMessage({ type: 'playbackLevel', level });
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.gateWasOpen = false;
      this.preRoll = [];
    }
  }

  async stop(): Promise<void> {
    this.workletNode?.disconnect();
    this.lowpassNode?.disconnect();
    this.presenceNode?.disconnect();
    this.notch60Node?.disconnect();
    this.notch50Node?.disconnect();
    this.highpassNode?.disconnect();
    this.sourceNode?.disconnect();
    this.mediaStream?.getTracks().forEach((track) => track.stop());
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      await this.audioCtx.close();
    }
    this.workletNode = null;
    this.lowpassNode = null;
    this.presenceNode = null;
    this.notch60Node = null;
    this.notch50Node = null;
    this.highpassNode = null;
    this.sourceNode = null;
    this.mediaStream = null;
    this.audioCtx = null;
    this.muted = false;
    this.gateWasOpen = false;
    this.preRoll = [];
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
