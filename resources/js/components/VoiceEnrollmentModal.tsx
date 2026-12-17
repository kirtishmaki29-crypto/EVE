import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Mic, RotateCcw, ShieldCheck, Square, Volume2, X, XCircle } from 'lucide-react';
import { PcmAudioCapture, type AudioDspConfig } from '../audio/pcmCapture';
import { extractVoiceDescriptor, type VoiceDescriptor } from '../audio/voiceprint';
import { apiFetch, parseJsonResponse } from '../lib/csrf';

export type MasterNicknameMode = 'boss_cutie' | 'boss' | 'cutie' | 'custom';
export type VoiceStrictness = 'balanced' | 'strict';

export interface VoiceProfileState {
  enrolled: boolean;
  canEnroll: boolean;
  version?: number;
  sampleCount: number;
  enrolledAt: string | null;
  nicknameMode: MasterNicknameMode;
  customNickname: string;
  strictness: VoiceStrictness;
}

interface VoiceEnrollmentModalProps {
  open: boolean;
  onClose: () => void;
  profile: VoiceProfileState;
  dspConfig: AudioDspConfig;
  isLiveSessionActive: boolean;
  onProfileUpdated: (next: VoiceProfileState) => void;
}

const CALIBRATION_PARAGRAPHS: Array<{ label: string; hint: string; text: string }> = [
  {
    label: 'Sample 1 · English (Fast + Calm Expressive Rhythm)',
    hint: 'Speak naturally — start relaxed, speed up a bit in the middle, then finish firm.',
    text: 'Hey Eve, listen closely! Sometimes I talk super fast when I am excited about an idea, and sometimes I slow way down to explain things clearly. Whether my voice sounds soft, deep, or energetic, recognize my rhythm and find my links right away.',
  },
  {
    label: 'Sample 2 · Hinglish / Hindi (Natural Everyday Tone)',
    hint: 'Read in your normal Hindi/Hinglish flow — thoda high-low modulation ke saath.',
    text: 'Sun Eve, aaj ka kaam simple hai: pehle mujhe thoda focus karke apni padhai aur notes complete karne hain, aur phir YouTube par kuch accha dekhna hai. Kabhi meri awaaz tez hogi, kabhi dheemi ya bhaari, par chahe main Hindi bolun ya Hinglish, tujhe meri awaaz pehchan ke Boss ya Cutie bolna hai.',
  },
  {
    label: 'Sample 3 · Bilingual Mix (High-Low Pitch & Firm Tone)',
    hint: 'Thoda expressive, questioning aur assertive tone mein bolein.',
    text: 'Wait a second, did you get that? Agar koi aur meri email se login karke bole, toh bilkul mat maan na — sirf "Hey there" bolna. Lekin jab main khud bolun, toh bina kisi doubt ke meri voice confirm karna, okay?',
  },
];

