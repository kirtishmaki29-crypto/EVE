<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Smalot\PdfParser\Parser as PdfParser;
use Throwable;

class FileUploadController extends Controller
{
    public function upload(Request $request): JsonResponse
    {
        @set_time_limit(180);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $request->validate([
            'file' => [
                'required',
                'file',
                'max:16384',
                'mimes:pdf,txt,md,csv,json,png,jpg,jpeg,webp,mp4,mov,webm,mp3,wav,m4a',
            ],
            'note' => ['nullable', 'string', 'max:500'],
        ]);

        $file = $request->file('file');
        $originalName = $file->getClientOriginalName();
        $ext = strtolower($file->getClientOriginalExtension());
        $mime = (string) ($file->getMimeType() ?: 'application/octet-stream');
        $size = (int) $file->getSize();
        $note = trim((string) $request->input('note', ''));

        $fileId = 'file_'.bin2hex(random_bytes(6));
        $safeBase = Str::slug(pathinfo($originalName, PATHINFO_FILENAME)) ?: 'document';
        $storedName = "{$fileId}_{$safeBase}.{$ext}";
        $safeUser = preg_replace('/[^a-zA-Z0-9_-]/', '_', (string) $user['id']);
        $relativePath = "uploads/{$safeUser}/{$storedName}";

        $bytes = file_get_contents($file->getRealPath());
        if ($bytes === false) {
            return response()->json(['error' => 'Unable to read uploaded file.'], 422);
        }

        Storage::disk('local')->put($relativePath, $bytes);

        // Plain text / markdown / csv / json can be extracted directly without an API roundtrip
        if (in_array($ext, ['txt', 'md', 'csv', 'json'], true)) {
            $text = mb_substr($bytes, 0, 14000);
            InternalHistoryController::appendForUser($user, [
                'category' => 'upload',
                'title' => "Uploaded File: {$originalName}",
                'summary' => "User shared text file \"{$originalName}\" ({$mime}): ".mb_substr($text, 0, 200),
            ]);

            return response()->json([
                'fileId' => $fileId,
                'filename' => $originalName,
                'mimeType' => $mime,
                'sizeBytes' => $size,
                'extractedText' => $text,
                'summary' => "Loaded text file \"{$originalName}\" (".strlen($text).' chars).',
            ]);
        }

        // Local instant PDF text extraction (< 100ms for digital syllabus/study PDFs!)
        if ($ext === 'pdf') {
            try {
                $parser = new PdfParser;
                $pdfDoc = $parser->parseContent($bytes);
                $rawPdfText = (string) $pdfDoc->getText();
                if (preg_match('/[A-Za-z0-9]<>[A-Za-z0-9]/', $rawPdfText)) {
                    $rawPdfText = str_replace('<>', '', $rawPdfText);
                }
                $cleanPdfText = trim((string) preg_replace("/[ \t]+/", ' ', preg_replace("/\r?\n{3,}/", "\n\n", $rawPdfText)));

                if (mb_strlen($cleanPdfText) >= 25) {
                    $excerpt = mb_substr($cleanPdfText, 0, 14000);
                    InternalHistoryController::appendForUser($user, [
                        'category' => 'upload',
                        'title' => "Uploaded PDF: {$originalName}",
                        'summary' => "User shared PDF \"{$originalName}\". Excerpt: ".mb_substr($excerpt, 0, 220),
                        'details' => $note,
                    ]);

                    return response()->json([
                        'fileId' => $fileId,
                        'filename' => $originalName,
                        'mimeType' => 'application/pdf',
                        'sizeBytes' => $size,
                        'extractionMode' => 'local-fast',
                        'extractedText' => $excerpt,
                        'summary' => mb_substr($excerpt, 0, 320),
                    ]);
                }
            } catch (Throwable $e) {
                Log::info('Local PDF text parse skipped, falling back to Gemini vision', [
                    'file' => $originalName,
                    'error' => $e->getMessage(),
                ]);
            }
        }

        $blockType = match (true) {
            $ext === 'pdf' => 'document',
            in_array($ext, ['png', 'jpg', 'jpeg', 'webp'], true) => 'image',
            in_array($ext, ['mp4', 'mov', 'webm'], true) => 'video',
            in_array($ext, ['mp3', 'wav', 'm4a'], true) => 'audio',
            default => 'document',
        };

        $normalizedMime = match ($ext) {
            'pdf' => 'application/pdf',
            'png' => 'image/png',
            'jpg', 'jpeg' => 'image/jpeg',
            'webp' => 'image/webp',
            'mp4' => 'video/mp4',
            'mov' => 'video/quicktime',
            'webm' => 'video/webm',
            'mp3' => 'audio/mp3',
            'wav' => 'audio/wav',
            'm4a' => 'audio/mp4',
            default => $mime,
        };

        Storage::disk('local')->put("uploads/{$safeUser}/{$fileId}.json", json_encode([
            'fileId' => $fileId,
            'userId' => (string) $user['id'],
            'path' => $relativePath,
            'filename' => $originalName,
            'mimeType' => $normalizedMime,
            'blockType' => $blockType,
            'sizeBytes' => $size,
            'note' => $note,
            'createdAt' => now()->toIso8601String(),
        ]));

        // Instant async handoff (< 1s upload response!) for videos, audio, scanned PDFs, or larger files (> 550 KB)
        $deferAnalysis = $blockType === 'video' || $blockType === 'audio' || $ext === 'pdf' || $size > 550 * 1024;
        if ($deferAnalysis) {
            InternalHistoryController::appendForUser($user, [
                'category' => 'upload',
                'title' => "Uploaded File: {$originalName}",
                'summary' => "User uploaded \"{$originalName}\" ({$normalizedMime}, {$size} bytes) — analyzing in background.",
                'details' => $note,
            ]);

            return response()->json([
                'fileId' => $fileId,
                'filename' => $originalName,
                'mimeType' => $normalizedMime,
                'sizeBytes' => $size,
                'pendingAnalysis' => true,
                'extractionMode' => 'async-fast',
                'extractedText' => '',
                'summary' => "Uploaded \"{$originalName}\" in < 1s; analyzing content in background.",
            ]);
        }

        $extractedText = $this->analyzeStoredBytes($bytes, $originalName, $normalizedMime, $note);

        InternalHistoryController::appendForUser($user, [
            'category' => 'upload',
            'title' => "Uploaded File: {$originalName}",
            'summary' => "User shared \"{$originalName}\" ({$normalizedMime}). Summary: ".mb_substr($extractedText, 0, 240),
            'details' => $note,
        ]);

        return response()->json([
            'fileId' => $fileId,
            'filename' => $originalName,
            'mimeType' => $normalizedMime,
            'sizeBytes' => $size,
            'pendingAnalysis' => false,
            'extractionMode' => 'inline-fast',
            'extractedText' => mb_substr($extractedText, 0, 14000),
            'summary' => mb_substr($extractedText, 0, 320),
        ]);
    }

