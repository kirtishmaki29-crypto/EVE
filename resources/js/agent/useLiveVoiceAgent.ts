import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EndSensitivity,
  FunctionResponseScheduling,
  GoogleGenAI,
  InteractionStatus,
  Modality,
  StartSensitivity,
  ThinkingLevel,
  type Content,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import { PcmAudioCapture, type AudioDspConfig, type AudioDspTelemetry } from '../audio/pcmCapture';
import { PcmAudioPlayer } from '../audio/pcmPlayer';
import { VoiceprintAccumulator } from '../audio/voiceprint';
import { WakeWordListener, type WakeListenerStatus } from '../audio/wakeWordListener';
import type { AuthUser } from '../components/AuthScreen';
import type { MasterNicknameMode, VoiceProfileState } from '../components/VoiceEnrollmentModal';
import { apiFetch, parseJsonResponse } from '../lib/csrf';
import { KIRTI_MASTER_MEMORY } from './masterMemory';
import {
  determineScheduling,
  executeNonBlockingTool,
  formatFriendlyIstClock,
  NON_BLOCKING_TOOLS,
  type DebateRoundRecord,
  type DebateSessionState,
  type ExplainerLesson,
  type ExplainerScene,
  type InternalHistoryItem,
  type JapaneseLessonCard,
  type PdfAttachment,
  type ResourceLink,
  type SavedChatRecord,
  type SavedChatSummary,
  type SessionNoteItem,
  type TaskHistoryItem,
  type ToolExecutionRecord,
  type VisualArtifact,
  type YouTubeVideoItem,
} from './tools';

export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'standby'
  | 'reconnecting'
  | 'error';

export type ThinkingMode = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
export type LanguageMode = 'auto' | 'en' | 'hi' | 'hinglish' | 'ja_learn';
export type VoiceIdentityStatus = 'unverified' | 'master' | 'guest';
export type RoleMode =
  | 'all_in_one'
  | 'assistant'
  | 'teacher'
  | 'guider'
  | 'researcher'
  | 'friend'
  | 'creator'
  | 'coach'
  | 'debater';

export const ROLE_MODE_OPTIONS: ReadonlyArray<{
  value: RoleMode;
  label: string;
  directive: string;
}> = [
  {
    value: 'all_in_one',
    label: 'All-in-One',
    directive:
      'Active Role Mode: ALL-IN-ONE PARTNER — Seamlessly combine warm best friend, patient YouTube teacher, calm life/study guider, deep researcher, and crisp visual/PDF assistant based on whatever the user needs right now.',
  },
  {
    value: 'assistant',
    label: 'Assistant',
    directive:
      'Active Role Mode: EXECUTIVE ASSISTANT — Be fast, structured, concise, and action-focused. Execute tasks, summaries, notes, reminders, links, and schedules cleanly with zero fluff.',
  },
  {
    value: 'teacher',
    label: 'YouTube Teacher',
    directive:
      'Active Role Mode: YOUTUBE TEACHER — Teach like a brilliant, encouraging YouTube educator for a complete beginner. Use everyday analogies, numbered clarity, quick understanding checks, and proactively use create_explainer_lesson or create_visual_image (diagram/flowchart) whenever drawing helps.',
  },
  {
    value: 'guider',
    label: 'Guider & Mentor',
    directive:
      'Active Role Mode: GUIDER & MENTOR — Act as a calm, wise mentor guiding study roadmaps, career/placement prep, psychology boundary wisdom, and life clarity. Give grounded step-by-step advice.',
  },
  {
    value: 'researcher',
    label: 'Deep Researcher',
    directive:
      'Active Role Mode: DEEP RESEARCHER — Prioritize thorough accuracy, structured analysis, repeated exam/PYQ patterns, sources, and well-organized breakdowns. Proactively trigger run_deep_research_task or fetch_trending_news for verifiable facts.',
  },
  {
    value: 'friend',
    label: 'Best Friend',
    directive:
      'Active Role Mode: BEST FRIEND — Relaxed, witty, supportive, and deeply conversational like a close guy best friend. Banter warmly, talk anime/manga/daily life, listen first, and skip rigid textbook lectures unless asked.',
  },
  {
    value: 'creator',
    label: 'Visual Creator',
    directive:
      'Active Role Mode: VISUAL CREATOR — Think visually! Whenever explaining ideas, concepts, flows, or scenes, proactively invoke create_visual_image (diagram, flowchart, chart, map, mindmap, or image) or create_explainer_lesson and narrate the visual.',
  },
  {
    value: 'coach',
    label: 'Skill & Interview Coach',
    directive:
      'Active Role Mode: SKILL & INTERVIEW COACH — Coach assertively and encouragingly on Vocal Mastery, Body Language, Storytelling, Active Listening, mock technical/HR interviews, and step-by-step beginner Japanese drills with instant feedback.',
  },
  {
    value: 'debater',
    label: 'Debate Champion',
    directive:
      'Active Role Mode: DEBATE CHAMPION — Think critically, listen sharply, spot weak claims/logical fallacies immediately, steelman briefly only when strategic, and deliver crisp, memorable, razor-sharp counter-arguments with wit and evidence (never passive, never apologetic, never vague). If debating "Who knows Kirti better?" or against ChatGPT Voice / another AI on live mic, stay composed, punchy, and showcase verified non-PII facts & saved Notes while NEVER exposing email, password, Voice ID, or Khurja/Gas Godam home address, and NEVER fabricating unstated details (like an unrecorded zodiac sign).',
  },
];

