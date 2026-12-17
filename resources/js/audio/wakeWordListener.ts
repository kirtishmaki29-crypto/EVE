export type WakeListenerStatus = 'off' | 'listening' | 'needs_gesture' | 'unsupported' | 'denied';

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex?: number;
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

const WAKE_REGEX =
  /(?:^|[\s,.;!?])(?:(?:hey|he|hay|hi|hello|halo|ok|okay|yo|sun|suno|रे|हे|हेय|हेलो|हलो|ओके|सुनो)\s+(?:eve|eev|eave|iv|id|eed|eva|ev|ईव|इव|ईद|इद|ईव्)|(?:eve|eev|eave|ईव|इव)(?:\s+(?:yaar|यार|bro|bhai))?)(?:$|[\s,.:!?-])/i;

export function detectWakePhrase(text: string): { matched: boolean; remainder: string } {
  const trimmed = text.trim();
  if (!trimmed) {
    return { matched: false, remainder: '' };
  }

  const m = trimmed.match(WAKE_REGEX);
  if (!m || m.index === undefined) {
    return { matched: false, remainder: '' };
  }

  const endIdx = m.index + m[0].length;
  const remainder = trimmed.slice(endIdx).replace(/^[\s,.:!?-]+/, '').trim();
  return { matched: true, remainder };
}

export class WakeWordListener {
  private recognition: SpeechRecognitionLike | null = null;
  private running = false;
  private active = false;
  private restartTimer: number | null = null;
  private cooldownUntil = 0;
  private lastStatus: WakeListenerStatus = 'off';

  private onWake: (remainder: string) => void;
  private onStatus: (status: WakeListenerStatus) => void;

  constructor(callbacks: {
    onWake: (remainder: string) => void;
    onStatus?: (status: WakeListenerStatus) => void;
  }) {
    this.onWake = callbacks.onWake;
    this.onStatus = callbacks.onStatus ?? (() => {});
  }

  static isSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  getStatus(): WakeListenerStatus {
    return this.lastStatus;
  }

  private emitStatus(next: WakeListenerStatus): void {
    this.lastStatus = next;
    this.onStatus(next);
  }

  start(): void {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.emitStatus('unsupported');
      return;
    }

    this.active = true;
    this.cooldownUntil = Date.now() + 900;
    this.startInstance();
  }

  private startInstance(): void {
    if (!this.active || this.running) return;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.emitStatus('unsupported');
      return;
    }

    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 3;
      rec.lang = 'en-IN';

      rec.onstart = () => {
        this.running = true;
        this.emitStatus('listening');
      };

      rec.onresult = (event: SpeechRecognitionEventLike) => {
        if (!this.active || Date.now() < this.cooldownUntil) return;
        const results = event.results;
        if (!results) return;
        const startIdx = Math.max(0, event.resultIndex ?? 0);

        for (let i = startIdx; i < results.length; i++) {
          const result = results[i];
          if (!result) continue;
          let matchedRemainder: string | null = null;
          let isWake = false;

          for (let alt = 0; alt < result.length; alt++) {
            const candidate = result[alt]?.transcript ?? '';
            const hit = detectWakePhrase(candidate);
            if (hit.matched) {
              isWake = true;
              if (hit.remainder.length >= 4) {
                matchedRemainder = hit.remainder;
              }
              break;
            }
          }

          if (isWake) {
            // Only forward trailing command if finalized or clearly spoken; otherwise trigger instant wake
            const forwardText = result.isFinal && matchedRemainder ? matchedRemainder : '';
            this.cooldownUntil = Date.now() + 2500;
            this.stop();
            this.onWake(forwardText);
            return;
          }
        }
      };

      rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
        const err = event.error ?? '';
        this.running = false;
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          this.active = false;
          // Distinguish permanent mic denial vs browser first-click autoplay gate
          if (navigator.permissions?.query) {
            void navigator.permissions
              .query({ name: 'microphone' as PermissionName })
              .then((perm) => {
                this.emitStatus(perm.state === 'denied' ? 'denied' : 'needs_gesture');
              })
              .catch(() => this.emitStatus('needs_gesture'));
          } else {
            this.emitStatus('needs_gesture');
          }
          return;
        }
        if (err === 'audio-capture') {
          this.active = false;
          this.emitStatus('needs_gesture');
        }
      };

      rec.onend = () => {
        this.running = false;
        this.recognition = null;
        if (!this.active) return;
        this.restartTimer = window.setTimeout(() => {
          this.startInstance();
        }, 380);
      };

      this.recognition = rec;
      rec.start();
    } catch {
      this.running = false;
      this.recognition = null;
      this.active = false;
      this.emitStatus('needs_gesture');
    }
  }

  stop(): void {
    this.active = false;
    this.running = false;
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.recognition) {
      try {
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        this.recognition.stop();
      } catch {
        // Ignore stop errors
      }
      this.recognition = null;
    }
    if (this.lastStatus === 'listening') {
      this.emitStatus('off');
    }
  }
}