    public function analyze(Request $request, string $fileId): JsonResponse
    {
        @set_time_limit(180);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $safeUser = preg_replace('/[^a-zA-Z0-9_-]/', '_', (string) $user['id']);
        $safeId = preg_replace('/[^a-zA-Z0-9_-]/', '', $fileId);
        $metaPath = "uploads/{$safeUser}/{$safeId}.json";

        if (! Storage::disk('local')->exists($metaPath)) {
            return response()->json(['error' => 'Uploaded file record not found.'], 404);
        }

        $meta = json_decode((string) Storage::disk('local')->get($metaPath), true);
        if (! is_array($meta) || (string) ($meta['userId'] ?? '') !== (string) $user['id']) {
            return response()->json(['error' => 'Unauthorized.'], 403);
        }

        $relPath = (string) ($meta['path'] ?? '');
        if ($relPath === '' || ! Storage::disk('local')->exists($relPath)) {
            return response()->json(['error' => 'Stored file missing.'], 404);
        }

        $bytes = Storage::disk('local')->get($relPath);
        $originalName = (string) ($meta['filename'] ?? 'uploaded-file');
        $normalizedMime = (string) ($meta['mimeType'] ?? 'application/octet-stream');
        $note = trim((string) ($request->input('note', $meta['note'] ?? '')));

        $extractedText = $this->analyzeStoredBytes($bytes, $originalName, $normalizedMime, $note);

        InternalHistoryController::appendForUser($user, [
            'category' => 'upload',
            'title' => "Analyzed File: {$originalName}",
            'summary' => "Analyzed \"{$originalName}\" ({$normalizedMime}): ".mb_substr($extractedText, 0, 240),
            'details' => $note,
        ]);

        return response()->json([
            'fileId' => $safeId,
            'filename' => $originalName,
            'mimeType' => $normalizedMime,
            'extractedText' => mb_substr($extractedText, 0, 14000),
            'summary' => mb_substr($extractedText, 0, 320),
        ]);
    }

    private function analyzeStoredBytes(
        string $bytes,
        string $originalName,
        string $normalizedMime,
        string $note,
    ): string {
        $apiKey = trim((string) config('services.gemini.api_key'));
        $size = strlen($bytes);
        $extractedText = '';

        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return "Uploaded file \"{$originalName}\" ({$normalizedMime}, {$size} bytes) saved to Eve storage.";
        }

        $prompt = "Analyze this uploaded file ({$originalName}) clearly and concisely in English. "
            .'If it is a syllabus, exam paper, notes, or curriculum, extract all subjects, unit numbers, and key topics cleanly. '
            .'If it is a video or audio clip, summarize the spoken/visual events, key concepts, and details accurately so a tutor can discuss and answer questions about it. '
            .'If it is an image, describe important visual details and text accurately.'
            .($note !== '' ? " User note: {$note}" : '');

