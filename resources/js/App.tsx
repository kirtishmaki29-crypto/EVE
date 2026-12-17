import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bookmark,
  BookmarkCheck,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  History,
  Image as ImageIcon,
  Languages,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  MicOff,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  PhoneOff,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Swords,
  Trash2,
  Video,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch, parseJsonResponse, setCsrfToken } from './lib/csrf';
import { AuthScreen, type AuthUser } from './components/AuthScreen';
import { DebateStageCard } from './components/DebateStageCard';
import { EveLogo } from './components/EveLogo';
import { JapaneseTutorCard } from './components/JapaneseTutorCard';
import { VisualStageCard } from './components/VisualStageCard';
import { VoiceEnrollmentModal } from './components/VoiceEnrollmentModal';
import {
  ROLE_MODE_OPTIONS,
  useLiveVoiceAgent,
  type ActiveYouTubeSession,
  type LanguageMode,
  type RoleMode,
  type ThinkingMode,
  type YouTubeOpenMode,
} from './agent/useLiveVoiceAgent';
import type { AudioDspConfig } from './audio/pcmCapture';
import type {
  ExplainerLesson,
  JapaneseLessonCard,
  PdfAttachment,
  ResourceLink,
  ToolExecutionRecord,
  VisualArtifact,
  YouTubeVideoItem,
} from './agent/tools';

interface VoiceOption {
  name: string;
  displayName: string;
}

interface BackgroundOption {
  name: string;
  url: string;
}

interface DueReminderItem {
  id: number;
  title: string;
  message: string;
  category: string;
  remindAt: string;
  repeatRule: string;
}

const QUICK_PROMPTS = [
  'Teach me BCA as a newbie',
  'Build 6-subject PYQ PDF',
  'Search YouTube for Vocal Mastery links',
  'Practice 4 Communication Skills',
];