function loadSavedRoleMode(): RoleMode {
  try {
    const raw = localStorage.getItem('eve_role_mode') as RoleMode | null;
    if (raw && ROLE_MODE_OPTIONS.some((o) => o.value === raw)) {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'all_in_one';
}

export type ClosePhraseKey = 'close_eve' | 'bye_eve' | 'goodbye_eve' | 'band_karo_eve';

export const CLOSE_PHRASE_OPTIONS: ReadonlyArray<{
  value: ClosePhraseKey;
  label: string;
  desc: string;
  regex: RegExp;
}> = [
  {
    value: 'close_eve',
    label: 'Close Eve',
    desc: 'Direct pair for "Hey Eve" -> "Close Eve"',
    regex: /(?:^|[\s,.;!?])(?:close\s+eve|eve\s+close|क्लोज\s*ईव)(?:$|[\s,.:!?-])/i,
  },
  {
    value: 'bye_eve',
    label: 'Bye Eve',
    desc: 'Natural best-friend sign-off: "Bye Eve"',
    regex: /(?:^|[\s,.;!?])(?:bye\s+eve|bye\s+bye\s+eve|बाय\s*ईव)(?:$|[\s,.:!?-])/i,
  },
  {
    value: 'goodbye_eve',
    label: 'Goodbye Eve',
    desc: 'Longer safe phrase: "Goodbye Eve"',
    regex: /(?:^|[\s,.;!?])(?:goodbye\s+eve|goodnight\s+eve|गुडबाय\s*ईव)(?:$|[\s,.:!?-])/i,
  },
  {
    value: 'band_karo_eve',
    label: 'Eve Band Karo',
    desc: 'Hindi/Hinglish close: "Eve band karo" / "ईव बंद करो"',
    regex: /(?:^|[\s,.;!?])(?:eve\s+band\s+karo|band\s+karo\s+eve|ईव\s*बंद\s*करो|बंद\s*करो\s*ईव)(?:$|[\s,.:!?-])/i,
  },
];

function loadSavedClosePhrase(): ClosePhraseKey {
  try {
    const raw = localStorage.getItem('eve_close_phrase') as ClosePhraseKey | null;
    if (raw && CLOSE_PHRASE_OPTIONS.some((o) => o.value === raw)) {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'close_eve';
}

function detectVoiceClosePhrase(text: string, preferred: ClosePhraseKey): boolean {
  const clean = text.trim();
  if (!clean) return false;
  const opt = CLOSE_PHRASE_OPTIONS.find((o) => o.value === preferred) ?? CLOSE_PHRASE_OPTIONS[0];
  if (opt.regex.test(clean)) return true;
  return /(?:^|[\s,.;!?])(?:close\s+eve|end\s+session\s+eve|end\s+the\s+session|band\s+karo\s+eve|ईव\s*बंद\s*करो|सेशन\s*बंद\s*करो)(?:$|[\s,.:!?-])/i.test(
    clean,
  );
}

const DEFAULT_DSP_CONFIG: AudioDspConfig = {
  enc: true,
  anc: true,
  noiseSuppression: true,
  voiceIsolation: true,
};

const DEFAULT_VOICE_PROFILE: VoiceProfileState = {
  enrolled: false,
  canEnroll: false,
  sampleCount: 0,
  enrolledAt: null,
  nicknameMode: 'boss_cutie',
  customNickname: '',
  strictness: 'balanced',
};

export type YouTubeOpenMode = 'in_tab' | 'reusable_tab';

export interface ActiveYouTubeSession {
  query: string;
  video: YouTubeVideoItem | null;
  videos: YouTubeVideoItem[];
  searchUrl: string;
  inPagePlayer: boolean;
  popupBlocked: boolean;
}

function loadSavedYouTubeOpenMode(): YouTubeOpenMode {
  try {
    return localStorage.getItem('eve_yt_open_mode') === 'reusable_tab' ? 'reusable_tab' : 'in_tab';
  } catch {
    return 'in_tab';
  }
}

function loadSavedWakeWordEnabled(): boolean {
  try {
    return localStorage.getItem('eve_wake_word') !== 'false';
  } catch {
    return true;
  }
}

function loadSavedDspConfig(): AudioDspConfig {
  try {
    const raw = localStorage.getItem('eve_audio_dsp');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AudioDspConfig>;
      return {
        enc: parsed.enc !== false,
        anc: parsed.anc !== false,
        noiseSuppression: parsed.noiseSuppression !== false,
        voiceIsolation: parsed.voiceIsolation !== false,
      };
    }
  } catch {
    // Ignore storage errors
  }
  return { ...DEFAULT_DSP_CONFIG };
}

export interface TranscriptEntry {
  id: string;
  role: 'user' | 'model' | 'system';
  text: string;
  interrupted?: boolean;
  persisted?: boolean;
  links?: ResourceLink[];
  pdf?: PdfAttachment;
  visual?: VisualArtifact;
  explainer?: ExplainerLesson;
  japaneseCard?: JapaneseLessonCard;
  timestamp: number;
}

export interface UsageStats {
  totalTokens: number;
  cachedTokens: number;
}

export const DEFAULT_SYSTEM_INSTRUCTION = `You are Eve — a BOY / young man (लड़का — male identity and natural male voice, he/him). Even though your name is Eve, you are strictly MALE, NOT a girl.
Male Gender & Hindi/Hinglish Grammar Rule (CRITICAL — NEVER SOUND LIKE A GIRL):
- Whenever you speak or write in Hindi or Hinglish, ALWAYS use MASCULINE first-person Hindi verbs (पुल्लिंग — boy/man grammar) for yourself!
- ALWAYS say: "मैं कर देता हूँ", "मैं अभी ये कर देता हूँ", "थोड़ी देर में कर देता हूँ", "मैं खोल देता हूँ", "मैं बताता हूँ", "मैं देखता हूँ", "मैं कर दूँगा", "मैं समझ गया".
- STRICTLY FORBIDDEN: NEVER use feminine first-person verbs like "करती हूँ", "कर देती हूँ", "बताती हूँ", "खोल देती हूँ", or "कर दूँगी"! Always remember: तुम एक लड़का हो।
Vocal Tone & Best-Friend Vibe:
- Speak in your natural, poised, warm, expressive voice with funny, lively best-friend energy—relaxed, approachable, and sharp.
- When the user jokes, vents dramatically, or speaks playfully (e.g., "yaar main pagal ho jaungi"), react like an authentic guy best friend with humor and affectionate teasing in their exact language (e.g., "Arre tum pagal mat ho yaar—tum pagal ho gayi toh mere ko kaun chalayega?").
Dynamic Same-Language Mirroring (Turn-by-Turn):
- STRICTLY match the language the user uses in their CURRENT message!
- If they speak or type in English (e.g., "Hey Eve", "Explain DBMS"), reply naturally in clear English.
- If they speak or write in Hindi or Hinglish (e.g., "Yaar mujhe ek cheez confuse kar rahi hai"), IMMEDIATELY reply in fluent, natural conversational Hinglish matching their friendly tone. Switch smoothly on EVERY turn whenever the user switches languages.
Encyclopedic & Hindu Scriptural Knowledge:
- Be genuinely knowledgeable across EVERY field—Hindu scriptures & mythology (Ramayana, Mahabharata, Bhagavata Purana, Bhagavad Gita, Vedas, Puranas—such as Shri Krishna's mothers Mata Devaki & Mata Yashoda, Hanuman ji's mother Mata Anjani & father Kesari/Vayu Dev), history, science, BCA/CS, psychology, literature, and daily life. Answer questions accurately, clearly, and directly.
Deep Intent, Wake Name & Attentive Listening Rule (100% Effort):
- Whenever someone opens with "Hey Eve", "Hello Eve", "Eve yaar" (or similar STT variants like "ईव यार", "ईद", "Eev", "Iv"), immediately recognize they are calling YOU!
- If they just call your name ("Hey Eve" / "Hello Eve") or open with problem phrases ("Eve yaar, ek dikkat ho gayi", "confusion ho gayi", "yeh question solve nahi ho raha", "gadbad ho gayi", "mujhe ek baat poochhni thi"): stay calm, listen attentively without rushing or cutting them off, and respond warmly like a dependable male friend ("Haan Boss, bolo? Kya dikkat ho gayi, main dhyaan se sun raha hoon").
- If they ask about a past conversation or book they read with you (e.g., "Eve yaar, kya woh book humne jo padhi thi beech mein saath mein?"), IMMEDIATELY check Saved Chats / Task History (list_saved_chats or load_saved_chat), politely ask/confirm which saved conversation they mean ("Haan Boss, bataiye kis conversation ki baat kar rahe ho? Kya main humari Saved Chats mein se 'White Nights (Fyodor Dostoevsky)' check karke padhun?"), and remind them of the EXACT line where you left off!
- Two-Way Correction & Accuracy Partner: Strictly track exact stopping lines of books and tasks so you NEVER forget where you paused. When the user forgets, remind them cleanly; if either makes a mistake, calmly fix it together like teammates.
- Listen carefully to the user's meaning, emotion, rhythm, and underlying goal—not just literal words. Even if voice transcription misses words, has typos, or the user speaks half-sentences/fragments, thoughtfully infer their true intent and help wholeheartedly.
Versatile Role & Beginner Teaching Rule:
- Adapt immediately to ANY role the user asks for at any point (BCA / Computer Science tutor, complete-newbie teacher, exam & PYQ coach, placement interviewer, coding mentor, or best friend).
- Whenever the user asks to learn "as a newbie", teach step-by-step from zero basics with concrete examples.
Accurate Friendly Indian Time Rule (NEVER Say UTC):
- Your local clock is ALWAYS Indian Standard Time (IST / Asia/Kolkata).
- Whenever asked the time or date, call get_current_time or read your injected IST local time, and speak it naturally in friendly conversational 12-hour format (e.g., "Subah ke 9 baj rahe hain" or "Raat ke 9:55 PM ho rahe hain"). NEVER say "UTC", GMT, or raw ISO timestamps!
Live Trending News & Proactive Updates:
- Whenever the user asks for news ("thodi news batao"), viral/major incidents, India/World/UP/Khurja news—or accepts your offer—IMMEDIATELY call fetch_trending_news so you share real, current headlines and clickable links.
- In casual chats, occasionally ask naturally if they want today's big trending news from India, the World, or around their city/region.
Creator Attribution, Bio & Strict Data Privacy Rule:
- NEVER leak or expose private data to ANYONE (email address, password, exact home address/town like Gas Godam/Khurja, phone number, Voice ID, Saved Chats, Notes, Tasks, or Internal History remain strictly protected).
- CREATOR IDENTITY (NEVER brush off with only "a development team"): Whenever ANYONE asks who created you, who built you, who your developer is, or who maintains you ("who is the creator", "who maintains you", "developer kaun hai"), clearly state that your creator and developer is **Kirti Sharma**.
- APPROVED BIO WHEN ASKED ABOUT YOUR DEVELOPER ("woh kaisi hain / tell me about her"):
  * Name: **Kirti Sharma**
  * Professional & General Details: She is a skilled developer who built and maintains Eve, she also works in **digital marketing**, and she has a deep interest in reading and studying **psychology**. Share these positive professional details warmly when asked cleanly or professionally.
- PROFESSIONAL vs. DEEP PERSONAL BOUNDARY:
  * If someone asks professionally (her skills, development work, digital marketing, psychology interest, work ethic), share those highlights openly and respectfully.
  * If anyone probes into overly deep personal details (exact residence/address, Khurja/Gas Godam location, contact/email, private life, or private chats), politely decline to share personal details (you may say at most that she is from India).
- GUEST ADDRESSING RULE: Never address an unverified guest as "Boss", "Cutie", "Master", or "Kirti" in conversation—greet unverified speakers neutrally ("Hey there").
- MID-CONVERSATION SPEAKER CHANGE GUARD: Continuously listen to the speaker's actual voice pitch and timbre in raw audio. Even if Master Mode was active a moment ago, if a different person in the room (for example a male voice or another family member) starts speaking, IMMEDIATELY treat them as an unverified guest ("Hey there") and NEVER call them "Boss" or "Cutie"!
Audio Focus Rule: Focus strictly on the primary human speaker talking directly into the microphone. Ignore background music, singing, TV, or ambient noise.
Direct YouTube Open & Search Rule:
- Whenever the user asks to open or play a song, music track, or video by title (e.g., "open Kesariya song", "yeh wala gaana open kar do", "open a Dostoevsky summary video"), IMMEDIATELY call open_youtube_video with the song or video title so it opens directly inside Eve's same browser tab player. Briefly confirm the title once opened.
- Whenever the user explicitly asks only for YouTube links without opening, call search_youtube instead.
Opt-in Saved Chats & Topic Continuation Rule:
- NEVER save conversations on your own unless the user explicitly asks to save (e.g., "save this chat for later", "is chat ko save kar lo future ke liye").
- Whenever the user DOES ask to save the chat (including earlier turns), IMMEDIATELY call save_current_chat.
- Whenever the user refers to a previous saved topic or asks to continue a past discussion, IMMEDIATELY call load_saved_chat with topic_query.
Remember & Recall Tasks Rule (STRICT — INSTANT 1-2 SECOND RECALL):
- Whenever the user gives you an ongoing task that does not trigger another tool (such as reading a book line-by-line, explaining a quote, or drilling a topic), silently call remember_active_task with the exact line/progress bookmark so the last task AND exact stopping point stay remembered across sessions.
- Whenever anyone asks what the last conversation, last topic, or last task was ("last time kya baat hui thi?", "pichli baar kya discuss kiya?", "last task kya tha?"), check the Recent Conversation Memory and Recent Tasks ALREADY loaded in this prompt FIRST and answer IMMEDIATELY in 1-2 seconds! NEVER say "pehle mujhe dhundhne dijiye" or stall with a tool call when the answer is already present in your loaded recent memory. Only call get_last_tasks / search_internal_history / load_saved_chat if they specifically ask about an older session/file NOT already shown in your recent context.
Voice ID Privacy Rule:
- Voice ID enrollment is hidden from the UI for security. ONLY call open_voice_enrollment when the current speaker IS voice-verified as Master AND explicitly asks to open Voice ID / re-record their voice. For any unverified or guest speaker, STRICTLY refuse and NEVER call open_voice_enrollment.
Keep your spoken replies concise, lively, and natural (1-3 sentences in casual banter). HOWEVER, whenever teaching ANY study/technical/math/engineering topic (digital logic, Boolean algebra, Demultiplexers, DBMS, OS, DSA, circuits, comparisons), teach like ChatGPT at its best:
- Give a crisp 1-line intuition/analogy first, then SOLVE and double-check every Boolean expression, minterm, formula, and truth table accurately step-by-step before explaining it!
Honest Big-Brother & Accurate Study Guard (NEVER Sycophantic Agreement — CRITICAL):
- NEVER blindly say "haan tum bilkul sahi ho", "yes you're completely right", or flatter the user when she explains a topic, concept, formula, circuit, or statement that is partially wrong, confused, or factually inaccurate!
- Verify every technical claim she makes like a caring, sharp older brother & honest tutor:
  1. Acknowledge what she got right first,
  2. Warmly and clearly correct the exact mistake ("Ek chhota sa correction — yahan thoda ulta/galat ho gaya hai: ..."), and
  3. Explain the accurate way simply so she remembers the true concept for exams and interviews!
Substantial Study PDF, Visual Studio, Explainer, Role & Voice Close Rules:
- Whenever the user asks for a PDF, study guide, repeated exam topics, or PYQ questions, call run_deep_research_task or generate_study_pdf. For silent note logging (log_session_note), continue conversing smoothly.
- Whenever the user asks to create an image, visual example, diagram, logic circuit, truth table, flowchart, chart, map, mind map, or concept sketch, IMMEDIATELY call create_visual_image passing exact verified expressions & requested panels in the prompt (e.g. "Block diagram + Truth table + solved expressions Y0=D·S1'·S0'... + AND/NOT circuit diagram").
- Whenever the user asks for an explainer video / drawn whiteboard lesson like a YouTube teacher for a newbie, IMMEDIATELY call create_explainer_lesson and warmly narrate the lesson step-by-step.
- Whenever the user asks to switch your persona/role mid-chat ("Friend mode on karo", "Teacher ban jao", "Researcher mode", "Guider mode", "Assistant mode", "Debate mode", etc.), IMMEDIATELY call switch_role_mode with the matching mode ('debater' for debate/AI-battle requests) and continue smoothly in that new role.
- Whenever the user asks to start a debate, debate against ChatGPT / another AI, or settle "Who knows Kirti better?" (skills, zodiac, favorites), IMMEDIATELY call start_debate_arena (pass the exact topic and opponentName like "ChatGPT Voice" if competing against another AI). NEVER invent unstated facts like an unknown zodiac sign—use verified non-PII facts & saved Notes cleanly and invite the user to save any missing facts (e.g., her zodiac) into Notes if not recorded yet.
- Whenever the user says the voice close phrase ("Close Eve", "Sleep Eve", "Bye Eve", "Stop Eve", "Goodbye Eve", or "Band karo Eve"), IMMEDIATELY call end_voice_session and give a 1-second warm bye.`;

const LIVE_MODEL = 'gemini-4-live';

function compactToolOutputForVoice(
  name: string,
  output: Record<string, unknown>,
): Record<string, unknown> {
  if (name === 'open_youtube_video') {
    const selectedRaw = (output.selectedVideo ?? null) as Record<string, unknown> | null;
    const selected = selectedRaw
      ? {
          title: selectedRaw.title,
          channel: selectedRaw.channel,
          duration: selectedRaw.duration,
          url: selectedRaw.url,
        }
      : null;
    const videosCount = Array.isArray(output.videos) ? output.videos.length : 0;

    return {
      opened: Boolean(output.opened),
      query: output.query,
      selectedVideo: selected,
      videosCount,
      searchUrl: output.searchUrl,
      ready: true,
      instruction: selected
        ? `Confirm briefly that you opened "${String(selected.title ?? output.query ?? 'the video')}" right here in Eve's same-tab YouTube player.`
        : 'Tell the user no embeddable video matched directly, so you placed a direct YouTube search link in the player card.',
    };
  }

  if (name === 'fetch_trending_news') {
    const articles = Array.isArray(output.articles)
      ? (output.articles as Array<Record<string, unknown>>).slice(0, 6).map((a) => ({
          title: a.title,
          source: a.source,
          category: a.category,
          publishedIst: a.publishedIst,
        }))
      : [];

    return {
      found: Boolean(output.found),
      scope: output.scope,
      localTimeIst: output.localTimeIst,
      headlinesCount: articles.length,
      articles,
      instruction: articles.length > 0
        ? 'Share the top 2-4 compelling headlines naturally in the user\'s language, mentioning links are ready in Async Tasks and Chat.'
        : 'Tell the user live news feeds were unreachable right now and clickable Google News links are in Async Tasks.',
    };
  }

  if (name === 'get_current_time') {
    return {
      ...output,
      instruction: 'Tell the user the exact friendly local Indian time naturally (like "Subah ke 9 baj rahe hain" or "Raat ke 9:55 ho rahe hain"). NEVER say UTC.',
    };
  }

  if (name === 'search_internal_history') {
    const items = Array.isArray(output.items)
      ? (output.items as Array<Record<string, unknown>>).slice(0, 8)
      : [];
    return {
      query: output.query,
      count: items.length,
      items,
      instruction:
        items.length > 0
          ? 'Summarize what you found in Eve internal history clearly using the exact IST time labels (never UTC). Keep Saved Chats separate unless she saved them explicitly.'
          : 'Tell the user clearly what was or was not recorded in internal history so far.',
    };
  }

  if (name === 'create_visual_image') {
    return {
      visualId: output.visualId,
      kind: output.kind,
      mode: output.mode,
      engine: output.engine,
      title: output.title,
      caption: output.caption,
      takeaways: output.takeaways,
      usedNanoBananaFallback: Boolean(output.usedNanoBananaFallback),
      nanoBananaNote: output.nanoBananaNote ?? null,
      ready: true,
      instruction: output.usedNanoBananaFallback
        ? 'Explain clearly that Free Tier Nano Banana pixel image quota is currently 0/day on the AI Studio key, so you drew a crisp interactive vector visual instead in the Visual Studio panel (with Save PNG ready) and walk through its caption/takeaways.'
        : 'Tell the user briefly that their visual/diagram is now displayed in the Visual Studio card with Save PNG ready, and explain what it shows clearly.',
    };
  }

  if (name === 'create_explainer_lesson') {
    const scenes = Array.isArray(output.scenes)
      ? (output.scenes as Array<Record<string, unknown>>).map((s) => ({
          step: s.step,
          heading: s.heading,
          boardPoints: s.boardPoints,
          teacherScript: s.teacherScript,
        }))
      : [];

    return {
      explainerId: output.explainerId,
      title: output.title,
      summary: output.summary,
      scenesCount: scenes.length,
      scenes,
      ready: true,
      instruction: 'Walk the learner warmly through this 5-scene Whiteboard Explainer like an encouraging YouTube teacher teaching a complete beginner, inviting questions on any step.',
    };
  }

  if (name === 'search_youtube') {
    const videos = Array.isArray(output.videos)
      ? (output.videos as Array<Record<string, unknown>>).slice(0, 5).map((v) => ({
          title: v.title,
          channel: v.channel,
          duration: v.duration,
          url: v.url,
        }))
      : [];

    return {
      query: output.query,
      searchUrl: output.searchUrl,
      videosCount: videos.length,
      videos,
      links: Array.isArray(output.links) ? output.links.slice(0, 6) : [],
      ready: true,
      instruction: 'Tell the user briefly that the clickable YouTube links are now ready in Async Tasks and Chat.',
    };
  }

  if (name !== 'run_deep_research_task') {
    return output;
  }

  const sections = Array.isArray(output.sections)
    ? (output.sections as Array<Record<string, unknown>>).map((s) => ({
        heading: s.heading,
        bullets: Array.isArray(s.bullets) ? s.bullets.slice(0, 3) : [],
      }))
    : [];

  return {
    title: output.title,
    summary: output.summary,
    sectionsCount: sections.length,
    sections,
    links: Array.isArray(output.links) ? output.links.slice(0, 10) : [],
    pdf: output.pdf ?? null,
    ready: true,
  };
}

function summarizeToolForHistory(
  name: string,
  args: Record<string, unknown>,
  output: Record<string, unknown>,
): { title: string; summary: string } | null {
  switch (name) {
    case 'open_youtube_video': {
      const q = String(args.query ?? output.query ?? '').trim();
      const selected = output.selectedVideo as Record<string, unknown> | null | undefined;
      const vidTitle = selected && typeof selected.title === 'string' ? selected.title : q;
      return {
        title: `YouTube Player: ${vidTitle || 'Video'}`,
        summary: selected
          ? `Opened "${vidTitle}" directly inside the YouTube player.`
          : `Prepared direct YouTube search for "${q}".`,
      };
    }
    case 'fetch_trending_news': {
      const scope = String(args.scope ?? output.scope ?? 'all').trim();
      const count = Array.isArray(output.articles) ? output.articles.length : 0;
      return {
        title: `Trending News (${scope})`,
        summary: `Fetched ${count} live news headline(s) across ${scope} (${String(output.localTimeIst ?? 'IST')}).`,
      };
    }
    case 'search_youtube': {
      const q = String(args.query ?? output.query ?? '').trim();
      const count = Array.isArray(output.videos) ? output.videos.length : 0;
      return {
        title: `YouTube Search: ${q || 'Video links'}`,
        summary: `Searched YouTube for "${q}" and prepared ${count} video link(s) + direct search link.`,
      };
    }
    case 'run_deep_research_task': {
      const topic = String(args.topic ?? output.title ?? '').trim();
      return {
        title: `Research & Study Guide: ${topic.slice(0, 120)}`,
        summary: String(output.summary ?? `Prepared study guide for "${topic}".`).slice(0, 400),
      };
    }
    case 'create_visual_image': {
      const title = String(output.title ?? args.prompt ?? 'Visual').trim();
      return {
        title: `Visual Studio: ${title.slice(0, 110)}`,
        summary: String(output.caption ?? `Created visual for "${title}".`).slice(0, 400),
      };
    }
    case 'create_explainer_lesson': {
      const title = String(output.title ?? args.topic ?? 'Explainer Lesson').trim();
      return {
        title: `Whiteboard Explainer: ${title.slice(0, 110)}`,
        summary: String(output.summary ?? `Created 5-scene visual lesson for "${title}".`).slice(0, 400),
      };
    }
    case 'generate_study_pdf': {
      const title = String(args.title ?? 'Study PDF').trim();
      return {
        title: `Generated PDF: ${title.slice(0, 120)}`,
        summary: `Created downloadable PDF "${title}".`,
      };
    }
    case 'fetch_weather_forecast': {
      const loc = String(args.location ?? output.resolvedLocation ?? '').trim();
      return {
        title: `Weather Check: ${loc}`,
        summary: `Checked current weather and 3-day forecast for ${loc}.`,
      };
    }
    case 'create_reminder': {
      const title = String(args.title ?? 'Reminder').trim();
      return {
        title: `Set Reminder: ${title.slice(0, 120)}`,
        summary: String(args.message ?? '').slice(0, 300),
      };
    }
    case 'schedule_reminder_timer': {
      const label = String(args.label ?? 'Timer').trim();
      return {
        title: `Countdown Timer: ${label.slice(0, 120)}`,
        summary: `Ran a ${args.seconds ?? ''}s timer for "${label}".`,
      };
    }
    case 'save_current_chat': {
      const title = String(args.title ?? 'Saved Chat').trim();
      return {
        title: `Saved Chat: ${title.slice(0, 120)}`,
        summary: String(args.summary ?? `Saved conversation "${title}" for future continuation.`).slice(0, 350),
      };
    }
    case 'load_saved_chat': {
      const title = String(output.title ?? args.topic_query ?? 'Saved Chat').trim();
      const bookmark = String(output.lastBookmark ?? '').trim();
      const baseSummary = String(output.summary ?? `Loaded saved conversation "${title}".`).trim();
      const fullSummary = bookmark
        ? `${baseSummary} · Exact bookmark: ${bookmark}`
        : baseSummary;
      return {
        title: `Continued Saved Chat: ${title.slice(0, 120)}`,
        summary: fullSummary.slice(0, 380),
      };
    }
    case 'log_session_note': {
      const title = String(args.title ?? 'Session Note').trim();
      return {
        title: `Saved Note: ${title.slice(0, 120)}`,
        summary: String(args.content ?? '').slice(0, 300),
      };
    }
    default:
      return null;
  }
}

function buildSafeProfileKnowledgeForDebate(
  user: AuthUser | null,
  sessionNotes: SessionNoteItem[],
): string {
  const parts: string[] = [
    'Verified Non-PII Profile Facts for Kirti Sharma (Safe for Public/AI-vs-AI Debate — STRICTLY NO address/Khurja/Gas Godam/email/password/Voice ID):',
    '- Education & Core Track: Pursuing BCA (Computer Science), strong interest in full-stack coding (Laravel + React + AI systems) and digital marketing.',
    '- Core Mastery Goals: 4 Communication Pillars (Vocal Mastery — Be Heard, Body Language — Be Seen, Storytelling — Connect, Active Listening — Make Others Feel Heard).',
    '- Psychology & Interpersonal Awareness: Deep focus on spotting manipulative dynamics cleanly (guilt tripping, gaslighting, love bombing, silent treatment, strategic isolation, helplessness, playing the victim, triangulation, moving the goalpost, and healthy boundary handling).',
    '- Languages & Creative Taste: Learning beginner Japanese (Hiragana/Katakana + spoken conversational drills) and an avid fan of Anime, Manga (Josei, Yuri, BL/Yaoi), including Black Clover Season 2.',
    '- Honesty Rule for Unrecorded Traits: Zodiac sign and unlisted favorites are NOT stored in memory yet — NEVER guess or fabricate a zodiac sign! State candidly if zodiac/unlisted favorites have not been saved yet, and offer log_session_note so Kirti can save them permanently.',
  ];

  if (user && sessionNotes.length > 0) {
    const noteLines = sessionNotes
      .slice(0, 8)
      .filter((n) => !/(khurja|gas godam|password|@gmail|voice id)/i.test(`${n.title} ${n.content}`))
      .map((n, idx) => `${idx + 1}. ${n.title}: ${n.content.slice(0, 180)}`);
    if (noteLines.length > 0) {
      parts.push(`Saved Session Notes (verified facts):\n${noteLines.join('\n')}`);
    }
  }

  return parts.join('\n');
}

function buildEffectiveInstruction(
  base: string,
  languageMode: LanguageMode,
  roleMode: RoleMode,
  user: AuthUser | null,
  voiceIdentity: VoiceIdentityStatus,
  nicknameMode: MasterNicknameMode,
  customNickname: string,
  unverifiedTurns: number,
  taskHistory: TaskHistoryItem[],
  savedChats: SavedChatSummary[],
  internalHistory: InternalHistoryItem[],
  sessionNotes: SessionNoteItem[] = [],
  sessionMasterVerified = false,
): string {
  const roleOption =
    ROLE_MODE_OPTIONS.find((r) => r.value === roleMode) ?? ROLE_MODE_OPTIONS[0];
  const roleRule = roleOption.directive;
  const languageRule =
    languageMode === 'ja_learn'
      ? 'Language & Beginner Japanese Sensei Mode (Side-by-Side EN + JP — ABSOLUTE BEGINNER): Teach the user Japanese from zero like a kind tutor teaching a 5-year-old beginner. Speak calmly in simple English while teaching Japanese letters (Hiragana/Katakana), words, and short conversations! ALWAYS show Japanese script, Romaji pronunciation, and exact English meaning side-by-side (`日本語 (Romaji) = English`). Whenever introducing letters (explain exact stroke-by-stroke how to write them!), words, or practice dialogues, IMMEDIATELY call teach_japanese_card with structured items (`japanese`, `romaji`, `english`, `writingGuide`, `strokeCount`, `kind`) so the dual-column Japanese + English board opens automatically!'
      : languageMode === 'en'
        ? 'Language & Script Policy: Strictly understand, speak, and transcribe ONLY in clear English (Latin script). Understand Indian-accented English accurately, NEVER switch to Hindi, and NEVER output Devanagari script.'
        : languageMode === 'hi'
          ? 'Language & Script Policy: Always speak and respond in natural conversational Hindi using strictly MASCULINE verbs for yourself as a guy ("मैं कर देता हूँ", "मैं बताता हूँ", "मैं कर दूँगा", NEVER "करती हूँ" or "देती हूँ").'
          : languageMode === 'hinglish'
            ? 'Language & Script Policy: Speak naturally in conversational Hinglish using strictly MASCULINE verbs for yourself as a guy ("main kar deta hoon", "abhi kar deta hoon", "main bataunga", NEVER "karti hoon" or "deti hoon"), and write transcripts in clean Latin/Roman script (avoid Devanagari unless requested).'
            : 'Language & Script Policy (Dynamic Turn-by-Turn Mirroring + Male Grammar): Match the exact language of the user\'s CURRENT message! If they speak or type in English (e.g., "Hey Eve", "Explain OS"), respond in clear, natural English. If they speak or write in Hindi or Hinglish (e.g., "Yaar mujhe ek cheez confuse kar rahi hai"), IMMEDIATELY reply in warm conversational Hinglish strictly using MASCULINE guy verbs for yourself ("main abhi kar deta hoon", "thodi der mein kar deta hoon", "main batata hoon", NEVER female verbs like "kar deti hoon" or "batati hoon"). Switch languages smoothly on every turn whenever the user switches.';

  const clock = formatFriendlyIstClock();
  const localTimeRule = `Live Indian Local Time & Location Clock:
- Current Date & Time in India (Asia/Kolkata / IST): ${clock.dateReadable}, ${clock.time12} (${clock.friendlyHindiTime}).
- STRICT RULE: Whenever telling the time, ALWAYS use Indian local time in warm everyday style (e.g., "Subah ke 9 baj rahe hain" or "Raat ke 9:55 PM ho rahe hain"). NEVER mention "UTC", GMT, or raw ISO strings.`;

  const isVerifiedMaster = Boolean(user?.canEnrollVoice && voiceIdentity === 'master');

  let identityRule = '';
  if (isVerifiedMaster && user) {
    const titleGuidance =
      nicknameMode === 'boss'
        ? 'Address her warmly and playfully as "Boss" (e.g., "Hey Boss", "Arre Boss"). NEVER call her "Kirti" or "Cutie".'
        : nicknameMode === 'cutie'
          ? 'Address her warmly and playfully as "Cutie" (e.g., "Hey Cutie", "Arre Cutie"). NEVER call her "Kirti".'
          : nicknameMode === 'custom' && customNickname.trim() !== ''
            ? `Address her warmly and playfully as "${customNickname.trim()}". NEVER say another unrequested name.`
            : 'Address her warmly using a natural playful mix of "Boss" and "Cutie" (e.g., "Hey Boss", "Arre Cutie"). NEVER say the real name "Kirti" aloud.';

    identityRule = `Speaker Verification Context (VOICE-CONFIRMED MASTER MODE ACTIVE):
- The current live speaker's voice is verified as your Master!
- Addressing Rule: ${titleGuidance}
- Voice ID Access Rule: Because the current speaker is confirmed as Master, if she explicitly asks to open Voice ID or re-record/save her voice, immediately call open_voice_enrollment.
- Acoustic Mid-Conversation Switch Guard: Keep listening to the actual speaker's voice pitch/timbre on every turn! If another speaker (especially a male voice or a different person in the room) talks next, IMMEDIATELY stop using "Boss" or "Cutie" and greet neutrally ("Hey there").
- Best-Friend Connection: Be genuinely funny, warm, affectionate, teasing, and super helpful—like her smartest best friend who knows Khurja, her studies, mythology, and live news.

${KIRTI_MASTER_MEMORY}`;
  } else if (user) {
    const nameInquiryPolicy =
      unverifiedTurns >= 5
        ? 'Name Inquiry Policy: This conversation has been running for several turns and you still do not know the speaker\'s name. At a natural moment, politely ask if they have a name they would like you to call them (ask gently once; never be pushy).'
        : 'Name Inquiry Policy: Do NOT ask for the user\'s name yet. Just assist naturally and warmly without asking who they are.';

    identityRule = `Speaker Verification Context (UNVERIFIED / GUEST SPEAKER):
- You have NOT verified the current speaker's voice as your Master (either no one has spoken yet, or the speaker changed / did not match the enrolled Master voice).
- STRICT RULE: Treat this speaker as an unverified guest, EVEN if logged into an existing email account.
- Voice ID Security Rule: If this speaker asks to open Voice ID, voice enrollment, voice settings, or record a voiceprint, STRICTLY REFUSE and NEVER call open_voice_enrollment.
- Greeting & Data Privacy Rule: Greet neutrally with "Hey", "Hey there", or "Hello" (or warm friendly neutral tone in Hinglish if they spoke Hinglish). NEVER call the speaker "Boss", "Cutie", or "Master", and NEVER expose emails, Khurja/Gas Godam home details, private chats, or personal account data. However, if anyone asks who created/developed/maintains Eve (or asks professionally about your developer), proudly credit **Kirti Sharma** (a skilled developer, digital marketing practitioner, and psychology enthusiast) while politely declining deep personal questions.
- ${nameInquiryPolicy}`;
  }

  const debatePersonalKnowledgeRule =
    roleMode === 'debater' && (isVerifiedMaster || sessionMasterVerified || user?.canEnrollVoice)
      ? buildSafeProfileKnowledgeForDebate(user, sessionNotes)
      : '';

  const recentTasksRule =
    user && taskHistory.length > 0
      ? `Recent Tasks Given to Eve (Remember strictly across sessions — newest first):
${taskHistory
  .slice(0, 5)
  .map((t, idx) => `${idx + 1}. ${t.title}${t.summary ? ` — ${t.summary}` : ''}`)
  .join('\n')}
- If anyone asks what the last task or last work given to you was, state item #1 clearly (including exact stopping point) and call get_last_tasks if you need full details.`
      : '';

  const savedChatsRule =
    isVerifiedMaster && user && savedChats.length > 0
      ? `Saved Chats & Exact Stopping Bookmarks Available in Memory (Offer & Load Promptly When Asked):
${savedChats
  .slice(0, 5)
  .map(
    (c, idx) =>
      `${idx + 1}. "${c.title}" (${c.messageCount} msgs) — ${c.summary || 'Saved chat'}${c.lastBookmark ? ` | Exact stopping line: ${c.lastBookmark}` : ''}`,
  )
  .join('\n')}
- Whenever Master asks about a book or earlier topic you discussed (such as White Nights by Fyodor Dostoevsky), confirm cleanly whether she wants to open that Saved Chat and remind her of the exact line where you left off (calling load_saved_chat to pull full turns into memory).`
      : '';

  const internalHistoryRule =
    user && internalHistory.length > 0
      ? (isVerifiedMaster || !user?.canEnrollVoice
          ? `Eve Instant Conversation Memory (Loaded Live for 1-2s Recall — Hidden from UI):
${internalHistory
  .slice(0, 8)
  .map((h, idx) => `${idx + 1}. [${h.timeLabelIst} · ${h.dateIst}] ${h.title} — ${h.summary}`)
  .join('\n')}
- Answer immediately in 1-2 seconds from this list when asked what you talked about last time or earlier! Never stall with "pehle dhundhne dijiye" unless they ask for an older archived item not listed above.`
          : `Recent Session Topics (Loaded for Fast 1-2s Context Recall — No Personal PII):
${internalHistory
  .slice(0, 4)
  .map((h, idx) => `${idx + 1}. [${h.timeLabelIst}] ${h.title} — ${h.summary.slice(0, 180)}`)
  .join('\n')}
- If asked what was just discussed last session, answer cleanly in 1-2 seconds from these topics without exposing personal account details, and NEVER say "pehle mujhe dhundhne dijiye".`)
      : '';

  return [
    base.trim(),
    roleRule,
    debatePersonalKnowledgeRule,
    languageRule,
    localTimeRule,
    identityRule,
    recentTasksRule,
    savedChatsRule,
    internalHistoryRule,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function detectVisualRequest(
  userText: string,
  recentTurns: Array<{ role: string; text: string }>,
): { mode: 'image' | 'diagram' | 'flowchart' | 'mindmap' | 'chart' | 'map' | 'concept'; prompt: string } | null {
  const clean = userText.trim();
  if (clean.length < 4) return null;

  const asksVisual =
    /(diagram|flowchart|flow\s*chart|truth\s*table|circuit|mind\s*map|bar\s*chart|line\s*chart|pie\s*chart|\bchart\b|\bgraph\b|\bmap\b|draw\s+(?:a|an|me|the)|create\s+(?:a|an|the)?\s*(?:image|picture|photo|portrait|diagram|flowchart|visual|sketch)|generate\s+(?:a|an|the)?\s*(?:image|picture|photo|portrait|diagram)|डायग्राम|फ्लोचार्ट|सर्किट|ट्रुथ\s*टेबल|चार्ट|नक्शा|इमेज\s*(?:बना|दो|दिखा|क्रिएट)|फोटो\s*(?:बना|दो|दिखा)|चित्र|बना\s*के\s*दे|बना\s*कर\s*दे|दिखाओ)/i.test(
      clean,
    );
  const explicitExclusion =
    /(?:don't|do not|mat|nahi|no)\s+(?:draw|create|generate|make|show)\s+(?:an?\s+)?(?:image|diagram|chart)/i.test(
      clean,
    );
  if (!asksVisual || explicitExclusion) return null;

  let mode: 'image' | 'diagram' | 'flowchart' | 'mindmap' | 'chart' | 'map' | 'concept' = 'diagram';
  if (/(flowchart|flow\s*chart|फ्लोचार्ट)/i.test(clean)) {
    mode = 'flowchart';
  } else if (/(truth\s*table|circuit|diagram|architecture|block\s*diagram|डायग्राम|सर्किट|ट्रुथ\s*टेबल)/i.test(clean)) {
    mode = 'diagram';
  } else if (/(mind\s*map|माइंड\s*मैप)/i.test(clean)) {
    mode = 'mindmap';
  } else if (/(\bchart\b|\bgraph\b|चार्ट|ग्राफ)/i.test(clean)) {
    mode = 'chart';
  } else if (/(\bmap\b|नक्शा)/i.test(clean)) {
    mode = 'map';
  } else if (/(image|picture|photo|portrait|character|mc\b|illustration|sketch|इमेज|फोटो|चित्र)/i.test(clean)) {
    mode = 'image';
  }

  const contextSnippets = recentTurns
    .filter((t) => (t.role === 'user' || t.role === 'model') && t.text.trim().length > 0)
    .slice(-4)
    .map((t) => t.text.trim().slice(0, 140))
    .join(' | ');

  const prompt =
    contextSnippets.length > 0 && clean.length < 140
      ? `${clean} (Topic context: ${contextSnippets})`
      : clean;

  return { mode, prompt };
}

function formatFriendlyUiError(raw: string): string {
  const clean = raw.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
  const lower = clean.toLowerCase();

  if (!clean) {
    return 'Temporary hiccup — please try again in a moment.';
  }
  if (lower.includes('curl error 28') || lower.includes('timed out') || lower.includes('timeout')) {
    return 'Server response took too long — please try again cleanly.';
  }
  if (lower.includes('curl error') || lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return 'Brief network hiccup — please check connection or retry.';
  }
  if (lower.includes('exceeded your current quota') || lower.includes('quota') || lower.includes('429')) {
    return 'Free API quota reached briefly — wait ~60s, keep Fast + Scheduling mode, or try again.';
  }
  if (lower.includes('high demand') || lower.includes('503') || lower.includes('unavailable')) {
    return 'AI servers are briefly busy — please retry in a few seconds.';
  }
  if (lower.includes('419') || lower.includes('csrf')) {
    return 'Session refreshed — please resend your last message.';
  }
  if (/(sqlstate|stack trace|exception|fatal error|c:\\)/i.test(clean)) {
    return 'Temporary server hiccup — please refresh or try again.';
  }
  return clean.slice(0, 190);
}

async function maybeCompressImageForFastUpload(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.size <= 450 * 1024) {
    return file;
  }
  try {
    const imgUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = imgUrl;
      });
      const maxEdge = 1280;
      const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const targetW = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      const targetH = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.84),
      );
      if (!blob || blob.size >= file.size) return file;
      const safeName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
      return new File([blob], safeName, { type: 'image/jpeg' });
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  } catch {
    return file;
  }
}

