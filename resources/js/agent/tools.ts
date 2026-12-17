import {
  Behavior,
  FunctionResponseScheduling,
  Type,
  type FunctionDeclaration,
} from '@google/genai';
import { apiFetch, parseJsonResponse } from '../lib/csrf';

export interface ResourceLink {
  title: string;
  url: string;
}

export interface PdfAttachment {
  pdfId: string;
  title: string;
  filename: string;
  downloadUrl: string;
  sizeBytes?: number;
}

export interface ToolExecutionRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  scheduling: FunctionResponseScheduling;
  status: 'running' | 'completed' | 'cancelled' | 'error';
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  result?: Record<string, unknown>;
  links?: ResourceLink[];
  pdf?: PdfAttachment;
  error?: string;
}

export interface SessionNoteItem {
  id: string;
  title: string;
  content: string;
  priority: 'low' | 'normal' | 'high';
  createdAt: string;
}

export interface SavedChatSummary {
  id: string;
  title: string;
  topicTags: string[];
  summary: string;
  lastBookmark?: string;
  messageCount: number;
  preview: string;
  createdAt: string;
  updatedAt: string;
}

export interface SavedChatMessage {
  role: 'user' | 'model';
  text: string;
  interrupted?: boolean;
  timestamp: number;
}

export interface SavedChatRecord extends SavedChatSummary {
  messages: SavedChatMessage[];
}

export interface TaskHistoryItem {
  id: string;
  tool: string;
  title: string;
  summary: string;
  status: 'running' | 'completed' | 'cancelled' | 'error';
  links?: ResourceLink[];
  createdAt: string;
}

export interface InternalHistoryItem {
  id: string;
  category: 'conversation' | 'upload' | 'pdf_generated' | 'work';
  title: string;
  summary: string;
  details?: string;
  timeLabelIst: string;
  dateIst: string;
  timestamp: number;
}

export interface YouTubeVideoItem {
  videoId: string;
  title: string;
  channel: string;
  duration: string;
  url: string;
  embedUrl?: string;
}

export interface VisualArtifact {
  visualId: string;
  kind: 'raster' | 'svg';
  mode: string;
  engine: string;
  title: string;
  caption: string;
  takeaways?: string[];
  svgMarkup?: string;
  imageUrl: string;
  downloadUrl: string;
  filename: string;
  usedNanoBananaFallback?: boolean;
  nanoBananaNote?: string | null;
}

export interface ExplainerScene {
  step: number;
  heading: string;
  boardPoints: string[];
  teacherScript: string;
  svgMarkup: string;
}

export interface ExplainerLesson {
  explainerId: string;
  topic: string;
  level: string;
  title: string;
  summary: string;
  scenes: ExplainerScene[];
}

export interface JapaneseLessonItem {
  japanese: string;
  romaji: string;
  english: string;
  writingGuide?: string;
  strokeCount?: number;
  kind?: 'hiragana' | 'katakana' | 'kanji' | 'word' | 'phrase';
}

export interface JapaneseLessonCard {
  id: string;
  title: string;
  mode: 'alphabet' | 'word' | 'conversation';
  items: JapaneseLessonItem[];
  tip?: string;
}

export interface DebateRoundRecord {
  debateId: string;
  topic: string;
  roundNumber: number;
  opponentName: string;
  opponentArgument: string;
  eveRebuttal: string;
  scores: {
    eve: { logic: number; depth: number; wit: number };
    challenger: { logic: number; depth: number; wit: number };
  };
  verdict: string;
  nextChallengePrompt: string;
}

export interface DebateSessionState {
  topic: string;
  opponentName: string;
  rounds: DebateRoundRecord[];
}

export interface ToolExecutionHandlers {
  onNoteSaved?: (note: SessionNoteItem) => void;
  onSaveCurrentChat?: (args: {
    title: string;
    topicTags: string[];
    summary: string;
  }) => Promise<SavedChatSummary>;
  onLoadSavedChat?: (args: {
    chatId?: string;
    topicQuery?: string;
  }) => Promise<{ found: boolean; chat?: SavedChatRecord; message?: string; availableChats?: SavedChatSummary[] }>;
  onRecordTask?: (task: {
    tool: string;
    title: string;
    summary: string;
    status?: 'running' | 'completed' | 'cancelled' | 'error';
    links?: ResourceLink[];
  }) => Promise<TaskHistoryItem | null>;
  onOpenYouTubeVideo?: (payload: {
    query: string;
    video: YouTubeVideoItem | null;
    videos: YouTubeVideoItem[];
    searchUrl: string;
  }) => void;
  onOpenVisual?: (visual: VisualArtifact) => void;
  onOpenExplainer?: (lesson: ExplainerLesson) => void;
  onOpenJapaneseCard?: (card: JapaneseLessonCard) => void;
  onOpenDebateRound?: (round: DebateRoundRecord) => void;
  getSafeDebateProfileFacts?: () => string;
  onSwitchRoleMode?: (mode: string) => void;
  onEndVoiceSession?: () => void;
  isVoiceVerifiedMaster?: () => boolean;
  onOpenVoiceEnrollment?: () => Promise<void>;
}

