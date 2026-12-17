import { useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, Languages, Square, Volume2, X } from 'lucide-react';
import type { JapaneseLessonCard } from '../agent/tools';

interface JapaneseTutorCardProps {
  card: JapaneseLessonCard | null;
  ttsPlayingId?: string | null;
  onReadAloud: (text: string, itemId?: string) => Promise<void> | void;
  onQuickPrompt: (prompt: string) => void;
  onCloseCard: () => void;
}

const STARTER_TOPICS = [
  { label: 'Hiragana あ–お (How to Write)', prompt: 'Teach me beginner Hiragana vowels あ, い, う, え, お with English meaning, Romaji, and exact stroke-by-stroke writing instructions.' },
  { label: '5 Daily Greetings', prompt: 'Teach me 5 essential daily Japanese greetings (Hello, Thank you, Sorry, Good morning, Goodnight) side-by-side in English and Japanese.' },
  { label: 'Mini Conversation', prompt: 'Practice a tiny 4-line beginner Japanese self-introduction conversation with English meaning and Romaji on one side and Japanese on the other.' },
  { label: 'Anime / Manga Words', prompt: 'Teach me 5 common beginner words used in anime & manga with English meaning, Romaji, and Japanese script.' },
];

export function JapaneseTutorCard({
  card,
  ttsPlayingId,
  onReadAloud,
  onQuickPrompt,
  onCloseCard,
}: JapaneseTutorCardProps) {
  const [minimized, setMinimized] = useState(false);

  return (
    <div className="jp-tutor-card">
      <div className="yt-player-head">
        <div className="yt-player-title-wrap">
          <span className="yt-badge" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
            <Languages size={12} />
            Japanese Sensei · EN ↔ JP
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="yt-player-title">
              {card ? card.title : 'Beginner Japanese Studio (English + 日本語 Side-by-Side)'}
            </div>
            <div className="yt-player-sub">
              {card
                ? `${card.mode.toUpperCase()} · ${card.items.length} item${card.items.length === 1 ? '' : 's'} with Romaji & Writing Guide`
                : 'Pick a starter lesson below or ask Eve anything in English/Hinglish'}
            </div>
          </div>
        </div>

        <div className="yt-player-controls">
          <button
            type="button"
            className="btn btn-icon yt-icon-btn"
            onClick={() => setMinimized((m) => !m)}
            aria-label={minimized ? 'Expand Japanese tutor' : 'Minimize Japanese tutor'}
          >
            {minimized ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          {card && (
            <button
              type="button"
              className="btn btn-icon yt-icon-btn"
              onClick={onCloseCard}
              aria-label="Close Japanese card"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {!minimized && (
        <div className="jp-tutor-body">
          <div className="jp-starter-row">
            {STARTER_TOPICS.map((st) => (
              <button
                key={st.label}
                type="button"
                className="yt-alt-pill"
                onClick={() => onQuickPrompt(st.prompt)}
              >
                <BookOpen size={10} />
                <span>{st.label}</span>
              </button>
            ))}
          </div>

          {card && card.items.length > 0 && (
            <div className="jp-split-table">
              <div className="jp-split-head">
                <div>ENGLISH · MEANING &amp; HOW TO WRITE</div>
                <div>日本語 · JAPANESE &amp; PRONUNCIATION</div>
              </div>

              {card.items.map((item, idx) => {
                const ttsId = `${card.id}_${idx}`;
                const isPlaying = ttsPlayingId === ttsId;
                const isSingleChar = Array.from(item.japanese.trim()).length <= 2;

                return (
                  <div key={`${item.japanese}_${idx}`} className="jp-split-row">
                    <div className="jp-col-en">
                      <div className="jp-en-meaning">{item.english}</div>
                      <div className="jp-romaji-pill">
                        Pronounce: <strong>{item.romaji}</strong>
                        {item.kind ? <span className="tag" style={{ marginLeft: 6 }}>{item.kind}</span> : null}
                      </div>
                      {item.writingGuide && (
                        <div className="jp-writing-guide">
                          <strong>How to Write{item.strokeCount ? ` (${item.strokeCount} strokes)` : ''}:</strong>{' '}
                          {item.writingGuide}
                        </div>
                      )}
                    </div>

                    <div className="jp-col-jp">
                      <div className="jp-jp-display-wrap">
                        {isSingleChar ? (
                          <div className="jp-genkou-box" title="Character proportion practice grid">
                            <span className="jp-genkou-glyph">{item.japanese}</span>
                          </div>
                        ) : (
                          <div className="jp-jp-phrase">{item.japanese}</div>
                        )}
                        <button
                          type="button"
                          className="btn yt-action-btn"
                          onClick={() => void onReadAloud(item.japanese, ttsId)}
                          title="Hear Japanese pronunciation"
                        >
                          {isPlaying ? <Square size={11} /> : <Volume2 size={12} />}
                          <span>{isPlaying ? 'Stop' : 'Listen'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {card.tip && <div className="jp-tip-box">{card.tip}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