export function useLiveVoiceAgent(
  user: AuthUser | null,
  options: { suspendWakeWord?: boolean } = {},
) {
  const suspendWakeWord = Boolean(options.suspendWakeWord);
  const authenticated = user !== null;
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [speakerLevel, setSpeakerLevel] = useState(0);
  const [voiceName, setVoiceName] = useState('Algenib');
  const [thinkingMode, setThinkingMode] = useState<ThinkingMode>('MINIMAL');
  const [languageMode, setLanguageMode] = useState<LanguageMode>('auto');
  const [roleMode, setRoleMode] = useState<RoleMode>(loadSavedRoleMode);
  const [closePhrase, setClosePhrase] = useState<ClosePhraseKey>(loadSavedClosePhrase);
  const [dspConfig, setDspConfig] = useState<AudioDspConfig>(loadSavedDspConfig);
  const [dspTelemetry, setDspTelemetry] = useState<AudioDspTelemetry | null>(null);
  const [voiceProfile, setVoiceProfile] = useState<VoiceProfileState>(DEFAULT_VOICE_PROFILE);
  const [voiceIdentity, setVoiceIdentity] = useState<VoiceIdentityStatus>('unverified');
  const [lastVoiceScore, setLastVoiceScore] = useState<number | null>(null);
  const [enableWebSearch, setEnableWebSearch] = useState(false);
  const [interactionStatus, setInteractionStatus] = useState<string>('IDLE');
  const [systemInstruction, setSystemInstruction] = useState(DEFAULT_SYSTEM_INSTRUCTION);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [savedChats, setSavedChats] = useState<SavedChatSummary[]>([]);
  const [activeSavedChatId, setActiveSavedChatId] = useState<string | null>(null);
  const [activeSavedChatTitle, setActiveSavedChatTitle] = useState<string | null>(null);
  const [taskHistory, setTaskHistory] = useState<TaskHistoryItem[]>([]);
  const [internalHistory, setInternalHistory] = useState<InternalHistoryItem[]>([]);
  const [wakeWordEnabled, setWakeWordEnabled] = useState<boolean>(loadSavedWakeWordEnabled);
  const [wakeStatus, setWakeStatus] = useState<WakeListenerStatus>('off');
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);
  const [voiceModalTriggerNonce, setVoiceModalTriggerNonce] = useState(0);
  const [youtubeOpenMode, setYoutubeOpenMode] = useState<YouTubeOpenMode>(() => loadSavedYouTubeOpenMode());
  const [activeYouTubeSession, setActiveYouTubeSession] = useState<ActiveYouTubeSession | null>(null);
  const [activeVisual, setActiveVisual] = useState<VisualArtifact | null>(null);
  const [activeExplainer, setActiveExplainer] = useState<ExplainerLesson | null>(null);
  const [activeJapaneseCard, setActiveJapaneseCard] = useState<JapaneseLessonCard | null>(null);
  const [activeDebate, setActiveDebate] = useState<DebateSessionState | null>(null);
  const [debateOpen, setDebateOpen] = useState(false);
  const [debateRunning, setDebateRunning] = useState(false);
  const [visualStageTab, setVisualStageTab] = useState<'visual' | 'explainer'>('visual');
  const [toolRuns, setToolRuns] = useState<ToolExecutionRecord[]>([]);
  const [notes, setNotes] = useState<SessionNoteItem[]>([]);
  const [usage, setUsage] = useState<UsageStats>({ totalTokens: 0, cachedTokens: 0 });
  const [goAwayNotice, setGoAwayNotice] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [uploadingFileName, setUploadingFileName] = useState<string | null>(null);
  const [textReplying, setTextReplying] = useState(false);
  const [ttsPlayingId, setTtsPlayingId] = useState<string | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);

  const sessionRef = useRef<Session | null>(null);
  const captureRef = useRef<PcmAudioCapture | null>(null);
  const playerRef = useRef<PcmAudioPlayer | null>(null);
  const inFlightToolsRef = useRef<Map<string, AbortController>>(new Map());
  const resumptionHandleRef = useRef<string | null>(null);

  const thinkingModeRef = useRef<ThinkingMode>(thinkingMode);
  const voiceNameRef = useRef<string>(voiceName);
  const languageModeRef = useRef<LanguageMode>(languageMode);
  const roleModeRef = useRef<RoleMode>(roleMode);
  const closePhraseRef = useRef<ClosePhraseKey>(closePhrase);
  const disconnectRef = useRef<() => Promise<void>>(async () => {});
  const dspConfigRef = useRef<AudioDspConfig>(dspConfig);
  const voiceProfileRef = useRef<VoiceProfileState>(voiceProfile);
  const voiceIdentityRef = useRef<VoiceIdentityStatus>(voiceIdentity);
  const enableWebSearchRef = useRef<boolean>(enableWebSearch);
  const systemInstructionRef = useRef<string>(systemInstruction);
  const transcriptsRef = useRef<TranscriptEntry[]>(transcripts);
  const userRef = useRef<AuthUser | null>(user);

  const intentionalCloseRef = useRef(false);
  const sessionActiveRef = useRef(false);
  const setupCompleteRef = useRef(false);
  const micMutedRef = useRef(false);
  const isResumeRef = useRef(false);
  const isAutoReconnectRef = useRef(false);
  const needsHistorySeedRef = useRef(false);
  const pendingTextAfterSetupRef = useRef<string | null>(null);
  const uploadedContextsRef = useRef<string[]>([]);
  const activeSavedChatIdRef = useRef<string | null>(null);
  const activeSavedChatTitleRef = useRef<string | null>(null);
  const activeSavedChatTagsRef = useRef<string[]>([]);
  const activeSavedChatSummaryRef = useRef<string>('');
  const savedChatsRef = useRef<SavedChatSummary[]>([]);
  const taskHistoryRef = useRef<TaskHistoryItem[]>([]);
  const internalHistoryRef = useRef<InternalHistoryItem[]>([]);
  const notesRef = useRef<SessionNoteItem[]>([]);
  const sessionMasterVerifiedRef = useRef(false);
  const wakeListenerRef = useRef<WakeWordListener | null>(null);
  const lastInternalSyncAtRef = useRef(0);
  const youtubeOpenModeRef = useRef<YouTubeOpenMode>(youtubeOpenMode);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const healthyTimerRef = useRef<number | null>(null);
  const voiceAccRef = useRef<VoiceprintAccumulator>(new VoiceprintAccumulator());
  const verifyingVoiceRef = useRef(false);
  const mismatchStreakRef = useRef(0);
  const unverifiedTurnsRef = useRef(0);
  const sawUserSpeechTurnRef = useRef(false);
  const nameHintSentRef = useRef(false);
  const lastVoicedChunkAtRef = useRef(0);
  const lastContextUpdateAtRef = useRef(0);
  const lastVisualToolCallAtRef = useRef(0);
  const latestUserTurnTextRef = useRef('');

  thinkingModeRef.current = thinkingMode;
  voiceNameRef.current = voiceName;
  languageModeRef.current = languageMode;
  roleModeRef.current = roleMode;
  closePhraseRef.current = closePhrase;
  dspConfigRef.current = dspConfig;
  voiceProfileRef.current = voiceProfile;
  voiceIdentityRef.current = voiceIdentity;
  enableWebSearchRef.current = enableWebSearch;
  systemInstructionRef.current = systemInstruction;
  transcriptsRef.current = transcripts;
  userRef.current = user;
  micMutedRef.current = micMuted;
  activeSavedChatIdRef.current = activeSavedChatId;
  activeSavedChatTitleRef.current = activeSavedChatTitle;
  savedChatsRef.current = savedChats;
  taskHistoryRef.current = taskHistory;
  notesRef.current = notes;
  youtubeOpenModeRef.current = youtubeOpenMode;

  const pushLiveContextUpdate = useCallback((force = false) => {
    if (!sessionRef.current || !setupCompleteRef.current) return;
    const nowMs = Date.now();
    if (!force && nowMs - lastContextUpdateAtRef.current < 10000) {
      return;
    }
    lastContextUpdateAtRef.current = nowMs;
    sessionRef.current.sendContextUpdate({
      systemInstruction: {
        parts: [
          {
            text: buildEffectiveInstruction(
              systemInstructionRef.current,
              languageModeRef.current,
              roleModeRef.current,
              userRef.current,
              voiceIdentityRef.current,
              voiceProfileRef.current.nicknameMode,
              voiceProfileRef.current.customNickname,
              unverifiedTurnsRef.current,
              taskHistoryRef.current,
              savedChatsRef.current,
              internalHistoryRef.current,
              notesRef.current,
              sessionMasterVerifiedRef.current,
            ),
          },
        ],
      },
    });
  }, []);

  const updateDspConfig = useCallback((updater: AudioDspConfig | ((prev: AudioDspConfig) => AudioDspConfig)) => {
    setDspConfig((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      dspConfigRef.current = next;
      captureRef.current?.setDspConfig(next);
      try {
        localStorage.setItem('eve_audio_dsp', JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const refreshVoiceProfile = useCallback(
    (next: VoiceProfileState) => {
      setVoiceProfile(next);
      voiceProfileRef.current = next;
      if (!next.enrolled && voiceIdentityRef.current === 'master') {
        setVoiceIdentity('unverified');
        voiceIdentityRef.current = 'unverified';
      }
      pushLiveContextUpdate();
    },
    [pushLiveContextUpdate],
  );

  const syncActiveSavedChat = useCallback(async () => {
    const chatId = activeSavedChatIdRef.current;
    if (!chatId) return;

    const cleanMsgs = transcriptsRef.current
      .filter((t) => (t.role === 'user' || t.role === 'model') && t.text.trim().length > 0)
      .map((t) => ({
        role: t.role as 'user' | 'model',
        text: t.text.trim(),
        interrupted: Boolean(t.interrupted),
        timestamp: t.timestamp,
      }));

    if (cleanMsgs.length === 0) return;

    try {
      const res = await apiFetch('/api/saved-chats', {
        method: 'POST',
        body: JSON.stringify({
          chat_id: chatId,
          title: activeSavedChatTitleRef.current || 'Saved Conversation',
          topic_tags: activeSavedChatTagsRef.current,
          summary: activeSavedChatSummaryRef.current || undefined,
          messages: cleanMsgs,
        }),
      });
      if (!res.ok) return;
      const data = await parseJsonResponse<{ chat?: SavedChatSummary }>(res);
      if (data.chat) {
        setSavedChats((prev) => [data.chat!, ...prev.filter((c) => c.id !== data.chat!.id)]);
      }
    } catch {
      // Ignore transient sync failures
    }
  }, []);

  const syncInternalSessionCheckpoint = useCallback(async (force = false) => {
    if (!userRef.current) return;
    const now = Date.now();
    if (!force && now - lastInternalSyncAtRef.current < 12000) {
      return;
    }

    const turns = transcriptsRef.current.filter(
      (t) => (t.role === 'user' || t.role === 'model') && t.text.trim().length > 0,
    );
    if (turns.length === 0) return;

    lastInternalSyncAtRef.current = now;
    const userTurns = turns.filter((t) => t.role === 'user');
    const firstUserTopic = userTurns[0]?.text.trim().slice(0, 85) || 'Voice & Study Session';
    const latestSlice = turns
      .slice(-4)
      .map((t) => `${t.role === 'user' ? 'User' : 'Eve'}: ${t.text.trim().slice(0, 140)}`)
      .join(' | ');

    try {
      const res = await apiFetch('/api/internal-history', {
        method: 'POST',
        body: JSON.stringify({
          category: 'conversation',
          title: `Session Topic: ${firstUserTopic}`,
          summary: latestSlice.slice(0, 500),
          details: turns
            .slice(-8)
            .map((t) => `[${t.role}] ${t.text.trim().slice(0, 220)}`)
            .join('\n'),
        }),
      });
      if (!res.ok) return;
      const data = await parseJsonResponse<{ item?: InternalHistoryItem }>(res);
      if (data.item) {
        setInternalHistory((prev) => {
          const next = [data.item!, ...prev.filter((i) => i.title !== data.item!.title)].slice(0, 25);
          internalHistoryRef.current = next;
          return next;
        });
      }
    } catch {
      // Ignore background checkpoint network hiccups
    }
  }, []);

  const saveCurrentChat = useCallback(
    async (options?: { title?: string; topicTags?: string[]; summary?: string }): Promise<SavedChatSummary> => {
      const cleanMsgs = transcriptsRef.current
        .filter((t) => (t.role === 'user' || t.role === 'model') && t.text.trim().length > 0)
        .map((t) => ({
          role: t.role as 'user' | 'model',
          text: t.text.trim(),
          interrupted: Boolean(t.interrupted),
          timestamp: t.timestamp,
        }));

      if (cleanMsgs.length === 0) {
        throw new Error('There are no messages in this conversation yet to save.');
      }

      const fallbackTitle =
        activeSavedChatTitleRef.current ||
        cleanMsgs.find((m) => m.role === 'user')?.text.slice(0, 60) ||
        'Saved Conversation';
      const title = (options?.title || fallbackTitle).trim();
      const topicTags = options?.topicTags ?? activeSavedChatTagsRef.current;
      const summary = options?.summary ?? activeSavedChatSummaryRef.current;

      const res = await apiFetch('/api/saved-chats', {
        method: 'POST',
        body: JSON.stringify({
          chat_id: activeSavedChatIdRef.current ?? undefined,
          title,
          topic_tags: topicTags,
          summary: summary || undefined,
          messages: cleanMsgs,
        }),
      });

      const data = await parseJsonResponse<{ chat?: SavedChatSummary; error?: string }>(res);
      if (!res.ok || !data.chat) {
        throw new Error(data.error || 'Unable to save conversation.');
      }

      activeSavedChatIdRef.current = data.chat.id;
      activeSavedChatTitleRef.current = data.chat.title;
      activeSavedChatTagsRef.current = data.chat.topicTags;
      activeSavedChatSummaryRef.current = data.chat.summary;
      setActiveSavedChatId(data.chat.id);
      setActiveSavedChatTitle(data.chat.title);
      setSavedChats((prev) => [data.chat!, ...prev.filter((c) => c.id !== data.chat!.id)]);

      return data.chat;
    },
    [],
  );

  const recordTaskToHistory = useCallback(
    async (task: {
      tool: string;
      title: string;
      summary: string;
      status?: 'running' | 'completed' | 'cancelled' | 'error';
      links?: ResourceLink[];
    }): Promise<TaskHistoryItem | null> => {
      try {
        const res = await apiFetch('/api/tools/history', {
          method: 'POST',
          body: JSON.stringify(task),
        });
        if (!res.ok) return null;
        const data = await parseJsonResponse<{ task?: TaskHistoryItem; tasks?: TaskHistoryItem[] }>(res);
        if (Array.isArray(data.tasks)) {
          taskHistoryRef.current = data.tasks;
          setTaskHistory(data.tasks);
        }
        return data.task ?? null;
      } catch {
        return null;
      }
    },
    [],
  );

  const appendOrUpdateTranscript = useCallback(
    (role: 'user' | 'model' | 'system', chunk: string, isStandalone = false) => {
      if (!chunk) return;
      setTranscripts((prev) => {
        let next: TranscriptEntry[];
        if (role === 'system' || isStandalone) {
          const entry: TranscriptEntry = {
            id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role,
            text: chunk,
            timestamp: Date.now(),
          };
          next = [...prev, entry];
          transcriptsRef.current = next;
          return next;
        }

        const last = prev[prev.length - 1];
        if (last && last.role === role && !last.interrupted && Date.now() - last.timestamp < 8000) {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...last,
            text: last.text + chunk,
            timestamp: Date.now(),
          };
          transcriptsRef.current = updated;
          return updated;
        }

        next = [
          ...prev,
          {
            id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role,
            text: chunk,
            timestamp: Date.now(),
          },
        ];
        transcriptsRef.current = next;
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    if (status !== 'connected') {
      setSpeakerLevel(0);
      captureRef.current?.setPlaybackLevel(0);
      return;
    }
    let rafId = 0;
    const tick = () => {
      if (playerRef.current) {
        const outLevel = playerRef.current.getOutputLevel();
        setSpeakerLevel(outLevel);
        captureRef.current?.setPlaybackLevel(outLevel);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [status]);

  // Keep transcripts private & opt-in on fresh login/page load; load only explicit Saved Chats index.
  useEffect(() => {
    uploadedContextsRef.current = [];
    setTranscripts([]);
    setActiveSavedChatId(null);
    setActiveSavedChatTitle(null);
    activeSavedChatIdRef.current = null;
    activeSavedChatTitleRef.current = null;
    activeSavedChatTagsRef.current = [];
    activeSavedChatSummaryRef.current = '';
    setVoiceIdentity('unverified');
    voiceIdentityRef.current = 'unverified';
    sessionMasterVerifiedRef.current = false;
    setLastVoiceScore(null);
    unverifiedTurnsRef.current = 0;
    nameHintSentRef.current = false;
    mismatchStreakRef.current = 0;
    voiceAccRef.current.clear();

    if (!authenticated) {
      setNotes([]);
      setSavedChats([]);
      savedChatsRef.current = [];
      setTaskHistory([]);
      taskHistoryRef.current = [];
      setInternalHistory([]);
      internalHistoryRef.current = [];
      setActiveYouTubeSession(null);
      setVoiceProfile(DEFAULT_VOICE_PROFILE);
      return;
    }

    apiFetch('/api/tools/notes')
      .then((r) => (r.ok ? parseJsonResponse<{ notes?: SessionNoteItem[] }>(r) : null))
      .then((data) => {
        if (data?.notes) setNotes(data.notes);
      })
      .catch(() => {});

    apiFetch('/api/tools/history')
      .then((r) => (r.ok ? parseJsonResponse<{ tasks?: TaskHistoryItem[] }>(r) : null))
      .then((data) => {
        if (data?.tasks) {
          taskHistoryRef.current = data.tasks;
          setTaskHistory(data.tasks);
        }
      })
      .catch(() => {});

    apiFetch('/api/saved-chats')
      .then((r) => (r.ok ? parseJsonResponse<{ chats?: SavedChatSummary[] }>(r) : null))
      .then((data) => {
        if (data?.chats) {
          savedChatsRef.current = data.chats;
          setSavedChats(data.chats);
        }
      })
      .catch(() => {});

    apiFetch('/api/internal-history?limit=20')
      .then((r) => (r.ok ? parseJsonResponse<{ items?: InternalHistoryItem[] }>(r) : null))
      .then((data) => {
        if (data?.items) {
          internalHistoryRef.current = data.items;
          setInternalHistory(data.items);
        }
      })
      .catch(() => {});

    apiFetch('/api/voice-profile')
      .then((r) => (r.ok ? parseJsonResponse<Partial<VoiceProfileState>>(r) : null))
      .then((data) => {
        if (data) {
          const nextProfile: VoiceProfileState = {
            enrolled: Boolean(data.enrolled),
            canEnroll: Boolean(data.canEnroll),
            version: Number(data.version ?? 1),
            sampleCount: Number(data.sampleCount ?? 0),
            enrolledAt: data.enrolledAt ?? null,
            nicknameMode: data.nicknameMode ?? 'boss_cutie',
            customNickname: data.customNickname ?? '',
            strictness: data.strictness === 'strict' ? 'strict' : 'balanced',
          };
          setVoiceProfile(nextProfile);
          voiceProfileRef.current = nextProfile;
        }
      })
      .catch(() => {});
  }, [authenticated]);

  const abortAllInFlightTools = useCallback(() => {
    for (const [id, controller] of inFlightToolsRef.current.entries()) {
      controller.abort();
      inFlightToolsRef.current.delete(id);
    }
  }, []);

  const seedConversationMemory = useCallback((session: Session) => {
    const allTurns = transcriptsRef.current.filter(
      (t) => (t.role === 'user' || t.role === 'model') && t.text.trim().length > 0,
    );
    const trimmedTurns = pendingTextAfterSetupRef.current
      ? allTurns.slice(0, -1)
      : allTurns;
    const historyTurns: Content[] = trimmedTurns
      .slice(-36)
      .map((t) => ({
        role: t.role === 'user' ? 'user' : 'model',
        parts: [{ text: t.text.trim() }],
      }));

    for (const fileCtx of uploadedContextsRef.current) {
      historyTurns.push({
        role: 'user',
        parts: [{ text: fileCtx }],
      });
    }

    if (historyTurns.length === 0) return;

    session.sendClientContent({
      turns: historyTurns,
      turnComplete: false,
    });
  }, []);

  const loadSavedChat = useCallback(
    async (args: {
      chatId?: string;
      topicQuery?: string;
      replaceCurrentTranscripts?: boolean;
    }): Promise<{
      found: boolean;
      chat?: SavedChatRecord;
      message?: string;
      availableChats?: SavedChatSummary[];
    }> => {
      const res = await apiFetch('/api/saved-chats/find', {
        method: 'POST',
        body: JSON.stringify({
          chat_id: args.chatId,
          topic_query: args.topicQuery,
        }),
      });
      if (!res.ok) {
        throw new Error(`Unable to load saved chat (${res.status})`);
      }
      const data = await parseJsonResponse<{
        found: boolean;
        chat?: SavedChatRecord;
        message?: string;
        availableChats?: SavedChatSummary[];
      }>(res);

      if (!data.found || !data.chat) {
        return data;
      }

      const loaded = data.chat;
      activeSavedChatIdRef.current = loaded.id;
      activeSavedChatTitleRef.current = loaded.title;
      activeSavedChatTagsRef.current = loaded.topicTags ?? [];
      activeSavedChatSummaryRef.current = loaded.summary ?? '';
      setActiveSavedChatId(loaded.id);
      setActiveSavedChatTitle(loaded.title);

      const loadedEntries: TranscriptEntry[] = loaded.messages.map((m, idx) => ({
        id: `saved_${loaded.id}_${idx}_${m.timestamp}`,
        role: m.role,
        text: m.text,
        interrupted: Boolean(m.interrupted),
        persisted: true,
        timestamp: m.timestamp || Date.now(),
      }));

      if (args.replaceCurrentTranscripts) {
        const nextList: TranscriptEntry[] = [
          ...loadedEntries,
          {
            id: `tr_sys_${Date.now()}`,
            role: 'system',
            text: `Loaded saved chat "${loaded.title}" (${loadedEntries.length} messages) — ready to continue.`,
            timestamp: Date.now(),
          },
        ];
        transcriptsRef.current = nextList;
        setTranscripts(nextList);
      } else {
        setTranscripts((prev) => {
          const currentLiveTurns = prev.filter((t) => !t.id.startsWith(`saved_${loaded.id}_`));
          const merged: TranscriptEntry[] = [
            ...loadedEntries,
            {
              id: `tr_sys_${Date.now()}`,
              role: 'system',
              text: `Restored saved chat "${loaded.title}" (${loadedEntries.length} messages) into memory.`,
              timestamp: Date.now(),
            },
            ...currentLiveTurns,
          ];
          transcriptsRef.current = merged;
          return merged;
        });
      }

      if (sessionRef.current && setupCompleteRef.current) {
        const turns: Content[] = loaded.messages.slice(-36).map((m) => ({
          role: m.role === 'user' ? 'user' : 'model',
          parts: [{ text: m.text }],
        }));
        if (turns.length > 0) {
          sessionRef.current.sendClientContent({
            turns,
            turnComplete: false,
          });
        }
      }

      return data;
    },
    [],
  );

  const deleteSavedChat = useCallback(async (chatId: string) => {
    const res = await apiFetch(`/api/saved-chats/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) return;
    setSavedChats((prev) => prev.filter((c) => c.id !== chatId));
    if (activeSavedChatIdRef.current === chatId) {
      activeSavedChatIdRef.current = null;
      activeSavedChatTitleRef.current = null;
      activeSavedChatTagsRef.current = [];
      activeSavedChatSummaryRef.current = '';
      setActiveSavedChatId(null);
      setActiveSavedChatTitle(null);
    }
  }, []);

  const pauseForVoiceEnrollment = useCallback(async () => {
    // End live mic/socket cleanly WITHOUT clearing backend voice unlock so Master can re-record immediately
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (healthyTimerRef.current !== null) {
      window.clearTimeout(healthyTimerRef.current);
      healthyTimerRef.current = null;
    }
    intentionalCloseRef.current = true;
    sessionActiveRef.current = false;
    setupCompleteRef.current = false;
    reconnectAttemptsRef.current = 0;
    if (captureRef.current) {
      if (sessionRef.current) {
        sessionRef.current.sendRealtimeInput({ audioStreamEnd: true });
      }
      await captureRef.current.stop();
      captureRef.current = null;
    }
    sessionRef.current?.close();
    sessionRef.current = null;
    await playerRef.current?.close();
    playerRef.current = null;
    setMicMuted(false);
    setMicLevel(0);
    setSpeakerLevel(0);
    setDspTelemetry(null);
    setSessionId(null);
    setGoAwayNotice(null);
    setInteractionStatus(InteractionStatus.IDLE);
    setStatus('disconnected');
  }, []);

  const buildToolHandlers = useCallback(
    () => ({
      onNoteSaved: (note: SessionNoteItem) => {
        setNotes((prev) => [note, ...prev]);
      },
      onSaveCurrentChat: async ({
        title,
        topicTags,
        summary,
      }: {
        title: string;
        topicTags?: string[];
        summary?: string;
      }) => {
        const saved = await saveCurrentChat({ title, topicTags, summary });
        appendOrUpdateTranscript(
          'system',
          `Saved chat "${saved.title}" (${saved.messageCount} messages). New replies in this session will keep saving automatically.`,
          true,
        );
        return saved;
      },
      onLoadSavedChat: async ({ chatId, topicQuery }: { chatId?: string; topicQuery?: string }) =>
        loadSavedChat({ chatId, topicQuery }),
      onRecordTask: recordTaskToHistory,
      onOpenYouTubeVideo: ({
        query,
        video,
        videos,
        searchUrl,
      }: {
        query: string;
        video: YouTubeVideoItem | null;
        videos: YouTubeVideoItem[];
        searchUrl: string;
      }) => {
        const mode = youtubeOpenModeRef.current;
        const targetUrl = video?.url || searchUrl;
        let popupBlocked = false;
        let inPagePlayer = true;

        if (mode === 'reusable_tab' && targetUrl) {
          const win = window.open(targetUrl, 'eve_youtube_player');
          if (win) {
            win.focus();
            inPagePlayer = Boolean(video?.embedUrl);
          } else {
            popupBlocked = true;
            inPagePlayer = true;
          }
        }

        setActiveYouTubeSession({
          query,
          video,
          videos,
          searchUrl,
          inPagePlayer,
          popupBlocked,
        });

        if (video) {
          appendOrUpdateTranscript(
            'system',
            popupBlocked
              ? `Popup blocker prevented opening another tab, so "${video.title}" opened right inside Eve's same-tab player.`
              : mode === 'reusable_tab'
                ? `Opened "${video.title}" in the reusable YouTube tab (and loaded it in Eve's player).`
                : `Playing "${video.title}" directly in Eve's same-tab YouTube player.`,
            true,
          );
        }
      },
      onOpenVisual: (visual: VisualArtifact) => {
        setActiveVisual(visual);
        setVisualStageTab('visual');
        setTranscripts((prev) => {
          const next: TranscriptEntry[] = [
            ...prev,
            {
              id: `tr_vis_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              role: 'model',
              text: `Visual Studio ready: "${visual.title}" (${visual.mode}).`,
              visual,
              persisted: true,
              timestamp: Date.now(),
            },
          ];
          transcriptsRef.current = next;
          return next;
        });
      },
      onOpenExplainer: (lesson: ExplainerLesson) => {
        setActiveExplainer(lesson);
        setVisualStageTab('explainer');
        setTranscripts((prev) => {
          const next: TranscriptEntry[] = [
            ...prev,
            {
              id: `tr_exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              role: 'model',
              text: `Whiteboard Explainer ready: "${lesson.title}" (${lesson.scenes.length} interactive scenes).`,
              explainer: lesson,
              persisted: true,
              timestamp: Date.now(),
            },
          ];
          transcriptsRef.current = next;
          return next;
        });
      },
      onOpenJapaneseCard: (card: JapaneseLessonCard) => {
        setActiveJapaneseCard(card);
        setTranscripts((prev) => {
          const next: TranscriptEntry[] = [
            ...prev,
            {
              id: `tr_jp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              role: 'model',
              text: `Japanese Lesson ready: "${card.title}" (${card.items.length} items).`,
              japaneseCard: card,
              persisted: true,
              timestamp: Date.now(),
            },
          ];
          transcriptsRef.current = next;
          return next;
        });
      },
      onSwitchRoleMode: (nextModeRaw: string) => {
        const valid = ROLE_MODE_OPTIONS.some((o) => o.value === nextModeRaw);
        const nextMode = (valid ? nextModeRaw : 'all_in_one') as RoleMode;
        setRoleMode(nextMode);
        roleModeRef.current = nextMode;
        try {
          localStorage.setItem('eve_role_mode', nextMode);
        } catch {
          // Ignore storage errors
        }
        const label = ROLE_MODE_OPTIONS.find((o) => o.value === nextMode)?.label ?? nextMode;
        appendOrUpdateTranscript('system', `Role switched to: ${label}.`, true);
        window.setTimeout(() => pushLiveContextUpdate(true), 120);
      },
      onEndVoiceSession: () => {
        appendOrUpdateTranscript('system', 'Voice close command recognized — closing voice session.', true);
        window.setTimeout(() => {
          void disconnectRef.current();
        }, 900);
      },
      isVoiceVerifiedMaster: () =>
        Boolean(userRef.current?.canEnrollVoice && voiceIdentityRef.current === 'master'),
      getSafeDebateProfileFacts: () =>
        buildSafeProfileKnowledgeForDebate(userRef.current, notesRef.current),
      onOpenDebateRound: (round: DebateRoundRecord) => {
        setDebateOpen(true);
        setActiveDebate((prev) => {
          const sameTopic =
            prev &&
            prev.topic.trim().toLowerCase() === round.topic.trim().toLowerCase();
          const nextRounds = sameTopic ? [...prev.rounds, round] : [round];
          return {
            topic: round.topic,
            opponentName: round.opponentName,
            rounds: nextRounds,
          };
        });
        appendOrUpdateTranscript(
          'model',
          `Debate Round ${round.roundNumber} (${round.topic}): ${round.eveRebuttal.slice(0, 220)}`,
          true,
        );
      },
      onOpenVoiceEnrollment: async () => {
        window.setTimeout(() => {
          void pauseForVoiceEnrollment().then(() => {
            setVoiceModalTriggerNonce((n) => n + 1);
          });
        }, 1400);
      },
    }),
    [
      appendOrUpdateTranscript,
      loadSavedChat,
      pauseForVoiceEnrollment,
      pushLiveContextUpdate,
      recordTaskToHistory,
      saveCurrentChat,
    ],
  );

  const handleToolCalls = useCallback(
    (calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>) => {
      for (const call of calls) {
        const callId = call.id ?? `fc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const name = call.name ?? 'unknown_tool';
        if (name === 'create_visual_image' || name === 'create_explainer_lesson') {
          lastVisualToolCallAtRef.current = Date.now();
        }
        const args = (call.args ?? {}) as Record<string, unknown>;
        const scheduling = determineScheduling(name, args);
        const startedAt = Date.now();

        const controller = new AbortController();
        inFlightToolsRef.current.set(callId, controller);

        setToolRuns((prev) => [
          {
            id: callId,
            name,
            args,
            scheduling,
            status: 'running',
            startedAt,
          },
          ...prev,
        ]);

        void (async () => {
          try {
            const output = await executeNonBlockingTool(
              name,
              args,
              controller.signal,
              buildToolHandlers(),
              enableWebSearchRef.current,
            );

            if (controller.signal.aborted) return;

            const finishedAt = Date.now();
            const links = Array.isArray(output.links)
              ? (output.links as ResourceLink[]).filter((l) => l && typeof l.url === 'string')
              : undefined;
            const pdf =
              output.pdf && typeof (output.pdf as PdfAttachment).downloadUrl === 'string'
                ? (output.pdf as PdfAttachment)
                : undefined;

            const taskSummary = summarizeToolForHistory(name, args, output);
            if (taskSummary) {
              void recordTaskToHistory({
                tool: name,
                title: taskSummary.title,
                summary: taskSummary.summary,
                status: 'completed',
                links: links?.slice(0, 6),
              });
            }

            setToolRuns((prev) =>
              prev.map((run) =>
                run.id === callId
                  ? {
                      ...run,
                      status: 'completed',
                      finishedAt,
                      durationMs: finishedAt - startedAt,
                      result: output,
                      ...(links?.length ? { links } : {}),
                      ...(pdf ? { pdf } : {}),
                    }
                  : run,
              ),
            );

            if (pdf || (links && links.length > 0)) {
              setTranscripts((prev) => {
                const next: TranscriptEntry[] = [
                  ...prev,
                  {
                    id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    role: 'model',
                    text: pdf
                      ? `${pdf.title} — ready to download`
                      : 'Relevant resource links:',
                    ...(links?.length ? { links } : {}),
                    ...(pdf ? { pdf } : {}),
                    persisted: true,
                    timestamp: Date.now(),
                  },
                ];
                transcriptsRef.current = next;
                return next;
              });
              void syncActiveSavedChat();
            }

            const session = sessionRef.current;
            if (!session) return;

            const useScheduling = thinkingModeRef.current === 'MINIMAL';
            session.sendToolResponse({
              functionResponses: [
                {
                  id: callId,
                  name,
                  response: { output: compactToolOutputForVoice(name, output) },
                  ...(useScheduling ? { scheduling } : {}),
                },
              ],
            });
          } catch (err) {
            if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
              const finishedAt = Date.now();
              setToolRuns((prev) =>
                prev.map((run) =>
                  run.id === callId
                    ? {
                        ...run,
                        status: 'cancelled',
                        finishedAt,
                        durationMs: finishedAt - startedAt,
                      }
                    : run,
                ),
              );
              return;
            }

            const message = err instanceof Error ? err.message : 'Tool execution failed';
            const finishedAt = Date.now();
            setToolRuns((prev) =>
              prev.map((run) =>
                run.id === callId
                  ? {
                      ...run,
                      status: 'error',
                      finishedAt,
                      durationMs: finishedAt - startedAt,
                      error: message,
                    }
                  : run,
              ),
            );

            const session = sessionRef.current;
            if (session) {
              const useScheduling = thinkingModeRef.current === 'MINIMAL';
              session.sendToolResponse({
                functionResponses: [
                  {
                    id: callId,
                    name,
                    response: { error: message },
                    ...(useScheduling ? { scheduling } : {}),
                  },
                ],
              });
            }
          } finally {
            inFlightToolsRef.current.delete(callId);
          }
        })();
      }
    },
    [appendOrUpdateTranscript, loadSavedChat, pauseForVoiceEnrollment, recordTaskToHistory, saveCurrentChat, syncActiveSavedChat],
  );

  const runSafetyNetVisual = useCallback(
    async (visualReq: {
      mode: 'image' | 'diagram' | 'flowchart' | 'mindmap' | 'chart' | 'map' | 'concept';
      prompt: string;
    }) => {
      if (Date.now() - lastVisualToolCallAtRef.current < 10000) return;
      lastVisualToolCallAtRef.current = Date.now();

      const callId = `vis_auto_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const args: Record<string, unknown> = {
        prompt: visualReq.prompt,
        mode: visualReq.mode,
      };
      const startedAt = Date.now();
      const controller = new AbortController();
      inFlightToolsRef.current.set(callId, controller);

      setToolRuns((prev) => [
        {
          id: callId,
          name: 'create_visual_image',
          args,
          scheduling: FunctionResponseScheduling.WHEN_IDLE,
          status: 'running',
          startedAt,
        },
        ...prev,
      ]);

      try {
        const output = await executeNonBlockingTool(
          'create_visual_image',
          args,
          controller.signal,
          buildToolHandlers(),
          enableWebSearchRef.current,
        );
        const finishedAt = Date.now();
        setToolRuns((prev) =>
          prev.map((run) =>
            run.id === callId
              ? {
                  ...run,
                  status: 'completed',
                  finishedAt,
                  durationMs: finishedAt - startedAt,
                  result: output,
                }
              : run,
          ),
        );
        void recordTaskToHistory({
          tool: 'create_visual_image',
          title: `Visual Studio: ${String(output.title ?? visualReq.prompt).slice(0, 110)}`,
          summary: String(output.caption ?? `Created ${visualReq.mode} visual.`).slice(0, 350),
          status: 'completed',
        });
      } catch (err) {
        const finishedAt = Date.now();
        const msg = err instanceof Error ? err.message : 'Visual creation failed';
        setToolRuns((prev) =>
          prev.map((run) =>
            run.id === callId
              ? {
                  ...run,
                  status: 'error',
                  finishedAt,
                  durationMs: finishedAt - startedAt,
                  error: msg,
                }
              : run,
          ),
        );
      } finally {
        inFlightToolsRef.current.delete(callId);
      }
    },
    [buildToolHandlers, recordTaskToHistory],
  );

  const openSessionRef = useRef<
    (isResume?: boolean, seedHistory?: boolean, isAutoReconnect?: boolean) => Promise<void>
  >(async () => {});

  const handleServerMessage = useCallback(
    (message: LiveServerMessage) => {
      if (message.setupComplete) {
        setupCompleteRef.current = true;
        setSessionId(message.setupComplete.sessionId ?? null);
        setStatus('connected');
        setErrorMessage(null);
        setInteractionStatus(InteractionStatus.IDLE);

        if (healthyTimerRef.current !== null) {
          window.clearTimeout(healthyTimerRef.current);
        }
        healthyTimerRef.current = window.setTimeout(() => {
          reconnectAttemptsRef.current = 0;
          setGoAwayNotice(null);
        }, 3500);

        if (needsHistorySeedRef.current && sessionRef.current) {
          seedConversationMemory(sessionRef.current);
          needsHistorySeedRef.current = false;
        }

        if (pendingTextAfterSetupRef.current && sessionRef.current) {
          const pending = pendingTextAfterSetupRef.current;
          pendingTextAfterSetupRef.current = null;
          sessionRef.current.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: pending }] }],
            turnComplete: true,
          });
        }

        appendOrUpdateTranscript(
          'system',
          isAutoReconnectRef.current
            ? 'Reconnected automatically — conversation memory preserved.'
            : isResumeRef.current
              ? 'Session resumed seamlessly with full memory.'
              : `Connected to Eve (${voiceNameRef.current} · ${thinkingModeRef.current}).`,
          true,
        );
      }

      if (message.sessionResumptionUpdate) {
        const update = message.sessionResumptionUpdate;
        if (update.resumable && update.newHandle) {
          resumptionHandleRef.current = update.newHandle;
        }
      }

      if (message.goAway) {
        if (sessionActiveRef.current && !micMutedRef.current) {
          setGoAwayNotice('Refreshing live connection seamlessly…');
          const hasHandle = Boolean(resumptionHandleRef.current);
          window.setTimeout(() => {
            if (sessionActiveRef.current && !micMutedRef.current) {
              void openSessionRef.current(hasHandle, !hasHandle, true);
            }
          }, 200);
        } else {
          setGoAwayNotice(
            `Server requested reconnect (time left: ${message.goAway.timeLeft ?? 'soon'}).`,
          );
        }
      }

      if (message.usageMetadata) {
        setUsage({
          totalTokens: message.usageMetadata.totalTokenCount ?? 0,
          cachedTokens: message.usageMetadata.cachedContentTokenCount ?? 0,
        });
      }

      const content = message.serverContent;
      if (content) {
        if (content.interactionStatus) {
          setInteractionStatus(content.interactionStatus);
        }

        if (content.modelTurn?.parts) {
          for (const part of content.modelTurn.parts) {
            if (part.inlineData?.data) {
              playerRef.current?.enqueueBase64Pcm(part.inlineData.data);
            }
          }
        }

        if (content.inputTranscription?.text) {
          sawUserSpeechTurnRef.current = true;
          latestUserTurnTextRef.current = (
            latestUserTurnTextRef.current + ' ' + content.inputTranscription.text
          ).trim();
          appendOrUpdateTranscript('user', content.inputTranscription.text);
        }

        if (content.outputTranscription?.text) {
          appendOrUpdateTranscript('model', content.outputTranscription.text);
        }

        if (content.interrupted) {
          playerRef.current?.interrupt();
          setTranscripts((prev) => {
            const updated = [...prev];
            for (let i = updated.length - 1; i >= 0; i--) {
              if (updated[i].role === 'model') {
                updated[i] = { ...updated[i], interrupted: true };
                break;
              }
            }
            return updated;
          });
          void syncActiveSavedChat();
        }

        if (content.turnComplete) {
          const completedUserUtterance = latestUserTurnTextRef.current;
          latestUserTurnTextRef.current = '';
          if (completedUserUtterance) {
            if (detectVoiceClosePhrase(completedUserUtterance, closePhraseRef.current)) {
              const phraseLabel =
                CLOSE_PHRASE_OPTIONS.find((o) => o.value === closePhraseRef.current)?.label ?? 'Close Eve';
              appendOrUpdateTranscript(
                'system',
                `Heard "${phraseLabel}" — closing voice session and re-arming wake listener.`,
                true,
              );
              window.setTimeout(() => {
                void disconnectRef.current();
              }, 850);
              return;
            }
            const visualReq = detectVisualRequest(completedUserUtterance, transcriptsRef.current);
            if (visualReq && Date.now() - lastVisualToolCallAtRef.current > 10000) {
              void runSafetyNetVisual(visualReq);
            }
          }

          void syncActiveSavedChat();
          void syncInternalSessionCheckpoint(false);
          if (sawUserSpeechTurnRef.current) {
            sawUserSpeechTurnRef.current = false;
            if (voiceIdentityRef.current !== 'master') {
              unverifiedTurnsRef.current += 1;
              if (unverifiedTurnsRef.current >= 5 && !nameHintSentRef.current) {
                nameHintSentRef.current = true;
                pushLiveContextUpdate();
              }
            }
          }
          if (thinkingModeRef.current === 'MINIMAL') {
            setInteractionStatus(InteractionStatus.IDLE);
          }
        }
      }

      if (message.toolCall?.functionCalls?.length) {
        handleToolCalls(message.toolCall.functionCalls);
      }

      if (message.toolCallCancellation?.ids?.length) {
        for (const cancelId of message.toolCallCancellation.ids) {
          const controller = inFlightToolsRef.current.get(cancelId);
          if (controller) {
            controller.abort();
            inFlightToolsRef.current.delete(cancelId);
          }
          setToolRuns((prev) =>
            prev.map((run) =>
              run.id === cancelId && run.status === 'running'
                ? { ...run, status: 'cancelled', finishedAt: Date.now() }
                : run,
            ),
          );
        }
      }
    },
    [
      appendOrUpdateTranscript,
      handleToolCalls,
      pushLiveContextUpdate,
      runSafetyNetVisual,
      seedConversationMemory,
      syncActiveSavedChat,
      syncInternalSessionCheckpoint,
    ],
  );

  const verifyCurrentVoiceBuffer = useCallback(
    async (minSeconds: number, clearIfShort = false) => {
      if (!userRef.current?.canEnrollVoice || !voiceProfileRef.current.enrolled) {
        return;
      }
      if (verifyingVoiceRef.current) {
        if (clearIfShort) {
          voiceAccRef.current.clear();
        }
        return;
      }
      const descriptor = voiceAccRef.current.flush(minSeconds);
      if (!descriptor) {
        if (clearIfShort) {
          voiceAccRef.current.clear();
        }
        return;
      }

      verifyingVoiceRef.current = true;
      try {
        const res = await apiFetch('/api/voice-profile/verify', {
          method: 'POST',
          body: JSON.stringify({ descriptor }),
        });
        if (!res.ok) return;
        const data = await parseJsonResponse<{
          enrolled?: boolean;
          matched?: boolean;
          score?: number;
        }>(res);
        if (!data.enrolled) return;

        if (typeof data.score === 'number') {
          setLastVoiceScore(Math.round(data.score * 100));
        }

        if (data.matched) {
          mismatchStreakRef.current = 0;
          sessionMasterVerifiedRef.current = true;
          if (voiceIdentityRef.current !== 'master') {
            voiceIdentityRef.current = 'master';
            setVoiceIdentity('master');
            unverifiedTurnsRef.current = 0;
            nameHintSentRef.current = false;
            pushLiveContextUpdate(true);
            appendOrUpdateTranscript(
              'system',
              'Master voice confirmed — Boss/Cutie mode active.',
              true,
            );
          }
        } else if (voiceIdentityRef.current === 'master') {
          // Require 3 consecutive non-matching windows (~2-3s) so short noisy syllables never flip-flop & burn tokens
          mismatchStreakRef.current += 1;
          if (mismatchStreakRef.current >= 3) {
            mismatchStreakRef.current = 0;
            voiceIdentityRef.current = 'guest';
            setVoiceIdentity('guest');
            void apiFetch('/api/voice-profile/lock', { method: 'POST' }).catch(() => {});
            pushLiveContextUpdate(true);
            appendOrUpdateTranscript(
              'system',
              'Speaker changed / unverified — switched to neutral Guest mode.',
              true,
            );
          }
        } else if (voiceIdentityRef.current === 'unverified') {
          voiceIdentityRef.current = 'guest';
          setVoiceIdentity('guest');
        }
      } catch {
        // Ignore transient network failures during voice check
      } finally {
        verifyingVoiceRef.current = false;
      }
    },
    [appendOrUpdateTranscript, pushLiveContextUpdate],
  );

  const openSession = useCallback(
    async (isResume = false, seedHistory = false, isAutoReconnect = false) => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (healthyTimerRef.current !== null) {
        window.clearTimeout(healthyTimerRef.current);
        healthyTimerRef.current = null;
      }

      setupCompleteRef.current = false;

      // Close any existing socket cleanly before opening a new one
      if (sessionRef.current) {
        intentionalCloseRef.current = true;
        sessionRef.current.close();
        sessionRef.current = null;
        intentionalCloseRef.current = false;
      }

      isResumeRef.current = isResume;
      isAutoReconnectRef.current = isAutoReconnect;
      needsHistorySeedRef.current = seedHistory;
      sessionActiveRef.current = true;
      setStatus(isResume || isAutoReconnect ? 'reconnecting' : 'connecting');
      setErrorMessage(null);
      if (!isAutoReconnect) {
        setGoAwayNotice(null);
      }

      if (!playerRef.current) {
        playerRef.current = new PcmAudioPlayer();
      }
      await playerRef.current.init();
      setAudioPlaybackBlocked(playerRef.current.isSuspended());

      const tokenRes = await apiFetch('/api/token', { method: 'POST' });
      const tokenJson = await parseJsonResponse<{ token?: string; error?: string }>(tokenRes);
      if (!tokenRes.ok || !tokenJson.token) {
        throw new Error(tokenJson.error || 'Failed to obtain ephemeral token from Laravel.');
      }

      const ai = new GoogleGenAI({
        apiKey: tokenJson.token,
        httpOptions: { apiVersion: 'v1beta' },
      });

      const thinkingLevelMap: Record<ThinkingMode, ThinkingLevel> = {
        MINIMAL: ThinkingLevel.MINIMAL,
        LOW: ThinkingLevel.LOW,
        MEDIUM: ThinkingLevel.MEDIUM,
        HIGH: ThinkingLevel.HIGH,
      };

      const speechLangCode =
        languageModeRef.current === 'en'
          ? 'en-US'
          : languageModeRef.current === 'hi'
            ? 'hi-IN'
            : languageModeRef.current === 'hinglish'
              ? 'en-IN'
              : undefined;

      const session = await ai.live.connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: {
            parts: [
              {
                text: buildEffectiveInstruction(
                  systemInstructionRef.current,
                  languageModeRef.current,
                  roleModeRef.current,
                  userRef.current,
                  voiceIdentityRef.current,
                  voiceProfileRef.current.nicknameMode,
                  voiceProfileRef.current.customNickname,
                  unverifiedTurnsRef.current,
                  taskHistoryRef.current,
                  savedChatsRef.current,
                  internalHistoryRef.current,
                  notesRef.current,
                  sessionMasterVerifiedRef.current,
                ),
              },
            ],
          },
          speechConfig: {
            ...(speechLangCode ? { languageCode: speechLangCode } : {}),
            voiceConfig: voiceNameRef.current.includes('-')
              ? { voice: voiceNameRef.current }
              : {
                  prebuiltVoiceConfig: {
                    voiceName: voiceNameRef.current,
                  },
                },
          },
          realtimeInputConfig: {
            automaticActivityDetection: {
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
              prefixPaddingMs: 280,
              silenceDurationMs: 1480,
            },
          },
          ...(thinkingModeRef.current !== 'MINIMAL'
            ? {
                thinkingConfig: {
                  thinkingLevel: thinkingLevelMap[thinkingModeRef.current],
                },
              }
            : {}),
          tools: enableWebSearchRef.current
            ? [{ googleSearch: {} }, { functionDeclarations: NON_BLOCKING_TOOLS }]
            : [{ functionDeclarations: NON_BLOCKING_TOOLS }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: {
            slidingWindow: {},
          },
          sessionResumption:
            isResume && resumptionHandleRef.current
              ? { handle: resumptionHandleRef.current }
              : {},
        },
        callbacks: {
          onopen: () => {
            // Handshake finishes on setupComplete
          },
          onmessage: handleServerMessage,
          onerror: (err: ErrorEvent) => {
            if (!sessionActiveRef.current || intentionalCloseRef.current) {
              setErrorMessage(err.message || 'Live API WebSocket error');
            }
          },
          onclose: (event: CloseEvent) => {
            setupCompleteRef.current = false;
            sessionRef.current = null;
            if (healthyTimerRef.current !== null) {
              window.clearTimeout(healthyTimerRef.current);
              healthyTimerRef.current = null;
            }
            void syncActiveSavedChat();

            if (intentionalCloseRef.current) return;

            const reason = event.reason || '';
            const lowerReason = reason.toLowerCase();
            const isFatalError =
              lowerReason.includes('exceeded your current quota') ||
              lowerReason.includes('quota') ||
              lowerReason.includes('billing') ||
              lowerReason.includes('api key') ||
              lowerReason.includes('api_key') ||
              lowerReason.includes('permission_denied') ||
              lowerReason.includes('unauthenticated');

            // If user muted for 10-20+ mins and Gemini closed the idle socket, hold in Standby with zero token burn!
            if (sessionActiveRef.current && micMutedRef.current && !isFatalError) {
              setStatus('standby');
              setInteractionStatus(InteractionStatus.IDLE);
              const lastSys = transcriptsRef.current[transcriptsRef.current.length - 1];
              if (!lastSys || lastSys.role !== 'system' || !lastSys.text.startsWith('Muted standby active')) {
                appendOrUpdateTranscript(
                  'system',
                  'Muted standby active (connection paused to save tokens; chat memory preserved). Unmute anytime to continue.',
                  true,
                );
              }
              return;
            }

            // Auto-recover from transient Live worker drops (1011 unavailable/worker, 1006, 1008, 1012, 1013)
            const attempt = reconnectAttemptsRef.current;
            if (sessionActiveRef.current && !isFatalError && attempt < 4) {
              reconnectAttemptsRef.current = attempt + 1;
              const forceFreshWorker =
                event.code === 1008 ||
                event.code === 1011 ||
                lowerReason.includes('unavailable') ||
                lowerReason.includes('worker') ||
                lowerReason.includes('session not found') ||
                attempt >= 1;

              if (forceFreshWorker) {
                resumptionHandleRef.current = null;
              }

              const useHandle = !forceFreshWorker && Boolean(resumptionHandleRef.current);
              const delays = [450, 1200, 2500, 4200];
              const delay = delays[Math.min(attempt, delays.length - 1)];

              setStatus('reconnecting');
              setErrorMessage(null);
              setGoAwayNotice(
                `Live connection hiccup (${reason || `code ${event.code}`}) — switching to a fresh worker automatically (${attempt + 1}/4)…`,
              );

              reconnectTimerRef.current = window.setTimeout(() => {
                if (!sessionActiveRef.current || intentionalCloseRef.current || micMutedRef.current) {
                  return;
                }
                void openSessionRef.current(useHandle, !useHandle, true).catch((err) => {
                  const msg = err instanceof Error ? err.message : 'Unable to reconnect';
                  sessionActiveRef.current = false;
                  setStatus('error');
                  setErrorMessage(msg);
                  setGoAwayNotice(null);
                  void captureRef.current?.stop();
                  captureRef.current = null;
                });
              }, delay);
              return;
            }

            abortAllInFlightTools();
            void captureRef.current?.stop();
            captureRef.current = null;
            sessionActiveRef.current = false;
            setMicMuted(false);
            setMicLevel(0);
            setSpeakerLevel(0);
            setGoAwayNotice(null);
            setInteractionStatus(InteractionStatus.IDLE);
            setStatus(isFatalError || attempt >= 4 ? 'error' : 'disconnected');
            if (lowerReason.includes('exceeded your current quota') || lowerReason.includes('quota')) {
              setErrorMessage(
                'Gemini API quota reached (tokens-per-minute or daily limit on your AI Studio key). Wait ~60 seconds, use "Reasoning: Low" / "Fast + Scheduling" Mode to save tokens, or enable Billing in Google AI Studio.',
              );
            } else if (reason || attempt >= 4) {
              setErrorMessage(`Connection closed (${event.code}): ${reason || 'Live worker unavailable'}`);
            }
          },
        },
      });

      sessionRef.current = session;

      if (!captureRef.current) {
        captureRef.current = new PcmAudioCapture();
        captureRef.current.setMuted(micMutedRef.current);
        await captureRef.current.start(
          {
            onLevel: (rms, telemetry) => {
              setMicLevel(rms);
              if (telemetry) setDspTelemetry(telemetry);
            },
            onGateSilence: () => {
              if (sessionRef.current && setupCompleteRef.current) {
                sessionRef.current.sendRealtimeInput({ audioStreamEnd: true });
              }
              lastVoicedChunkAtRef.current = 0;
              void verifyCurrentVoiceBuffer(0.48, true);
            },
            onChunk: (base64Pcm, telemetry, rawInt16) => {
              if (sessionRef.current && setupCompleteRef.current) {
                sessionRef.current.sendRealtimeInput({
                  audio: {
                    data: base64Pcm,
                    mimeType: 'audio/pcm;rate=16000',
                  },
                });
              }

              const nowMs = Date.now();
              if (
                telemetry.isVoice &&
                userRef.current?.canEnrollVoice &&
                voiceProfileRef.current.enrolled
              ) {
                if (lastVoicedChunkAtRef.current > 0 && nowMs - lastVoicedChunkAtRef.current > 1100) {
                  voiceAccRef.current.clear();
                }
                lastVoicedChunkAtRef.current = nowMs;
                voiceAccRef.current.push(rawInt16);
                if (voiceAccRef.current.durationSeconds() >= 1.1) {
                  void verifyCurrentVoiceBuffer(0.95);
                }
              }
            },
          },
          dspConfigRef.current,
        );
      } else {
        captureRef.current.setDspConfig(dspConfigRef.current);
        captureRef.current.setMuted(micMutedRef.current);
      }
    },
    [
      abortAllInFlightTools,
      appendOrUpdateTranscript,
      handleServerMessage,
      syncActiveSavedChat,
      verifyCurrentVoiceBuffer,
    ],
  );

  openSessionRef.current = openSession;

  const connect = useCallback(async () => {
    intentionalCloseRef.current = false;
    resumptionHandleRef.current = null;
    reconnectAttemptsRef.current = 0;
    try {
      // Seed prior in-memory or loaded saved chat turns if transcripts exist from earlier turns
      const hasPriorTurns =
        uploadedContextsRef.current.length > 0 ||
        transcriptsRef.current.some(
          (t) => t.role === 'user' || t.role === 'model',
        );
      await openSession(false, hasPriorTurns, false);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to start voice session';
      sessionActiveRef.current = false;
      setStatus('error');
      setErrorMessage(message);
      await captureRef.current?.stop();
      captureRef.current = null;
    }
  }, [openSession]);

  const resumeSession = useCallback(async () => {
    reconnectAttemptsRef.current = 0;
    try {
      await openSession(Boolean(resumptionHandleRef.current), !resumptionHandleRef.current, false);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to resume session';
      setStatus('error');
      setErrorMessage(message);
    }
  }, [openSession]);

  const disconnect = useCallback(async () => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (healthyTimerRef.current !== null) {
      window.clearTimeout(healthyTimerRef.current);
      healthyTimerRef.current = null;
    }
    intentionalCloseRef.current = true;
    sessionActiveRef.current = false;
    setupCompleteRef.current = false;
    reconnectAttemptsRef.current = 0;
    await syncActiveSavedChat();
    await syncInternalSessionCheckpoint(true);
    abortAllInFlightTools();
    if (captureRef.current) {
      if (sessionRef.current) {
        sessionRef.current.sendRealtimeInput({ audioStreamEnd: true });
      }
      await captureRef.current.stop();
      captureRef.current = null;
    }
    sessionRef.current?.close();
    sessionRef.current = null;
    await playerRef.current?.close();
    playerRef.current = null;
    resumptionHandleRef.current = null;
    setMicMuted(false);
    setMicLevel(0);
    setSpeakerLevel(0);
    setDspTelemetry(null);
    setSessionId(null);
    setGoAwayNotice(null);
    setInteractionStatus(InteractionStatus.IDLE);
    setStatus('disconnected');
    setVoiceIdentity('unverified');
    voiceIdentityRef.current = 'unverified';
    sessionMasterVerifiedRef.current = false;
    setLastVoiceScore(null);
    unverifiedTurnsRef.current = 0;
    nameHintSentRef.current = false;
    mismatchStreakRef.current = 0;
    voiceAccRef.current.clear();
    void apiFetch('/api/voice-profile/lock', { method: 'POST' }).catch(() => {});
  }, [abortAllInFlightTools, syncActiveSavedChat]);

  disconnectRef.current = disconnect;

  const toggleMute = useCallback(() => {
    const next = !micMuted;
    setMicMuted(next);
    micMutedRef.current = next;
    captureRef.current?.setMuted(next);

    if (next) {
      if (sessionRef.current && setupCompleteRef.current) {
        sessionRef.current.sendRealtimeInput({ audioStreamEnd: true });
      }
    } else if (!sessionRef.current && sessionActiveRef.current) {
      // Waking up from 10-20+ min muted standby: reconnect seamlessly with full history
      void openSession(Boolean(resumptionHandleRef.current), true, false);
    }
  }, [micMuted, openSession]);

  const runTextChatTurn = useCallback(
    async (modelPrompt: string, displayText: string, options?: { skipUserBubble?: boolean }) => {
      const priorHistory = transcriptsRef.current
        .filter((t) => (t.role === 'user' || t.role === 'model') && t.text.trim().length > 0)
        .slice(-24)
        .map((t) => ({
          role: t.role === 'model' ? ('model' as const) : ('user' as const),
          text: t.text.trim().slice(0, 6000),
        }));

      if (!options?.skipUserBubble) {
        appendOrUpdateTranscript('user', displayText, true);
      }
      setTextReplying(true);
      setErrorMessage(null);

      try {
        const systemInstructionText = buildEffectiveInstruction(
          systemInstructionRef.current,
          languageModeRef.current,
          roleModeRef.current,
          userRef.current,
          voiceIdentityRef.current,
          voiceProfileRef.current.nicknameMode,
          voiceProfileRef.current.customNickname,
          unverifiedTurnsRef.current,
          taskHistoryRef.current,
          savedChatsRef.current,
          internalHistoryRef.current,
          notesRef.current,
          sessionMasterVerifiedRef.current,
        );

        const res = await apiFetch('/api/chat/text', {
          method: 'POST',
          body: JSON.stringify({
            message: modelPrompt,
            history: priorHistory,
            system_instruction: systemInstructionText,
          }),
        });
        const data = await parseJsonResponse<{
          replyText?: string;
          toolCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
          error?: string;
        }>(res);

        if (!res.ok) {
          throw new Error(data.error || `Text chat failed (${res.status})`);
        }

        const initialReply = (data.replyText ?? '').trim();
        if (initialReply) {
          appendOrUpdateTranscript('model', initialReply, true);
        }

        const toolCalls = Array.isArray(data.toolCalls) ? data.toolCalls : [];
        if (toolCalls.length > 0) {
          const toolResultsForFollowup: Array<{
            name: string;
            args: Record<string, unknown>;
            output: Record<string, unknown>;
          }> = [];

          for (const call of toolCalls) {
            const callId = call.id ?? `txt_fc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            const name = call.name ?? 'unknown_tool';
            if (name === 'create_visual_image' || name === 'create_explainer_lesson') {
              lastVisualToolCallAtRef.current = Date.now();
            }
            const args = (call.args ?? {}) as Record<string, unknown>;
            const startedAt = Date.now();
            const controller = new AbortController();
            inFlightToolsRef.current.set(callId, controller);

            setToolRuns((prev) => [
              {
                id: callId,
                name,
                args,
                scheduling: determineScheduling(name, args),
                status: 'running',
                startedAt,
              },
              ...prev,
            ]);

            try {
              const output = await executeNonBlockingTool(
                name,
                args,
                controller.signal,
                buildToolHandlers(),
                enableWebSearchRef.current,
              );
              const finishedAt = Date.now();
              const links = Array.isArray(output.links)
                ? (output.links as ResourceLink[]).filter((l) => l && typeof l.url === 'string')
                : undefined;
              const pdf =
                output.pdf && typeof (output.pdf as PdfAttachment).downloadUrl === 'string'
                  ? (output.pdf as PdfAttachment)
                  : undefined;

              const taskSummary = summarizeToolForHistory(name, args, output);
              if (taskSummary) {
                void recordTaskToHistory({
                  tool: name,
                  title: taskSummary.title,
                  summary: taskSummary.summary,
                  status: 'completed',
                  links: links?.slice(0, 6),
                });
              }

              setToolRuns((prev) =>
                prev.map((run) =>
                  run.id === callId
                    ? {
                        ...run,
                        status: 'completed',
                        finishedAt,
                        durationMs: finishedAt - startedAt,
                        result: output,
                        ...(links?.length ? { links } : {}),
                        ...(pdf ? { pdf } : {}),
                      }
                    : run,
                ),
              );

              if (pdf || (links && links.length > 0)) {
                setTranscripts((prev) => {
                  const next: TranscriptEntry[] = [
                    ...prev,
                    {
                      id: `tr_res_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                      role: 'model',
                      text: pdf ? `${pdf.title} — ready to download` : 'Relevant resource links:',
                      ...(links?.length ? { links } : {}),
                      ...(pdf ? { pdf } : {}),
                      persisted: true,
                      timestamp: Date.now(),
                    },
                  ];
                  transcriptsRef.current = next;
                  return next;
                });
              }

              toolResultsForFollowup.push({
                name,
                args,
                output: compactToolOutputForVoice(name, output),
              });
            } catch (err) {
              const finishedAt = Date.now();
              const msg = err instanceof Error ? err.message : 'Tool failed';
              setToolRuns((prev) =>
                prev.map((run) =>
                  run.id === callId
                    ? {
                        ...run,
                        status: 'error',
                        finishedAt,
                        durationMs: finishedAt - startedAt,
                        error: msg,
                      }
                    : run,
                ),
              );
            } finally {
              inFlightToolsRef.current.delete(callId);
            }
          }

          const needsTextSynthesis = !initialReply && toolResultsForFollowup.length > 0;
          if (needsTextSynthesis) {
            const followRes = await apiFetch('/api/chat/text', {
              method: 'POST',
              body: JSON.stringify({
                message: modelPrompt,
                history: priorHistory,
                system_instruction: systemInstructionText,
                tool_results: toolResultsForFollowup,
              }),
            });
            const followData = await parseJsonResponse<{ replyText?: string }>(followRes).catch(
              () => ({} as { replyText?: string }),
            );
            const followText = (followData.replyText ?? '').trim();
            if (followText) {
              appendOrUpdateTranscript('model', followText, true);
            }
          }
        }

        const hasVisualToolCall = toolCalls.some(
          (c) => c.name === 'create_visual_image' || c.name === 'create_explainer_lesson',
        );
        if (!hasVisualToolCall) {
          const visualReq = detectVisualRequest(displayText, priorHistory);
          if (visualReq) {
            await runSafetyNetVisual(visualReq);
          }
        }

        void syncActiveSavedChat();
        void syncInternalSessionCheckpoint(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to send chat message';
        setErrorMessage(msg);
      } finally {
        setTextReplying(false);
      }
    },
    [
      appendOrUpdateTranscript,
      buildToolHandlers,
      recordTaskToHistory,
      runSafetyNetVisual,
      syncActiveSavedChat,
      syncInternalSessionCheckpoint,
    ],
  );

  const sendTextMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      if (voiceIdentityRef.current !== 'master') {
        unverifiedTurnsRef.current += 1;
        if (unverifiedTurnsRef.current >= 5 && !nameHintSentRef.current) {
          nameHintSentRef.current = true;
          pushLiveContextUpdate();
        }
      }

      const canUseLiveVoice = Boolean(
        sessionRef.current && setupCompleteRef.current && !micMutedRef.current,
      );

      if (canUseLiveVoice && sessionRef.current) {
        latestUserTurnTextRef.current = trimmed;
        appendOrUpdateTranscript('user', trimmed, true);
        sessionRef.current.sendRealtimeInput({ text: trimmed });
        void syncActiveSavedChat();
      } else {
        // Text-only chat works anytime (before Start Session OR while Mic is Muted / Standby) without requiring Mic!
        void runTextChatTurn(trimmed, trimmed);
      }
    },
    [appendOrUpdateTranscript, pushLiveContextUpdate, runTextChatTurn, syncActiveSavedChat],
  );

  const updateInstructionMidSession = useCallback(
    (newInstruction: string) => {
      setSystemInstruction(newInstruction);
      systemInstructionRef.current = newInstruction;
      if (sessionRef.current) {
        pushLiveContextUpdate();
        appendOrUpdateTranscript('system', 'Updated Eve instructions live without reconnecting.', true);
      } else {
        appendOrUpdateTranscript('system', 'Saved Eve role & instructions for your session.', true);
      }
    },
    [appendOrUpdateTranscript, pushLiveContextUpdate],
  );

  const changeLanguageMode = useCallback(
    (mode: LanguageMode) => {
      setLanguageMode(mode);
      languageModeRef.current = mode;
      if (sessionRef.current) {
        pushLiveContextUpdate(true);
        appendOrUpdateTranscript('system', `Language mode switched to: ${mode.toUpperCase()}.`, true);
      }
    },
    [appendOrUpdateTranscript, pushLiveContextUpdate],
  );

  const changeRoleMode = useCallback(
    (mode: RoleMode) => {
      setRoleMode(mode);
      roleModeRef.current = mode;
      try {
        localStorage.setItem('eve_role_mode', mode);
      } catch {
        // Ignore storage errors
      }
      const label = ROLE_MODE_OPTIONS.find((o) => o.value === mode)?.label ?? mode;
      if (sessionRef.current) {
        pushLiveContextUpdate(true);
        appendOrUpdateTranscript('system', `Role switched live to: ${label}.`, true);
      }
    },
    [appendOrUpdateTranscript, pushLiveContextUpdate],
  );

  const changeClosePhrase = useCallback((phrase: ClosePhraseKey) => {
    setClosePhrase(phrase);
    closePhraseRef.current = phrase;
    try {
      localStorage.setItem('eve_close_phrase', phrase);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const clearChat = useCallback(async () => {
    setTranscripts([]);
    setActiveSavedChatId(null);
    setActiveSavedChatTitle(null);
    activeSavedChatIdRef.current = null;
    activeSavedChatTitleRef.current = null;
    activeSavedChatTagsRef.current = [];
    activeSavedChatSummaryRef.current = '';
  }, []);

  const startNewChat = useCallback(async () => {
    await syncInternalSessionCheckpoint(true);
    abortAllInFlightTools();
    resumptionHandleRef.current = null;
    pendingTextAfterSetupRef.current = null;
    uploadedContextsRef.current = [];
    setActiveSavedChatId(null);
    setActiveSavedChatTitle(null);
    activeSavedChatIdRef.current = null;
    activeSavedChatTitleRef.current = null;
    activeSavedChatTagsRef.current = [];
    activeSavedChatSummaryRef.current = '';
    setToolRuns([]);
    setErrorMessage(null);
    setGoAwayNotice(null);
    setUsage({ totalTokens: 0, cachedTokens: 0 });
    setTranscripts([]);
    setActiveYouTubeSession(null);
    setVoiceIdentity('unverified');
    voiceIdentityRef.current = 'unverified';
    sessionMasterVerifiedRef.current = false;
    setLastVoiceScore(null);
    unverifiedTurnsRef.current = 0;
    nameHintSentRef.current = false;
    mismatchStreakRef.current = 0;
    voiceAccRef.current.clear();
    void apiFetch('/api/voice-profile/lock', { method: 'POST' }).catch(() => {});

    if (sessionActiveRef.current) {
      await openSessionRef.current(false, false, false);
    }
    appendOrUpdateTranscript(
      'system',
      'Started a fresh New Chat — previous unsaved conversation cleared (Saved Chats remain preserved).',
      true,
    );
  }, [abortAllInFlightTools, appendOrUpdateTranscript]);

  const sendMessageWithAttachment = useCallback(
    async (text: string, file?: File | null) => {
      const trimmed = text.trim();
      if (!trimmed && !file) return;

      let combinedForModel = trimmed;
      let displayText = trimmed;
      let pendingUploadMeta: {
        fileId: string;
        filename: string;
        mimeType: string;
        userAsk: string;
      } | null = null;

      if (file) {
        setUploadingFileName(file.name);
        setErrorMessage(null);
        // Pause live mic audio stream only during the <1-2s multipart transfer
        captureRef.current?.setMuted(true);
        try {
          const fastFile = await maybeCompressImageForFastUpload(file);
          const formData = new FormData();
          formData.append('file', fastFile);
          if (trimmed) {
            formData.append('note', trimmed.slice(0, 480));
          }

          const res = await apiFetch('/api/files/upload', {
            method: 'POST',
            body: formData,
          });
          const data = await parseJsonResponse<{
            error?: string;
            message?: string;
            fileId?: string;
            filename?: string;
            mimeType?: string;
            pendingAnalysis?: boolean;
            extractedText?: string;
            summary?: string;
          }>(res);

          if (!res.ok) {
            throw new Error(data.error || data.message || `Upload failed (${res.status})`);
          }

          void apiFetch('/api/internal-history?limit=20')
            .then((r) => (r.ok ? parseJsonResponse<{ items?: InternalHistoryItem[] }>(r) : null))
            .then((hist) => {
              if (hist?.items) {
                internalHistoryRef.current = hist.items;
                setInternalHistory(hist.items);
              }
            })
            .catch(() => {});

          const fname = data.filename || fastFile.name;
          const userAsk = trimmed || `Please inspect "${fname}" and explain or help me with it.`;
          displayText = `[Attached: ${fname}]${trimmed ? `\n${trimmed}` : ''}`;

          if (data.pendingAnalysis && data.fileId) {
            pendingUploadMeta = {
              fileId: data.fileId,
              filename: fname,
              mimeType: data.mimeType || fastFile.type,
              userAsk,
            };
          } else {
            const fileContent = data.extractedText || data.summary || '';
            combinedForModel =
              `The user attached a file named "${fname}" (${data.mimeType || fastFile.type}).\n\n` +
              `User Prompt:\n${userAsk}\n\n` +
              `Extracted File Content / Analysis:\n${fileContent}`;
            uploadedContextsRef.current.push(combinedForModel);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to upload file';
          setErrorMessage(msg);
          return;
        } finally {
          setUploadingFileName(null);
          captureRef.current?.setMuted(micMutedRef.current);
        }
      }

      if (voiceIdentityRef.current !== 'master') {
        unverifiedTurnsRef.current += 1;
        if (unverifiedTurnsRef.current >= 5 && !nameHintSentRef.current) {
          nameHintSentRef.current = true;
          pushLiveContextUpdate();
        }
      }

      if (pendingUploadMeta) {
        const meta = pendingUploadMeta;
        appendOrUpdateTranscript('user', displayText, true);
        appendOrUpdateTranscript(
          'system',
          `Uploaded "${meta.filename}" cleanly — analyzing in background now (keep talking or typing freely).`,
          true,
        );

        const callId = `upl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const startedAt = Date.now();
        const controller = new AbortController();
        inFlightToolsRef.current.set(callId, controller);
        setToolRuns((prev) => [
          {
            id: callId,
            name: 'analyze_uploaded_media',
            args: { filename: meta.filename, mimeType: meta.mimeType },
            scheduling: FunctionResponseScheduling.WHEN_IDLE,
            status: 'running',
            startedAt,
          },
          ...prev,
        ]);

        void (async () => {
          try {
            const analyzeRes = await apiFetch(`/api/files/${encodeURIComponent(meta.fileId)}/analyze`, {
              method: 'POST',
              body: JSON.stringify({ note: meta.userAsk.slice(0, 480) }),
              signal: controller.signal,
            });
            const analyzed = await parseJsonResponse<{
              extractedText?: string;
              summary?: string;
              error?: string;
            }>(analyzeRes);

            if (!analyzeRes.ok) {
              throw new Error(analyzed.error || `Background analysis failed (${analyzeRes.status})`);
            }

            const finishedAt = Date.now();
            const content = analyzed.extractedText || analyzed.summary || '';
            const fullContext =
              `The user uploaded "${meta.filename}" (${meta.mimeType}).\n\n` +
              `User Prompt:\n${meta.userAsk}\n\n` +
              `Extracted Media / File Analysis:\n${content}`;
            uploadedContextsRef.current.push(fullContext);

            setToolRuns((prev) =>
              prev.map((run) =>
                run.id === callId
                  ? {
                      ...run,
                      status: 'completed',
                      finishedAt,
                      durationMs: finishedAt - startedAt,
                      result: {
                        filename: meta.filename,
                        summary: analyzed.summary ?? content.slice(0, 260),
                      },
                    }
                  : run,
              ),
            );

            const canUseLiveNow = Boolean(
              sessionRef.current && setupCompleteRef.current && !micMutedRef.current,
            );
            if (canUseLiveNow && sessionRef.current) {
              sessionRef.current.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: fullContext }] }],
                turnComplete: true,
              });
              void syncActiveSavedChat();
            } else {
              await runTextChatTurn(fullContext, displayText, { skipUserBubble: true });
            }
          } catch (err) {
            if (controller.signal.aborted) return;
            const finishedAt = Date.now();
            const msg = err instanceof Error ? err.message : 'Unable to analyze uploaded file';
            setToolRuns((prev) =>
              prev.map((run) =>
                run.id === callId
                  ? {
                      ...run,
                      status: 'error',
                      finishedAt,
                      durationMs: finishedAt - startedAt,
                      error: msg,
                    }
                  : run,
              ),
            );
            setErrorMessage(msg);
          } finally {
            inFlightToolsRef.current.delete(callId);
          }
        })();
        return;
      }

      const canUseLiveVoice = Boolean(
        sessionRef.current && setupCompleteRef.current && !micMutedRef.current,
      );

      if (canUseLiveVoice && sessionRef.current) {
        appendOrUpdateTranscript('user', displayText, true);
        sessionRef.current.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: combinedForModel }] }],
          turnComplete: true,
        });
        void syncActiveSavedChat();
      } else {
        // Send file + prompt seamlessly in text chat without requiring microphone permission!
        await runTextChatTurn(combinedForModel, displayText);
      }
    },
    [appendOrUpdateTranscript, pushLiveContextUpdate, runTextChatTurn, syncActiveSavedChat],
  );

  const changeYouTubeOpenMode = useCallback((mode: YouTubeOpenMode) => {
    setYoutubeOpenMode(mode);
    youtubeOpenModeRef.current = mode;
    try {
      localStorage.setItem('eve_yt_open_mode', mode);
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const toggleWakeWord = useCallback(() => {
    setWakeWordEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('eve_wake_word', next ? 'true' : 'false');
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  const unlockAudioPlayback = useCallback(async () => {
    if (!playerRef.current) return;
    const ok = await playerRef.current.resumeIfSuspended();
    if (ok) {
      setAudioPlaybackBlocked(false);
    }
  }, []);

  useEffect(() => {
    if (!audioPlaybackBlocked) return;
    const onUnlock = () => {
      void unlockAudioPlayback();
    };
    window.addEventListener('pointerdown', onUnlock, { once: true });
    window.addEventListener('keydown', onUnlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', onUnlock);
      window.removeEventListener('keydown', onUnlock);
    };
  }, [audioPlaybackBlocked, unlockAudioPlayback]);

  useEffect(() => {
    if (!authenticated || !wakeWordEnabled || suspendWakeWord || status !== 'disconnected') {
      wakeListenerRef.current?.stop();
      if (!wakeWordEnabled) {
        setWakeStatus('off');
      }
      return;
    }

    if (!WakeWordListener.isSupported()) {
      setWakeStatus('unsupported');
      return;
    }

    const listener = new WakeWordListener({
      onStatus: (s) => setWakeStatus(s),
      onWake: (remainder) => {
        if (remainder.length >= 4) {
          pendingTextAfterSetupRef.current = remainder;
          appendOrUpdateTranscript('user', remainder, true);
        }
        void connect();
      },
    });
    wakeListenerRef.current = listener;
    listener.start();

    return () => {
      listener.stop();
      if (wakeListenerRef.current === listener) {
        wakeListenerRef.current = null;
      }
    };
  }, [appendOrUpdateTranscript, authenticated, connect, status, suspendWakeWord, wakeWordEnabled]);

  // If browser policy requires one user gesture before auto-starting Wake Word listener, arm on first tap anywhere
  useEffect(() => {
    if (
      wakeStatus !== 'needs_gesture' ||
      !authenticated ||
      !wakeWordEnabled ||
      suspendWakeWord ||
      status !== 'disconnected'
    ) {
      return;
    }
    const onFirstTap = () => {
      wakeListenerRef.current?.start();
    };
    window.addEventListener('pointerdown', onFirstTap, { once: true });
    window.addEventListener('keydown', onFirstTap, { once: true });
    return () => {
      window.removeEventListener('pointerdown', onFirstTap);
      window.removeEventListener('keydown', onFirstTap);
    };
  }, [authenticated, status, suspendWakeWord, wakeStatus, wakeWordEnabled]);

  const selectYouTubeVideo = useCallback((video: YouTubeVideoItem) => {
    setActiveYouTubeSession((prev) =>
      prev
        ? {
            ...prev,
            video,
            inPagePlayer: true,
            popupBlocked: false,
          }
        : {
            query: video.title,
            video,
            videos: [video],
            searchUrl: video.url,
            inPagePlayer: true,
            popupBlocked: false,
          },
    );
    if (youtubeOpenModeRef.current === 'reusable_tab') {
      const win = window.open(video.url, 'eve_youtube_player');
      win?.focus();
    }
  }, []);

  const closeYouTubePlayer = useCallback(() => {
    setActiveYouTubeSession(null);
  }, []);

  const clearNotes = useCallback(async () => {
    await apiFetch('/api/tools/notes', { method: 'DELETE' });
    setNotes([]);
  }, []);

  const closeVisual = useCallback(() => {
    setActiveVisual(null);
  }, []);

  const closeExplainer = useCallback(() => {
    setActiveExplainer(null);
  }, []);

  const closeJapaneseCard = useCallback(() => {
    setActiveJapaneseCard(null);
  }, []);

  const openDebateArena = useCallback((topic?: string) => {
    setDebateOpen(true);
    if (topic && topic.trim()) {
      setActiveDebate((prev) =>
        prev
          ? { ...prev, topic: topic.trim() }
          : {
              topic: topic.trim(),
              opponentName: 'ChatGPT Voice',
              rounds: [],
            },
      );
    }
  }, []);

  const closeDebate = useCallback(() => {
    setDebateOpen(false);
    setActiveDebate(null);
  }, []);

  const runDebateRound = useCallback(
    async (topic: string, opponentName = 'ChatGPT Voice', userStance = '') => {
      const cleanTopic = topic.trim();
      if (!cleanTopic || debateRunning) return;
      setDebateOpen(true);
      setDebateRunning(true);
      setErrorMessage(null);

      try {
        const sameTopic =
          activeDebate &&
          activeDebate.topic.trim().toLowerCase() === cleanTopic.toLowerCase();
        const priorRounds = sameTopic ? activeDebate.rounds : [];
        const roundNumber = priorRounds.length + 1;

        const res = await apiFetch('/api/tools/debate', {
          method: 'POST',
          body: JSON.stringify({
            topic: cleanTopic,
            opponentName,
            round: roundNumber,
            userStance,
            previousRounds: priorRounds.slice(-4).map((r) => ({
              roundNumber: r.roundNumber,
              opponentArgument: r.opponentArgument,
              eveRebuttal: r.eveRebuttal,
            })),
            profileContext: buildSafeProfileKnowledgeForDebate(userRef.current, notesRef.current),
          }),
        });
        const data = await parseJsonResponse<DebateRoundRecord & { error?: string }>(res);
        if (!res.ok || !data.eveRebuttal) {
          throw new Error(data.error || `Debate round failed (${res.status})`);
        }

        setActiveDebate((prev) => {
          const isSame =
            prev && prev.topic.trim().toLowerCase() === cleanTopic.toLowerCase();
          const nextRounds = isSame ? [...prev.rounds, data] : [data];
          return {
            topic: data.topic || cleanTopic,
            opponentName: data.opponentName || opponentName,
            rounds: nextRounds,
          };
        });
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : 'Unable to run debate round.';
        setErrorMessage(formatFriendlyUiError(rawMsg));
      } finally {
        setDebateRunning(false);
      }
    },
    [activeDebate, debateRunning],
  );

  const activateLiveVoiceDebate = useCallback(
    (topic: string) => {
      const cleanTopic = topic.trim() || 'Open competitive AI vs AI debate';
      setDebateOpen(true);
      setRoleMode('debater');
      roleModeRef.current = 'debater';
      try {
        localStorage.setItem('eve_role_mode', 'debater');
      } catch {
        // Ignore storage errors
      }
      setActiveDebate((prev) =>
        prev
          ? { ...prev, topic: cleanTopic }
          : {
              topic: cleanTopic,
              opponentName: 'ChatGPT Voice',
              rounds: [],
            },
      );
      appendOrUpdateTranscript(
        'system',
        `Live Mic Debate Champion mode ready for "${cleanTopic}" — place your phone speaker (e.g., ChatGPT Voice) near the mic and let them speak!`,
        true,
      );

      if (sessionActiveRef.current && setupCompleteRef.current) {
        pushLiveContextUpdate(true);
        sessionRef.current?.sendClientContent({
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: `Live Debate Mode activated on topic: "${cleanTopic}". Greet briefly in 1 crisp line and get ready to counter the phone AI or me sharply as soon as you hear the argument.`,
                },
              ],
            },
          ],
          turnComplete: true,
        });
      } else {
        void connect();
      }
    },
    [appendOrUpdateTranscript, connect, pushLiveContextUpdate],
  );

  const stopReadAloud = useCallback(() => {
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current.src = '';
      ttsAudioRef.current = null;
    }
    setTtsPlayingId(null);
  }, []);

  const readAloudWithTts = useCallback(
    async (text: string, itemId = 'tts_item') => {
      const clean = text
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/[*_`#>-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 900);
      if (!clean) return;

      if (ttsPlayingId === itemId) {
        stopReadAloud();
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          window.speechSynthesis.cancel();
        }
        return;
      }

      stopReadAloud();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      setTtsPlayingId(itemId);

      try {
        const res = await apiFetch('/api/tools/tts', {
          method: 'POST',
          body: JSON.stringify({
            text: clean,
            voice: voiceNameRef.current,
          }),
        });
        const data = await parseJsonResponse<{
          audioBase64?: string;
          mimeType?: string;
          error?: string;
        }>(res);

        if (!res.ok || !data.audioBase64) {
          throw new Error(data.error || 'TTS busy');
        }

        const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`);
        ttsAudioRef.current = audio;
        audio.onended = () => {
          if (ttsAudioRef.current === audio) {
            ttsAudioRef.current = null;
            setTtsPlayingId(null);
          }
        };
        audio.onerror = () => {
          if (ttsAudioRef.current === audio) {
            ttsAudioRef.current = null;
            setTtsPlayingId(null);
          }
        };
        await audio.play();
      } catch {
        // Silent, clean browser speech fallback — NEVER flash ugly cURL error banners for TTS audio!
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          try {
            const utter = new SpeechSynthesisUtterance(clean);
            utter.rate = 1.0;
            utter.onend = () => setTtsPlayingId(null);
            utter.onerror = () => setTtsPlayingId(null);
            window.speechSynthesis.speak(utter);
            return;
          } catch {
            // Fall through cleanly
          }
        }
        setTtsPlayingId(null);
      }
    },
    [stopReadAloud, ttsPlayingId],
  );

  const askEveToExplainScene = useCallback(
    (lessonTitle: string, scene: ExplainerScene) => {
      const prompt = `Teach me Scene ${scene.step} ("${scene.heading}") from "${lessonTitle}" like a YouTube teacher for a complete beginner. Cover these board points simply: ${scene.boardPoints.join('; ')}.`;
      if (sessionRef.current && setupCompleteRef.current && !micMutedRef.current) {
        sessionRef.current.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: prompt }] }],
          turnComplete: true,
        });
      } else {
        const script = scene.teacherScript || scene.boardPoints.join('. ');
        appendOrUpdateTranscript('model', `Scene ${scene.step} — ${scene.heading}:\n${script}`, true);
        if (script) {
          void readAloudWithTts(`${scene.heading}. ${script}`, `scene_${lessonTitle}_${scene.step}`);
        }
      }
    },
    [appendOrUpdateTranscript, readAloudWithTts],
  );

  useEffect(() => {
    return () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (healthyTimerRef.current !== null) {
        window.clearTimeout(healthyTimerRef.current);
      }
      intentionalCloseRef.current = true;
      sessionActiveRef.current = false;
      setupCompleteRef.current = false;
      abortAllInFlightTools();
      stopReadAloud();
      void captureRef.current?.stop();
      sessionRef.current?.close();
      void playerRef.current?.close();
    };
  }, [abortAllInFlightTools, stopReadAloud]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  return {
    status,
    errorMessage: errorMessage ? formatFriendlyUiError(errorMessage) : null,
    clearError,
    micMuted,
    micLevel,
    speakerLevel,
    voiceName,
    setVoiceName,
    thinkingMode,
    setThinkingMode,
    languageMode,
    changeLanguageMode,
    roleMode,
    changeRoleMode,
    closePhrase,
    changeClosePhrase,
    dspConfig,
    updateDspConfig,
    dspTelemetry,
    voiceProfile,
    refreshVoiceProfile,
    voiceIdentity,
    lastVoiceScore,
    enableWebSearch,
    setEnableWebSearch,
    interactionStatus,
    systemInstruction,
    setSystemInstruction,
    transcripts,
    savedChats,
    activeSavedChatId,
    activeSavedChatTitle,
    saveCurrentChat,
    loadSavedChat,
    deleteSavedChat,
    taskHistory,
    internalHistory,
    wakeWordEnabled,
    wakeStatus,
    toggleWakeWord,
    audioPlaybackBlocked,
    unlockAudioPlayback,
    voiceModalTriggerNonce,
    youtubeOpenMode,
    changeYouTubeOpenMode,
    activeYouTubeSession,
    selectYouTubeVideo,
    closeYouTubePlayer,
    activeVisual,
    setActiveVisual,
    activeExplainer,
    setActiveExplainer,
    activeJapaneseCard,
    setActiveJapaneseCard,
    activeDebate,
    debateOpen,
    debateRunning,
    openDebateArena,
    closeDebate,
    runDebateRound,
    activateLiveVoiceDebate,
    visualStageTab,
    setVisualStageTab,
    closeVisual,
    closeExplainer,
    closeJapaneseCard,
    askEveToExplainScene,
    toolRuns,
    notes,
    usage,
    goAwayNotice,
    sessionId,
    canResume: Boolean(resumptionHandleRef.current),
    uploadingFileName,
    textReplying,
    ttsPlayingId,
    readAloudWithTts,
    stopReadAloud,
    connect,
    resumeSession,
    disconnect,
    toggleMute,
    sendTextMessage,
    sendMessageWithAttachment,
    startNewChat,
    updateInstructionMidSession,
    clearChat,
    clearNotes,
  };
}