export const NON_BLOCKING_TOOLS: FunctionDeclaration[] = [
  {
    name: 'save_current_chat',
    description:
      'Saves the entire current conversation (both earlier messages in this session and upcoming messages) into Saved Chats ONLY when the user explicitly asks to save this chat for future continuation.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Clear short title describing the topic/book/task, e.g. "White Nights Book Reading" or "BCA DBMS Study".',
        },
        topic_tags: {
          type: Type.ARRAY,
          description: 'Keywords for finding this chat later (author, book, subject, etc.).',
          items: { type: Type.STRING },
        },
        summary: {
          type: Type.STRING,
          description: '1-2 sentence summary of what was discussed and exact spot where you paused.',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'list_saved_chats',
    description:
      'Lists or searches previously saved chats by keyword/topic. Use only when the user asks about past saved chats or wants to find a previous saved conversation.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Optional topic/book/keyword to filter saved chats, e.g. "books" or "White Nights". Leave empty to list all.',
        },
      },
    },
  },
  {
    name: 'load_saved_chat',
    description:
      'Loads a previously saved conversation back into memory so you can recall exact details and continue right where you left off. Call this immediately whenever the user mentions continuing a past saved topic/book/discussion.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic_query: {
          type: Type.STRING,
          description: 'Topic, book title, author, or keywords from the previous saved discussion, e.g. "White Nights Dostoevsky books".',
        },
        chat_id: {
          type: Type.STRING,
          description: 'Exact saved chat ID if already known from list_saved_chats.',
        },
      },
    },
  },
  {
    name: 'open_youtube_video',
    description:
      'Searches YouTube by song or video title and immediately opens & plays the top matching video directly inside Eve\'s same browser tab player (or reusable YouTube tab). ALWAYS use this when the user asks to open or play a song, music track, or video directly (e.g. "open Kesariya song", "yeh wala gaana open kar do", "play White Nights video"). Use search_youtube instead ONLY when they explicitly ask for links without opening.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Song or video title spoken by the user, e.g. "Tum Hi Ho Arijit Singh" or "White Nights summary".',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_youtube',
    description:
      'Fast non-blocking YouTube search tool. Searches YouTube for videos matching a query and returns direct clickable YouTube links in Async Tasks and Chat WITHOUT auto-opening a player. Use ONLY when the user asks for links without opening.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Search query for YouTube, e.g., "Vinh Giang vocal mastery" or "Black Clover season 2 episode 11".',
        },
        max_results: {
          type: Type.NUMBER,
          description: 'Maximum number of video links to return (1 to 8, default 5).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'run_deep_research_task',
    description:
      'Runs real AI research (with web links when available) and automatically builds a downloadable multi-section PDF study guide. Use this whenever the user asks for university links, previous year papers, placement prep lists, or multi-subject breakdowns. Runs in the background so you keep talking.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: {
          type: Type.STRING,
          description:
            'Detailed research request including any specific university, subjects, number of subjects to separate, exam years, or placement focus.',
        },
        depth: {
          type: Type.STRING,
          description: '"standard" or "deep" (use "deep" for multi-subject guides or 5-year paper research).',
        },
        create_pdf: {
          type: Type.BOOLEAN,
          description: 'Defaults to true. Generates a downloadable PDF with separated sections and links.',
        },
        announce_immediately: {
          type: Type.BOOLEAN,
          description: 'If true, interrupt current speech when ready; otherwise wait until idle.',
        },
      },
      required: ['topic'],
    },
  },
  {
    name: 'generate_study_pdf',
    description:
      'Generates a clean, formatted downloadable PDF document with separate sections (for example, 6 separate subjects) and clickable resource links. Runs asynchronously in the background and renders a Download PDF button directly in the UI.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Main title of the PDF document.',
        },
        subtitle: {
          type: Type.STRING,
          description: 'Short subtitle, e.g., university or placement track.',
        },
        sections: {
          type: Type.ARRAY,
          description: 'Ordered sections—create one section per subject or topic.',
          items: {
            type: Type.OBJECT,
            properties: {
              heading: { type: Type.STRING },
              content: { type: Type.STRING },
              repeatedTopics: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              repeatedQuestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              studySteps: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              bullets: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              links: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    url: { type: Type.STRING },
                  },
                },
              },
            },
            required: ['heading'],
          },
        },
        links: {
          type: Type.ARRAY,
          description: 'Top-level clickable reference links to include in the PDF and chat.',
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              url: { type: Type.STRING },
            },
          },
        },
      },
      required: ['title', 'sections'],
    },
  },
  {
    name: 'fetch_weather_forecast',
    description:
      'Asynchronously fetches current weather and a 3-day forecast for a city or location. Runs in the background so you can keep talking with the user while it loads.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        location: {
          type: Type.STRING,
          description: 'City or place name, e.g. "Tokyo", "London", or "Delhi".',
        },
        urgency: {
          type: Type.STRING,
          description:
            'Use "immediate" only if the user wants to be interrupted right away; otherwise "normal".',
        },
      },
      required: ['location'],
    },
  },
  {
    name: 'schedule_reminder_timer',
    description:
      'Starts a non-blocking countdown timer in the background. When it finishes, it interrupts and prompts you to notify the user.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        seconds: {
          type: Type.NUMBER,
          description: 'Countdown duration in seconds (1 to 120).',
        },
        label: {
          type: Type.STRING,
          description: 'Short description of the reminder.',
        },
      },
      required: ['seconds', 'label'],
    },
  },
  {
    name: 'log_session_note',
    description:
      'Silently saves a note or action item to the user scratchpad without interrupting conversation.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Short title for the note.',
        },
        content: {
          type: Type.STRING,
          description: 'Note body or action item.',
        },
        priority: {
          type: Type.STRING,
          description: '"low", "normal", or "high".',
        },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'create_reminder',
    description:
      'Schedules a persistent dashboard pop-up notification AND optional Gmail email alert for future events, anime episodes (e.g. Black Clover S2), post-Dec-31 news checks, or skill practice.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Short clear reminder headline.',
        },
        message: {
          type: Type.STRING,
          description: 'Full reminder message or news summary.',
        },
        category: {
          type: Type.STRING,
          description: '"anime", "news", "skill", "study", or "general".',
        },
        remind_at: {
          type: Type.STRING,
          description: 'ISO date/time string or relative time like "2026-12-31 18:00:00" or "+7 days". Defaults to now if omitted.',
        },
        repeat_rule: {
          type: Type.STRING,
          description: '"once", "daily", or "weekly".',
        },
        notify_email: {
          type: Type.BOOLEAN,
          description: 'True to also email the user via Gmail when due.',
        },
      },
      required: ['title', 'message'],
    },
  },
  {
    name: 'remember_active_task',
    description:
      'Silently records the current work or task the user gave you (such as reading a specific book, preparing a subject, explaining a topic, or searching links) so you always remember the exact last task asked even after reconnects or refreshes.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Concise task name, e.g. "Read White Nights line by line" or "Explain Bertrand Russell quote".',
        },
        summary: {
          type: Type.STRING,
          description: 'Short factual note of what the user asked you to do (never include personal names like Kirti).',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'fetch_trending_news',
    description:
      'Fetches live, current trending news headlines and major viral/breaking stories across India, World, Khurja / Bulandshahr / Uttar Pradesh, or any custom news topic. Use this whenever the user asks for news updates, viral cases, or agrees to hear today\'s top highlights.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        scope: {
          type: Type.STRING,
          description: '"all" (India + World + Khurja/UP), "india", "world", "local" (Khurja/Bulandshahr/UP), or "topic".',
        },
        query: {
          type: Type.STRING,
          description: 'Optional specific news query (e.g., "dowry case news India", "Khurja news", "Delhi news").',
        },
        max_results: {
          type: Type.NUMBER,
          description: 'Maximum number of headlines to return (1 to 10, default 6).',
        },
      },
    },
  },
  {
    name: 'get_current_time',
    description:
      'Returns the exact current local Indian Standard Time (Asia/Kolkata, IST), readable date, and friendly morning/evening phrasing. ALWAYS call this when asked for the current time or date; NEVER report UTC.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_last_tasks',
    description:
      'Retrieves the most recent tasks or work items the user asked you to perform across recent sessions. Call this whenever anyone asks what the last task or last work was.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'search_internal_history',
    description:
      'Searches Eve\'s private internal working history (uploaded files, screenshots, PDFs, earlier work sessions with exact IST times like "4:30 PM", "BCA syllabus", "CCSU") without modifying visible Saved Chats. Use whenever the user asks what happened earlier today (e.g., "4:30 baje hum kya kar rahe the?") or references an earlier uploaded file.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Optional time or topic keyword such as "4:30", "syllabus", "CCSU", "image", or leave empty for newest logs.',
        },
      },
    },
  },
  {
    name: 'create_visual_image',
    description:
      'Creates a visual image, labeled diagram, flowchart, chart, map, mind map, or visual concept example from the user\'s prompt/direction and opens it in Eve\'s interactive Visual Studio card with Save PNG download.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        prompt: {
          type: Type.STRING,
          description: 'Detailed prompt and visual direction describing what to create or illustrate.',
        },
        mode: {
          type: Type.STRING,
          description: '"image" (pictures/scenes), "diagram", "flowchart", "chart" (graphs/data comparison), "map" (geographic/route/spatial map), "mindmap", or "concept".',
        },
        style: {
          type: Type.STRING,
          description: 'Optional art/visual direction such as "minimal dark gold", "colorful whiteboard", or "clean textbook diagram".',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'switch_role_mode',
    description:
      'Switches Eve\'s active conversational Role Mode mid-conversation when the user asks to change modes ("Assistant mode", "YouTube Teacher mode", "Guider mode", "Researcher mode", "Friend mode", "Visual Creator mode", "Interview/Skill Coach mode", or "All-in-One mode").',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        mode: {
          type: Type.STRING,
          description: 'One of: "all_in_one", "assistant", "teacher", "guider", "researcher", "friend", "creator", "coach".',
        },
      },
      required: ['mode'],
    },
  },
  {
    name: 'create_explainer_lesson',
    description:
      'Builds an interactive 5-scene YouTube-teacher style whiteboard explainer lesson (drawn SVG diagrams + board notes + step-by-step script) for a topic, ideal when the user wants an explainer video or step-by-step drawn teaching for a newbie.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: {
          type: Type.STRING,
          description: 'Topic to teach visually step by step (for example, "How Recursion Works" or "OSI 7 Layers").',
        },
        level: {
          type: Type.STRING,
          description: '"newbie" or "intermediate" (default "newbie").',
        },
      },
      required: ['topic'],
    },
  },
  {
    name: 'end_voice_session',
    description:
      'Ends / closes the active live voice session and puts Eve back into wake-word standby when the user speaks a voice close phrase (e.g., "Close Eve", "Bye Eve", "Sleep Eve", "Stop Eve", "Goodbye Eve", or "Band karo Eve").',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        reason: {
          type: Type.STRING,
          description: 'Close phrase or reason spoken by the user.',
        },
      },
    },
  },
  {
    name: 'teach_japanese_card',
    description:
      'Opens an interactive side-by-side English + Japanese beginner study card showing Japanese script (Hiragana/Katakana/phrases), Romaji pronunciation, exact English meaning, and step-by-step writing stroke guide. Use whenever in Japanese Tutor mode or teaching Japanese alphabets, words, or dialogues.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Lesson card title, e.g. "Hiragana Vowels (あ い う え お)" or "Daily Polite Greetings".',
        },
        mode: {
          type: Type.STRING,
          description: '"alphabet", "word", or "conversation".',
        },
        tip: {
          type: Type.STRING,
          description: 'Short helpful beginner memory or pronunciation tip.',
        },
        items: {
          type: Type.ARRAY,
          description: 'List of 1 to 6 Japanese items with English meaning, Romaji, and writing instructions.',
          items: {
            type: Type.OBJECT,
            properties: {
              japanese: { type: Type.STRING, description: 'Japanese characters or sentence (e.g. あ or こんにちは).' },
              romaji: { type: Type.STRING, description: 'Pronunciation in English letters (e.g. a, konnichiwa).' },
              english: { type: Type.STRING, description: 'Exact English meaning.' },
              writingGuide: { type: Type.STRING, description: 'Step-by-step how to write strokes (for alphabets/kanji) or usage note.' },
              strokeCount: { type: Type.NUMBER, description: 'Number of strokes if an alphabet/kanji.' },
              kind: { type: Type.STRING, description: '"hiragana", "katakana", "kanji", "word", or "phrase".' },
            },
            required: ['japanese', 'romaji', 'english'],
          },
        },
      },
      required: ['title', 'items'],
    },
  },
  {
    name: 'start_debate_arena',
    description:
      'Launches or continues an interactive Debate Arena round on ANY topic (technical, philosophical, or "Who knows the user/Kirti better?") pitting Eve against a challenger AI (like ChatGPT Voice) with scored rebuttals and verdict.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: {
          type: Type.STRING,
          description: 'The debate topic (e.g. "Who knows Kirti better: Eve vs ChatGPT?" or "AI vs Human Teachers").',
        },
        opponent_name: {
          type: Type.STRING,
          description: 'Optional challenger name (defaults to "ChatGPT Voice").',
        },
        user_stance: {
          type: Type.STRING,
          description: 'Optional angle or challenge requested by the user.',
        },
      },
      required: ['topic'],
    },
  },
  {
    name: 'open_voice_enrollment',
    description:
      'Opens the private Voice ID enrollment window ONLY when the speaker is ALREADY voice-verified as Master AND explicitly asks to open Voice ID / re-record their voice. NEVER call this for unverified or guest speakers.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        reason: {
          type: Type.STRING,
          description: 'Brief reason the verified Master asked to open Voice ID.',
        },
      },
    },
  },
];

