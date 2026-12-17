import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Flame,
  Mic,
  Play,
  Square,
  Swords,
  Trophy,
  Volume2,
  X,
} from 'lucide-react';
import type { DebateSessionState } from '../agent/tools';

interface DebateStageCardProps {
  debate: DebateSessionState | null;
  debateRunning: boolean;
  isLiveDebateMicActive: boolean;
  ttsPlayingId?: string | null;
  onRunRound: (topic: string, opponentName?: string, userStance?: string) => Promise<void>;
  onActivateLiveMicBattle: (topic: string) => void;
  onReadAloud: (text: string, itemId?: string) => Promise<void> | void;
  onClose: () => void;
}

const PRESET_TOPICS = [
  'Who knows Kirti better — skills, style & mindset: Eve vs ChatGPT?',
  'Can AI completely replace human teachers for college students?',
  'Real practical coding & communication skills vs just degree marks',
  'Is relentless ambition better than calm inner peace?',
];

export function DebateStageCard({
  debate,
  debateRunning,
  isLiveDebateMicActive,
  ttsPlayingId,
  onRunRound,
  onActivateLiveMicBattle,
  onReadAloud,
  onClose,
}: DebateStageCardProps) {
  const [minimized, setMinimized] = useState(false);
  const [topicInput, setTopicInput] = useState(
    debate?.topic || 'Who knows Kirti better — skills, style & mindset: Eve vs ChatGPT?',
  );
  const [stanceInput, setStanceInput] = useState('');

  useEffect(() => {
    if (debate?.topic) {
      setTopicInput(debate.topic);
      setMinimized(false);
    }
  }, [debate?.topic]);

  const rounds = debate?.rounds ?? [];
  const latest = rounds[rounds.length - 1];
  const eveTotal = rounds.reduce(
    (sum, r) => sum + r.scores.eve.logic + r.scores.eve.depth + r.scores.eve.wit,
    0,
  );
  const chTotal = rounds.reduce(
    (sum, r) => sum + r.scores.challenger.logic + r.scores.challenger.depth + r.scores.challenger.wit,
    0,
  );

  return (
    <div className="debate-stage-card">
      <div className="yt-player-head">
        <div className="yt-player-title-wrap">
          <span className="yt-badge" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
            <Swords size={12} />
            Debate Arena
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="yt-player-title">
              {debate ? debate.topic : 'Eve vs Challenger AI — Competitive Debate Studio'}
            </div>
            <div className="yt-player-sub">
              {rounds.length > 0
                ? `Round ${rounds.length} · Score — Eve ${eveTotal} pts vs ${debate?.opponentName || 'ChatGPT'} ${chTotal} pts`
                : 'Pit Eve against ChatGPT in live voice OR run a scored multi-round AI-vs-AI battle'}
            </div>
          </div>
        </div>

        <div className="yt-player-controls">
          <button
            type="button"
            className={`btn yt-action-btn ${isLiveDebateMicActive ? 'btn-luxury' : ''}`}
            onClick={() => onActivateLiveMicBattle(topicInput.trim() || PRESET_TOPICS[0])}
            title="Switch Eve to Debate Champion & open Live Mic so Eve can listen to ChatGPT Voice on your phone"
          >
            <Mic size={12} />
            <span>{isLiveDebateMicActive ? 'Live Mic Debate ON' : 'Live Mic vs Phone AI'}</span>
          </button>

          <button
            type="button"
            className="btn btn-icon yt-icon-btn"
            onClick={() => setMinimized((m) => !m)}
            aria-label={minimized ? 'Expand debate arena' : 'Minimize debate arena'}
          >
            {minimized ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>

          <button
            type="button"
            className="btn btn-icon yt-icon-btn"
            onClick={onClose}
            aria-label="Close debate arena"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {!minimized && (
        <div className="debate-body">
          <div className="jp-starter-row">
            {PRESET_TOPICS.map((preset) => (
              <button
                key={preset}
                type="button"
                className="yt-alt-pill"
                onClick={() => setTopicInput(preset)}
              >
                <Flame size={10} />
                <span>{preset}</span>
              </button>
            ))}
          </div>

          <form
            className="debate-form-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (!topicInput.trim() || debateRunning) return;
              void onRunRound(topicInput.trim(), 'ChatGPT Voice', stanceInput.trim());
              setStanceInput('');
            }}
          >
            <input
              type="text"
              className="debate-topic-input"
              value={topicInput}
              onChange={(e) => setTopicInput(e.target.value)}
              placeholder="Enter any debate topic (or 'Topic: Kirti — who knows me better?')..."
            />
            <input
              type="text"
              className="debate-stance-input"
              value={stanceInput}
              onChange={(e) => setStanceInput(e.target.value)}
              placeholder="Optional angle/counter-point..."
            />
            <button
              type="submit"
              className="btn btn-luxury yt-action-btn"
              disabled={debateRunning || !topicInput.trim()}
            >
              <Play size={12} />
              <span>
                {debateRunning
                  ? 'Debating…'
                  : rounds.length > 0 && latest?.topic === topicInput.trim()
                    ? `Next Round (${rounds.length + 1})`
                    : 'Run AI Debate'}
              </span>
            </button>
          </form>

          {latest && (
            <div className="debate-round-box">
              <div className="debate-columns">
                <div className="debate-side-card challenger">
                  <div className="debate-side-head">
                    <strong>{latest.opponentName}</strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="tag">
                        L:{latest.scores.challenger.logic} D:{latest.scores.challenger.depth} W:{latest.scores.challenger.wit}
                      </span>
                      <button
                        type="button"
                        className="tag"
                        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        onClick={() =>
                          void onReadAloud(latest.opponentArgument, `deb_ch_${latest.debateId}`)
                        }
                      >
                        {ttsPlayingId === `deb_ch_${latest.debateId}` ? (
                          <Square size={9} />
                        ) : (
                          <Volume2 size={10} />
                        )}
                        {ttsPlayingId === `deb_ch_${latest.debateId}` ? 'Stop' : 'Listen'}
                      </button>
                    </div>
                  </div>
                  <p className="debate-arg-text">{latest.opponentArgument}</p>
                </div>

                <div className="debate-side-card eve">
                  <div className="debate-side-head">
                    <strong style={{ color: 'var(--accent)' }}>Eve (Champion)</strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="tag tag-ok">
                        L:{latest.scores.eve.logic} D:{latest.scores.eve.depth} W:{latest.scores.eve.wit}
                      </span>
                      <button
                        type="button"
                        className="tag"
                        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        onClick={() =>
                          void onReadAloud(latest.eveRebuttal, `deb_eve_${latest.debateId}`)
                        }
                      >
                        {ttsPlayingId === `deb_eve_${latest.debateId}` ? (
                          <Square size={9} />
                        ) : (
                          <Volume2 size={10} />
                        )}
                        {ttsPlayingId === `deb_eve_${latest.debateId}` ? 'Stop' : 'Listen'}
                      </button>
                    </div>
                  </div>
                  <p className="debate-arg-text">{latest.eveRebuttal}</p>
                </div>
              </div>

              <div className="debate-verdict-bar">
                <Trophy size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <span>
                  <strong>Round {latest.roundNumber} Verdict:</strong> {latest.verdict}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