export function VoiceEnrollmentModal({
  open,
  onClose,
  profile,
  dspConfig,
  isLiveSessionActive,
  onProfileUpdated,
}: VoiceEnrollmentModalProps) {
  const [samples, setSamples] = useState<Array<VoiceDescriptor | null>>([null, null, null]);
  const [recordingIndex, setRecordingIndex] = useState<number | null>(null);
  const [testingVoice, setTestingVoice] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    score: number;
    threshold: number;
    pitchDiffHz: number | null;
  } | null>(null);

  const [nicknameMode, setNicknameMode] = useState<MasterNicknameMode>(profile.nicknameMode);
  const [customNickname, setCustomNickname] = useState(profile.customNickname);
  const [strictness, setStrictness] = useState<VoiceStrictness>(profile.strictness);

  const captureRef = useRef<PcmAudioCapture | null>(null);
  const chunksRef = useRef<Int16Array[]>([]);
  const stopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setNicknameMode(profile.nicknameMode);
      setCustomNickname(profile.customNickname);
      setStrictness(profile.strictness);
      setStatusMsg(null);
      setErrorMsg(null);
      setTestResult(null);
    }
  }, [open, profile]);

  const stopActiveRecorder = async () => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (captureRef.current) {
      await captureRef.current.stop();
      captureRef.current = null;
    }
    setMicLevel(0);
  };

  useEffect(() => {
    if (!open) {
      void stopActiveRecorder();
      setRecordingIndex(null);
      setTestingVoice(false);
    }
    return () => {
      void stopActiveRecorder();
    };
  }, [open]);

  if (!open) return null;

  const mergeChunks = (chunks: Int16Array[]): Int16Array => {
    const total = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Int16Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  };

  const finishPhraseRecording = async (index: number) => {
    await stopActiveRecorder();
    setRecordingIndex(null);

    const merged = mergeChunks(chunksRef.current);
    chunksRef.current = [];

    const descriptor = extractVoiceDescriptor(merged, 12);
    if (!descriptor) {
      setErrorMsg('Voice sample was too short or quiet. Speak clearly for at least 3-4 seconds and try again.');
      return;
    }

    setSamples((prev) => {
      const next = [...prev];
      next[index] = descriptor;
      return next;
    });
    setStatusMsg(
      `Sample ${index + 1} captured (${descriptor.frameCount} voiced frames · pitch ${descriptor.f0Low ?? descriptor.f0Median}–${descriptor.f0High ?? descriptor.f0Median} Hz).`,
    );
  };

  const startPhraseRecording = async (index: number) => {
    if (isLiveSessionActive) {
      setErrorMsg('Please End your live voice session first before recording enrollment samples.');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    await stopActiveRecorder();
    chunksRef.current = [];

    try {
      const capture = new PcmAudioCapture();
      captureRef.current = capture;
      setRecordingIndex(index);

      await capture.start(
        {
          onLevel: (rms) => setMicLevel(rms),
          onChunk: (_b64, telemetry, rawInt16) => {
            if (telemetry.isVoice || telemetry.rms > 0.008) {
              chunksRef.current.push(rawInt16);
            }
          },
        },
        dspConfig,
      );

      // Give up to 14 seconds to read the 2-3 line paragraph comfortably (or click Stop anytime)
      stopTimerRef.current = window.setTimeout(() => {
        void finishPhraseRecording(index);
      }, 14000);
    } catch (err) {
      setRecordingIndex(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to access microphone.');
    }
  };

  const saveEnrollment = async () => {
    const validSamples = samples.filter((s): s is VoiceDescriptor => s !== null);
    if (validSamples.length === 0) {
      setErrorMsg('Record at least 1 paragraph first (all 3 bilingual paragraphs give the best recognition).');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/voice-profile/enroll', {
        method: 'POST',
        body: JSON.stringify({
          samples: validSamples,
          nicknameMode,
          customNickname,
          strictness,
        }),
      });
      const data = await parseJsonResponse<{
        enrolled?: boolean;
        version?: number;
        sampleCount?: number;
        enrolledAt?: string;
        nicknameMode?: MasterNicknameMode;
        customNickname?: string;
        strictness?: VoiceStrictness;
        error?: string;
      }>(res);
      if (!res.ok || !data.enrolled) {
        throw new Error(data.error || 'Failed to save Master voiceprint.');
      }

      onProfileUpdated({
        ...profile,
        enrolled: true,
        version: data.version ?? 2,
        sampleCount: data.sampleCount ?? validSamples.length,
        enrolledAt: data.enrolledAt ?? new Date().toISOString(),
        nicknameMode: data.nicknameMode ?? nicknameMode,
        customNickname: data.customNickname ?? customNickname,
        strictness: data.strictness ?? strictness,
      });
      setStatusMsg('Master voiceprint saved! Now click "Test Voice Match" and speak naturally in Hindi, Hinglish, or English.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to enroll voiceprint.');
    } finally {
      setBusy(false);
    }
  };

  const savePreferencesOnly = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch('/api/voice-profile/preferences', {
        method: 'PATCH',
        body: JSON.stringify({
          nicknameMode,
          customNickname,
          strictness,
        }),
      });
      const data = await parseJsonResponse<{
        saved?: boolean;
        nicknameMode?: MasterNicknameMode;
        customNickname?: string;
        strictness?: VoiceStrictness;
        error?: string;
      }>(res);
      if (!res.ok || !data.saved) {
        throw new Error(data.error || 'Failed to update preferences.');
      }
      onProfileUpdated({
        ...profile,
        nicknameMode: data.nicknameMode ?? nicknameMode,
        customNickname: data.customNickname ?? customNickname,
        strictness: data.strictness ?? strictness,
      });
      setStatusMsg('Master title & verification strictness updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setBusy(false);
    }
  };

  const finishVoiceTest = async () => {
    await stopActiveRecorder();
    setTestingVoice(false);

    const merged = mergeChunks(chunksRef.current);
    chunksRef.current = [];
    const descriptor = extractVoiceDescriptor(merged, 8);
    if (!descriptor) {
      setErrorMsg('No clear speech captured during test. Speak naturally for 2-3 seconds.');
      return;
    }

    setBusy(true);
    try {
      const res = await apiFetch('/api/voice-profile/verify', {
        method: 'POST',
        body: JSON.stringify({ descriptor }),
      });
      const data = await parseJsonResponse<{
        enrolled: boolean;
        matched: boolean;
        score: number;
        threshold: number;
        pitchDiffHz: number | null;
      }>(res);
      setTestResult({
        matched: data.matched,
        score: data.score,
        threshold: data.threshold,
        pitchDiffHz: data.pitchDiffHz,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Voice test failed.');
    } finally {
      setBusy(false);
    }
  };

  const startVoiceTest = async () => {
    if (!profile.enrolled) {
      setErrorMsg('Save your voice enrollment first before testing.');
      return;
    }
    if (isLiveSessionActive) {
      setErrorMsg('End your active live session first to run a standalone voice test.');
      return;
    }
    setErrorMsg(null);
    setTestResult(null);
    await stopActiveRecorder();
    chunksRef.current = [];

    try {
      const capture = new PcmAudioCapture();
      captureRef.current = capture;
      setTestingVoice(true);

      await capture.start(
        {
          onLevel: (rms) => setMicLevel(rms),
          onChunk: (_b64, telemetry, rawInt16) => {
            if (telemetry.isVoice || telemetry.rms > 0.008) {
              chunksRef.current.push(rawInt16);
            }
          },
        },
        dspConfig,
      );

      stopTimerRef.current = window.setTimeout(() => {
        void finishVoiceTest();
      }, 4500);
    } catch (err) {
      setTestingVoice(false);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to access microphone.');
    }
  };

  const resetVoiceprint = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiFetch('/api/voice-profile', { method: 'DELETE' });
      setSamples([null, null, null]);
      setTestResult(null);
      onProfileUpdated({
        ...profile,
        enrolled: false,
        version: 2,
        sampleCount: 0,
        enrolledAt: null,
      });
      setStatusMsg('Master voiceprint cleared. Record the 3 bilingual paragraphs whenever ready.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to clear voiceprint.');
    } finally {
      setBusy(false);
    }
  };

  const capturedCount = samples.filter(Boolean).length;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Master Voice Confirmation">
      <div className="modal-card">
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShieldCheck size={18} style={{ color: 'var(--accent)' }} />
            <div>
              <div style={{ fontSize: 15, fontWeight: 700 }}>Master Voice ID &amp; Nickname</div>
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                Read the 3 short bilingual paragraphs naturally (English + Hinglish/Hindi) so Eve learns your full pitch, pace &amp; mood range.
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        {profile.enrolled && (profile.version ?? 1) < 2 && (
          <div className="notice-bar" style={{ fontSize: 12 }}>
            Voice engine upgraded for natural speed, pitch &amp; Hindi/English variation! Please re-record the 3 paragraphs below and click <strong>Update Enrolled Voice</strong>.
          </div>
        )}

        {errorMsg && <div className="notice-bar notice-error">{errorMsg}</div>}
        {statusMsg && (
          <div className="notice-bar" style={{ borderColor: 'rgba(110, 231, 183, 0.35)', color: 'var(--ok)' }}>
            {statusMsg}
          </div>
        )}

        <div className="voice-section">
          <div className="voice-section-title">
            <span>1. Bilingual Expressive Voice Paragraphs ({capturedCount}/3)</span>
            {profile.enrolled && (
              <span className="tag tag-ok">
                <CheckCircle2 size={10} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                Enrolled ({profile.sampleCount} samples)
              </span>
            )}
          </div>

          <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.45 }}>
            Tip: Speak naturally — you can vary fast/slow pacing and soft/heavy tone across the 3 paragraphs (or say anything in your own words). Click <strong>Stop &amp; Save</strong> when done reading.
          </div>

          <div className="phrase-list">
            {CALIBRATION_PARAGRAPHS.map((para, idx) => {
              const isRec = recordingIndex === idx;
              const recorded = samples[idx];
              return (
                <div key={para.label} className="phrase-item" style={{ alignItems: 'flex-start' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', marginBottom: 2 }}>
                      {para.label}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--muted)', marginBottom: 4 }}>
                      {para.hint}
                    </div>
                    <div style={{ fontSize: 12, lineHeight: 1.45 }}>&ldquo;{para.text}&rdquo;</div>
                  </div>
                  {isRec ? (
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ flexShrink: 0 }}
                      onClick={() => void finishPhraseRecording(idx)}
                    >
                      <Square size={12} />
                      Stop &amp; Save
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      style={{ flexShrink: 0 }}
                      disabled={recordingIndex !== null || testingVoice || busy}
                      onClick={() => void startPhraseRecording(idx)}
                    >
                      <Mic size={13} />
                      {recorded ? `Re-record (${recorded.frameCount}f)` : 'Record'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {(recordingIndex !== null || testingVoice) && (
            <div className="meter-item" style={{ marginTop: 8 }}>
              <div className="meter-head">
                <span>
                  {testingVoice
                    ? 'Listening for voice test (speak 2-4s)…'
                    : `Recording Paragraph ${recordingIndex! + 1} (click Stop & Save when finished)…`}
                </span>
                <span>{Math.round(micLevel * 100)}%</span>
              </div>
              <div className="meter-track">
                <div className="meter-bar" style={{ width: `${Math.min(100, micLevel * 280)}%` }} />
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <button
              type="button"
              className="btn btn-luxury"
              disabled={capturedCount === 0 || busy || recordingIndex !== null}
              onClick={() => void saveEnrollment()}
            >
              <ShieldCheck size={14} />
              {profile.enrolled ? 'Update Enrolled Voice' : 'Save Master Voice'}
            </button>
            {profile.enrolled && (
              testingVoice ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void finishVoiceTest()}
                >
                  <Square size={12} />
                  Stop &amp; Check Now
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || recordingIndex !== null}
                    onClick={() => void startVoiceTest()}
                  >
                    <Volume2 size={14} />
                    Test Voice Match
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || recordingIndex !== null}
                    onClick={() => void resetVoiceprint()}
                  >
                    <RotateCcw size={13} />
                    Reset
                  </button>
                </>
              )
            )}
          </div>

          {testResult && (
            <div
              className="notice-bar"
              style={{
                marginTop: 8,
                borderColor: testResult.matched ? 'rgba(110, 231, 183, 0.4)' : 'rgba(253, 164, 175, 0.4)',
                color: testResult.matched ? 'var(--ok)' : 'var(--danger)',
              }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {testResult.matched ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                <span>
                  {testResult.matched
                    ? `Matched Master Voice (${Math.round(testResult.score * 100)}% · threshold ${Math.round(testResult.threshold * 100)}%) — Eve will address you as Boss / Cutie!`
                    : `Did NOT match Master (${Math.round(testResult.score * 100)}% < ${Math.round(testResult.threshold * 100)}%) — Eve stays in neutral Guest mode ("Hey there").`}
                  {testResult.pitchDiffHz !== null ? ` · Pitch delta: ${testResult.pitchDiffHz} Hz` : ''}
                </span>
              </span>
            </div>
          )}
        </div>

        <div className="voice-section">
          <div className="voice-section-title">
            <span>2. Master Address &amp; Recognition Strictness</span>
          </div>

          <div className="voice-pref-grid">
            <div className="input-field">
              <label htmlFor="master-title-mode">What Eve Calls You (Never &quot;Kirti&quot;)</label>
              <select
                id="master-title-mode"
                className="modal-select"
                value={nicknameMode}
                onChange={(e) => setNicknameMode(e.target.value as MasterNicknameMode)}
              >
                <option value="boss_cutie">Mix of Boss &amp; Cutie (Default)</option>
                <option value="boss">Boss only</option>
                <option value="cutie">Cutie only</option>
                <option value="custom">Custom title</option>
              </select>
            </div>

            <div className="input-field">
              <label htmlFor="voice-strictness">Voice Match Strictness</label>
              <select
                id="voice-strictness"
                className="modal-select"
                value={strictness}
                onChange={(e) => setStrictness(e.target.value as VoiceStrictness)}
              >
                <option value="balanced">Balanced (Recommended)</option>
                <option value="strict">Strict (Tightest Voice Match)</option>
              </select>
            </div>
          </div>

          {nicknameMode === 'custom' && (
            <div className="input-field" style={{ marginTop: 8 }}>
              <label htmlFor="custom-nickname">Custom Master Title</label>
              <input
                id="custom-nickname"
                type="text"
                maxLength={32}
                placeholder="e.g. Captain, Queen, Chief"
                value={customNickname}
                onChange={(e) => setCustomNickname(e.target.value)}
              />
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void savePreferencesOnly()}
            >
              Save Title &amp; Strictness
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