export function determineScheduling(
  toolName: string,
  args: Record<string, unknown>,
): FunctionResponseScheduling {
  switch (toolName) {
    case 'save_current_chat':
    case 'list_saved_chats':
    case 'load_saved_chat':
    case 'get_last_tasks':
    case 'search_internal_history':
    case 'get_current_time':
    case 'fetch_trending_news':
    case 'open_voice_enrollment':
    case 'open_youtube_video':
    case 'search_youtube':
    case 'create_visual_image':
    case 'create_explainer_lesson':
    case 'teach_japanese_card':
    case 'start_debate_arena':
    case 'switch_role_mode':
    case 'end_voice_session':
      return FunctionResponseScheduling.WHEN_IDLE;
    case 'schedule_reminder_timer':
      return FunctionResponseScheduling.INTERRUPT;
    case 'log_session_note':
    case 'remember_active_task':
      return FunctionResponseScheduling.SILENT;
    case 'create_reminder':
      return FunctionResponseScheduling.WHEN_IDLE;
    case 'generate_study_pdf':
      return FunctionResponseScheduling.WHEN_IDLE;
    case 'fetch_weather_forecast':
      return args.urgency === 'immediate'
        ? FunctionResponseScheduling.INTERRUPT
        : FunctionResponseScheduling.WHEN_IDLE;
    case 'run_deep_research_task':
      return args.announce_immediately === true
        ? FunctionResponseScheduling.INTERRUPT
        : FunctionResponseScheduling.WHEN_IDLE;
    default:
      return FunctionResponseScheduling.WHEN_IDLE;
  }
}

