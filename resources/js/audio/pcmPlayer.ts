export class PcmAudioPlayer {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private gainNode: GainNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private readonly sampleRate = 24000;

  async init(): Promise<void> {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext({ sampleRate: this.sampleRate });
      this.gainNode = this.audioCtx.createGain();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);
      this.nextStartTime = this.audioCtx.currentTime;
    }
    if (this.audioCtx.state === 'suspended') {
      await Promise.race([
        this.audioCtx.resume().catch(() => {}),
        new Promise<void>((resolve) => window.setTimeout(resolve, 250)),
      ]);
    }
  }

  isSuspended(): boolean {
    return this.audioCtx?.state === 'suspended';
  }

  async resumeIfSuspended(): Promise<boolean> {
    if (!this.audioCtx) return false;
    if (this.audioCtx.state === 'suspended') {
      try {
        await this.audioCtx.resume();
      } catch {
        return false;
      }
    }
    return this.audioCtx.state === 'running';
  }

  enqueueBase64Pcm(base64Data: string): void {
    if (!this.audioCtx || !this.gainNode) return;

    const pcmBytes = base64ToUint8Array(base64Data);
    if (pcmBytes.byteLength < 2) return;

    const sampleCount = Math.floor(pcmBytes.byteLength / 2);
    const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
    const float32 = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768;
    }

    const audioBuffer = this.audioCtx.createBuffer(1, sampleCount, this.sampleRate);
    audioBuffer.copyToChannel(float32, 0);

    const source = this.audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode);

    const now = this.audioCtx.currentTime;
    const startAt = Math.max(now + 0.02, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
    };
    source.start(startAt);
  }

  interrupt(): void {
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Ignore stopped sources
      }
    }
    this.activeSources.clear();
    if (this.audioCtx) {
      this.nextStartTime = this.audioCtx.currentTime;
    }
  }

  getOutputLevel(): number {
    if (!this.analyser || this.activeSources.size === 0) return 0;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(data);
    let sumSq = 0;
    for (let i = 0; i < data.length; i++) {
      const normalized = (data[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    return Math.sqrt(sumSq / data.length);
  }

  async close(): Promise<void> {
    this.interrupt();
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      await this.audioCtx.close();
    }
    this.audioCtx = null;
    this.analyser = null;
    this.gainNode = null;
    this.nextStartTime = 0;
  }
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
