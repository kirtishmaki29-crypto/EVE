<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Throwable;

class InternalHistoryController extends Controller
{
    /**
     * List or search Eve's private background working history (separate from user-visible Saved Chats).
     */
    public function index(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $query = trim((string) $request->query('q', ''));
        $limitRaw = (int) $request->query('limit', 25);
        $limit = max(1, min(50, $limitRaw));

        $items = $this->readHistory($user);

        if ($query !== '') {
            $scored = [];
            foreach ($items as $item) {
                $score = $this->scoreMatch($item, $query);
                if ($score > 0) {
                    $scored[] = ['score' => $score, 'item' => $item];
                }
            }
            usort($scored, fn (array $a, array $b): int => $b['score'] <=> $a['score']);
            $items = array_map(fn (array $entry): array => $entry['item'], $scored);
        }

        return response()->json([
            'items' => array_slice(array_values($items), 0, $limit),
        ]);
    }

    /**
     * Record a quiet background session/work checkpoint into Eve's internal memory.
     */
    public function store(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'category' => ['required', 'in:conversation,upload,pdf_generated,work'],
            'title' => ['required', 'string', 'max:200'],
            'summary' => ['required', 'string', 'max:1200'],
            'details' => ['nullable', 'string', 'max:3000'],
        ]);

        $recorded = self::appendForUser($user, [
            'category' => $data['category'],
            'title' => trim($data['title']),
            'summary' => trim($data['summary']),
            'details' => trim((string) ($data['details'] ?? '')),
        ]);

        return response()->json([
            'recorded' => true,
            'item' => $recorded,
        ]);
    }

    /**
     * Append a chronological IST entry into the user's private Eve internal history file.
     *
     * @param  array{id: int|string, name?: string, email?: string, role?: string}  $user
     * @param  array{category: string, title: string, summary: string, details?: string, timestamp?: int}  $payload
     * @return array<string, mixed>
     */
    public static function appendForUser(array $user, array $payload): array
    {
        $instance = new self;
        $items = $instance->readHistory($user);

        $ts = isset($payload['timestamp']) ? (int) $payload['timestamp'] : time();
        $dt = Carbon::createFromTimestamp($ts)->setTimezone('Asia/Kolkata');

        $entry = [
            'id' => 'hist_'.bin2hex(random_bytes(5)),
            'category' => (string) ($payload['category'] ?? 'work'),
            'title' => mb_substr(trim((string) ($payload['title'] ?? 'Work Activity')), 0, 200),
            'summary' => mb_substr(trim((string) ($payload['summary'] ?? '')), 0, 1200),
            'details' => mb_substr(trim((string) ($payload['details'] ?? '')), 0, 3000),
            'timeLabelIst' => $dt->format('g:i A').' IST',
            'dateIst' => $dt->format('D, d M Y'),
            'timestamp' => $ts,
            'createdAtIst' => $dt->toIso8601String(),
        ];

        // Coalesce rapid updates on the same ongoing topic/conversation within 10 minutes
        if (
            count($items) > 0
            && ($items[0]['category'] ?? '') === $entry['category']
            && ($items[0]['title'] ?? '') === $entry['title']
            && abs($ts - (int) ($items[0]['timestamp'] ?? 0)) <= 600
        ) {
            $entry['id'] = (string) ($items[0]['id'] ?? $entry['id']);
            $items[0] = $entry;
        } else {
            array_unshift($items, $entry);
        }

        $items = array_slice($items, 0, 60);
        $instance->writeHistory((string) $user['id'], $items);

        return $entry;
    }

    private function storagePath(string $userId): string
    {
        $safe = preg_replace('/[^a-zA-Z0-9_-]/', '_', $userId);

        return "eve_internal_history_{$safe}.json";
    }

    /**
     * @param  array{id: int|string, name?: string, email?: string, role?: string}  $user
     * @return array<int, array<string, mixed>>
     */
    private function readHistory(array $user): array
    {
        $path = $this->storagePath((string) $user['id']);
        $items = [];
        if (Storage::disk('local')->exists($path)) {
            $decoded = json_decode((string) Storage::disk('local')->get($path), true);
            if (is_array($decoded)) {
                $items = $decoded;
            }
        }

        return $this->backfillLegacyWorkIfNeeded($user, $items);
    }

    /**
     * One-time backfill of prior uploads, generated PDFs, and session notes (e.g. ~4:30 PM work)
     * into Eve's internal memory without touching opt-in Saved Chats.
     *
     * @param  array{id: int|string, name?: string, email?: string, role?: string}  $user
     * @param  array<int, array<string, mixed>>  $items
     * @return array<int, array<string, mixed>>
     */
    private function backfillLegacyWorkIfNeeded(array $user, array $items): array
    {
        if (! AuthController::isMasterAccount($user)) {
            return $items;
        }

        $safe = preg_replace('/[^a-zA-Z0-9_-]/', '_', (string) $user['id']);
        $flagPath = "legacy_internal_history_backfilled_{$safe}.flag";
        if (Storage::disk('local')->exists($flagPath)) {
            return $items;
        }

        $discovered = [];
        $seenDedupe = [];

        $addDiscovered = function (string $dedupeKey, array $entry) use (&$discovered, &$seenDedupe): void {
            if (isset($seenDedupe[$dedupeKey])) {
                return;
            }
            $seenDedupe[$dedupeKey] = true;
            $discovered[] = $entry;
        };

        foreach (array_unique(["uploads/{$safe}", 'uploads/1']) as $uploadDir) {
            if (! Storage::disk('local')->exists($uploadDir)) {
                continue;
            }
            foreach (Storage::disk('local')->files($uploadDir) as $filePath) {
                try {
                    $ts = Storage::disk('local')->lastModified($filePath);
                } catch (Throwable) {
                    $ts = time();
                }
                $dt = Carbon::createFromTimestamp($ts)->setTimezone('Asia/Kolkata');
                $base = basename($filePath);
                $readableName = preg_replace('/^file_[a-f0-9]+_/', '', $base) ?: $base;
                $addDiscovered("upload:{$readableName}:{$dt->format('Y-m-d H:i')}", [
                    'id' => 'hist_up_'.substr(md5($filePath), 0, 10),
                    'category' => 'upload',
                    'title' => "Uploaded File: {$readableName}",
                    'summary' => "User sent/uploaded \"{$readableName}\" to Eve at {$dt->format('g:i A')} IST ({$dt->format('d M Y')}).",
                    'details' => "Stored path: {$filePath}",
                    'timeLabelIst' => $dt->format('g:i A').' IST',
                    'dateIst' => $dt->format('D, d M Y'),
                    'timestamp' => $ts,
                    'createdAtIst' => $dt->toIso8601String(),
                ]);
            }
        }

        if (Storage::disk('local')->exists('pdfs')) {
            foreach (Storage::disk('local')->files('pdfs') as $pdfMetaPath) {
                if (! str_ends_with($pdfMetaPath, '.json')) {
                    continue;
                }
                $meta = json_decode((string) Storage::disk('local')->get($pdfMetaPath), true);
                if (! is_array($meta) || empty($meta['title'])) {
                    continue;
                }
                $metaOwner = (string) ($meta['userId'] ?? '');
                if ($metaOwner !== '' && $metaOwner !== (string) $user['id'] && $metaOwner !== '1') {
                    continue;
                }
                $createdRaw = (string) ($meta['createdAt'] ?? '');
                if ($createdRaw !== '') {
                    try {
                        $dt = Carbon::parse($createdRaw)->setTimezone('Asia/Kolkata');
                        $ts = $dt->getTimestamp();
                    } catch (Throwable) {
                        $ts = time();
                        $dt = Carbon::createFromTimestamp($ts)->setTimezone('Asia/Kolkata');
                    }
                } else {
                    try {
                        $ts = Storage::disk('local')->lastModified($pdfMetaPath);
                    } catch (Throwable) {
                        $ts = time();
                    }
                    $dt = Carbon::createFromTimestamp($ts)->setTimezone('Asia/Kolkata');
                }
                $title = (string) $meta['title'];
                $addDiscovered("pdf:{$title}:{$dt->format('Y-m-d H:i')}", [
                    'id' => 'hist_pdf_'.substr(md5($pdfMetaPath), 0, 10),
                    'category' => 'pdf_generated',
                    'title' => "Generated Study PDF: {$title}",
                    'summary' => "Prepared downloadable study PDF \"{$title}\" ({$dt->format('g:i A')} IST, {$dt->format('d M Y')}).",
                    'details' => (string) ($meta['filename'] ?? ''),
                    'timeLabelIst' => $dt->format('g:i A').' IST',
                    'dateIst' => $dt->format('D, d M Y'),
                    'timestamp' => $ts,
                    'createdAtIst' => $dt->toIso8601String(),
                ]);
            }
        }

        foreach (array_unique(["kia_notes_{$safe}.json", 'kia_notes_1.json']) as $noteFile) {
            if (! Storage::disk('local')->exists($noteFile)) {
                continue;
            }
            $notes = json_decode((string) Storage::disk('local')->get($noteFile), true);
            if (! is_array($notes)) {
                continue;
            }
            foreach ($notes as $note) {
                if (! is_array($note) || empty($note['title'])) {
                    continue;
                }
                $createdRaw = (string) ($note['createdAt'] ?? '');
                $dt = $createdRaw !== ''
                    ? Carbon::parse($createdRaw)->setTimezone('Asia/Kolkata')
                    : now('Asia/Kolkata');
                $ts = $dt->getTimestamp();
                $title = (string) $note['title'];
                $addDiscovered("note:{$title}", [
                    'id' => 'hist_note_'.substr(md5($title.$ts), 0, 10),
                    'category' => 'work',
                    'title' => "Session Note: {$title}",
                    'summary' => Str::limit((string) ($note['content'] ?? ''), 320)." ({$dt->format('g:i A')} IST)",
                    'details' => (string) ($note['content'] ?? ''),
                    'timeLabelIst' => $dt->format('g:i A').' IST',
                    'dateIst' => $dt->format('D, d M Y'),
                    'timestamp' => $ts,
                    'createdAtIst' => $dt->toIso8601String(),
                ]);
            }
        }

        if (count($discovered) > 0) {
            $merged = array_merge($items, $discovered);
            usort($merged, fn (array $a, array $b): int => ((int) ($b['timestamp'] ?? 0)) <=> ((int) ($a['timestamp'] ?? 0)));
            $items = array_slice($merged, 0, 60);
            $this->writeHistory((string) $user['id'], $items);
        }

        Storage::disk('local')->put($flagPath, now('Asia/Kolkata')->toIso8601String());

        return $items;
    }

    /**
     * @param  array<int, array<string, mixed>>  $items
     */
    private function writeHistory(string $userId, array $items): void
    {
        Storage::disk('local')->put(
            $this->storagePath($userId),
            json_encode(array_values($items), JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE),
        );
    }

    /**
     * @param  array<string, mixed>  $item
     */
    private function scoreMatch(array $item, string $query): int
    {
        $needle = mb_strtolower(trim($query));
        if ($needle === '') {
            return 0;
        }

        $haystack = mb_strtolower(implode(' ', [
            (string) ($item['title'] ?? ''),
            (string) ($item['summary'] ?? ''),
            (string) ($item['details'] ?? ''),
            (string) ($item['timeLabelIst'] ?? ''),
            (string) ($item['dateIst'] ?? ''),
            (string) ($item['category'] ?? ''),
        ]));

        $score = 0;
        if (str_contains($haystack, $needle)) {
            $score += 20;
        }

        $tokens = preg_split('/[\s,;!?]+/u', $needle) ?: [];
        foreach (array_unique($tokens) as $token) {
            if (mb_strlen($token) < 2) {
                continue;
            }
            if (str_contains($haystack, $token)) {
                $score += 6;
            }
        }

        return $score;
    }
}