const DSP_ITEMS: Array<{ key: keyof AudioDspConfig; label: string; desc: string }> = [
  { key: 'enc', label: 'ENC (Environmental Noise)', desc: 'Adaptive ambient fan/traffic noise reduction' },
  { key: 'anc', label: 'ANC (Active Cancellation)', desc: 'Echo cancellation, 50/60 Hz hum & speaker guard' },
  { key: 'noiseSuppression', label: 'Noise Suppression', desc: 'High-frequency hiss & background attenuation' },
  { key: 'voiceIsolation', label: 'Voice Isolation', desc: 'Isolates primary 300-3400 Hz human voice' },
];

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('kia_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [audioDspOpen, setAudioDspOpen] = useState(false);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>([
    { name: 'Algenib', displayName: 'Algenib — Deep, Husky & Grounded (Male)' },
    { name: 'Charon', displayName: 'Charon — Deep, Steady & Calm (Male)' },
    { name: 'Algieba', displayName: 'Algieba — Deep, Smooth & Polished (Male)' },
    { name: 'Fenrir', displayName: 'Fenrir — Rich, Expressive & Warm (Male)' },
  ]);
  const [backgrounds, setBackgrounds] = useState<BackgroundOption[]>([]);
  const [selectedBg, setSelectedBg] = useState<string>(() => localStorage.getItem('kia_bg') ?? '');
  const [bgPosition, setBgPosition] = useState<'top' | 'center' | 'bottom'>('center');
  const [railTab, setRailTab] = useState<'tasks' | 'saved' | 'notes' | 'persona'>('tasks');
  const [saveTitleDraft, setSaveTitleDraft] = useState('');
  const [savingChat, setSavingChat] = useState(false);
  const [saveChatFeedback, setSaveChatFeedback] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('eve_right_panel_open') !== 'false';
    } catch {
      return true;
    }
  });
  const [ytMinimized, setYtMinimized] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [dueReminders, setDueReminders] = useState<DueReminderItem[]>([]);
  const [gmailConfigured, setGmailConfigured] = useState<boolean>(true);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const instantFileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dspWrapRef = useRef<HTMLDivElement | null>(null);

  const agent = useLiveVoiceAgent(user, { suspendWakeWord: voiceModalOpen });
  const [instructionDraft, setInstructionDraft] = useState(agent.systemInstruction);

  useEffect(() => {
    // Keep Login screen in sleek dark theme; apply saved Dark/Light preference on post-login front page
    document.documentElement.dataset.theme = user ? theme : 'dark';
    localStorage.setItem('kia_theme', theme);
  }, [theme, user]);

  useEffect(() => {
    const onPreloadErr = (ev: Event) => {
      ev.preventDefault();
      window.location.reload();
    };
    window.addEventListener('vite:preloadError', onPreloadErr);
    return () => window.removeEventListener('vite:preloadError', onPreloadErr);
  }, []);

  useEffect(() => {
    apiFetch('/api/me')
      .then((r) => parseJsonResponse<{ authenticated?: boolean; user?: AuthUser | null; csrfToken?: string }>(r))
      .then((data) => {
        setCsrfToken(data.csrfToken);
        setUser(data.authenticated && data.user ? data.user : null);
      })
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));

    apiFetch('/api/health')
      .then((r) => parseJsonResponse<{ hasApiKey?: boolean }>(r))
      .then((data) => setHasApiKey(Boolean(data.hasApiKey)))
      .catch(() => setHasApiKey(false));

    apiFetch('/api/voices')
      .then((r) => parseJsonResponse<{ voices?: VoiceOption[] }>(r))
      .then((data) => {
        if (data.voices?.length) setVoices(data.voices);
      })
      .catch(() => {});

    apiFetch('/api/backgrounds')
      .then((r) => parseJsonResponse<{ backgrounds?: BackgroundOption[] }>(r))
      .then((data) => {
        if (data.backgrounds?.length) {
          setBackgrounds(data.backgrounds);
          setSelectedBg((prev) => prev || data.backgrounds![0].url);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!audioDspOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (dspWrapRef.current && !dspWrapRef.current.contains(e.target as Node)) {
        setAudioDspOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [audioDspOpen]);

  useEffect(() => {
    if (agent.voiceModalTriggerNonce > 0 && user?.canEnrollVoice) {
      setVoiceModalOpen(true);
    }
  }, [agent.voiceModalTriggerNonce, user?.canEnrollVoice]);

  useEffect(() => {
    if (selectedBg) {
      localStorage.setItem('kia_bg', selectedBg);
    }
  }, [selectedBg]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [agent.transcripts]);

  useEffect(() => {
    if (agent.activeYouTubeSession) {
      setYtMinimized(false);
    }
  }, [agent.activeYouTubeSession?.query, agent.activeYouTubeSession?.video?.videoId]);

  useEffect(() => {
    if (!user) {
      setDueReminders([]);
      return;
    }

    const fetchReminders = () => {
      apiFetch('/api/reminders')
        .then((r) => (r.ok ? parseJsonResponse<{ duePopups?: DueReminderItem[]; gmailConfigured?: boolean }>(r) : null))
        .then((data) => {
          if (data?.duePopups) setDueReminders(data.duePopups);
          if (typeof data?.gmailConfigured === 'boolean') setGmailConfigured(data.gmailConfigured);
        })
        .catch(() => {});
    };

    fetchReminders();
    const pollId = window.setInterval(fetchReminders, 60000);
    window.addEventListener('eve:reminders-updated', fetchReminders);
    return () => {
      window.clearInterval(pollId);
      window.removeEventListener('eve:reminders-updated', fetchReminders);
    };
  }, [user]);

  const acknowledgeReminder = async (id: number, action: 'done' | 'snooze') => {
    setDueReminders((prev) => prev.filter((item) => item.id !== id));
    await apiFetch(`/api/reminders/${id}/ack`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }).catch(() => {});
  };

  const hasRunningTools = agent.toolRuns.some((t) => t.status === 'running');
  useEffect(() => {
    if (!hasRunningTools) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 100);
    return () => window.clearInterval(id);
  }, [hasRunningTools]);

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  const toggleRightPanel = () => {
    setRightPanelOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('eve_right_panel_open', next ? 'true' : 'false');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleLogout = async () => {
    await agent.disconnect();
    const res = await apiFetch('/api/logout', { method: 'POST' });
    const data = await parseJsonResponse<{ csrfToken?: string }>(res).catch(() => ({} as { csrfToken?: string }));
    setCsrfToken(data.csrfToken);
    setUser(null);
  };

  const backdropStyle: React.CSSProperties =
    user && selectedBg
      ? {
          backgroundImage: `url("${selectedBg}")`,
          backgroundPosition:
            bgPosition === 'top' ? 'center 15%' : bgPosition === 'bottom' ? 'center 85%' : 'center center',
        }
      : {};

  if (!authChecked) {
    return (
      <>
        <div className="bg-backdrop" />
        <div className="bg-scrim" />
        <div className="auth-viewport">
          <div className="pill">Loading Eve…</div>
        </div>
      </>
    );
  }

  if (!user) {
    return (
      <>
        <div className="bg-backdrop login-wallpaper" />
        <div className="bg-scrim login-scrim" />
        <AuthScreen onAuthenticated={setUser} />
      </>
    );
  }

  const isConnected = agent.status === 'connected';
  const isStandby = agent.status === 'standby';
  const isActiveSession = isConnected || isStandby || agent.status === 'reconnecting';
  const isBusy = agent.status === 'connecting' || agent.status === 'reconnecting';

  const statusPillClass =
    isConnected
      ? 'pill pill-live'
      : isBusy || isStandby
        ? 'pill pill-busy'
        : agent.status === 'error'
          ? 'pill pill-err'
          : 'pill';

  const hasUnsavedConversation = agent.transcripts.some((t) => t.role === 'user' || t.role === 'model');

  const handleSaveCurrentChat = async (customTitle?: string) => {
    if (!hasUnsavedConversation || savingChat) return;
    setSavingChat(true);
    setSaveChatFeedback(null);
    try {
      const titleToUse = (customTitle ?? saveTitleDraft).trim() || undefined;
      const saved = await agent.saveCurrentChat({ title: titleToUse });
      setSaveTitleDraft('');
      setSaveChatFeedback(`Saved "${saved.title}" (${saved.messageCount} msgs)`);
      window.setTimeout(() => setSaveChatFeedback(null), 4000);
    } catch (err) {
      setSaveChatFeedback(err instanceof Error ? err.message : 'Unable to save chat.');
    } finally {
      setSavingChat(false);
    }
  };

  const handleContinueSavedChat = async (chatId: string) => {
    const res = await agent.loadSavedChat({ chatId, replaceCurrentTranscripts: true });
    if (res.found) {
      setChatOpen(true);
    }
  };

  const orbScale = 1 + Math.min(0.42, Math.max(agent.micLevel * 2.4, agent.speakerLevel * 2.4));

  const submitComposer = async () => {
    const trimmed = textDraft.trim();
    if ((!trimmed && !stagedFile) || agent.uploadingFileName) return;
    const fileToSend = stagedFile;
    setTextDraft('');
    setStagedFile(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    setChatOpen(true);
    await agent.sendMessageWithAttachment(trimmed, fileToSend);
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    void submitComposer();
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitComposer();
    }
  };

  const handleComposerChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setTextDraft(e.target.value);
    const el = e.target;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  };

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      setStagedFile(files[0]);
      setChatOpen(true);
    }
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setStagedFile(file);
      setChatOpen(true);
      window.setTimeout(() => textareaRef.current?.focus(), 40);
    }
    e.target.value = '';
  };

  const handleInstantFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      setStagedFile(null);
      void agent.sendMessageWithAttachment('', file);
    }
  };

  const latestToolArtifact = agent.toolRuns.find((r) => r.pdf || (r.links && r.links.length > 0));
  const isSpeaking = isConnected && agent.speakerLevel > 0.02;
  const heroStatusLabel = agent.textReplying
    ? 'Eve is typing…'
    : isSpeaking
      ? 'Eve Speaking · 24 kHz'
      : agent.micMuted
        ? 'Mic Muted · Text Chat Active'
        : isConnected
          ? 'Voice + Text Live · 16 kHz'
          : isStandby
            ? 'Standby · Text Chat Active'
            : 'Text Chat Ready · Voice Optional';

  const activeDspCount = Object.values(agent.dspConfig).filter(Boolean).length;
  const masterBadgeLabel =
    agent.voiceIdentity === 'master'
      ? agent.voiceProfile.nicknameMode === 'boss'
        ? 'Boss Confirmed'
        : agent.voiceProfile.nicknameMode === 'cutie'
          ? 'Cutie Confirmed'
          : agent.voiceProfile.nicknameMode === 'custom' && agent.voiceProfile.customNickname.trim()
            ? `${agent.voiceProfile.customNickname.trim()} Confirmed`
            : 'Boss · Cutie Confirmed'
      : null;

  return (
    <>
      {/* Sticky full-bleed background layer (no scroll) */}
      <div className={`bg-backdrop ${selectedBg ? 'has-image' : ''}`} style={backdropStyle} />
      <div className="bg-scrim" />

      <div className="app-viewport">
        <header className="top-bar">
          <div className="brand-lockup">
            <EveLogo size={32} showWordmark />
            <div className="meta-pills">
              <span className={statusPillClass}>
                <span className="pill-dot" />
                {isStandby ? 'STANDBY (MUTED)' : agent.status.toUpperCase()}
              </span>
              <span className="pill">
                <Brain size={11} />
                {agent.interactionStatus}
              </span>
              {agent.usage.totalTokens > 0 && (
                <span className="pill">{agent.usage.totalTokens.toLocaleString()} tok</span>
              )}
              <span className="pill">{user.name}</span>
              {!isActiveSession && agent.wakeStatus !== 'unsupported' && (
                <button
                  type="button"
                  className={`pill ${agent.wakeStatus === 'listening' ? 'pill-live' : agent.wakeStatus === 'needs_gesture' ? 'pill-busy' : ''}`}
                  style={{ cursor: 'pointer' }}
                  onClick={agent.toggleWakeWord}
                  title='Hands-free "Hey Eve" wake listener (click to toggle ON/OFF)'
                >
                  {agent.wakeWordEnabled ? <Mic size={11} /> : <MicOff size={11} />}
                  {!agent.wakeWordEnabled
                    ? 'Wake Off'
                    : agent.wakeStatus === 'listening'
                      ? 'Listening: "Hey Eve"'
                      : agent.wakeStatus === 'needs_gesture'
                        ? 'Tap Once for "Hey Eve"'
                        : agent.wakeStatus === 'denied'
                          ? 'Mic Blocked'
                          : 'Wake Ready'}
                </button>
              )}
              {masterBadgeLabel && (
                <span className="pill pill-live" title={agent.lastVoiceScore !== null ? `Voice match: ${agent.lastVoiceScore}%` : undefined}>
                  <ShieldCheck size={11} />
                  {masterBadgeLabel}
                </span>
              )}
            </div>
          </div>

          <div className="controls-bar">
            <div className="select-pill">
              <span>Voice</span>
              <select
                value={agent.voiceName}
                disabled={isActiveSession || isBusy}
                onChange={(e) => agent.setVoiceName(e.target.value)}
              >
                {voices.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div className="select-pill">
              <span>Lang</span>
              <select
                value={agent.languageMode}
                onChange={(e) => agent.changeLanguageMode(e.target.value as LanguageMode)}
                title="Choose Eve response language"
              >
                <option value="auto">Auto (Match Me)</option>
                <option value="en">English Only</option>
                <option value="hi">Hindi (हिंदी)</option>
                <option value="hinglish">Hinglish</option>
                <option value="ja_learn">Japanese Tutor (EN + JP)</option>
              </select>
            </div>

            <div className="select-pill">
              <span>Role</span>
              <select
                value={agent.roleMode}
                onChange={(e) => agent.changeRoleMode(e.target.value as RoleMode)}
                title="Switch Eve role anytime mid-conversation"
              >
                {ROLE_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="select-pill">
              <span>Mode</span>
              <select
                value={agent.thinkingMode}
                disabled={isActiveSession || isBusy}
                onChange={(e) => agent.setThinkingMode(e.target.value as ThinkingMode)}
              >
                <option value="MINIMAL">Fast + Scheduling</option>
                <option value="LOW">Reasoning: Low</option>
                <option value="MEDIUM">Reasoning: Medium</option>
                <option value="HIGH">Reasoning: High</option>
              </select>
            </div>

            <div className="dsp-wrap" ref={dspWrapRef}>
              <button
                type="button"
                className="btn"
                onClick={() => setAudioDspOpen((o) => !o)}
                title="Configure ENC, ANC, Noise Suppression, and Voice Isolation"
                style={
                  activeDspCount > 0
                    ? { borderColor: 'var(--border-strong)', background: 'var(--accent-soft)', color: 'var(--accent)' }
                    : undefined
                }
              >
                <SlidersHorizontal size={13} />
                Audio Shield ({activeDspCount}/4)
              </button>

              {audioDspOpen && (
                <div className="dsp-popover" role="region" aria-label="Audio DSP Shield">
                  <div className="dsp-popover-head">
                    <span>Audio DSP Shield</span>
                    {agent.dspTelemetry && (
                      <span className="tag tag-ok">
                        SNR {Math.round(agent.dspTelemetry.snrDb)} dB
                      </span>
                    )}
                  </div>
                  {DSP_ITEMS.map((item) => {
                    const enabled = agent.dspConfig[item.key];
                    return (
                      <button
                        key={item.key}
                        type="button"
                        className="dsp-toggle-row"
                        onClick={() =>
                          agent.updateDspConfig((prev) => ({
                            ...prev,
                            [item.key]: !prev[item.key],
                          }))
                        }
                      >
                        <div>
                          <div className="dsp-toggle-title">{item.label}</div>
                          <div className="dsp-toggle-sub">{item.desc}</div>
                        </div>
                        <span className={`dsp-pill-state ${enabled ? 'on' : ''}`}>
                          {enabled ? 'ON' : 'OFF'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn"
              disabled={isActiveSession || isBusy}
              onClick={() => agent.setEnableWebSearch((v) => !v)}
              title="Enable Google Search grounding (may require Paid Tier quota)"
              style={
                agent.enableWebSearch
                  ? { borderColor: 'var(--border-strong)', background: 'var(--accent-soft)', color: 'var(--accent)' }
                  : undefined
              }
            >
              Web Search: {agent.enableWebSearch ? 'On' : 'Off'}
            </button>

            {backgrounds.length > 0 && (
              <div className="select-pill">
                <ImageIcon size={12} style={{ color: 'var(--accent)' }} />
                <select value={selectedBg} onChange={(e) => setSelectedBg(e.target.value)}>
                  <option value="">Ambient Silk</option>
                  {backgrounds.map((bg) => (
                    <option key={bg.url} value={bg.url}>
                      {bg.name}
                    </option>
                  ))}
                </select>
                {selectedBg && (
                  <select
                    value={bgPosition}
                    onChange={(e) => setBgPosition(e.target.value as 'top' | 'center' | 'bottom')}
                    title="Fit vertical image alignment"
                  >
                    <option value="top">Fit Top</option>
                    <option value="center">Fit Center</option>
                    <option value="bottom">Fit Bottom</option>
                  </select>
                )}
              </div>
            )}

            <button
              type="button"
              className="btn"
              onClick={() => void agent.startNewChat()}
              disabled={isBusy}
              title="Start a brand-new conversation and forget previous chat"
            >
              <MessageSquarePlus size={14} />
              New Chat
            </button>

            {isActiveSession && (
              <>
                <button className="btn" onClick={agent.toggleMute}>
                  {agent.micMuted ? <MicOff size={14} /> : <Mic size={14} />}
                  {agent.micMuted ? 'Unmute' : 'Mute'}
                </button>
                <button className="btn btn-danger" onClick={() => void agent.disconnect()}>
                  <PhoneOff size={14} />
                  End
                </button>
              </>
            )}

            <button
              type="button"
              className="btn btn-icon"
              onClick={toggleRightPanel}
              title={rightPanelOpen ? 'Slide & Hide Right Sidebar (Async Tasks / Notes)' : 'Open Right Sidebar (Async Tasks / Notes)'}
              aria-label={rightPanelOpen ? 'Hide sidebar' : 'Show sidebar'}
              style={
                !rightPanelOpen
                  ? { borderColor: 'var(--border-strong)', background: 'var(--accent-soft)', color: 'var(--accent)' }
                  : undefined
              }
            >
              {rightPanelOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
            </button>

            <button
              className="btn btn-icon"
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>

            <button
              className="btn btn-icon"
              onClick={() => void handleLogout()}
              title="Sign Out"
              aria-label="Sign Out"
            >
              <LogOut size={15} />
            </button>
          </div>
        </header>

        {hasApiKey === false && (
          <div className="notice-bar">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={15} style={{ color: 'var(--warn)' }} />
              Add <code>GEMINI_API_KEY</code> to <code>.env</code> in{' '}
              <code>htdocs/eve</code> to start live voice sessions.
            </span>
          </div>
        )}

        {agent.errorMessage && (
          <div className="notice-bar notice-error" style={{ wordBreak: 'break-word' }}>
            <span style={{ display: 'flex', alignItems: 'flex-start', gap: 8, lineHeight: 1.4 }}>
              <XCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{agent.errorMessage}</span>
            </span>
            <button
              type="button"
              className="btn btn-icon"
              style={{ width: 26, height: 26, flexShrink: 0 }}
              onClick={agent.clearError}
              title="Dismiss notice"
              aria-label="Dismiss notice"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {agent.audioPlaybackBlocked && (
          <div className="notice-bar">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={15} style={{ color: 'var(--warn)' }} />
              <span>
                Browser paused audio before a click — tap below or anywhere on the page to hear Eve speak.
              </span>
            </span>
            <button
              type="button"
              className="btn btn-luxury"
              onClick={() => void agent.unlockAudioPlayback()}
            >
              Unmute Eve Audio
            </button>
          </div>
        )}

        {!isActiveSession && agent.wakeWordEnabled && agent.wakeStatus === 'needs_gesture' && (
          <div className="notice-bar">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Mic size={14} style={{ color: 'var(--accent)' }} />
              <span>
                Hands-free <strong>&ldquo;Hey Eve / Hello Eve&rdquo;</strong> wake listening needs one click after page reload — tap anywhere on the page or click Eve&apos;s orb.
              </span>
            </span>
          </div>
        )}

        {agent.goAwayNotice && (
          <div className="notice-bar">
            <span>{agent.goAwayNotice}</span>
            {agent.canResume && (
              <button className="btn btn-luxury" onClick={() => void agent.resumeSession()}>
                <RefreshCw size={13} />
                Resume
              </button>
            )}
          </div>
        )}

        <main className={`workspace-grid ${rightPanelOpen ? '' : 'rail-collapsed'}`}>
          {/* Left: Option 1 Voice-First Hero Stage (Chat hidden by default until opened) */}
          <section className="glass-panel">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.txt,.md,.csv,.json,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.mp3,.wav,.m4a"
              style={{ display: 'none' }}
              onChange={handleFileSelected}
            />
            <input
              ref={instantFileInputRef}
              type="file"
              accept=".pdf,.txt,.md,.csv,.json,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.mp3,.wav,.m4a"
              style={{ display: 'none' }}
              onChange={handleInstantFileSelected}
            />

            {agent.activeYouTubeSession && (
              <YouTubeStageCard
                session={agent.activeYouTubeSession}
                openMode={agent.youtubeOpenMode}
                minimized={ytMinimized}
                onToggleMinimize={() => setYtMinimized((m) => !m)}
                onChangeMode={agent.changeYouTubeOpenMode}
                onSelectVideo={agent.selectYouTubeVideo}
                onClose={agent.closeYouTubePlayer}
              />
            )}

            {(agent.activeVisual || agent.activeExplainer) && (
              <VisualStageCard
                visual={agent.activeVisual}
                explainer={agent.activeExplainer}
                activeTab={agent.visualStageTab}
                onSwitchTab={agent.setVisualStageTab}
                onCloseVisual={agent.closeVisual}
                onCloseExplainer={agent.closeExplainer}
                onAskEveToExplainScene={agent.askEveToExplainScene}
                ttsPlayingId={agent.ttsPlayingId}
                onReadAloud={agent.readAloudWithTts}
              />
            )}

            {(agent.activeJapaneseCard || agent.languageMode === 'ja_learn') && (
              <JapaneseTutorCard
                card={agent.activeJapaneseCard}
                ttsPlayingId={agent.ttsPlayingId}
                onReadAloud={agent.readAloudWithTts}
                onQuickPrompt={(p) => {
                  setChatOpen(true);
                  void agent.sendMessageWithAttachment(p, null);
                }}
                onCloseCard={agent.closeJapaneseCard}
              />
            )}

            {(agent.debateOpen || agent.activeDebate) && (
              <DebateStageCard
                debate={agent.activeDebate}
                debateRunning={agent.debateRunning}
                isLiveDebateMicActive={isActiveSession && agent.roleMode === 'debater'}
                ttsPlayingId={agent.ttsPlayingId}
                onRunRound={agent.runDebateRound}
                onActivateLiveMicBattle={agent.activateLiveVoiceDebate}
                onReadAloud={agent.readAloudWithTts}
                onClose={agent.closeDebate}
              />
            )}

            {!chatOpen ? (
              <>
                <div className="hero-voice-stage">
                  <div
                    className={`hero-avatar-shell ${isSpeaking ? 'speaking' : isConnected ? 'listening' : ''}`}
                    onClick={() => {
                      if (isActiveSession) {
                        agent.toggleMute();
                      } else if (!isBusy) {
                        void agent.connect();
                      }
                    }}
                    title={
                      isActiveSession
                        ? agent.micMuted
                          ? 'Click to unmute mic'
                          : 'Click to mute mic'
                        : 'Click Eve orb or say "Hey Eve" for Voice · Text Chat ready anytime'
                    }
                  >
                    <div
                      className="hero-halo"
                      style={{
                        transform: `scale(${orbScale})`,
                      }}
                    />
                    <div className="hero-orbit-dashed" />
                    <div className="hero-avatar-circle">
                      <img src="/images/eve-avatar.jpg" alt="Eve" />
                    </div>
                    <div className="hero-speaker-pill">
                      <div className={`eq-bars ${isSpeaking ? 'active' : ''}`}>
                        <span />
                        <span />
                        <span />
                        <span />
                        <span />
                      </div>
                      <span>{heroStatusLabel}</span>
                    </div>
                  </div>

                  <div className="hero-meters">
                    <div className="meter-item">
                      <div className="meter-head">
                        <span>Your Voice Input · 16 kHz</span>
                        <span>{agent.micMuted ? 'Muted' : `${Math.round(agent.micLevel * 100)}%`}</span>
                      </div>
                      <div className="meter-track">
                        <div
                          className="meter-bar"
                          style={{ width: `${Math.min(100, agent.micLevel * 280)}%` }}
                        />
                      </div>
                    </div>
                    <div className="meter-item">
                      <div className="meter-head">
                        <span>Eve Voice Output · 24 kHz</span>
                        <span>{Math.round(agent.speakerLevel * 100)}%</span>
                      </div>
                      <div className="meter-track">
                        <div
                          className="meter-bar"
                          style={{ width: `${Math.min(100, agent.speakerLevel * 280)}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="prompt-strip">
                    {QUICK_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        className="prompt-chip"
                        onClick={() => {
                          void agent.sendMessageWithAttachment(prompt, null);
                        }}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>

                  {latestToolArtifact && (
                    <div className="stage-resource-bar">
                      <ResourceActions
                        pdf={latestToolArtifact.pdf}
                        links={latestToolArtifact.links}
                      />
                    </div>
                  )}
                </div>

                <div className="bottom-dock">
                  <span className="privacy-note">
                    {agent.activeSavedChatTitle
                      ? `Saving into: ${agent.activeSavedChatTitle}`
                      : 'Private mode · Chats save only when you ask'}
                  </span>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {hasUnsavedConversation && (
                      <button
                        type="button"
                        className="btn"
                        disabled={savingChat}
                        onClick={() => void handleSaveCurrentChat()}
                        title="Save this conversation (including earlier turns) to resume anytime later"
                      >
                        {agent.activeSavedChatId ? <BookmarkCheck size={14} style={{ color: 'var(--ok)' }} /> : <Bookmark size={14} />}
                        <span>{savingChat ? 'Saving…' : agent.activeSavedChatId ? 'Update Saved' : 'Save Chat'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      disabled={Boolean(agent.uploadingFileName)}
                      onClick={() => instantFileInputRef.current?.click()}
                      title="Send a single PDF or file directly to Eve right away (no typing needed)"
                    >
                      <Paperclip size={14} />
                      <span>{agent.uploadingFileName ? 'Sending…' : 'Send PDF'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={Boolean(agent.uploadingFileName)}
                      onClick={() => fileInputRef.current?.click()}
                      title="Attach a PDF/file + write a multi-line prompt together"
                    >
                      <Plus size={14} />
                      <span>+ Prompt</span>
                    </button>
                    <button
                      type="button"
                      className={`btn ${agent.debateOpen ? 'btn-luxury' : ''}`}
                      onClick={() => (agent.debateOpen ? agent.closeDebate() : agent.openDebateArena())}
                      title="Open AI-vs-AI & Personal Debate Arena (Eve vs ChatGPT / Live Mic)"
                    >
                      <Swords size={14} />
                      <span>Debate Arena</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-luxury"
                      onClick={() => setChatOpen(true)}
                    >
                      <MessageSquare size={14} />
                      <span>Open Chat / Type</span>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="chat-drawer-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="chat-mini-avatar">
                      <img src="/images/eve-avatar.jpg" alt="Eve" />
                    </span>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>
                        Eve · {agent.activeSavedChatTitle ? `Saved: ${agent.activeSavedChatTitle}` : 'Conversation & Files'}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>{heroStatusLabel}</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
                    {hasUnsavedConversation && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '5px 11px', fontSize: 11.5 }}
                        disabled={savingChat}
                        onClick={() => void handleSaveCurrentChat()}
                        title="Save this chat for future continuation (only saved when you choose)"
                      >
                        {agent.activeSavedChatId ? <BookmarkCheck size={13} style={{ color: 'var(--ok)' }} /> : <Bookmark size={13} />}
                        {savingChat ? 'Saving…' : agent.activeSavedChatId ? 'Update Saved' : 'Save Chat'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`btn ${agent.debateOpen ? 'btn-luxury' : ''}`}
                      style={{ padding: '5px 11px', fontSize: 11.5 }}
                      onClick={() => (agent.debateOpen ? agent.closeDebate() : agent.openDebateArena())}
                      title="Open AI-vs-AI & Personal Debate Arena"
                    >
                      <Swords size={13} />
                      <span>Debate</span>
                    </button>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: '5px 11px', fontSize: 11.5 }}
                      onClick={() => setChatOpen(false)}
                    >
                      Back to Voice Stage
                    </button>
                  </div>
                </div>

                <div className="transcript-scroll">
                  {agent.transcripts.length === 0 ? (
                    <div className="empty-note">
                      <Sparkles size={18} style={{ color: 'var(--accent)', marginBottom: 8 }} />
                      <div>
                        Attach a syllabus PDF / image with <strong>+</strong> (or paste with Ctrl+V),
                        use <strong>Shift+Enter</strong> for new lines, and press <strong>Enter</strong> to send together.
                      </div>
                    </div>
                  ) : (
                    agent.transcripts.map((entry) => {
                      if (entry.role === 'system') {
                        return (
                          <div key={entry.id} className="bubble bubble-sys">
                            {entry.text}
                          </div>
                        );
                      }
                      return (
                        <div
                          key={entry.id}
                          className={`bubble ${entry.role === 'user' ? 'bubble-user' : 'bubble-model'}`}
                        >
                          <div className="bubble-meta">
                            <span>{entry.role === 'user' ? user.name : 'Eve'}</span>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              {entry.interrupted && <span className="tag">Barge-in</span>}
                              {entry.role === 'model' && entry.text.trim().length > 0 && (
                                <button
                                  type="button"
                                  className="tag"
                                  style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                  onClick={() => void agent.readAloudWithTts(entry.text, `chat_${entry.id}`)}
                                  title="Read aloud using Eve voice (gemini-3.8-flash-tts)"
                                >
                                  {agent.ttsPlayingId === `chat_${entry.id}` ? (
                                    <Square size={9} />
                                  ) : (
                                    <Volume2 size={10} />
                                  )}
                                  {agent.ttsPlayingId === `chat_${entry.id}` ? 'Stop' : 'Listen'}
                                </button>
                              )}
                            </div>
                          </div>
                          <div style={{ whiteSpace: 'pre-wrap' }}>
                            <LinkifiedText text={entry.text} />
                          </div>
                          <ResourceActions
                            pdf={entry.pdf}
                            links={entry.links}
                            visual={entry.visual}
                            explainer={entry.explainer}
                            japaneseCard={entry.japaneseCard}
                            onOpenVisual={(v) => {
                              agent.setActiveVisual(v);
                              agent.setVisualStageTab('visual');
                            }}
                            onOpenExplainer={(exp) => {
                              agent.setActiveExplainer(exp);
                              agent.setVisualStageTab('explainer');
                            }}
                            onOpenJapaneseCard={(jp) => {
                              agent.setActiveJapaneseCard(jp);
                            }}
                          />
                        </div>
                      );
                    })
                  )}
                  {agent.textReplying && (
                    <div className="bubble bubble-model" style={{ opacity: 0.78 }}>
                      <div className="bubble-meta">
                        <span>Eve</span>
                      </div>
                      <div style={{ fontStyle: 'italic', color: 'var(--muted)' }}>Typing…</div>
                    </div>
                  )}
                  <div ref={transcriptEndRef} />
                </div>

                <form className="composer-wrap" onSubmit={handleSendText}>
                  {(stagedFile || agent.uploadingFileName) && (
                    <div className="staged-file-row">
                      <span className="staged-file-pill">
                        <Paperclip size={12} />
                        <span>
                          {agent.uploadingFileName
                            ? `Analyzing ${agent.uploadingFileName}…`
                            : `${stagedFile!.name} (${Math.max(1, Math.round(stagedFile!.size / 1024))} KB)`}
                        </span>
                        {!agent.uploadingFileName && stagedFile && (
                          <>
                            <button
                              type="button"
                              className="staged-clear-btn"
                              style={{ color: 'var(--ok)', fontWeight: 600, fontSize: 11, marginLeft: 4 }}
                              onClick={() => {
                                const f = stagedFile;
                                setStagedFile(null);
                                void agent.sendMessageWithAttachment('', f);
                              }}
                              title="Send just this file right now without typing a prompt"
                            >
                              Send Now
                            </button>
                            <button
                              type="button"
                              className="staged-clear-btn"
                              onClick={() => setStagedFile(null)}
                              aria-label="Remove attached file"
                            >
                              <X size={12} />
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                  )}

                  <div className="composer-row">
                    <button
                      type="button"
                      className="btn btn-icon"
                      disabled={Boolean(agent.uploadingFileName)}
                      onClick={() => instantFileInputRef.current?.click()}
                      title="Quick Send PDF / file immediately without typing"
                      aria-label="Quick send file"
                    >
                      <Paperclip size={15} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon"
                      disabled={Boolean(agent.uploadingFileName)}
                      onClick={() => fileInputRef.current?.click()}
                      title="Attach file + write prompt together (Shift+Enter for new line)"
                      aria-label="Attach file with prompt"
                    >
                      <Plus size={16} />
                    </button>
                    <textarea
                      ref={textareaRef}
                      rows={1}
                      placeholder={
                        agent.uploadingFileName
                          ? `Reading ${agent.uploadingFileName}…`
                          : 'Ask Eve (Shift+Enter for new line, Enter to send with attachment)…'
                      }
                      value={textDraft}
                      disabled={Boolean(agent.uploadingFileName)}
                      onChange={handleComposerChange}
                      onKeyDown={handleComposerKeyDown}
                      onPaste={handleComposerPaste}
                    />
                    {agent.transcripts.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-icon"
                        onClick={() => void agent.clearChat()}
                        title="Clear current conversation view"
                        aria-label="Clear chat"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                    <button
                      className="btn btn-luxury"
                      type="submit"
                      disabled={Boolean(agent.uploadingFileName || agent.textReplying) || (!textDraft.trim() && !stagedFile)}
                      title="Send message & attached file together (Enter)"
                    >
                      <Send size={14} />
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>

          {/* Right: Collapsible Sidebar (Non-Blocking Tool Timeline, Saved Chats, Notes & Persona) */}
          <aside className={`glass-panel right-sidebar-panel ${rightPanelOpen ? 'open' : 'collapsed'}`}>
            <div className="rail-tabs">
              <div className="tab-group">
                <button
                  type="button"
                  className={`tab-btn ${railTab === 'tasks' ? 'active' : ''}`}
                  onClick={() => setRailTab('tasks')}
                >
                  <Cpu size={13} />
                  Async Tasks ({agent.toolRuns.length})
                </button>
                <button
                  type="button"
                  className={`tab-btn ${railTab === 'saved' ? 'active' : ''}`}
                  onClick={() => setRailTab('saved')}
                >
                  <History size={13} />
                  Saved Chats ({agent.savedChats.length})
                </button>
                <button
                  type="button"
                  className={`tab-btn ${railTab === 'notes' ? 'active' : ''}`}
                  onClick={() => setRailTab('notes')}
                >
                  <FileText size={13} />
                  Notes ({agent.notes.length})
                </button>
                <button
                  type="button"
                  className={`tab-btn ${railTab === 'persona' ? 'active' : ''}`}
                  onClick={() => setRailTab('persona')}
                >
                  <Sparkles size={13} />
                  Persona
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {railTab === 'notes' && agent.notes.length > 0 && (
                  <button className="btn" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => void agent.clearNotes()}>
                    <Trash2 size={12} />
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-icon"
                  style={{ width: 28, height: 28 }}
                  onClick={toggleRightPanel}
                  title="Collapse sidebar to the right"
                  aria-label="Collapse sidebar"
                >
                  <PanelRightClose size={13} />
                </button>
              </div>
            </div>

            {railTab === 'tasks' && (
              <div className="rail-body">
                {agent.toolRuns.length === 0 && agent.taskHistory.length === 0 ? (
                  <div className="empty-note">
                    Non-blocking tool calls (<code className="mono">NON_BLOCKING</code>) and remembered tasks appear here
                    with their scheduling policy (<code>INTERRUPT</code>, <code>WHEN_IDLE</code>,{' '}
                    <code>SILENT</code>) and clickable links.
                  </div>
                ) : (
                  <>
                    {agent.toolRuns.map((run) => (
                      <ToolCard
                        key={run.id}
                        run={run}
                        nowTick={nowTick}
                        thinkingMode={agent.thinkingMode}
                        onOpenVisual={(v) => {
                          agent.setActiveVisual(v);
                          agent.setVisualStageTab('visual');
                        }}
                        onOpenExplainer={(exp) => {
                          agent.setActiveExplainer(exp);
                          agent.setVisualStageTab('explainer');
                        }}
                      />
                    ))}
                    {agent.taskHistory.length > 0 && (
                      <div className="card-item" style={{ marginTop: agent.toolRuns.length > 0 ? 4 : 0 }}>
                        <div className="card-head">
                          <span className="mono">LAST REMEMBERED TASKS</span>
                          <span className="tag">{agent.taskHistory.length} saved</span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {agent.taskHistory.slice(0, 6).map((task, idx) => (
                            <div
                              key={task.id}
                              style={{
                                padding: '7px 9px',
                                borderRadius: 10,
                                border: '1px solid var(--border)',
                                background: 'rgba(0, 0, 0, 0.14)',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center' }}>
                                <strong style={{ fontSize: 12 }}>
                                  {idx === 0 ? 'Latest: ' : ''}
                                  {task.title}
                                </strong>
                                <span className={`tag ${idx === 0 ? 'tag-ok' : ''}`}>{task.tool}</span>
                              </div>
                              {task.summary && (
                                <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3, lineHeight: 1.4 }}>
                                  {task.summary}
                                </div>
                              )}
                              <ResourceActions links={task.links} />
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {railTab === 'saved' && (
              <div className="rail-body">
                <div className="card-item">
                  <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.45 }}>
                    Chats are <strong>never saved automatically</strong>. Tell Eve &ldquo;save this chat&rdquo; or save manually below to resume any topic/book later.
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                    <input
                      type="text"
                      placeholder={agent.activeSavedChatTitle || 'Chat title (e.g. White Nights Book)'}
                      value={saveTitleDraft}
                      onChange={(e) => setSaveTitleDraft(e.target.value)}
                      style={{
                        flex: 1,
                        padding: '6px 10px',
                        borderRadius: 9,
                        border: '1px solid var(--border)',
                        background: 'var(--glass-subtle)',
                        fontSize: 12,
                        outline: 'none',
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-luxury"
                      style={{ padding: '6px 11px', fontSize: 11.5 }}
                      disabled={!hasUnsavedConversation || savingChat}
                      onClick={() => void handleSaveCurrentChat()}
                    >
                      <Bookmark size={12} />
                      {savingChat ? 'Saving…' : agent.activeSavedChatId ? 'Update' : 'Save'}
                    </button>
                  </div>
                  {saveChatFeedback && (
                    <div style={{ fontSize: 11, color: 'var(--ok)', marginTop: 2 }}>{saveChatFeedback}</div>
                  )}
                </div>

                {agent.savedChats.length === 0 ? (
                  <div className="empty-note">
                    No saved chats yet. Whenever you tell Eve &ldquo;save this chat for later&rdquo;, it appears here so you can continue anytime.
                  </div>
                ) : (
                  agent.savedChats.map((chat) => {
                    const isCurrent = agent.activeSavedChatId === chat.id;
                    return (
                      <div key={chat.id} className="card-item">
                        <div className="card-head">
                          <strong style={{ fontSize: 13 }}>{chat.title}</strong>
                          <span className={`tag ${isCurrent ? 'tag-ok' : ''}`}>
                            {isCurrent ? 'ACTIVE' : `${chat.messageCount} msgs`}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--muted)' }}>
                          {chat.summary || chat.preview}
                        </div>
                        {chat.lastBookmark && (
                          <div style={{ fontSize: 11, lineHeight: 1.4, color: 'var(--text)', opacity: 0.85, marginTop: 3 }}>
                            <strong>Paused at:</strong> {chat.lastBookmark}
                          </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 4 }}>
                          <button
                            type="button"
                            className="btn btn-luxury"
                            style={{ padding: '5px 10px', fontSize: 11 }}
                            onClick={() => void handleContinueSavedChat(chat.id)}
                          >
                            <Play size={11} />
                            Continue
                          </button>
                          <button
                            type="button"
                            className="btn btn-icon"
                            style={{ width: 28, height: 28 }}
                            onClick={() => void agent.deleteSavedChat(chat.id)}
                            title="Delete saved chat"
                            aria-label="Delete saved chat"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {railTab === 'notes' && (
              <div className="rail-body">
                {agent.notes.length === 0 ? (
                  <div className="empty-note">
                    Ask Eve to quietly note something down — <code>log_session_note</code> saves it
                    silently without interrupting speech.
                  </div>
                ) : (
                  agent.notes.map((note) => {
                    const noteTtsId = `note_${note.id}`;
                    const playing = agent.ttsPlayingId === noteTtsId;
                    return (
                      <div key={note.id} className="card-item">
                        <div className="card-head">
                          <strong style={{ fontSize: 13 }}>{note.title}</strong>
                          <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                            <button
                              type="button"
                              className="tag"
                              style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              onClick={() =>
                                void agent.readAloudWithTts(`${note.title}. ${note.content}`, noteTtsId)
                              }
                              title="Read note aloud using Eve TTS (gemini-3.8-flash-tts)"
                            >
                              {playing ? <Square size={9} /> : <Volume2 size={10} />}
                              {playing ? 'Stop' : 'Listen'}
                            </button>
                            <span className="tag">{note.priority}</span>
                          </div>
                        </div>
                        <div style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--muted)' }}>
                          {note.content}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {railTab === 'persona' && (
              <div className="rail-body">
                <textarea
                  className="persona-area"
                  value={instructionDraft}
                  onChange={(e) => setInstructionDraft(e.target.value)}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                    {isConnected
                      ? <>Updates Eve role &amp; instructions live via <code>sendContextUpdate()</code></>
                      : 'Customize any role (BCA tutor, interviewer, mentor) anytime'}
                  </span>
                  <button
                    className="btn btn-luxury"
                    onClick={() => agent.updateInstructionMidSession(instructionDraft)}
                  >
                    {isConnected ? 'Apply Live' : 'Save Role'}
                  </button>
                </div>
              </div>
            )}
          </aside>
        </main>
      </div>

      {dueReminders.length > 0 && (
        <div className="reminder-toast-stack" role="region" aria-label="Eve Reminders and News Alerts">
          {dueReminders.slice(0, 3).map((rem) => (
            <div key={rem.id} className="reminder-toast">
              <div className="reminder-toast-head">
                <span className="pill" style={{ padding: '2px 8px', fontSize: 10 }}>
                  <Bell size={10} style={{ color: 'var(--accent)' }} />
                  {rem.category.toUpperCase()} ALERT
                </span>
                <button
                  type="button"
                  className="btn btn-icon"
                  style={{ width: 24, height: 24 }}
                  onClick={() => void acknowledgeReminder(rem.id, 'snooze')}
                  title="Snooze 4 hours"
                  aria-label="Snooze reminder"
                >
                  <X size={12} />
                </button>
              </div>
              <div className="reminder-toast-title">{rem.title}</div>
              <div className="reminder-toast-msg">{rem.message}</div>
              {!gmailConfigured && (
                <div style={{ fontSize: 10.5, color: 'var(--warn)' }}>
                  Gmail off: add Google App Password in <code>.env</code> for offline emails.
                </div>
              )}
              <div className="reminder-toast-actions">
                <button
                  type="button"
                  className="btn btn-luxury"
                  style={{ padding: '5px 10px', fontSize: 11 }}
                  onClick={() => void acknowledgeReminder(rem.id, 'done')}
                >
                  Mark Done
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '5px 10px', fontSize: 11 }}
                  onClick={() => void acknowledgeReminder(rem.id, 'snooze')}
                >
                  Remind Later
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <VoiceEnrollmentModal
        open={voiceModalOpen}
        onClose={() => {
          setVoiceModalOpen(false);
          void apiFetch('/api/voice-profile/lock', { method: 'POST' }).catch(() => {});
        }}
        profile={agent.voiceProfile}
        dspConfig={agent.dspConfig}
        isLiveSessionActive={isActiveSession}
        onProfileUpdated={agent.refreshVoiceProfile}
      />
    </>
  );
}

function LinkifiedText({ text }: { text: string }) {
  // Match markdown links [title](https://...) or bare https://... URLs
  const pattern = /(\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+)/g;
  const parts = text.split(pattern);

  return (
    <>
      {parts.map((part, index) => {
        if (!part) return null;
        const mdMatch = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
        if (mdMatch) {
          return (
            <a
              key={`${index}-${mdMatch[2]}`}
              className="chat-inline-link"
              href={mdMatch[2]}
              target="_blank"
              rel="noopener noreferrer"
            >
              {mdMatch[1]}
            </a>
          );
        }
        if (/^https?:\/\/[^\s<>()]+$/.test(part)) {
          const cleanUrl = part.replace(/[.,;!?]+$/, '');
          const trailing = part.slice(cleanUrl.length);
          return (
            <span key={`${index}-${cleanUrl}`}>
              <a
                className="chat-inline-link"
                href={cleanUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {cleanUrl}
              </a>
              {trailing}
            </span>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
}

function ToolCard({
  run,
  nowTick,
  thinkingMode,
  onOpenVisual,
  onOpenExplainer,
}: {
  run: ToolExecutionRecord;
  nowTick: number;
  thinkingMode: ThinkingMode;
  onOpenVisual?: (visual: VisualArtifact) => void;
  onOpenExplainer?: (lesson: ExplainerLesson) => void;
}) {
  const elapsedMs =
    run.status === 'running' ? Math.max(0, nowTick - run.startedAt) : (run.durationMs ?? 0);
  const resultVisual =
    run.status === 'completed' &&
    run.name === 'create_visual_image' &&
    run.result &&
    typeof run.result.visualId === 'string'
      ? (run.result as unknown as VisualArtifact)
      : undefined;
  const resultExplainer =
    run.status === 'completed' &&
    run.name === 'create_explainer_lesson' &&
    run.result &&
    typeof run.result.explainerId === 'string'
      ? (run.result as unknown as ExplainerLesson)
      : undefined;

  const tagClass =
    run.status === 'running'
      ? 'tag tag-run'
      : run.status === 'completed'
        ? 'tag tag-ok'
        : run.status === 'error'
          ? 'tag tag-err'
          : 'tag';

  return (
    <div className="card-item">
      <div className="card-head">
        <span className="mono">{run.name}</span>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <span className="tag">
            {thinkingMode === 'MINIMAL' ? run.scheduling : 'BG-REASONING'}
          </span>
          <span className={tagClass}>
            {run.status === 'running' && (
              <Clock size={10} style={{ marginRight: 3, verticalAlign: 'middle' }} />
            )}
            {run.status === 'completed' && (
              <CheckCircle2 size={10} style={{ marginRight: 3, verticalAlign: 'middle' }} />
            )}
            {run.status} · {(elapsedMs / 1000).toFixed(1)}s
          </span>
        </div>
      </div>

      <ResourceActions
        pdf={run.pdf}
        links={run.links}
        visual={resultVisual}
        explainer={resultExplainer}
        onOpenVisual={onOpenVisual}
        onOpenExplainer={onOpenExplainer}
      />

      <pre className="json-pre">
        {JSON.stringify(
          {
            args: run.args,
            ...(run.result ? { result: run.result } : {}),
            ...(run.error ? { error: run.error } : {}),
          },
          null,
          2,
        )}
      </pre>
    </div>
  );
}

function ResourceActions({
  pdf,
  links,
  visual,
  explainer,
  japaneseCard,
  onOpenVisual,
  onOpenExplainer,
  onOpenJapaneseCard,
}: {
  pdf?: PdfAttachment;
  links?: ResourceLink[];
  visual?: VisualArtifact;
  explainer?: ExplainerLesson;
  japaneseCard?: JapaneseLessonCard;
  onOpenVisual?: (visual: VisualArtifact) => void;
  onOpenExplainer?: (lesson: ExplainerLesson) => void;
  onOpenJapaneseCard?: (card: JapaneseLessonCard) => void;
}) {
  if (!pdf && !visual && !explainer && !japaneseCard && (!links || links.length === 0)) return null;

  return (
    <div className="resource-actions">
      {pdf && (
        <a
          className="btn btn-luxury resource-download"
          href={pdf.downloadUrl}
          download={pdf.filename}
        >
          <Download size={13} />
          <span>Download PDF ({pdf.filename})</span>
        </a>
      )}
      {visual && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {onOpenVisual && (
            <button
              type="button"
              className="btn btn-luxury resource-download"
              onClick={() => onOpenVisual(visual)}
            >
              <ImageIcon size={13} />
              <span>Open Visual Studio ({visual.mode})</span>
            </button>
          )}
          <a
            className="btn"
            style={{ padding: '6px 10px', fontSize: 11.5 }}
            href={visual.downloadUrl}
            download={visual.filename}
          >
            <Download size={12} />
            <span>Download</span>
          </a>
        </div>
      )}
      {explainer && onOpenExplainer && (
        <button
          type="button"
          className="btn btn-luxury resource-download"
          onClick={() => onOpenExplainer(explainer)}
        >
          <Sparkles size={13} />
          <span>Open Whiteboard ({explainer.scenes.length} Scenes)</span>
        </button>
      )}
      {japaneseCard && onOpenJapaneseCard && (
        <button
          type="button"
          className="btn btn-luxury resource-download"
          onClick={() => onOpenJapaneseCard(japaneseCard)}
        >
          <Languages size={13} />
          <span>Open Japanese Card ({japaneseCard.items.length})</span>
        </button>
      )}
      {links && links.length > 0 && (
        <div className="resource-links">
          {links.map((link) => (
            <a
              key={link.url}
              className="link-pill"
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              title={link.url}
            >
              <ExternalLink size={11} />
              <span>{link.title}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function YouTubeStageCard({
  session,
  openMode,
  minimized,
  onToggleMinimize,
  onChangeMode,
  onSelectVideo,
  onClose,
}: {
  session: ActiveYouTubeSession;
  openMode: YouTubeOpenMode;
  minimized: boolean;
  onToggleMinimize: () => void;
  onChangeMode: (mode: YouTubeOpenMode) => void;
  onSelectVideo: (video: YouTubeVideoItem) => void;
  onClose: () => void;
}) {
  const activeVideo = session.video;
  const externalUrl = activeVideo?.url || session.searchUrl;

  const handleOpenExternal = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const win = window.open(externalUrl, 'eve_youtube_player');
    win?.focus();
  };

  return (
    <div className="yt-player-card">
      <div className="yt-player-head">
        <div className="yt-player-title-wrap">
          <span className="yt-badge">
            <Video size={12} />
            YouTube
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="yt-player-title" title={activeVideo?.title || session.query}>
              {activeVideo ? activeVideo.title : `YouTube Search: ${session.query}`}
            </div>
            <div className="yt-player-sub">
              {activeVideo
                ? `${activeVideo.channel}${activeVideo.duration ? ` · ${activeVideo.duration}` : ''}`
                : 'Click below to open results'}
            </div>
          </div>
        </div>

        <div className="yt-player-controls">
          <select
            className="yt-mode-select"
            value={openMode}
            onChange={(e) => onChangeMode(e.target.value as YouTubeOpenMode)}
            title="Choose how Eve opens songs and videos when you ask"
          >
            <option value="in_tab">Same-Tab Player</option>
            <option value="reusable_tab">Reusable YouTube Tab</option>
          </select>

          <a
            href={externalUrl}
            target="eve_youtube_player"
            className="btn yt-action-btn"
            onClick={handleOpenExternal}
            title="Open directly on YouTube in a single reusable tab"
          >
            <ExternalLink size={12} />
            <span>YouTube</span>
          </a>

          <button
            type="button"
            className="btn btn-icon yt-icon-btn"
            onClick={onToggleMinimize}
            title={minimized ? 'Expand video player' : 'Minimize video (audio keeps playing in-tab)'}
            aria-label={minimized ? 'Expand video player' : 'Minimize video player'}
          >
            {minimized ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>

          <button
            type="button"
            className="btn btn-icon yt-icon-btn"
            onClick={onClose}
            title="Close YouTube player"
            aria-label="Close YouTube player"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className={`yt-player-body ${minimized ? 'minimized' : ''}`}>
        {activeVideo?.embedUrl ? (
          <div className="yt-frame-wrap">
            <iframe
              key={activeVideo.videoId}
              className="yt-player-iframe"
              src={activeVideo.embedUrl}
              title={activeVideo.title}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          </div>
        ) : (
          <div className="yt-fallback-box">
            <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
              No direct embeddable match was returned for &ldquo;{session.query}&rdquo;.
            </div>
            <a
              href={session.searchUrl}
              target="eve_youtube_player"
              className="btn btn-luxury"
              onClick={handleOpenExternal}
            >
              <ExternalLink size={13} />
              <span>Open YouTube Search</span>
            </a>
          </div>
        )}

        {session.popupBlocked && (
          <div className="yt-popup-note">
            Browser blocked opening another tab, so Eve opened it directly inside this same tab.
          </div>
        )}

        {session.videos.length > 1 && (
          <div className="yt-alt-row">
            {session.videos.slice(0, 5).map((item) => {
              const active = item.videoId === activeVideo?.videoId;
              return (
                <button
                  key={item.videoId}
                  type="button"
                  className={`yt-alt-pill ${active ? 'active' : ''}`}
                  onClick={() => onSelectVideo(item)}
                  title={`${item.title} (${item.channel})`}
                >
                  <Play size={10} />
                  <span>{item.title}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