export async function executeNonBlockingTool(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  handlers: ToolExecutionHandlers = {},
  useSearch = false,
): Promise<Record<string, unknown>> {
  switch (name) {
    case 'save_current_chat': {
      const title = String(args.title ?? 'Saved Conversation').trim() || 'Saved Conversation';
      const topicTags = Array.isArray(args.topic_tags)
        ? args.topic_tags.map((t) => String(t).trim()).filter(Boolean)
        : [];
      const summary = String(args.summary ?? '').trim();

      if (!handlers.onSaveCurrentChat) {
        throw new Error('Saved chat handler is not ready.');
      }

      const saved = await handlers.onSaveCurrentChat({ title, topicTags, summary });
      return {
        saved: true,
        chat: saved,
        message: `Saved entire conversation as "${saved.title}" (${saved.messageCount} messages). Future messages in this session will also continue saving automatically.`,
      };
    }

    case 'list_saved_chats': {
      const query = String(args.query ?? '').trim();
      const url = query ? `/api/saved-chats?q=${encodeURIComponent(query)}` : '/api/saved-chats';
      const res = await apiFetch(url, { signal });
      if (!res.ok) {
        throw new Error(`Unable to list saved chats (${res.status})`);
      }
      return await parseJsonResponse<Record<string, unknown>>(res);
    }

    case 'load_saved_chat': {
      const chatId = typeof args.chat_id === 'string' ? args.chat_id.trim() : undefined;
      const topicQuery = typeof args.topic_query === 'string' ? args.topic_query.trim() : undefined;

      if (!handlers.onLoadSavedChat) {
        throw new Error('Load saved chat handler is not ready.');
      }

      const loaded = await handlers.onLoadSavedChat({ chatId, topicQuery });
      if (!loaded.found || !loaded.chat) {
        return {
          found: false,
          message: loaded.message || 'No matching saved chat found.',
          availableChats: loaded.availableChats ?? [],
        };
      }

      return {
        found: true,
        chatId: loaded.chat.id,
        title: loaded.chat.title,
        summary: loaded.chat.summary,
        lastBookmark: loaded.chat.lastBookmark || '',
        messageCount: loaded.chat.messages.length,
        recentTurns: loaded.chat.messages.slice(-16).map((m) => ({
          role: m.role,
          text: m.text,
        })),
        instruction:
          'You now have the full saved chat and exact stopping bookmark ("lastBookmark") loaded in memory. Immediately tell the user cleanly where you both left off (quote the exact stopping line or step), confirm whether to continue right from the next line, and ALWAYS speak using masculine Hindi/Hinglish verbs ("मैं बताता हूँ", "चलो आगे पढ़ते हैं").',
      };
    }

    case 'open_voice_enrollment': {
      if (!handlers.isVoiceVerifiedMaster?.()) {
        throw new Error(
          'Access denied: Voice ID can only be opened after the Master voice is confirmed.',
        );
      }
      await handlers.onOpenVoiceEnrollment?.();
      return {
        opened: true,
        message: 'Voice ID enrollment window is now open for the verified Master.',
      };
    }

    case 'remember_active_task': {
      const title = String(args.title ?? '').trim();
      const summary = String(args.summary ?? '').trim();
      if (!title) {
        throw new Error('Task title is required.');
      }
      const recorded = await handlers.onRecordTask?.({
        tool: 'user_task',
        title,
        summary,
        status: 'completed',
      });
      return {
        recorded: true,
        task: recorded,
      };
    }

    case 'get_last_tasks': {
      const res = await apiFetch('/api/tools/history', { signal });
      if (!res.ok) {
        throw new Error(`Unable to fetch task history (${res.status})`);
      }
      const data = await parseJsonResponse<{ tasks?: TaskHistoryItem[] }>(res);
      const tasks = data.tasks ?? [];
      return {
        count: tasks.length,
        lastTask: tasks[0] ?? null,
        recentTasks: tasks.slice(0, 8),
      };
    }

    case 'search_internal_history': {
      const query = String(args.query ?? '').trim();
      const url = query
        ? `/api/internal-history?q=${encodeURIComponent(query)}&limit=15`
        : '/api/internal-history?limit=15';
      const res = await apiFetch(url, { signal });
      if (!res.ok) {
        throw new Error(`Unable to fetch internal history (${res.status})`);
      }
      const data = await parseJsonResponse<{ items?: InternalHistoryItem[] }>(res);
      return {
        query: query || 'recent',
        count: (data.items ?? []).length,
        items: data.items ?? [],
      };
    }

    case 'open_youtube_video': {
      const query = String(args.query ?? '').trim();
      const res = await apiFetch('/api/tools/youtube', {
        method: 'POST',
        body: JSON.stringify({ query, max_results: 5 }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `YouTube open failed (${res.status})`);
      }
      const data = await parseJsonResponse<{
        query: string;
        searchUrl: string;
        videos?: YouTubeVideoItem[];
        links?: ResourceLink[];
      }>(res);
      const videos = Array.isArray(data.videos) ? data.videos : [];
      const topVideo = videos[0] ?? null;

      handlers.onOpenYouTubeVideo?.({
        query: data.query || query,
        video: topVideo,
        videos,
        searchUrl: data.searchUrl,
      });

      return {
        opened: true,
        query: data.query || query,
        selectedVideo: topVideo,
        videos,
        searchUrl: data.searchUrl,
        links: data.links ?? [],
      };
    }

    case 'search_youtube': {
      const query = String(args.query ?? '').trim();
      const rawMax = Number(args.max_results ?? 5);
      const maxResults = Math.min(Math.max(Number.isFinite(rawMax) ? Math.round(rawMax) : 5, 1), 8);
      const res = await apiFetch('/api/tools/youtube', {
        method: 'POST',
        body: JSON.stringify({ query, max_results: maxResults }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `YouTube search failed (${res.status})`);
      }
      return await parseJsonResponse<Record<string, unknown>>(res);
    }

    case 'run_deep_research_task': {
      const topic = String(args.topic ?? '').trim();
      const depth = args.depth === 'deep' ? 'deep' : 'standard';
      const createPdf = args.create_pdf !== false;
      const res = await apiFetch('/api/tools/research', {
        method: 'POST',
        body: JSON.stringify({ topic, depth, create_pdf: createPdf, use_search: useSearch }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `Research task failed (${res.status})`);
      }
      return await parseJsonResponse<Record<string, unknown>>(res);
    }

    case 'generate_study_pdf': {
      const res = await apiFetch('/api/tools/pdf', {
        method: 'POST',
        body: JSON.stringify({
          title: String(args.title ?? 'Eve Study Guide'),
          subtitle: args.subtitle ? String(args.subtitle) : 'Prepared by Eve',
          sections: Array.isArray(args.sections) ? args.sections : [],
          links: Array.isArray(args.links) ? args.links : [],
        }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `PDF creation failed (${res.status})`);
      }
      const pdf = await parseJsonResponse<PdfAttachment>(res);
      return {
        created: true,
        pdf,
        links: Array.isArray(args.links) ? args.links : [],
        message: `PDF "${pdf.title}" generated and ready for one-click download at ${pdf.downloadUrl}.`,
      };
    }

    case 'fetch_weather_forecast': {
      const location = String(args.location ?? '').trim();
      const res = await apiFetch(`/api/tools/weather?location=${encodeURIComponent(location)}`, {
        signal,
      });
      if (!res.ok) throw new Error(`Weather lookup failed (${res.status})`);
      return await parseJsonResponse<Record<string, unknown>>(res);
    }

    case 'fetch_trending_news': {
      const scope =
        typeof args.scope === 'string' && ['all', 'india', 'world', 'local', 'topic'].includes(args.scope)
          ? args.scope
          : 'all';
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const rawMax = Number(args.max_results ?? 6);
      const maxResults = Math.min(Math.max(Number.isFinite(rawMax) ? Math.round(rawMax) : 6, 1), 10);

      const res = await apiFetch('/api/tools/news', {
        method: 'POST',
        body: JSON.stringify({ scope, query: query || undefined, max_results: maxResults }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `News lookup failed (${res.status})`);
      }
      return await parseJsonResponse<Record<string, unknown>>(res);
    }

    case 'get_current_time': {
      return formatFriendlyIstClock();
    }

    case 'schedule_reminder_timer': {
      const rawSeconds = Number(args.seconds ?? 5);
      const seconds = Math.min(Math.max(Number.isFinite(rawSeconds) ? rawSeconds : 5, 1), 120);
      const label = String(args.label ?? 'Reminder').trim();

      await waitAbortable(seconds * 1000, signal);

      return {
        fired: true,
        label,
        secondsElapsed: seconds,
        firedAt: new Date().toISOString(),
        instruction: `The ${seconds}-second timer for "${label}" just finished. Inform the user gracefully.`,
      };
    }

    case 'log_session_note': {
      const title = String(args.title ?? 'Session Note').trim();
      const content = String(args.content ?? '').trim();
      const priority =
        args.priority === 'high' || args.priority === 'low' ? args.priority : 'normal';

      const res = await apiFetch('/api/tools/notes', {
        method: 'POST',
        body: JSON.stringify({ title, content, priority }),
        signal,
      });
      if (!res.ok) throw new Error(`Failed to save note (${res.status})`);
      const data = await parseJsonResponse<{
        saved: boolean;
        note: SessionNoteItem;
        totalNotes: number;
      }>(res);
      if (data.note) {
        handlers.onNoteSaved?.(data.note);
      }
      return data as unknown as Record<string, unknown>;
    }

    case 'create_reminder': {
      const res = await apiFetch('/api/reminders', {
        method: 'POST',
        body: JSON.stringify({
          title: String(args.title ?? 'Eve Reminder').trim(),
          message: String(args.message ?? '').trim(),
          category:
            typeof args.category === 'string' &&
            ['anime', 'news', 'skill', 'study', 'general'].includes(args.category)
              ? args.category
              : 'general',
          remind_at: typeof args.remind_at === 'string' ? args.remind_at : undefined,
          repeat_rule:
            args.repeat_rule === 'daily' || args.repeat_rule === 'weekly'
              ? args.repeat_rule
              : 'once',
          notify_email: args.notify_email !== false,
          notify_popup: true,
        }),
        signal,
      });
      if (!res.ok) throw new Error(`Failed to schedule reminder (${res.status})`);
      const data = await parseJsonResponse<Record<string, unknown>>(res);
      window.dispatchEvent(new CustomEvent('eve:reminders-updated'));
      return data;
    }

    case 'create_visual_image': {
      const prompt = String(args.prompt ?? '').trim();
      const rawMode = String(args.mode ?? 'image').toLowerCase();
      const mode = ['image', 'diagram', 'flowchart', 'mindmap', 'chart', 'map', 'concept'].includes(rawMode)
        ? rawMode
        : 'image';
      const style = typeof args.style === 'string' ? args.style.trim() : '';

      const res = await apiFetch('/api/tools/visual', {
        method: 'POST',
        body: JSON.stringify({ prompt, mode, style: style || undefined }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `Visual generation failed (${res.status})`);
      }
      const visual = await parseJsonResponse<VisualArtifact>(res);
      handlers.onOpenVisual?.(visual);
      return visual as unknown as Record<string, unknown>;
    }

    case 'create_explainer_lesson': {
      const topic = String(args.topic ?? '').trim();
      const level = args.level === 'intermediate' ? 'intermediate' : 'newbie';

      const res = await apiFetch('/api/tools/explainer', {
        method: 'POST',
        body: JSON.stringify({ topic, level }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `Explainer generation failed (${res.status})`);
      }
      const lesson = await parseJsonResponse<ExplainerLesson>(res);
      handlers.onOpenExplainer?.(lesson);
      return lesson as unknown as Record<string, unknown>;
    }

    case 'teach_japanese_card': {
      const title = String(args.title ?? 'Japanese Practice').trim();
      const rawMode = String(args.mode ?? 'word').toLowerCase();
      const mode: 'alphabet' | 'word' | 'conversation' =
        rawMode === 'alphabet' || rawMode === 'conversation' ? rawMode : 'word';
      const rawItems = Array.isArray(args.items) ? args.items : [];
      const items: JapaneseLessonItem[] = rawItems
        .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
        .slice(0, 8)
        .map((it) => ({
          japanese: String(it.japanese ?? '').trim(),
          romaji: String(it.romaji ?? '').trim(),
          english: String(it.english ?? '').trim(),
          writingGuide: it.writingGuide ? String(it.writingGuide).trim() : undefined,
          strokeCount: typeof it.strokeCount === 'number' ? it.strokeCount : undefined,
          kind:
            typeof it.kind === 'string' &&
            ['hiragana', 'katakana', 'kanji', 'word', 'phrase'].includes(it.kind)
              ? (it.kind as JapaneseLessonItem['kind'])
              : undefined,
        }))
        .filter((it) => it.japanese || it.english);

      const card: JapaneseLessonCard = {
        id: `jp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title,
        mode,
        items,
        tip: args.tip ? String(args.tip).trim() : undefined,
      };
      handlers.onOpenJapaneseCard?.(card);
      return card as unknown as Record<string, unknown>;
    }

    case 'start_debate_arena': {
      const topic = String(args.topic ?? 'Who is the smarter AI partner?').trim();
      const opponentName = String(args.opponent_name ?? 'ChatGPT Voice').trim() || 'ChatGPT Voice';
      const userStance = typeof args.user_stance === 'string' ? args.user_stance.trim() : '';
      const userFacts = handlers.getSafeDebateProfileFacts?.() ?? '';

      const res = await apiFetch('/api/tools/debate', {
        method: 'POST',
        body: JSON.stringify({
          topic,
          opponent_name: opponentName,
          user_stance: userStance || undefined,
          user_facts: userFacts || undefined,
          round_number: 1,
        }),
        signal,
      });
      if (!res.ok) {
        const errData = await parseJsonResponse<{ error?: string }>(res).catch(() => ({} as { error?: string }));
        throw new Error(errData.error || `Debate round failed (${res.status})`);
      }
      const round = await parseJsonResponse<DebateRoundRecord>(res);
      handlers.onOpenDebateRound?.(round);
      return round as unknown as Record<string, unknown>;
    }

    case 'switch_role_mode': {
      const raw = String(args.mode ?? 'all_in_one').toLowerCase().trim();
      const valid = ['all_in_one', 'assistant', 'teacher', 'guider', 'researcher', 'friend', 'creator', 'coach', 'debater'];
      const mode = valid.includes(raw) ? raw : 'all_in_one';
      handlers.onSwitchRoleMode?.(mode);
      return {
        switched: true,
        mode,
        instruction: `Confirm warmly in 1 short sentence that you have switched to ${mode.replace('_', '-')} mode and respond in that role from now on.`,
      };
    }

    case 'end_voice_session': {
      handlers.onEndVoiceSession?.();
      return {
        closing: true,
        instruction: 'Say a super brief 1-sentence warm goodbye ("Bye, milte hain!" or "Close ho raha hoon, phir bula lena!") as the voice session closes.',
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Tool call cancelled', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Tool call cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function formatFriendlyIstClock(date = new Date()): {
  time12: string;
  friendlyHindiTime: string;
  dateReadable: string;
  periodOfDay: string;
  timezone: string;
} {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hour24Parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    hour12: false,
  }).formatToParts(date);
  const hour24 = Number(hour24Parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;

  const hour12 = get('hour');
  const minute = get('minute');
  const dayPeriod = get('dayPeriod').toUpperCase();
  const time12 = `${hour12}:${minute} ${dayPeriod}`;
  const dateReadable = `${get('weekday')}, ${get('day')} ${get('month')} ${get('year')}`;

  const periodOfDay =
    hour24 >= 4 && hour24 < 12
      ? 'morning'
      : hour24 >= 12 && hour24 < 17
        ? 'afternoon'
        : hour24 >= 17 && hour24 < 21
          ? 'evening'
          : 'night';

  const hindiPeriod =
    hour24 >= 4 && hour24 < 12
      ? 'सुबह'
      : hour24 >= 12 && hour24 < 17
        ? 'दोपहर'
        : hour24 >= 17 && hour24 < 21
          ? 'शाम'
          : 'रात';

  const minNum = Number(minute);
  const friendlyHindiTime =
    minNum === 0
      ? `${hindiPeriod} के ${hour12} बज रहे हैं`
      : `${hindiPeriod} के ${hour12} बजकर ${minNum} मिनट हो रहे हैं`;

  return {
    time12,
    friendlyHindiTime,
    dateReadable,
    periodOfDay,
    timezone: 'Asia/Kolkata (IST)',
  };
}
