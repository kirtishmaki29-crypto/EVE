<?php

namespace App\Http\Controllers;

use App\Models\ChatMessage;
use App\Support\SafeError;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Throwable;

class ChatController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (is_int($user['id'])) {
            try {
                $messages = ChatMessage::where('user_id', $user['id'])
                    ->orderBy('id')
                    ->limit(80)
                    ->get()
                    ->map(fn (ChatMessage $m) => [
                        'id' => 'db_'.$m->id,
                        'role' => $m->role,
                        'text' => $m->content,
                        'interrupted' => (bool) $m->interrupted,
                        'timestamp' => ($m->created_at?->getTimestamp() ?? time()) * 1000,
                    ])
                    ->all();

                return response()->json(['messages' => $messages]);
            } catch (Throwable) {
                // Fall back to local JSON if MySQL is offline
            }
        }

        return response()->json(['messages' => $this->readLocal((string) $user['id'])]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'role' => ['required', 'in:user,model'],
            'text' => ['required', 'string'],
            'interrupted' => ['sometimes', 'boolean'],
        ]);

        $text = trim($data['text']);
        if ($text === '') {
            return response()->json(['saved' => false]);
        }

        $interrupted = (bool) ($data['interrupted'] ?? false);

        if (is_int($user['id'])) {
            try {
                $record = ChatMessage::create([
                    'user_id' => $user['id'],
                    'role' => $data['role'],
                    'content' => $text,
                    'interrupted' => $interrupted,
                ]);

                return response()->json([
                    'saved' => true,
                    'id' => 'db_'.$record->id,
                ]);
            } catch (Throwable) {
                // Fall back to local JSON if MySQL is offline
            }
        }

        $messages = $this->readLocal((string) $user['id']);
        $id = 'local_'.bin2hex(random_bytes(5));
        $messages[] = [
            'id' => $id,
            'role' => $data['role'],
            'text' => $text,
            'interrupted' => $interrupted,
            'timestamp' => (int) (microtime(true) * 1000),
        ];
        if (count($messages) > 80) {
            $messages = array_slice($messages, -80);
        }
        Storage::disk('local')->put($this->localPath((string) $user['id']), json_encode($messages));

        return response()->json(['saved' => true, 'id' => $id]);
    }

    public function clear(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (is_int($user['id'])) {
            try {
                ChatMessage::where('user_id', $user['id'])->delete();
                return response()->json(['cleared' => true]);
            } catch (Throwable) {
                // Fall back to local JSON if MySQL is offline
            }
        }

        Storage::disk('local')->delete($this->localPath((string) $user['id']));

        return response()->json(['cleared' => true]);
    }

    public function respondText(Request $request): JsonResponse
    {
        @set_time_limit(90);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'message' => ['required', 'string', 'max:20000'],
            'history' => ['nullable', 'array', 'max:40'],
            'history.*.role' => ['required_with:history', 'in:user,model'],
            'history.*.text' => ['required_with:history', 'string', 'max:12000'],
            'system_instruction' => ['nullable', 'string', 'max:24000'],
            'tool_results' => ['nullable', 'array', 'max:10'],
        ]);

        $apiKey = trim((string) config('services.gemini.api_key'));
        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json(['error' => 'GEMINI_API_KEY is not configured in .env.'], 400);
        }

        $contents = [];
        foreach (($data['history'] ?? []) as $turn) {
            $txt = trim((string) ($turn['text'] ?? ''));
            if ($txt === '') {
                continue;
            }
            $contents[] = [
                'role' => $turn['role'] === 'model' ? 'model' : 'user',
                'parts' => [['text' => $txt]],
            ];
        }

        $userMsg = trim((string) $data['message']);
        $contents[] = [
            'role' => 'user',
            'parts' => [['text' => $userMsg]],
        ];

        $toolResults = $data['tool_results'] ?? [];
        if (is_array($toolResults) && count($toolResults) > 0) {
            $callParts = [];
            $respParts = [];
            foreach ($toolResults as $tr) {
                if (! is_array($tr) || empty($tr['name'])) {
                    continue;
                }
                $name = (string) $tr['name'];
                $args = is_array($tr['args'] ?? null) ? $tr['args'] : [];
                $output = is_array($tr['output'] ?? null) ? $tr['output'] : ['result' => $tr['output'] ?? null];
                $callParts[] = ['functionCall' => ['name' => $name, 'args' => (object) $args]];
                $respParts[] = ['functionResponse' => ['name' => $name, 'response' => ['output' => $output]]];
            }
            if (count($callParts) > 0) {
                $contents[] = ['role' => 'model', 'parts' => $callParts];
                $contents[] = ['role' => 'user', 'parts' => $respParts];
            }
        }

        $payload = [
            'contents' => $contents,
            'tools' => [['functionDeclarations' => $this->textChatDeclarations()]],
        ];

        $sys = trim((string) ($data['system_instruction'] ?? ''));
        if ($sys !== '') {
            $payload['systemInstruction'] = ['parts' => [['text' => $sys]]];
        }

        $models = ['gemini-3-flash-preview', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'];
        $lastError = 'Gemini text worker is temporarily busy. Please try again in a moment.';

        foreach ($models as $model) {
            for ($attempt = 0; $attempt < 2; $attempt++) {
                try {
                    $url = "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key=".urlencode($apiKey);
                    $res = Http::withHeaders(['Content-Type' => 'application/json'])
                        ->connectTimeout(5)
                        ->timeout(25)
                        ->post($url, $payload);

                    if ($res->successful()) {
                        $body = $res->json() ?? [];
                        $parts = $body['candidates'][0]['content']['parts'] ?? [];
                        $replyParts = [];
                        $toolCalls = [];

                        foreach ($parts as $idx => $part) {
                            if (isset($part['text']) && is_string($part['text'])) {
                                $replyParts[] = $part['text'];
                            }
                            if (isset($part['functionCall']) && is_array($part['functionCall'])) {
                                $fc = $part['functionCall'];
                                $toolCalls[] = [
                                    'id' => 'txt_call_'.bin2hex(random_bytes(4)).'_'.$idx,
                                    'name' => (string) ($fc['name'] ?? ''),
                                    'args' => is_array($fc['args'] ?? null) ? $fc['args'] : [],
                                ];
                            }
                        }

                        return response()->json([
                            'replyText' => trim(implode("\n", $replyParts)),
                            'toolCalls' => $toolCalls,
                            'model' => $model,
                        ]);
                    }

                    $status = $res->status();
                    $errMsg = (string) ($res->json('error.message') ?? $res->body());
                    $lastError = $errMsg !== '' ? mb_substr($errMsg, 0, 220) : "HTTP {$status}";
                    Log::warning('Text chat Gemini attempt failed', [
                        'model' => $model,
                        'attempt' => $attempt + 1,
                        'status' => $status,
                        'error' => $lastError,
                    ]);

                    if ($status === 503 && $attempt === 0) {
                        usleep(350000);
                        continue;
                    }
                    break;
                } catch (Throwable $e) {
                    $lastError = $e->getMessage();
                    Log::warning('Text chat Gemini exception', ['model' => $model, 'error' => $lastError]);
                    break;
                }
            }
        }

        return response()->json([
            'error' => SafeError::userMessage($lastError, 'Eve text chat is momentarily busy — please retry in a few seconds.'),
        ], 503);
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function textChatDeclarations(): array
    {
        $obj = fn (array $props, array $req = []): array => array_filter([
            'type' => 'OBJECT',
            'properties' => (object) $props,
            'required' => $req ?: null,
        ]);

        return [
            [
                'name' => 'create_visual_image',
                'description' => 'Creates a visual image, labeled diagram, flowchart, chart, map, mind map, or concept visual and opens it in Visual Studio.',
                'parameters' => $obj([
                    'prompt' => ['type' => 'STRING'],
                    'mode' => ['type' => 'STRING', 'description' => 'image, diagram, flowchart, chart, map, mindmap, or concept'],
                    'style' => ['type' => 'STRING'],
                ], ['prompt']),
            ],
            [
                'name' => 'create_explainer_lesson',
                'description' => 'Creates a 5-scene YouTube-teacher whiteboard visual explainer lesson for a topic.',
                'parameters' => $obj([
                    'topic' => ['type' => 'STRING'],
                    'level' => ['type' => 'STRING'],
                ], ['topic']),
            ],
            [
                'name' => 'run_deep_research_task',
                'description' => 'Runs deep research and optionally creates a downloadable study PDF report with repeated exam topics & links.',
                'parameters' => $obj([
                    'topic' => ['type' => 'STRING'],
                    'depth' => ['type' => 'STRING'],
                    'create_pdf' => ['type' => 'BOOLEAN'],
                ], ['topic']),
            ],
            [
                'name' => 'generate_study_pdf',
                'description' => 'Generates a structured downloadable study guide PDF directly.',
                'parameters' => $obj([
                    'title' => ['type' => 'STRING'],
                    'subtitle' => ['type' => 'STRING'],
                    'sections' => ['type' => 'ARRAY', 'items' => ['type' => 'OBJECT']],
                ], ['title', 'sections']),
            ],
            [
                'name' => 'open_youtube_video',
                'description' => 'Searches YouTube and opens/plays the top matching song or video in Eve player.',
                'parameters' => $obj(['query' => ['type' => 'STRING']], ['query']),
            ],
            [
                'name' => 'search_youtube',
                'description' => 'Searches YouTube and returns clickable video links.',
                'parameters' => $obj([
                    'query' => ['type' => 'STRING'],
                    'max_results' => ['type' => 'NUMBER'],
                ], ['query']),
            ],
            [
                'name' => 'fetch_weather_forecast',
                'description' => 'Gets current weather and 3-day forecast for a city/town.',
                'parameters' => $obj(['location' => ['type' => 'STRING']], ['location']),
            ],
            [
                'name' => 'fetch_trending_news',
                'description' => 'Fetches latest trending news for India, World, Khurja/UP, or a specific topic.',
                'parameters' => $obj([
                    'scope' => ['type' => 'STRING'],
                    'query' => ['type' => 'STRING'],
                ]),
            ],
            [
                'name' => 'get_current_time',
                'description' => 'Returns current Indian Standard Time (IST).',
                'parameters' => $obj([]),
            ],
            [
                'name' => 'get_last_tasks',
                'description' => 'Fetches recent remembered tasks across sessions.',
                'parameters' => $obj([]),
            ],
            [
                'name' => 'search_internal_history',
                'description' => 'Searches older internal working history logs (PDFs, uploads, timestamps).',
                'parameters' => $obj(['query' => ['type' => 'STRING']]),
            ],
            [
                'name' => 'remember_active_task',
                'description' => 'Saves ongoing task / exact stopping line across sessions.',
                'parameters' => $obj([
                    'title' => ['type' => 'STRING'],
                    'summary' => ['type' => 'STRING'],
                ], ['title', 'summary']),
            ],
            [
                'name' => 'load_saved_chat',
                'description' => 'Loads a previously saved chat conversation by topic or id.',
                'parameters' => $obj([
                    'topic_query' => ['type' => 'STRING'],
                    'chat_id' => ['type' => 'STRING'],
                ]),
            ],
            [
                'name' => 'save_current_chat',
                'description' => 'Saves the current chat ONLY when user explicitly asks.',
                'parameters' => $obj([
                    'title' => ['type' => 'STRING'],
                    'summary' => ['type' => 'STRING'],
                ], ['title']),
            ],
            [
                'name' => 'log_session_note',
                'description' => 'Silently logs a note to Notes panel.',
                'parameters' => $obj([
                    'title' => ['type' => 'STRING'],
                    'content' => ['type' => 'STRING'],
                    'priority' => ['type' => 'STRING'],
                ], ['title', 'content']),
            ],
            [
                'name' => 'create_reminder',
                'description' => 'Schedules a reminder/email alert.',
                'parameters' => $obj([
                    'title' => ['type' => 'STRING'],
                    'message' => ['type' => 'STRING'],
                    'category' => ['type' => 'STRING'],
                    'remind_at' => ['type' => 'STRING'],
                ], ['title', 'message']),
            ],
            [
                'name' => 'switch_role_mode',
                'description' => 'Switches Eve active Role Mode (all_in_one, assistant, teacher, guider, researcher, friend, creator, coach, debater).',
                'parameters' => $obj(['mode' => ['type' => 'STRING']], ['mode']),
            ],
            [
                'name' => 'start_debate_arena',
                'description' => 'Starts an interactive scored AI-vs-AI Debate Arena round (Eve vs ChatGPT Voice or any challenger) on any topic including personal knowledge debates.',
                'parameters' => $obj([
                    'topic' => ['type' => 'STRING'],
                    'opponent_name' => ['type' => 'STRING'],
                    'user_stance' => ['type' => 'STRING'],
                ], ['topic']),
            ],
            [
                'name' => 'teach_japanese_card',
                'description' => 'Opens a side-by-side English + Japanese beginner study card with Romaji, meaning, and stroke writing guide.',
                'parameters' => $obj([
                    'title' => ['type' => 'STRING'],
                    'mode' => ['type' => 'STRING'],
                    'tip' => ['type' => 'STRING'],
                    'items' => [
                        'type' => 'ARRAY',
                        'items' => [
                            'type' => 'OBJECT',
                            'properties' => [
                                'japanese' => ['type' => 'STRING'],
                                'romaji' => ['type' => 'STRING'],
                                'english' => ['type' => 'STRING'],
                                'writingGuide' => ['type' => 'STRING'],
                                'strokeCount' => ['type' => 'NUMBER'],
                                'kind' => ['type' => 'STRING'],
                            ],
                        ],
                    ],
                ], ['title', 'items']),
            ],
            [
                'name' => 'end_voice_session',
                'description' => 'Ends the active live voice session cleanly when user says a close phrase.',
                'parameters' => $obj(['reason' => ['type' => 'STRING']]),
            ],
        ];
    }

    private function localPath(string $userId): string
    {
        $safe = preg_replace('/[^a-zA-Z0-9_-]/', '_', $userId);
        return "kia_chat_{$safe}.json";
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function readLocal(string $userId): array
    {
        $path = $this->localPath($userId);
        if (! Storage::disk('local')->exists($path)) {
            return [];
        }
        $decoded = json_decode((string) Storage::disk('local')->get($path), true);
        return is_array($decoded) ? $decoded : [];
    }
}
