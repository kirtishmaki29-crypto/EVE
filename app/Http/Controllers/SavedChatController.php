<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class SavedChatController extends Controller
{
    /**
     * List saved chats for the authenticated user, optionally filtered by keyword.
     */
    public function index(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $chats = $this->readSavedChats($user);
        $query = trim((string) $request->query('q', ''));

        if ($query !== '') {
            $scored = [];
            foreach ($chats as $chat) {
                $score = $this->scoreChatMatch($chat, $query);
                if ($score > 0) {
                    $scored[] = ['score' => $score, 'chat' => $chat];
                }
            }
            usort($scored, fn (array $a, array $b): int => $b['score'] <=> $a['score']);
            $chats = array_map(fn (array $item): array => $item['chat'], $scored);
        }

        $summaries = array_map(fn (array $chat): array => $this->toSummary($chat), $chats);

        return response()->json([
            'chats' => array_values($summaries),
        ]);
    }

    /**
     * Create a new saved chat or update an existing saved chat owned by the user.
     */
    public function store(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'chat_id' => ['nullable', 'string', 'max:80'],
            'title' => ['required', 'string', 'max:160'],
            'topic_tags' => ['nullable', 'array', 'max:12'],
            'topic_tags.*' => ['string', 'max:60'],
            'summary' => ['nullable', 'string', 'max:1200'],
            'messages' => ['required', 'array', 'min:1', 'max:250'],
            'messages.*.role' => ['required', 'in:user,model'],
            'messages.*.text' => ['required', 'string', 'max:12000'],
            'messages.*.interrupted' => ['sometimes', 'boolean'],
            'messages.*.timestamp' => ['sometimes', 'numeric'],
        ]);

        $chats = $this->readSavedChats($user);
        $nowIso = now()->toIso8601String();
        $cleanMessages = $this->normalizeMessages($data['messages']);

        if (count($cleanMessages) === 0) {
            return response()->json(['error' => 'At least one non-empty message is required to save a chat.'], 422);
        }

        $cleanTags = array_values(array_unique(array_filter(array_map(
            fn (string $tag): string => trim($tag),
            $data['topic_tags'] ?? [],
        ), fn (string $tag): bool => $tag !== '')));

        $requestedId = trim((string) ($data['chat_id'] ?? ''));
        $updatedIndex = null;

        if ($requestedId !== '') {
            foreach ($chats as $idx => $existing) {
                if (($existing['id'] ?? '') === $requestedId) {
                    $updatedIndex = $idx;
                    break;
                }
            }
        }

        $summaryText = trim((string) ($data['summary'] ?? ''));
        if ($summaryText === '') {
            $summaryText = $this->deriveSummary($cleanMessages);
        }

        if ($updatedIndex !== null) {
            $existing = $chats[$updatedIndex];
            $existingTags = is_array($existing['topicTags'] ?? null) ? $existing['topicTags'] : [];
            $mergedTags = array_values(array_unique(array_merge($existingTags, $cleanTags)));

            $record = [
                'id' => $existing['id'],
                'title' => trim($data['title']) ?: ($existing['title'] ?? 'Saved Conversation'),
                'topicTags' => array_slice($mergedTags, 0, 12),
                'summary' => $summaryText,
                'messages' => $cleanMessages,
                'createdAt' => $existing['createdAt'] ?? $nowIso,
                'updatedAt' => $nowIso,
            ];

            array_splice($chats, $updatedIndex, 1);
            array_unshift($chats, $record);
        } else {
            $record = [
                'id' => 'chat_'.bin2hex(random_bytes(5)),
                'title' => trim($data['title']),
                'topicTags' => array_slice($cleanTags, 0, 12),
                'summary' => $summaryText,
                'messages' => $cleanMessages,
                'createdAt' => $nowIso,
                'updatedAt' => $nowIso,
            ];
            array_unshift($chats, $record);
        }

        $chats = array_slice($chats, 0, 50);
        $this->writeSavedChats((string) $user['id'], $chats);

        return response()->json([
            'saved' => true,
            'chat' => $this->toSummary($record),
        ]);
    }

    /**
     * Load a specific saved chat with all messages.
     */
    public function show(Request $request, string $id): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $chats = $this->readSavedChats($user);
        foreach ($chats as $chat) {
            if (($chat['id'] ?? '') === $id) {
                $chat['lastBookmark'] = $this->deriveLastBookmark(
                    is_array($chat['messages'] ?? null) ? $chat['messages'] : [],
                    (string) ($chat['summary'] ?? ''),
                );

                return response()->json([
                    'found' => true,
                    'chat' => $chat,
                ]);
            }
        }

        return response()->json(['error' => 'Saved chat not found.'], 404);
    }

    /**
     * Find and return the best matching saved chat by chat_id or natural-language topic query.
     */
    public function findAndLoad(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'chat_id' => ['nullable', 'string', 'max:80'],
            'topic_query' => ['nullable', 'string', 'max:200'],
        ]);

        $chats = $this->readSavedChats($user);
        if (count($chats) === 0) {
            return response()->json([
                'found' => false,
                'message' => 'No saved chats found yet. Ask me to save a chat whenever you want to continue it later.',
            ]);
        }

        $chatId = trim((string) ($data['chat_id'] ?? ''));
        if ($chatId !== '') {
            foreach ($chats as $chat) {
                if (($chat['id'] ?? '') === $chatId) {
                    $chat['lastBookmark'] = $this->deriveLastBookmark(
                        is_array($chat['messages'] ?? null) ? $chat['messages'] : [],
                        (string) ($chat['summary'] ?? ''),
                    );

                    return response()->json([
                        'found' => true,
                        'chat' => $chat,
                    ]);
                }
            }
        }

        $topicQuery = trim((string) ($data['topic_query'] ?? ''));
        if ($topicQuery === '') {
            $first = $chats[0];
            $first['lastBookmark'] = $this->deriveLastBookmark(
                is_array($first['messages'] ?? null) ? $first['messages'] : [],
                (string) ($first['summary'] ?? ''),
            );

            return response()->json([
                'found' => true,
                'chat' => $first,
            ]);
        }

        $bestScore = 0;
        $bestChat = null;
        foreach ($chats as $chat) {
            $score = $this->scoreChatMatch($chat, $topicQuery);
            if ($score > $bestScore) {
                $bestScore = $score;
                $bestChat = $chat;
            }
        }

        if ($bestChat === null) {
            return response()->json([
                'found' => false,
                'availableChats' => array_map(fn (array $c): array => $this->toSummary($c), array_slice($chats, 0, 8)),
                'message' => "No saved chat matched \"{$topicQuery}\".",
            ]);
        }

        $bestChat['lastBookmark'] = $this->deriveLastBookmark(
            is_array($bestChat['messages'] ?? null) ? $bestChat['messages'] : [],
            (string) ($bestChat['summary'] ?? ''),
        );

        return response()->json([
            'found' => true,
            'matchScore' => $bestScore,
            'chat' => $bestChat,
        ]);
    }

    /**
     * Delete a saved chat owned by the user.
     */
    public function destroy(Request $request, string $id): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $chats = $this->readSavedChats($user);
        $filtered = array_values(array_filter(
            $chats,
            fn (array $chat): bool => ($chat['id'] ?? '') !== $id,
        ));

        if (count($filtered) === count($chats)) {
            return response()->json(['error' => 'Saved chat not found.'], 404);
        }

        $this->writeSavedChats((string) $user['id'], $filtered);

        return response()->json([
            'deleted' => true,
        ]);
    }

    private function storagePath(string $userId): string
    {
        $safe = preg_replace('/[^a-zA-Z0-9_-]/', '_', $userId);

        return "saved_chats_{$safe}.json";
    }

    /**
     * @param  array{id: int|string, name: string, email: string, role?: string}  $user
     * @return array<int, array<string, mixed>>
     */
    private function readSavedChats(array $user): array
    {
        $userId = (string) $user['id'];
        $path = $this->storagePath($userId);

        $chats = [];
        if (Storage::disk('local')->exists($path)) {
            $decoded = json_decode((string) Storage::disk('local')->get($path), true);
            if (is_array($decoded)) {
                $chats = $decoded;
            }
        }

        $chats = $this->importLegacyMasterChatIfPresent($user, $chats);

        return $chats;
    }

    /**
     * One-time safe import of an existing Master conversation log (such as the White Nights / Dostoevsky discussion)
     * into Saved Chats without ever auto-saving future conversations.
     *
     * @param  array{id: int|string, name: string, email: string, role?: string}  $user
     * @param  array<int, array<string, mixed>>  $chats
     * @return array<int, array<string, mixed>>
     */
    private function importLegacyMasterChatIfPresent(array $user, array $chats): array
    {
        if (! AuthController::isMasterAccount($user)) {
            return $chats;
        }

        $safeId = preg_replace('/[^a-zA-Z0-9_-]/', '_', (string) $user['id']);
        $flagPath = "legacy_chat_imported_{$safeId}.flag";
        if (Storage::disk('local')->exists($flagPath)) {
            return $chats;
        }

        $candidates = ["kia_chat_{$safeId}.json", 'kia_chat_local_45cb616cb3.json'];
        $importedAny = false;

        foreach (array_unique($candidates) as $legacyFile) {
            if (! Storage::disk('local')->exists($legacyFile)) {
                continue;
            }

            $raw = json_decode((string) Storage::disk('local')->get($legacyFile), true);
            if (! is_array($raw) || count($raw) === 0) {
                continue;
            }

            $messages = $this->normalizeMessages($raw);
            if (count($messages) === 0) {
                continue;
            }

            $alreadyHasLegacy = false;
            foreach ($chats as $existing) {
                if (($existing['id'] ?? '') === 'chat_legacy_books_session') {
                    $alreadyHasLegacy = true;
                    break;
                }
            }

            if (! $alreadyHasLegacy) {
                $lastTsMs = (int) ($messages[count($messages) - 1]['timestamp'] ?? (time() * 1000));
                $iso = gmdate('c', (int) floor($lastTsMs / 1000));

                array_unshift($chats, [
                    'id' => 'chat_legacy_books_session',
                    'title' => 'White Nights (Fyodor Dostoevsky) & Favorite Books',
                    'topicTags' => ['books', 'White Nights', 'Fyodor Dostoevsky', 'Franz Kafka', 'Bertrand Russell', 'reading'],
                    'summary' => 'Discussed favorite writers Fyodor Dostoevsky & Franz Kafka, identified "White Nights", and read line-by-line with Hinglish explanations up to the starry sky passage ("That is a youthful question too, dear reader...").',
                    'messages' => $messages,
                    'createdAt' => $iso,
                    'updatedAt' => $iso,
                ]);
                $importedAny = true;
            }

            Storage::disk('local')->delete($legacyFile);
        }

        if ($importedAny) {
            $this->writeSavedChats((string) $user['id'], $chats);
        }
        Storage::disk('local')->put($flagPath, now()->toIso8601String());

        return $chats;
    }

    /**
     * @param  array<int, array<string, mixed>>  $chats
     */
    private function writeSavedChats(string $userId, array $chats): void
    {
        Storage::disk('local')->put(
            $this->storagePath($userId),
            json_encode(array_values($chats), JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE),
        );
    }

    /**
     * @param  array<int, array<string, mixed>>  $rawMessages
     * @return array<int, array{role: string, text: string, interrupted: bool, timestamp: int}>
     */
    private function normalizeMessages(array $rawMessages): array
    {
        $normalized = [];
        foreach ($rawMessages as $msg) {
            if (! is_array($msg)) {
                continue;
            }
            $role = ($msg['role'] ?? '') === 'model' ? 'model' : (($msg['role'] ?? '') === 'user' ? 'user' : '');
            $text = trim((string) ($msg['text'] ?? $msg['content'] ?? ''));
            if ($role === '' || $text === '') {
                continue;
            }
            $normalized[] = [
                'role' => $role,
                'text' => mb_substr($text, 0, 12000),
                'interrupted' => (bool) ($msg['interrupted'] ?? false),
                'timestamp' => (int) ($msg['timestamp'] ?? (microtime(true) * 1000)),
            ];
        }

        if (count($normalized) > 250) {
            $normalized = array_slice($normalized, -250);
        }

        return $normalized;
    }

    /**
     * @param  array<int, array{role: string, text: string, interrupted: bool, timestamp: int}>  $messages
     */
    private function deriveSummary(array $messages): string
    {
        $userMsgs = array_values(array_filter($messages, fn (array $m): bool => $m['role'] === 'user'));
        $sample = array_slice($userMsgs, -2);
        $joined = implode(' · ', array_map(fn (array $m): string => Str::limit($m['text'], 90), $sample));

        return $joined !== '' ? $joined : 'Saved conversation with Eve';
    }

    /**
     * Extract the most recent substantive stopping line / quote so Eve always remembers
     * the exact line or point where reading or a task paused.
     *
     * @param  array<int, array<string, mixed>>  $messages
     */
    private function deriveLastBookmark(array $messages, string $fallbackSummary = ''): string
    {
        $recent = array_slice($messages, -10);
        for ($i = count($recent) - 1; $i >= 0; $i--) {
            $msg = $recent[$i];
            if (! is_array($msg) || ($msg['role'] ?? '') !== 'model') {
                continue;
            }
            $text = trim((string) ($msg['text'] ?? ''));
            if (mb_strlen($text) >= 65) {
                return Str::limit($text, 240);
            }
        }

        for ($i = count($recent) - 1; $i >= 0; $i--) {
            $text = trim((string) ($recent[$i]['text'] ?? ''));
            if ($text !== '') {
                return Str::limit($text, 240);
            }
        }

        return Str::limit(trim($fallbackSummary), 240);
    }

    /**
     * @param  array<string, mixed>  $chat
     * @return array<string, mixed>
     */
    private function toSummary(array $chat): array
    {
        $messages = is_array($chat['messages'] ?? null) ? $chat['messages'] : [];
        $lastText = count($messages) > 0 ? (string) ($messages[count($messages) - 1]['text'] ?? '') : '';
        $summaryText = (string) ($chat['summary'] ?? '');

        return [
            'id' => (string) ($chat['id'] ?? ''),
            'title' => (string) ($chat['title'] ?? 'Saved Conversation'),
            'topicTags' => is_array($chat['topicTags'] ?? null) ? $chat['topicTags'] : [],
            'summary' => $summaryText,
            'lastBookmark' => $this->deriveLastBookmark($messages, $summaryText),
            'messageCount' => count($messages),
            'preview' => Str::limit($lastText, 120),
            'createdAt' => (string) ($chat['createdAt'] ?? ''),
            'updatedAt' => (string) ($chat['updatedAt'] ?? ''),
        ];
    }

    /**
     * Score how strongly a saved chat matches a user's topic query.
     *
     * @param  array<string, mixed>  $chat
     */
    private function scoreChatMatch(array $chat, string $query): int
    {
        $needle = mb_strtolower(trim($query));
        if ($needle === '') {
            return 0;
        }

        $title = mb_strtolower((string) ($chat['title'] ?? ''));
        $tags = mb_strtolower(implode(' ', is_array($chat['topicTags'] ?? null) ? $chat['topicTags'] : []));
        $summary = mb_strtolower((string) ($chat['summary'] ?? ''));

        $msgTexts = [];
        foreach (($chat['messages'] ?? []) as $msg) {
            if (is_array($msg) && isset($msg['text'])) {
                $msgTexts[] = mb_strtolower((string) $msg['text']);
            }
        }
        $body = implode("\n", $msgTexts);

        $score = 0;
        if (str_contains($title, $needle)) {
            $score += 25;
        }
        if (str_contains($tags, $needle)) {
            $score += 18;
        }
        if (str_contains($summary, $needle)) {
            $score += 14;
        }
        if (str_contains($body, $needle)) {
            $score += 10;
        }

        $stopWords = [
            'the', 'and', 'for', 'with', 'about', 'that', 'this', 'chat', 'saved', 'save',
            'continue', 'please', 'from', 'where', 'left', 'humne', 'maine', 'karo', 'karein',
            'baat', 'kari', 'thi', 'tha', 'thee', 'mein', 'par', 'kuch', 'ek', 'din', 'pehle',
            'woh', 'usi', 'topic', 'ke', 'ki', 'ka', 'ko', 'se', 'hai', 'hain',
        ];

        $tokens = preg_split('/[\s,.;:!?()"\']+/u', $needle) ?: [];
        foreach (array_unique($tokens) as $token) {
            if (mb_strlen($token) < 2 || in_array($token, $stopWords, true)) {
                continue;
            }
            if (str_contains($title, $token)) {
                $score += 8;
            }
            if (str_contains($tags, $token)) {
                $score += 6;
            }
            if (str_contains($summary, $token)) {
                $score += 5;
            }
            if (str_contains($body, $token)) {
                $score += 3;
            }
        }

        return $score;
    }
}
