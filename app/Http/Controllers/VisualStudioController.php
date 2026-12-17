<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Throwable;

class VisualStudioController extends Controller
{
    public function generateVisual(Request $request): JsonResponse
    {
        @set_time_limit(180);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'prompt' => ['required', 'string', 'max:2000'],
            'mode' => ['nullable', 'in:image,diagram,flowchart,mindmap,chart,map,concept'],
            'style' => ['nullable', 'string', 'max:200'],
        ]);

        $prompt = trim($data['prompt']);
        $mode = $data['mode'] ?? 'image';
        $style = trim((string) ($data['style'] ?? ''));
        $apiKey = trim((string) config('services.gemini.api_key'));

        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json(['error' => 'GEMINI_API_KEY is not configured in .env.'], 400);
        }

        $visualId = 'vis_'.bin2hex(random_bytes(6));
        $nanoBananaNote = null;

        // 1) Try native Nano Banana pixel image generation first when user asks for an image
        if ($mode === 'image') {
            $imagePrompt = $style !== '' ? "{$prompt}. Style direction: {$style}" : $prompt;
            try {
                $res = Http::withHeaders([
                    'x-goog-api-key' => $apiKey,
                    'Content-Type' => 'application/json',
                    'Api-Revision' => '2026-05-20',
                ])
                    ->connectTimeout(4)
                    ->timeout(6)
                    ->post('https://generativelanguage.googleapis.com/v1beta/interactions', [
                        'model' => 'gemini-nano-banana-2.1',
                        'input' => [
                            ['type' => 'text', 'text' => $imagePrompt],
                        ],
                    ]);

                if ($res->successful()) {
                    $body = $res->json() ?? [];
                    $imageBlock = $this->extractImageBlock($body);
                    if ($imageBlock !== null) {
                        $bytes = base64_decode($imageBlock['data'], true);
                        if ($bytes !== false && strlen($bytes) > 100) {
                            $mime = $imageBlock['mime_type'] ?? 'image/png';
                            $ext = str_contains($mime, 'jpeg') || str_contains($mime, 'jpg') ? 'jpg' : 'png';
                            $slug = Str::slug(Str::limit($prompt, 42, '')) ?: 'eve-visual';
                            $filename = "{$slug}.{$ext}";

                            Storage::disk('local')->put("visuals/{$visualId}.{$ext}", $bytes);
                            Storage::disk('local')->put("visuals/{$visualId}.json", json_encode([
                                'id' => $visualId,
                                'userId' => (string) $user['id'],
                                'path' => "visuals/{$visualId}.{$ext}",
                                'mimeType' => $mime,
                                'filename' => $filename,
                                'createdAt' => now()->toIso8601String(),
                            ], JSON_PRETTY_PRINT));

                            return response()->json([
                                'visualId' => $visualId,
                                'kind' => 'raster',
                                'mode' => $mode,
                                'engine' => 'gemini-nano-banana-2.1',
                                'title' => Str::limit($prompt, 72, ''),
                                'caption' => 'Generated directly with gemini-nano-banana-2.1.',
                                'takeaways' => [],
                                'imageUrl' => "/api/visuals/{$visualId}/file",
                                'downloadUrl' => "/api/visuals/{$visualId}/file?download=1",
                                'filename' => $filename,
                                'usedNanoBananaFallback' => false,
                            ]);
                        }
                    }
                } else {
                    $errBody = (string) ($res->json('error.message') ?? $res->body());
                    if ($res->status() === 429 || str_contains(strtolower($errBody), 'free tier')) {
                        $nanoBananaNote = 'Free Tier Nano Banana quota is 0/day on this AI Studio key, so Eve generated a crisp vector visual instead (enable Billing in AI Studio for photorealistic pixel images).';
                    }
                    Log::info('Nano Banana visual skipped/fallback', [
                        'model' => 'gemini-nano-banana-2.1',
                        'status' => $res->status(),
                        'error' => mb_substr($errBody, 0, 200),
                    ]);
                }
            } catch (Throwable $e) {
                Log::info('Nano Banana visual exception', ['model' => 'gemini-nano-banana-2.1', 'error' => $e->getMessage()]);
            }
        }

        // 2) Generate rich self-contained vector visual with Gemini Thinking (solve math/logic + zero-overlap layout)
        $vectorPrompt = <<<PROMPT
You are Eve's Senior Study Architect & ChatGPT-Grade Visual Illustrator. Think carefully BEFORE drawing: solve all equations/Boolean expressions accurately, partition the 1280x780 canvas into strictly non-overlapping padded zones, and verify mathematically that NO two text labels or wires overlap.

Request: "{$prompt}"
Visual Mode: {$mode}
Style Note: "{$style}"

Return ONLY valid JSON (no markdown fences) with this exact structure:
{
  "title": "Short descriptive visual title",
  "solvedExpressions": ["Verified formula/equation 1 (e.g. Y0 = D · S1' · S0')", "Verified formula 2"],
  "caption": "2-3 crystal-clear beginner-friendly sentences explaining how this works step by step like ChatGPT.",
  "takeaways": ["Key insight 1", "Key insight 2", "Key insight 3"],
  "svg": "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1280 780' shape-rendering='geometricPrecision'>...</svg>"
}