        $uploadedFileUri = null;
        $uploadedFileName = null;

        // Use Gemini Files API for larger media (> 3 MB) instead of slow bloated base64 inline JSON
        if ($size > 3 * 1024 * 1024) {
            try {
                $startRes = Http::withHeaders([
                    'x-goog-api-key' => $apiKey,
                    'X-Goog-Upload-Protocol' => 'resumable',
                    'X-Goog-Upload-Command' => 'start',
                    'X-Goog-Upload-Header-Content-Length' => (string) $size,
                    'X-Goog-Upload-Header-Content-Type' => $normalizedMime,
                    'Content-Type' => 'application/json',
                ])
                    ->connectTimeout(6)
                    ->timeout(12)
                    ->post('https://generativelanguage.googleapis.com/upload/v1beta/files', [
                        'file' => ['display_name' => Str::limit($originalName, 120, '')],
                    ]);

                $uploadUrl = $startRes->header('X-Goog-Upload-URL');
                if ($startRes->successful() && is_string($uploadUrl) && $uploadUrl !== '') {
                    $finRes = Http::withHeaders([
                        'Content-Length' => (string) $size,
                        'X-Goog-Upload-Offset' => '0',
                        'X-Goog-Upload-Command' => 'upload, finalize',
                    ])
                        ->withBody($bytes, $normalizedMime)
                        ->connectTimeout(8)
                        ->timeout(45)
                        ->post($uploadUrl);

                    if ($finRes->successful()) {
                        $fileMeta = $finRes->json('file') ?? [];
                        $uploadedFileUri = (string) ($fileMeta['uri'] ?? '');
                        $uploadedFileName = (string) ($fileMeta['name'] ?? '');
                        $state = (string) ($fileMeta['state'] ?? 'ACTIVE');

                        // Wait briefly for Gemini video processing state to become ACTIVE
                        $waits = 0;
                        while ($state === 'PROCESSING' && $uploadedFileName !== '' && $waits < 14) {
                            usleep(600000);
                            $waits++;
                            $chk = Http::withHeaders(['x-goog-api-key' => $apiKey])
                                ->timeout(8)
                                ->get("https://generativelanguage.googleapis.com/v1beta/{$uploadedFileName}");
                            if ($chk->successful()) {
                                $state = (string) ($chk->json('state') ?? 'ACTIVE');
                            } else {
                                break;
                            }
                        }
                    }
                }
            } catch (Throwable $e) {
                Log::info('Gemini Files API upload skipped, falling back to inlineData', ['error' => $e->getMessage()]);
                $uploadedFileUri = null;
            }
        }

        $mediaPart = $uploadedFileUri !== null && $uploadedFileUri !== ''
            ? ['fileData' => ['mimeType' => $normalizedMime, 'fileUri' => $uploadedFileUri]]
            : ['inlineData' => ['mimeType' => $normalizedMime, 'data' => base64_encode($bytes)]];

        foreach (['gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.6-flash'] as $model) {
            try {
                $url = "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key=".urlencode($apiKey);
                $res = Http::withHeaders(['Content-Type' => 'application/json'])
                    ->connectTimeout(6)
                    ->timeout(35)
                    ->post($url, [
                        'contents' => [[
                            'parts' => [
                                ['text' => $prompt],
                                $mediaPart,
                            ],
                        ]],
                    ]);

                if ($res->successful()) {
                    $body = $res->json() ?? [];
                    $parts = $body['candidates'][0]['content']['parts'] ?? [];
                    $buf = '';
                    foreach ($parts as $p) {
                        if (isset($p['text']) && is_string($p['text'])) {
                            $buf .= $p['text'];
                        }
                    }
                    $extractedText = trim($buf);
                    if ($extractedText !== '') {
                        break;
                    }
                } else {
                    Log::warning('Eve upload analysis attempt failed', [
                        'model' => $model,
                        'status' => $res->status(),
                        'error' => mb_substr((string) ($res->json('error.message') ?? $res->body()), 0, 220),
                    ]);
                }
            } catch (Throwable $e) {
                Log::warning('Eve upload analysis exception', [
                    'model' => $model,
                    'error' => $e->getMessage(),
                ]);
            }
        }

        if ($uploadedFileName !== null && $uploadedFileName !== '') {
            try {
                Http::withHeaders(['x-goog-api-key' => $apiKey])
                    ->timeout(5)
                    ->delete("https://generativelanguage.googleapis.com/v1beta/{$uploadedFileName}");
            } catch (Throwable) {
                // Ignore cleanup failure
            }
        }

        if ($extractedText === '') {
            return "Uploaded file \"{$originalName}\" ({$normalizedMime}, {$size} bytes) saved to Eve storage. Ask the user what specific topics or questions they want from this file.";
        }

        return $extractedText;
    }
}