CRITICAL SVG CLARITY & ANTI-OVERLAP RULES:
- Exact viewBox="0 0 1280 780" (width="100%" height="100%") and attribute shape-rendering="geometricPrecision". NEVER put <feGaussianBlur> on text, borders, or circuit lines!
- Clean dark slate background (#100e18) with subtle header band (y=0..82) containing centered crisp Title (#e5c1a7, font-size="24", font-weight="bold").
- Minimum readable font-size everywhere: 13px (headings 16-20px, table/gate labels 13-15px). High-contrast fills: #f8f4ef or #ffffff for main text, #e5c1a7 champagne gold, #93c5fd sky blue, #6ee7b7 emerald, #c4b5fd lavender. Font family: "Segoe UI, Inter, Arial, sans-serif".
- STRICT MULTI-PANEL GRID FOR STUDY / COMBINED REQUESTS (if user asks for 2+ things like Block Diagram + Logic Circuit + Truth Table + Expressions):
  * Panel A (Top-Left rect x="32" y="96" width="580" height="278" rx="14" fill="#171423"): Block Diagram / High-Level Architecture (strictly inside x=48..596, y=112..358).
  * Panel B (Top-Right rect x="632" y="96" width="616" height="278" rx="14" fill="#171423"): Truth Table Grid (evenly spaced column lines & row spacing >= 28px) + Solved Boolean Expressions clearly aligned with ZERO overlap (strictly inside x=648..1232, y=112..358).
  * Panel C (Bottom Full-Width rect x="32" y="394" width="1216" height="354" rx="14" fill="#171423"): Logic Circuit / Step Flow (vertical bus rails on left x=150..290 with crisp NOT gates + junction <circle r="4">, orthogonal horizontal tap wires at distinct Y rows >= 68px apart leading into proper AND/OR/XOR gate shapes at x=640..840, clean output lines + labels Y0..Y3 at x=980..1180). NEVER draw circuit wires through text!
- If single mode:
  * "flowchart" / "diagram" / "mindmap" / "concept": clean spaced boxes with >= 28px gaps, <marker id="arrow"> arrowheads, text centered inside generous boxes (never overflowing edges!).
  * "chart": crisp X/Y axes, gridlines, color-coded bars/lines, numeric value tags above bars, clean legend.
  * "map": clean stylized regional layout, route lines, labeled pin markers, legend box.
  * "image": rich expressive cel-shaded SVG vector illustration (for anime/manhwa characters: layered hair, expressive anime eyes with highlights, sharp jawline, high-collar coat, rim lighting gradients) — NO generic plain circles!
- NO <script>, NO inline on* event handlers, NO external image hrefs.
PROMPT;

        $result = $this->callGeminiForJson($apiKey, $vectorPrompt, 42, true);
        $parsed = $result['data'];
        $engineUsed = $result['model'] !== '' ? "{$result['model']}-vector" : 'eve-vector-fallback';
        $rawSvg = trim((string) ($parsed['svg'] ?? ''));
        $svgMarkup = $this->sanitizeSvg($rawSvg);

        if ($svgMarkup === '') {
            $svgMarkup = $this->buildFallbackDiagramSvg(
                (string) ($parsed['title'] ?? Str::limit($prompt, 56, '')),
                is_array($parsed['takeaways'] ?? null) ? $parsed['takeaways'] : [],
                1280,
                780,
                $mode,
                $prompt,
            );
        }

        $slug = Str::slug(Str::limit($prompt, 42, '')) ?: 'eve-diagram';
        $filename = "{$slug}.svg";

        Storage::disk('local')->put("visuals/{$visualId}.svg", $svgMarkup);
        Storage::disk('local')->put("visuals/{$visualId}.json", json_encode([
            'id' => $visualId,
            'userId' => (string) $user['id'],
            'path' => "visuals/{$visualId}.svg",
            'mimeType' => 'image/svg+xml',
            'filename' => $filename,
            'createdAt' => now()->toIso8601String(),
        ], JSON_PRETTY_PRINT));

        $solved = is_array($parsed['solvedExpressions'] ?? null)
            ? array_values(array_filter(array_map('strval', $parsed['solvedExpressions'])))
            : [];
        $takeaways = is_array($parsed['takeaways'] ?? null)
            ? array_values(array_filter(array_map('strval', $parsed['takeaways'])))
            : [];
        $mergedTakeaways = array_values(array_unique(array_merge($solved, $takeaways)));

        return response()->json([
            'visualId' => $visualId,
            'kind' => 'svg',
            'mode' => $mode,
            'engine' => $engineUsed,
            'title' => (string) ($parsed['title'] ?? Str::limit($prompt, 72, '')),
            'caption' => (string) ($parsed['caption'] ?? "Interactive visual ({$mode}) for {$prompt}."),
            'takeaways' => array_slice($mergedTakeaways, 0, 6),
            'svgMarkup' => $svgMarkup,
            'imageUrl' => "/api/visuals/{$visualId}/file",
            'downloadUrl' => "/api/visuals/{$visualId}/file?download=1",
            'filename' => $filename,
            'usedNanoBananaFallback' => $mode === 'image',
            'nanoBananaNote' => $nanoBananaNote,
        ]);
    }

    public function generateExplainer(Request $request): JsonResponse
    {
        @set_time_limit(200);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'topic' => ['required', 'string', 'max:1500'],
            'level' => ['nullable', 'in:newbie,intermediate'],
        ]);

        $topic = trim($data['topic']);
        $level = $data['level'] ?? 'newbie';
        $apiKey = trim((string) config('services.gemini.api_key'));

        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json(['error' => 'GEMINI_API_KEY is not configured in .env.'], 400);
        }

        $prompt = <<<PROMPT
You are a brilliant, warm YouTube teacher creating a 5-scene visual whiteboard explainer lesson for a {$level} learner on:
Topic: "{$topic}"

Return ONLY valid JSON (no markdown fences) matching this exact schema:
{
  "title": "Catchy YouTube-lesson title (e.g. 'How ... Actually Works — Beginner Visual Guide')",
  "summary": "1-2 encouraging sentences summarizing what the student will master.",
  "scenes": [
    {
      "step": 1,
      "heading": "Scene 1 Title (e.g. 'The Everyday Analogy')",
      "boardPoints": ["Short board note 1", "Short board note 2", "Short board note 3"],
      "teacherScript": "Warm conversational 2-3 sentences spoken like a top YouTube teacher explaining clearly to a newbie with zero jargon.",
      "diagram": {
        "layout": "flow",
        "nodes": [
          {"label": "Short Node 1", "detail": "Tiny 2-4 word sublabel"},
          {"label": "Short Node 2", "detail": "Tiny 2-4 word sublabel"},
          {"label": "Short Node 3", "detail": "Tiny 2-4 word sublabel"}
        ]
      }
    }
  ]
}

Strict Rules:
- Create 5 ordered scenes: Hook & Analogy, Core Building Blocks, Step-by-Step Mechanism, Worked Example, and Quick Recap.
- Choose "layout" per scene from: "flow" (left-to-right steps with arrows), "layers" (stacked horizontal layers), "compare" (side-by-side comparison cards), or "cycle" (connected 3-4 step loop).
- Provide 3 to 4 crisp nodes inside "diagram.nodes" per scene so every scene draws a distinct, textbook-clear whiteboard diagram.
- Keep all labels short so diagrams stay crystal-clear and beginner-friendly in English.
PROMPT;

        $result = $this->callGeminiForJson($apiKey, $prompt, 24);
        $parsed = $result['data'];
        $rawScenes = is_array($parsed['scenes'] ?? null) ? $parsed['scenes'] : [];

        $scenes = [];
        foreach ($rawScenes as $idx => $sc) {
            if (! is_array($sc)) {
                continue;
            }
            $heading = trim((string) ($sc['heading'] ?? 'Step '.($idx + 1)));
            $points = is_array($sc['boardPoints'] ?? null) ? array_values(array_map('strval', $sc['boardPoints'])) : [];
            $script = trim((string) ($sc['teacherScript'] ?? ''));
            $diagramSpec = is_array($sc['diagram'] ?? null) ? $sc['diagram'] : [];
            $svg = $this->buildSceneDiagramSvg($heading, $diagramSpec, $points);

            $scenes[] = [
                'step' => (int) ($sc['step'] ?? ($idx + 1)),
                'heading' => $heading,
                'boardPoints' => $points,
                'teacherScript' => $script,
                'svgMarkup' => $svg,
            ];
        }

        if (count($scenes) === 0) {
            $scenes[] = [
                'step' => 1,
                'heading' => "Visual Walkthrough: {$topic}",
                'boardPoints' => [
                    'Break the concept into simple building blocks',
                    'Walk through step-by-step flow with an example',
                    'Ask Eve live questions at any step',
                ],
                'teacherScript' => "Let's learn {$topic} together step-by-step from scratch in simple English.",
                'svgMarkup' => $this->buildFallbackDiagramSvg($topic, ['Core Idea', 'Visual Flow', 'Practice Example'], 800, 380),
            ];
        }

        return response()->json([
            'explainerId' => 'exp_'.bin2hex(random_bytes(5)),
            'topic' => $topic,
            'level' => $level,
            'title' => (string) ($parsed['title'] ?? "Visual Explainer: {$topic}"),
            'summary' => (string) ($parsed['summary'] ?? "A step-by-step beginner visual lesson on {$topic}."),
            'scenes' => $scenes,
        ]);
    }

    public function serveFile(Request $request, string $id): BinaryFileResponse|JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $safeId = preg_replace('/[^a-zA-Z0-9_-]/', '', $id);
        $metaPath = "visuals/{$safeId}.json";
        if (! Storage::disk('local')->exists($metaPath)) {
            return response()->json(['error' => 'Visual not found.'], 404);
        }

        $meta = json_decode((string) Storage::disk('local')->get($metaPath), true);
        if (! is_array($meta) || (string) ($meta['userId'] ?? '') !== (string) $user['id']) {
            return response()->json(['error' => 'Unauthorized.'], 403);
        }

        $filePath = (string) ($meta['path'] ?? '');
        if ($filePath === '' || ! Storage::disk('local')->exists($filePath)) {
            return response()->json(['error' => 'Visual file missing.'], 404);
        }

        $absPath = Storage::disk('local')->path($filePath);
        $mime = (string) ($meta['mimeType'] ?? 'image/svg+xml');
        $filename = (string) ($meta['filename'] ?? "{$safeId}.svg");

        if ($request->boolean('download')) {
            return response()->download($absPath, $filename, ['Content-Type' => $mime]);
        }

        return response()->file($absPath, ['Content-Type' => $mime]);
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{data: string, mime_type?: string}|null
     */
    private function extractImageBlock(array $body): ?array
    {
        if (! empty($body['output_image']['data']) && is_string($body['output_image']['data'])) {
            return [
                'data' => $body['output_image']['data'],
                'mime_type' => (string) ($body['output_image']['mime_type'] ?? 'image/png'),
            ];
        }

        foreach (array_reverse($body['steps'] ?? []) as $step) {
            if (($step['type'] ?? '') !== 'model_output') {
                continue;
            }
            foreach (($step['content'] ?? []) as $blk) {
                if (($blk['type'] ?? '') === 'image' && ! empty($blk['data']) && is_string($blk['data'])) {
                    return [
                        'data' => $blk['data'],
                        'mime_type' => (string) ($blk['mime_type'] ?? 'image/png'),
                    ];
                }
            }
        }

        return null;
    }

    /**
     * @return array{data: array<string, mixed>, model: string}
     */
    private function callGeminiForJson(string $apiKey, string $prompt, int $timeoutSec, bool $useThinking = false): array
    {
        if ($useThinking) {
            try {
                $url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key='.urlencode($apiKey);
                $res = Http::withHeaders(['Content-Type' => 'application/json'])
                    ->connectTimeout(5)
                    ->timeout($timeoutSec)
                    ->post($url, [
                        'contents' => [['parts' => [['text' => $prompt]]]],
                        'generationConfig' => [
                            'thinkingConfig' => ['thinkingLevel' => 'MEDIUM'],
                            'responseMimeType' => 'application/json',
                        ],
                    ]);

                if ($res->successful()) {
                    $body = $res->json() ?? [];
                    $parts = $body['candidates'][0]['content']['parts'] ?? [];
                    $raw = '';
                    foreach ($parts as $part) {
                        if (! empty($part['thought'])) {
                            continue;
                        }
                        if (isset($part['text']) && is_string($part['text'])) {
                            $raw .= $part['text'];
                        }
                    }

                    $trimmed = trim($raw);
                    if (preg_match('/```(?:json)?\s*(\{.*\})\s*```/s', $trimmed, $m)) {
                        $trimmed = $m[1];
                    } elseif (preg_match('/(\{.*\})/s', $trimmed, $m)) {
                        $trimmed = $m[1];
                    }

                    $decoded = json_decode($trimmed, true);
                    if (is_array($decoded) && (! empty($decoded['svg']) || ! empty($decoded['scenes']))) {
                        return ['data' => $decoded, 'model' => 'gemini-3-flash-preview-thinking'];
                    }
                } else {
                    Log::warning('VisualStudio Thinking generateContent attempt failed', [
                        'status' => $res->status(),
                        'error' => mb_substr((string) ($res->json('error.message') ?? $res->body()), 0, 200),
                    ]);
                }
            } catch (Throwable $e) {
                Log::warning('VisualStudio Thinking exception', ['error' => $e->getMessage()]);
            }
        }

        $models = [
            'gemini-3-flash-preview',
            'gemini-3.5-flash-lite',
        ];

        foreach ($models as $model) {
            for ($attempt = 0; $attempt < 2; $attempt++) {
                try {
                    $res = Http::withHeaders([
                        'x-goog-api-key' => $apiKey,
                        'Content-Type' => 'application/json',
                        'Api-Revision' => '2026-05-20',
                    ])
                        ->connectTimeout(5)
                        ->timeout($timeoutSec)
                        ->post('https://generativelanguage.googleapis.com/v1beta/interactions', [
                            'model' => $model,
                            'input' => $prompt,
                        ]);

                    if ($res->successful()) {
                        $body = $res->json() ?? [];
                        $raw = (string) ($body['output_text'] ?? '');
                        if ($raw === '') {
                            foreach (($body['steps'] ?? []) as $step) {
                                if (($step['type'] ?? '') !== 'model_output') {
                                    continue;
                                }
                                foreach (($step['content'] ?? []) as $blk) {
                                    if (($blk['type'] ?? '') === 'text') {
                                        $raw .= (string) ($blk['text'] ?? '');
                                    }
                                }
                            }
                        }

                        $trimmed = trim($raw);
                        if (preg_match('/```(?:json)?\s*(\{.*\})\s*```/s', $trimmed, $m)) {
                            $trimmed = $m[1];
                        } elseif (preg_match('/(\{.*\})/s', $trimmed, $m)) {
                            $trimmed = $m[1];
                        }

                        $decoded = json_decode($trimmed, true);
                        if (is_array($decoded)) {
                            return ['data' => $decoded, 'model' => $model];
                        }
                        break; // Invalid JSON from model -> advance to next model
                    }

                    $status = $res->status();
                    Log::warning('VisualStudio Gemini attempt failed', [
                        'model' => $model,
                        'attempt' => $attempt + 1,
                        'status' => $status,
                        'error' => mb_substr((string) ($res->json('error.message') ?? $res->body()), 0, 200),
                    ]);

                    if ($status === 503 && $attempt === 0) {
                        usleep(350000);
                        continue;
                    }
                    break;
                } catch (Throwable $e) {
                    Log::warning('VisualStudio Gemini exception', [
                        'model' => $model,
                        'attempt' => $attempt + 1,
                        'error' => $e->getMessage(),
                    ]);
                    break;
                }
            }
        }

        return ['data' => [], 'model' => ''];
    }

    private function sanitizeSvg(string $svg): string
    {
        if ($svg === '' || ! str_contains(strtolower($svg), '<svg')) {
            return '';
        }

        // Strip scripts, foreignObject, and inline event handlers
        $clean = (string) preg_replace('/<\s*script\b[^>]*>.*?<\s*\/\s*script\s*>/is', '', $svg);
        $clean = (string) preg_replace('/<\s*foreignObject\b[^>]*>.*?<\s*\/\s*foreignObject\s*>/is', '', $clean);
        $clean = (string) preg_replace('/\son[a-z]+\s*=\s*(?:"[^"]*"|\'[^\']*\'|[^\s>]+)/i', '', $clean);
        $clean = (string) preg_replace('/javascript\s*:/i', '', $clean);

        if (preg_match('/(<svg\b[^>]*>.*<\/svg>)/is', $clean, $m)) {
            return $m[1];
        }

        return '';
    }

    /**
     * @param  array<int, string>  $points
     */
    private function buildFallbackDiagramSvg(
        string $title,
        array $points,
        int $w = 920,
        int $h = 540,
        string $mode = 'diagram',
        string $prompt = '',
    ): string {
        $esc = static fn (string $s, int $lim = 52): string => htmlspecialchars(Str::limit($s, $lim, '…'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $cards = array_values(array_filter(array_map('strval', $points)));
        if (count($cards) === 0 && $prompt !== '') {
            $chunks = preg_split('/[,;|->]+/', $prompt) ?: [];
            foreach ($chunks as $chunk) {
                $cleanChunk = trim($chunk);
                if (mb_strlen($cleanChunk) >= 3) {
                    $cards[] = Str::limit($cleanChunk, 42, '');
                }
            }
        }
        if (count($cards) === 0) {
            $cards = ['Core Foundation', 'Key Process / Flow', 'Practical Output'];
        }

        $cards = array_slice($cards, 0, 4);
        $palette = ['#e5c1a7', '#93c5fd', '#6ee7b7', '#c4b5fd'];
        $safeTitle = $esc($title, 56);
        $titleX = (int) ($w / 2);
        $defs = '<defs>'
            .'<radialGradient id="eveBgGrad" cx="50%" cy="35%" r="75%"><stop offset="0%" stop-color="#1d1729"/><stop offset="100%" stop-color="#0f0c16"/></radialGradient>'
            .'<marker id="eveArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#e5c1a7"/></marker>'
            .'</defs>';
        $body = '';

        if ($mode === 'chart') {
            $bars = [78, 56, 88, 66];
            $chartLeft = 110;
            $chartBottom = 430;
            $chartHeight = 260;
            $body .= "<line x1=\"{$chartLeft}\" y1=\"160\" x2=\"{$chartLeft}\" y2=\"{$chartBottom}\" stroke=\"rgba(229,193,167,0.45)\" stroke-width=\"2\"/>";
            $body .= "<line x1=\"{$chartLeft}\" y1=\"{$chartBottom}\" x2=\"830\" y2=\"{$chartBottom}\" stroke=\"rgba(229,193,167,0.45)\" stroke-width=\"2\"/>";
            $slotW = (int) (700 / max(1, count($cards)));
            foreach ($cards as $i => $lbl) {
                $pct = $bars[$i % count($bars)];
                $bh = (int) (($pct / 100) * $chartHeight);
                $bx = $chartLeft + 36 + $i * $slotW;
                $bw = min(96, $slotW - 44);
                $by = $chartBottom - $bh;
                $col = $palette[$i % count($palette)];
                $cx = $bx + (int) ($bw / 2);
                $body .= "<rect x=\"{$bx}\" y=\"{$by}\" width=\"{$bw}\" height=\"{$bh}\" rx=\"10\" fill=\"{$col}\" fill-opacity=\"0.86\"/>";
                $body .= "<text x=\"{$cx}\" y=\"".($by - 10)."\" text-anchor=\"middle\" fill=\"{$col}\" font-family=\"sans-serif\" font-size=\"13\" font-weight=\"bold\">{$pct}%</text>";
                $body .= "<text x=\"{$cx}\" y=\"".($chartBottom + 26)."\" text-anchor=\"middle\" fill=\"#f6f1eb\" font-family=\"sans-serif\" font-size=\"12.5\">".$esc($lbl, 20).'</text>';
            }
        } elseif ($mode === 'map') {
            $body .= '<rect x="70" y="115" width="780" height="365" rx="18" fill="#171422" stroke="rgba(147,197,253,0.28)" stroke-width="1.5" stroke-dasharray="6 5"/>';
            $coords = [[220, 230], [460, 185], [690, 255], [460, 385]];
            $used = [];
            foreach ($cards as $i => $lbl) {
                [$px, $py] = $coords[$i % count($coords)];
                $col = $palette[$i % count($palette)];
                $used[] = [$px, $py];
                if ($i > 0) {
                    [$prevX, $prevY] = $used[$i - 1];
                    $body .= "<line x1=\"{$prevX}\" y1=\"{$prevY}\" x2=\"{$px}\" y2=\"{$py}\" stroke=\"#e5c1a7\" stroke-width=\"2\" stroke-dasharray=\"5 4\" marker-end=\"url(#eveArrow)\"/>";
                }
                $body .= "<circle cx=\"{$px}\" cy=\"{$py}\" r=\"16\" fill=\"{$col}\" fill-opacity=\"0.22\" stroke=\"{$col}\" stroke-width=\"2\"/>";
                $body .= "<circle cx=\"{$px}\" cy=\"{$py}\" r=\"5\" fill=\"{$col}\"/>";
                $body .= "<rect x=\"".($px - 88)."\" y=\"".($py + 22)."\" width=\"176\" height=\"34\" rx=\"9\" fill=\"#12101a\" stroke=\"{$col}\" stroke-opacity=\"0.55\" stroke-width=\"1\"/>";
                $body .= "<text x=\"{$px}\" y=\"".($py + 44)."\" text-anchor=\"middle\" fill=\"#f6f1eb\" font-family=\"sans-serif\" font-size=\"12\">".$esc($lbl, 24).'</text>';
            }
        } elseif ($mode === 'image') {
            $body .= '<circle cx="460" cy="285" r="145" fill="rgba(229,193,167,0.12)" stroke="#e5c1a7" stroke-opacity="0.45" stroke-width="2"/>';
            $body .= '<circle cx="460" cy="285" r="95" fill="rgba(147,197,253,0.12)" stroke="#93c5fd" stroke-opacity="0.45" stroke-width="1.5"/>';
            $body .= '<circle cx="460" cy="285" r="48" fill="#e5c1a7" fill-opacity="0.22"/>';
            $body .= '<text x="460" y="290" text-anchor="middle" fill="#f6f1eb" font-family="sans-serif" font-size="16" font-weight="bold">'.$esc($title, 26).'</text>';
            foreach ($cards as $i => $lbl) {
                $yPos = 450 + ($i % 2) * 0;
                $xPos = 140 + $i * 210;
                $col = $palette[$i % count($palette)];
                $body .= "<rect x=\"".($xPos - 75)."\" y=\"{$yPos}\" width=\"150\" height=\"36\" rx=\"18\" fill=\"#1b1726\" stroke=\"{$col}\" stroke-opacity=\"0.65\"/>";
                $body .= "<text x=\"{$xPos}\" y=\"".($yPos + 22)."\" text-anchor=\"middle\" fill=\"#f6f1eb\" font-family=\"sans-serif\" font-size=\"11.5\">".$esc($lbl, 20).'</text>';
            }
        } else {
            $count = count($cards);
            $cardW = (int) (($w - 90 - (($count - 1) * 24)) / $count);
            $y = (int) ($h * 0.36);
            $cardH = 152;
            foreach ($cards as $i => $pt) {
                $x = 45 + $i * ($cardW + 24);
                $stroke = $palette[$i % count($palette)];
                $stepNum = $i + 1;
                $cx = $x + (int) ($cardW / 2);
                $body .= "<rect x=\"{$x}\" y=\"{$y}\" width=\"{$cardW}\" height=\"{$cardH}\" rx=\"14\" fill=\"#1b1726\" stroke=\"{$stroke}\" stroke-width=\"2\"/>";
                $body .= "<text x=\"{$cx}\" y=\"".($y + 34)."\" text-anchor=\"middle\" fill=\"{$stroke}\" font-family=\"sans-serif\" font-size=\"13\" font-weight=\"bold\">STEP {$stepNum}</text>";
                $body .= "<text x=\"{$cx}\" y=\"".($y + 82)."\" text-anchor=\"middle\" fill=\"#f6f1eb\" font-family=\"sans-serif\" font-size=\"13\">".$esc((string) $pt, 26).'</text>';
                if ($i < $count - 1) {
                    $ax1 = $x + $cardW + 4;
                    $ax2 = $x + $cardW + 20;
                    $ay = $y + (int) ($cardH / 2);
                    $body .= "<line x1=\"{$ax1}\" y1=\"{$ay}\" x2=\"{$ax2}\" y2=\"{$ay}\" stroke=\"#e5c1a7\" stroke-width=\"2.4\" marker-end=\"url(#eveArrow)\"/>";
                }
            }
        }

        return "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {$w} {$h}\">{$defs}"
            ."<rect width=\"{$w}\" height=\"{$h}\" rx=\"18\" fill=\"url(#eveBgGrad)\" stroke=\"rgba(229,193,167,0.3)\" stroke-width=\"2\"/>"
            ."<text x=\"{$titleX}\" y=\"68\" text-anchor=\"middle\" fill=\"#e5c1a7\" font-family=\"sans-serif\" font-size=\"21\" font-weight=\"bold\">{$safeTitle}</text>"
            .$body
            .'</svg>';
    }

    /**
     * Renders a crisp, guaranteed-non-overlapping chalkboard SVG diagram per whiteboard scene.
     *
     * @param  array<string, mixed>  $spec
     * @param  array<int, string>  $fallbackPoints
     */
    private function buildSceneDiagramSvg(string $heading, array $spec, array $fallbackPoints): string
    {
        $w = 800;
        $h = 380;
        $esc = static fn (string $s, int $lim = 30): string => htmlspecialchars(Str::limit(trim($s), $lim, '…'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $layout = strtolower((string) ($spec['layout'] ?? 'flow'));
        $rawNodes = is_array($spec['nodes'] ?? null) ? $spec['nodes'] : [];

        $nodes = [];
        foreach (array_slice($rawNodes, 0, 4) as $n) {
            if (is_array($n) && ! empty($n['label'])) {
                $nodes[] = [
                    'label' => (string) $n['label'],
                    'detail' => (string) ($n['detail'] ?? ''),
                ];
            }
        }
        if (count($nodes) === 0) {
            foreach (array_slice($fallbackPoints, 0, 4) as $pt) {
                $nodes[] = ['label' => $pt, 'detail' => 'Key takeaway'];
            }
        }
        if (count($nodes) === 0) {
            $nodes = [['label' => $heading, 'detail' => 'Visual overview']];
        }

        $palette = ['#e5c1a7', '#93c5fd', '#6ee7b7', '#fcd34d'];
        $defs = '<defs><marker id="wbArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#e5c1a7"/></marker></defs>';
        $body = '';

        if ($layout === 'layers') {
            $count = count($nodes);
            $layerH = 54;
            $gap = 12;
            $startY = (int) (($h - ($count * $layerH + ($count - 1) * $gap) + 46) / 2);
            foreach ($nodes as $i => $nd) {
                $y = $startY + $i * ($layerH + $gap);
                $stroke = $palette[$i % count($palette)];
                $body .= "<rect x=\"90\" y=\"{$y}\" width=\"620\" height=\"{$layerH}\" rx=\"12\" fill=\"#191625\" stroke=\"{$stroke}\" stroke-width=\"2\"/>";
                $body .= "<text x=\"120\" y=\"".($y + 24)."\" fill=\"{$stroke}\" font-family=\"sans-serif\" font-size=\"14\" font-weight=\"bold\">".$esc($nd['label'], 36).'</text>';
                if ($nd['detail'] !== '') {
                    $body .= "<text x=\"120\" y=\"".($y + 42)."\" fill=\"#d6ced9\" font-family=\"sans-serif\" font-size=\"12\">".$esc($nd['detail'], 56).'</text>';
                }
            }
        } elseif ($layout === 'compare' && count($nodes) >= 2) {
            $cols = array_slice($nodes, 0, 2);
            foreach ($cols as $i => $nd) {
                $x = $i === 0 ? 52 : 420;
                $stroke = $palette[$i];
                $cx = $x + 164;
                $body .= "<rect x=\"{$x}\" y=\"110\" width=\"328\" height=\"210\" rx=\"16\" fill=\"#191625\" stroke=\"{$stroke}\" stroke-width=\"2\"/>";
                $body .= "<text x=\"{$cx}\" y=\"158\" text-anchor=\"middle\" fill=\"{$stroke}\" font-family=\"sans-serif\" font-size=\"17\" font-weight=\"bold\">".$esc($nd['label'], 26).'</text>';
                $body .= "<line x1=\"".($x + 36)."\" y1=\"178\" x2=\"".($x + 292)."\" y2=\"178\" stroke=\"{$stroke}\" stroke-opacity=\"0.35\" stroke-width=\"1\"/>";
                $body .= "<text x=\"{$cx}\" y=\"224\" text-anchor=\"middle\" fill=\"#f6f1eb\" font-family=\"sans-serif\" font-size=\"13.5\">".$esc($nd['detail'] ?: 'Core aspect', 36).'</text>';
            }
            $body .= '<circle cx="400" cy="215" r="20" fill="#12101a" stroke="#e5c1a7" stroke-width="2"/><text x="400" y="220" text-anchor="middle" fill="#e5c1a7" font-family="sans-serif" font-size="12" font-weight="bold">VS</text>';
        } elseif ($layout === 'cycle' && count($nodes) >= 3) {
            $cx = 400;
            $cy = 218;
            $rx = 215;
            $ry = 98;
            $body .= "<ellipse cx=\"{$cx}\" cy=\"{$cy}\" rx=\"{$rx}\" ry=\"{$ry}\" fill=\"none\" stroke=\"rgba(229,193,167,0.38)\" stroke-width=\"2\" stroke-dasharray=\"7 6\"/>";
            $count = count($nodes);
            foreach ($nodes as $i => $nd) {
                $angle = -M_PI_2 + ($i * 2 * M_PI / $count);
                $nx = (int) ($cx + cos($angle) * $rx) - 95;
                $ny = (int) ($cy + sin($angle) * $ry) - 32;
                $stroke = $palette[$i % count($palette)];
                $body .= "<rect x=\"{$nx}\" y=\"{$ny}\" width=\"190\" height=\"64\" rx=\"13\" fill=\"#191625\" stroke=\"{$stroke}\" stroke-width=\"2\"/>";
                $body .= "<text x=\"".($nx + 95)."\" y=\"".($ny + 27)."\" text-anchor=\"middle\" fill=\"{$stroke}\" font-family=\"sans-serif\" font-size=\"13.5\" font-weight=\"bold\">".$esc($nd['label'], 22).'</text>';
                if ($nd['detail'] !== '') {
                    $body .= "<text x=\"".($nx + 95)."\" y=\"".($ny + 46)."\" text-anchor=\"middle\" fill=\"#d6ced9\" font-family=\"sans-serif\" font-size=\"11\">".$esc($nd['detail'], 28).'</text>';
                }
            }
        } else {
            // Clean horizontal flow diagram with connecting arrows
            $count = count($nodes);
            $gap = 26;
            $boxW = (int) (($w - 84 - (($count - 1) * $gap)) / $count);
            $boxH = 148;
            $y = 142;
            foreach ($nodes as $i => $nd) {
                $x = 42 + $i * ($boxW + $gap);
                $stroke = $palette[$i % count($palette)];
                $cx = $x + (int) ($boxW / 2);
                $step = $i + 1;
                $body .= "<rect x=\"{$x}\" y=\"{$y}\" width=\"{$boxW}\" height=\"{$boxH}\" rx=\"14\" fill=\"#191625\" stroke=\"{$stroke}\" stroke-width=\"2\"/>";
                $body .= "<circle cx=\"{$cx}\" cy=\"".($y + 26)."\" r=\"13\" fill=\"{$stroke}\"/><text x=\"{$cx}\" y=\"".($y + 30)."\" text-anchor=\"middle\" fill=\"#141018\" font-family=\"sans-serif\" font-size=\"12\" font-weight=\"bold\">{$step}</text>";
                $body .= "<text x=\"{$cx}\" y=\"".($y + 68)."\" text-anchor=\"middle\" fill=\"#f6f1eb\" font-family=\"sans-serif\" font-size=\"13.5\" font-weight=\"bold\">".$esc($nd['label'], 22).'</text>';
                if ($nd['detail'] !== '') {
                    $body .= "<text x=\"{$cx}\" y=\"".($y + 98)."\" text-anchor=\"middle\" fill=\"#bfb5c4\" font-family=\"sans-serif\" font-size=\"11.5\">".$esc($nd['detail'], 26).'</text>';
                }
                if ($i < $count - 1) {
                    $ax1 = $x + $boxW + 3;
                    $ax2 = $x + $boxW + $gap - 4;
                    $ay = $y + (int) ($boxH / 2);
                    $body .= "<line x1=\"{$ax1}\" y1=\"{$ay}\" x2=\"{$ax2}\" y2=\"{$ay}\" stroke=\"#e5c1a7\" stroke-width=\"2.4\" marker-end=\"url(#wbArrow)\"/>";
                }
            }
        }

        $safeHeading = $esc($heading, 52);

        return "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {$w} {$h}\">{$defs}"
            ."<rect width=\"{$w}\" height=\"{$h}\" rx=\"16\" fill=\"#111018\" stroke=\"rgba(229,193,167,0.28)\" stroke-width=\"1.5\"/>"
            ."<text x=\"400\" y=\"52\" text-anchor=\"middle\" fill=\"#e5c1a7\" font-family=\"sans-serif\" font-size=\"19\" font-weight=\"bold\">{$safeHeading}</text>"
            ."<line x1=\"180\" y1=\"68\" x2=\"620\" y2=\"68\" stroke=\"rgba(229,193,167,0.2)\" stroke-width=\"1\"/>"
            .$body
            .'</svg>';
    }
}
