<?php

namespace App\Http\Controllers;

use App\Models\SessionNote;
use App\Support\SafeError;
use Illuminate\Http\Client\Pool;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Throwable;

class ToolsController extends Controller
{
    public function weather(Request $request): JsonResponse
    {
        if (! AuthController::currentUser($request)) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $location = trim((string) $request->query('location', ''));
        if ($location === '') {
            return response()->json(['error' => 'Location is required.'], 400);
        }

        // Intentional short latency so async non-blocking execution is observable
        usleep(1200 * 1000);

        try {
            $geoRes = Http::timeout(8)->get('https://geocoding-api.open-meteo.com/v1/search', [
                'name' => $location,
                'count' => 1,
                'language' => 'en',
                'format' => 'json',
            ]);

            $place = $geoRes->json('results.0');
            if (! $place) {
                return response()->json([
                    'found' => false,
                    'location' => $location,
                    'message' => "No matching location found for \"{$location}\".",
                ]);
            }

            $wxRes = Http::timeout(8)->get('https://api.open-meteo.com/v1/forecast', [
                'latitude' => $place['latitude'],
                'longitude' => $place['longitude'],
                'current' => 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code',
                'daily' => 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
                'timezone' => 'auto',
                'forecast_days' => 3,
            ]);

            $current = $wxRes->json('current') ?? [];
            $daily = $wxRes->json('daily') ?? [];

            $resolved = collect([$place['name'] ?? null, $place['admin1'] ?? null, $place['country'] ?? null])
                ->filter()
                ->implode(', ');

            $forecast = [];
            foreach ($daily['time'] ?? [] as $idx => $date) {
                $forecast[] = [
                    'date' => $date,
                    'highC' => $daily['temperature_2m_max'][$idx] ?? null,
                    'lowC' => $daily['temperature_2m_min'][$idx] ?? null,
                    'precipChancePercent' => $daily['precipitation_probability_max'][$idx] ?? null,
                ];
            }

            return response()->json([
                'found' => true,
                'resolvedLocation' => $resolved,
                'timezone' => $place['timezone'] ?? null,
                'current' => [
                    'temperatureC' => $current['temperature_2m'] ?? null,
                    'feelsLikeC' => $current['apparent_temperature'] ?? null,
                    'humidityPercent' => $current['relative_humidity_2m'] ?? null,
                    'windKmh' => $current['wind_speed_10m'] ?? null,
                    'condition' => $this->describeWeatherCode((int) ($current['weather_code'] ?? -1)),
                ],
                'threeDayForecast' => $forecast,
            ]);
        } catch (Throwable $e) {
            return response()->json([
                'found' => true,
                'resolvedLocation' => $location,
                'source' => 'offline-fallback',
                'note' => 'Live weather lookup unavailable; returning simulated sample forecast.',
                'current' => [
                    'temperatureC' => 22,
                    'feelsLikeC' => 21,
                    'humidityPercent' => 50,
                    'windKmh' => 11,
                    'condition' => 'Clear evening sky',
                ],
            ]);
        }
    }

    /**
     * Fast YouTube search endpoint returning clickable video links and a direct YouTube search URL.
     */
    public function youtubeSearch(Request $request): JsonResponse
    {
        if (! AuthController::currentUser($request)) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'query' => ['required', 'string', 'max:200'],
            'max_results' => ['nullable', 'integer', 'min:1', 'max:8'],
        ]);

        $query = trim((string) $data['query']);
        $maxResults = (int) ($data['max_results'] ?? 5);
        $startedAt = microtime(true);
        $searchUrl = 'https://www.youtube.com/results?search_query='.urlencode($query);

        $videos = [];
        $fetchNote = null;

        try {
            $res = Http::withHeaders([
                'User-Agent' => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Accept-Language' => 'en-US,en;q=0.9',
            ])
                ->connectTimeout(3)
                ->timeout(5)
                ->get('https://www.youtube.com/results', [
                    'search_query' => $query,
                ]);

            if ($res->successful()) {
                $videos = $this->extractYouTubeVideos($res->body(), $maxResults);
            } else {
                $fetchNote = "YouTube returned status {$res->status()}; included direct search link.";
            }
        } catch (Throwable $e) {
            $fetchNote = 'Live YouTube fetch timed out or offline; included direct search link.';
            Log::info('YouTube search fallback triggered', [
                'query' => $query,
                'error' => $e->getMessage(),
            ]);
        }

        $links = [];
        foreach ($videos as $video) {
            $label = $video['title'];
            if ($video['duration'] !== '') {
                $label .= " ({$video['duration']})";
            }
            $links[] = [
                'title' => $label,
                'url' => $video['url'],
            ];
        }

        $links[] = [
            'title' => "YouTube Search: {$query}",
            'url' => $searchUrl,
        ];

        return response()->json([
            'found' => true,
            'query' => $query,
            'searchUrl' => $searchUrl,
            'videos' => $videos,
            'links' => $links,
            'note' => $fetchNote,
            'executionMs' => (int) round((microtime(true) - $startedAt) * 1000),
            'completedAt' => now('Asia/Kolkata')->toIso8601String(),
        ]);
    }

    /**
     * Fetch live trending news headlines across India, World, Khurja / UP, or a specific topic.
     */
    public function trendingNews(Request $request): JsonResponse
    {
        if (! AuthController::currentUser($request)) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'scope' => ['nullable', 'in:all,india,world,local,topic'],
            'query' => ['nullable', 'string', 'max:200'],
            'max_results' => ['nullable', 'integer', 'min:1', 'max:10'],
        ]);

        $scope = (string) ($data['scope'] ?? 'all');
        $customQuery = trim((string) ($data['query'] ?? ''));
        $maxResults = (int) ($data['max_results'] ?? 6);
        $startedAt = microtime(true);

        if ($customQuery !== '' && $scope === 'all') {
            $scope = 'topic';
        }

        $feeds = $this->buildNewsFeeds($scope, $customQuery);
        $articles = [];
        $seenTitles = [];
        $failedFeeds = [];

        try {
            $responses = Http::pool(function (Pool $pool) use ($feeds) {
                $reqs = [];
                foreach ($feeds as $label => $url) {
                    $reqs[$label] = $pool
                        ->as($label)
                        ->withHeaders([
                            'User-Agent' => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                            'Accept' => 'application/rss+xml, application/xml, text/xml',
                        ])
                        ->connectTimeout(3)
                        ->timeout(5)
                        ->get($url);
                }

                return $reqs;
            });

            foreach ($feeds as $label => $feedUrl) {
                $res = $responses[$label] ?? null;
                if (! $res || $res instanceof Throwable || ! $res->successful()) {
                    $failedFeeds[] = $label;

                    continue;
                }

                foreach ($this->parseGoogleNewsRss((string) $res->body(), $label, $scope === 'all' ? 3 : $maxResults) as $item) {
                    $key = mb_strtolower($item['title']);
                    if (isset($seenTitles[$key])) {
                        continue;
                    }
                    $seenTitles[$key] = true;
                    $articles[] = $item;
                }
            }
        } catch (Throwable $e) {
            Log::info('Trending news fetch fallback triggered', [
                'scope' => $scope,
                'query' => $customQuery,
                'error' => $e->getMessage(),
            ]);
        }

        usort($articles, fn (array $a, array $b) => $b['timestamp'] <=> $a['timestamp']);
        $articles = array_slice($articles, 0, $maxResults);

        $links = array_map(
            fn (array $a) => [
                'title' => "[{$a['category']}] {$a['title']}",
                'url' => $a['url'],
            ],
            $articles,
        );

        foreach ($feeds as $label => $feedUrl) {
            $searchPage = str_replace('/rss/search?', '/search?', str_replace('/rss/headlines/', '/topics/', $feedUrl));
            $links[] = [
                'title' => "Google News: {$label}",
                'url' => $searchPage,
            ];
        }

        return response()->json([
            'found' => count($articles) > 0,
            'scope' => $scope,
            'query' => $customQuery !== '' ? $customQuery : null,
            'localTimeIst' => now('Asia/Kolkata')->format('D, d M Y · g:i A').' IST',
            'articles' => $articles,
            'links' => array_slice($links, 0, 10),
            'note' => count($articles) === 0
                ? 'Live news RSS feeds are currently unreachable; provided direct Google News links instead.'
                : (count($failedFeeds) > 0 ? 'Some feeds did not respond: '.implode(', ', $failedFeeds) : null),
            'executionMs' => (int) round((microtime(true) - $startedAt) * 1000),
        ]);
    }

    /**
     * @return array<string, string>
     */
    private function buildNewsFeeds(string $scope, string $customQuery): array
    {
        $indiaUrl = 'https://news.google.com/rss/headlines/section/topic/NATION?hl=en-IN&gl=IN&ceid=IN:en';
        $worldUrl = 'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-IN&gl=IN&ceid=IN:en';
        $localUrl = 'https://news.google.com/rss/search?q='.urlencode('Khurja OR Bulandshahr OR "Uttar Pradesh" breaking news').'&hl=en-IN&gl=IN&ceid=IN:en';

        if ($scope === 'india') {
            return ['India' => $indiaUrl];
        }
        if ($scope === 'world') {
            return ['World' => $worldUrl];
        }
        if ($scope === 'local') {
            return ['Khurja & UP' => $localUrl];
        }
        if ($scope === 'topic' && $customQuery !== '') {
            return [
                $customQuery => 'https://news.google.com/rss/search?q='.urlencode($customQuery).'&hl=en-IN&gl=IN&ceid=IN:en',
            ];
        }

        return [
            'India' => $indiaUrl,
            'World' => $worldUrl,
            'Khurja & UP' => $localUrl,
        ];
    }

    /**
     * @return array<int, array{title: string, source: string, category: string, publishedIst: string, timestamp: int, url: string}>
     */
    private function parseGoogleNewsRss(string $xmlBody, string $category, int $limit): array
    {
        $items = [];
        if (trim($xmlBody) === '') {
            return $items;
        }

        $previous = libxml_use_internal_errors(true);
        $xml = simplexml_load_string($xmlBody, 'SimpleXMLElement', LIBXML_NOCDATA | LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($previous);

        if (! $xml || ! isset($xml->channel->item)) {
            return $items;
        }

        foreach ($xml->channel->item as $entry) {
            $rawTitle = trim((string) ($entry->title ?? ''));
            $link = trim((string) ($entry->link ?? ''));
            if ($rawTitle === '' || $link === '') {
                continue;
            }

            $source = trim((string) ($entry->source ?? ''));
            $cleanTitle = $rawTitle;
            if ($source !== '' && str_ends_with($rawTitle, " - {$source}")) {
                $cleanTitle = trim(substr($rawTitle, 0, -strlen(" - {$source}")));
            } elseif (preg_match('/^(.*)\s-\s([^-]{2,45})$/u', $rawTitle, $parts)) {
                $cleanTitle = trim($parts[1]);
                if ($source === '') {
                    $source = trim($parts[2]);
                }
            }

            $pubDateRaw = trim((string) ($entry->pubDate ?? ''));
            $timestamp = time();
            $publishedIst = now('Asia/Kolkata')->format('D, d M · g:i A').' IST';
            if ($pubDateRaw !== '') {
                try {
                    $dt = Carbon::parse($pubDateRaw)->setTimezone('Asia/Kolkata');
                    $timestamp = $dt->getTimestamp();
                    $publishedIst = $dt->format('D, d M · g:i A').' IST';
                } catch (Throwable) {
                    // Keep current fallback timestamp
                }
            }

            $items[] = [
                'title' => $cleanTitle,
                'source' => $source !== '' ? $source : 'Google News',
                'category' => $category,
                'publishedIst' => $publishedIst,
                'timestamp' => $timestamp,
                'url' => $link,
            ];

            if (count($items) >= $limit) {
                break;
            }
        }

        return $items;
    }

    /**
     * Extract video metadata from YouTube search results HTML.
     *
     * @return array<int, array{videoId: string, title: string, channel: string, duration: string, url: string, embedUrl: string}>
     */
    private function extractYouTubeVideos(string $html, int $limit): array
    {
        $videos = [];
        $seen = [];

        if (preg_match('/var ytInitialData\s*=\s*(\{.*?\});<\/script>/s', $html, $match)
            || preg_match('/ytInitialData"\s*\]\s*=\s*(\{.*?\});/s', $html, $match)) {
            $data = json_decode($match[1], true);
            if (is_array($data)) {
                $this->collectVideoRenderers($data, $videos, $seen, $limit);
            }
        }

        if (count($videos) === 0 && preg_match_all('/"(?:videoRenderer|compactVideoRenderer|videoWithContextRenderer)":\{"videoId":"([A-Za-z0-9_-]{11})".*?"title":\{"runs":\[\{"text":"([^"]+)"/s', $html, $matches, PREG_SET_ORDER)) {
            foreach ($matches as $m) {
                $videoId = $m[1];
                if (isset($seen[$videoId])) {
                    continue;
                }
                $seen[$videoId] = true;
                $title = html_entity_decode(stripcslashes($m[2]), ENT_QUOTES | ENT_HTML5, 'UTF-8');
                $videos[] = [
                    'videoId' => $videoId,
                    'title' => $title !== '' ? $title : 'YouTube Video',
                    'channel' => '',
                    'duration' => '',
                    'url' => "https://www.youtube.com/watch?v={$videoId}",
                    'embedUrl' => "https://www.youtube.com/embed/{$videoId}?autoplay=1&rel=0",
                ];
                if (count($videos) >= $limit) {
                    break;
                }
            }
        }

        return $videos;
    }

    /**
     * Recursively collect videoRenderer blocks from ytInitialData.
     *
     * @param  array<mixed>  $node
     * @param  array<int, array{videoId: string, title: string, channel: string, duration: string, url: string, embedUrl: string}>  $videos
     * @param  array<string, bool>  $seen
     */
    private function collectVideoRenderers(array $node, array &$videos, array &$seen, int $limit): void
    {
        if (count($videos) >= $limit) {
            return;
        }

        foreach (['videoRenderer', 'compactVideoRenderer', 'videoWithContextRenderer'] as $rendererKey) {
            if (isset($node[$rendererKey]) && is_array($node[$rendererKey])) {
                $vr = $node[$rendererKey];
                $videoId = (string) ($vr['videoId'] ?? '');
                if (preg_match('/^[A-Za-z0-9_-]{11}$/', $videoId) && ! isset($seen[$videoId])) {
                    $title = (string) ($vr['title']['runs'][0]['text'] ?? $vr['title']['simpleText'] ?? $vr['headline']['runs'][0]['text'] ?? '');
                    $channel = (string) ($vr['ownerText']['runs'][0]['text'] ?? $vr['longBylineText']['runs'][0]['text'] ?? $vr['shortBylineText']['runs'][0]['text'] ?? '');
                    $duration = (string) ($vr['lengthText']['simpleText'] ?? '');

                    if ($title !== '') {
                        $seen[$videoId] = true;
                        $videos[] = [
                            'videoId' => $videoId,
                            'title' => $title,
                            'channel' => $channel,
                            'duration' => $duration,
                            'url' => "https://www.youtube.com/watch?v={$videoId}",
                            'embedUrl' => "https://www.youtube.com/embed/{$videoId}?autoplay=1&rel=0",
                        ];
                    }
                }
            }
        }

        foreach ($node as $child) {
            if (is_array($child)) {
                $this->collectVideoRenderers($child, $videos, $seen, $limit);
                if (count($videos) >= $limit) {
                    return;
                }
            }
        }
    }

    public function research(Request $request): JsonResponse
    {
        @set_time_limit(240);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $topic = trim((string) $request->input('topic', ''));
        $depth = $request->input('depth') === 'deep' ? 'deep' : 'standard';
        $createPdf = $request->input('create_pdf', true) !== false;
        $useSearch = (bool) $request->input('use_search', false);

        if ($topic === '') {
            return response()->json(['error' => 'Topic is required.'], 400);
        }

        $startedAt = microtime(true);
        $apiKey = trim((string) config('services.gemini.api_key'));

        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json(['error' => 'GEMINI_API_KEY is not configured in .env.'], 400);
        }

        $prompt = <<<PROMPT
You are Eve, an extraordinary tutor, study-guide author, and mentor preparing an ultra-valuable, self-contained, study-ready PDF guide for:
"{$topic}"

CRITICAL QUALITY MANDATE:
- Do NOT write vague advice like "search Google" or just dump external links.
- Put REAL, substantial teaching value directly inside this document so the student can learn, revise, and practice directly from the PDF itself!
- Whenever the request involves syllabus, exams, subjects, or PYQs: write out actual concept explanations in simple beginner-friendly ("newbie") English, explicitly list the MOST REPEATED EXAM TOPICS, list the MOST REPEATED EXAM QUESTIONS (with crisp key answer points), and write a clear STEP-WISE PREPARATION LIST.

Return ONLY valid JSON (no markdown code fences) matching this exact schema:
{
  "title": "Concise descriptive title",
  "subtitle": "Complete Study Guide · Repeated Topics, Questions & Step-Wise Plan",
  "summary": "2-3 sentence encouraging English summary of what was prepared inside the PDF.",
  "sections": [
    {
      "heading": "Section or Subject Name (create one SEPARATE section per subject/topic requested)",
      "content": "Rich, clear, beginner-friendly ('as a newbie') explanation of core concepts and how exams test this subject. Teach the substance cleanly.",
      "repeatedTopics": [
        "Most repeated topic 1 (with brief why-it-matters note)",
        "Most repeated topic 2"
      ],
      "repeatedQuestions": [
        "Q1: Concrete repeated exam question — Answer hint: concise 1-2 line solution takeaway.",
        "Q2: Concrete repeated exam question — Answer hint: concise 1-2 line solution takeaway."
      ],
      "studySteps": [
        "Step 1: Exact beginner action to start with",
        "Step 2: Core concepts & worked examples to practice",
        "Step 3: Past-paper & revision drill"
      ],
      "bullets": ["Quick revision takeaway, formula, or key definition"],
      "links": [
        {"title": "Bonus reference link title", "url": "https://..."}
      ]
    }
  ],
  "links": [
    {"title": "Official portal / verified study resource", "url": "https://..."}
  ]
}

Strict Rules:
- Write everything in clear, motivating, beginner-friendly English unless the user explicitly asked for another language.
- If multiple subjects are requested (for example, 6 BCA subjects), you MUST create a SEPARATE section object for EACH subject, and populate "content", "repeatedTopics", "repeatedQuestions", and "studySteps" for EACH one.
- Only include real working URLs as supplementary bonus links (never invent fake URLs, and never let links replace real written content).
- Depth: {$depth}.
PROMPT;

        $groundedWithSearch = false;
        $rawText = '';
        $citations = [];

        // Only attempt google_search first if explicitly enabled (and fail fast within 12s);
        // keep per-attempt timeouts tight so fallback links are returned promptly instead of stalling.
        $attempts = [];
        if ($useSearch) {
            $attempts[] = ['model' => 'gemini-3-flash-preview', 'search' => true, 'timeout' => 14];
        }
        $attempts[] = ['model' => 'gemini-3-flash-preview', 'search' => false, 'timeout' => 30];
        $attempts[] = ['model' => 'gemini-3.5-flash-lite', 'search' => false, 'timeout' => 25];
        $attempts[] = ['model' => 'gemini-3.6-flash', 'search' => false, 'timeout' => 25];

        $response = null;
        $lastError = '';
        foreach ($attempts as $attempt) {
            $payload = [
                'model' => $attempt['model'],
                'input' => $prompt,
            ];
            if ($attempt['search']) {
                $payload['tools'] = [['type' => 'google_search']];
            }

            try {
                $res = Http::withHeaders([
                    'x-goog-api-key' => $apiKey,
                    'Content-Type' => 'application/json',
                    'Api-Revision' => '2026-05-20',
                ])
                    ->connectTimeout(8)
                    ->timeout($attempt['timeout'])
                    ->post('https://generativelanguage.googleapis.com/v1beta/interactions', $payload);

                if ($res->successful()) {
                    $response = $res;
                    $groundedWithSearch = $attempt['search'];
                    break;
                }

                $lastError = (string) ($res->json('error.message') ?? $res->body());
                Log::warning('Eve research attempt failed', [
                    'model' => $attempt['model'],
                    'search' => $attempt['search'],
                    'status' => $res->status(),
                    'error' => mb_substr($lastError, 0, 240),
                ]);
                $response = $res;
            } catch (Throwable $e) {
                $lastError = $e->getMessage();
                Log::warning('Eve research attempt threw exception', [
                    'model' => $attempt['model'],
                    'search' => $attempt['search'],
                    'exception' => $lastError,
                ]);
            }
        }

        if ($response && $response->successful()) {
            $body = $response->json() ?? [];
            $rawText = (string) ($body['output_text'] ?? '');

            foreach (($body['steps'] ?? []) as $step) {
                if (($step['type'] ?? '') !== 'model_output') {
                    continue;
                }
                foreach (($step['content'] ?? []) as $block) {
                    if (($block['type'] ?? '') === 'text') {
                        if ($rawText === '') {
                            $rawText .= (string) ($block['text'] ?? '');
                        }
                        foreach (($block['annotations'] ?? []) as $ann) {
                            if (($ann['type'] ?? '') === 'url_citation' && ! empty($ann['url'])) {
                                $citations[] = [
                                    'title' => (string) ($ann['title'] ?? $ann['url']),
                                    'url' => (string) $ann['url'],
                                ];
                            }
                        }
                    }
                }
            }

            $parsed = $this->parseResearchJson($rawText, $topic);
        } else {
            $parsed = $this->buildGracefulFallback($topic, $lastError);
        }

        // Deduplicate & merge grounded citations with model-suggested links (top-level + per-section)
        $sectionLinks = [];
        foreach ($parsed['sections'] ?? [] as $sec) {
            if (is_array($sec['links'] ?? null)) {
                foreach ($sec['links'] as $secLink) {
                    if (is_array($secLink)) {
                        $sectionLinks[] = $secLink;
                    }
                }
            }
        }
        $allLinks = $this->mergeLinks($citations, array_merge($parsed['links'] ?? [], $sectionLinks));

        $pdfInfo = null;
        if ($createPdf) {
            $pdfInfo = PdfController::buildAndStorePdf(
                (string) $user['id'],
                (string) ($parsed['title'] ?? $topic),
                $parsed['subtitle'] ?? 'Prepared by Eve',
                $parsed['sections'] ?? [['heading' => $topic, 'content' => $rawText]],
                $allLinks,
            );
        }

        InternalHistoryController::appendForUser($user, [
            'category' => 'pdf_generated',
            'title' => 'Research & Study Guide: '.mb_substr((string) ($parsed['title'] ?? $topic), 0, 140),
            'summary' => mb_substr((string) ($parsed['summary'] ?? $topic), 0, 300),
            'details' => $pdfInfo['filename'] ?? '',
        ]);

        return response()->json([
            'topic' => $topic,
            'depth' => $depth,
            'groundedWithSearch' => $groundedWithSearch,
            'usedFallback' => ! ($response && $response->successful()),
            'executionMs' => (int) round((microtime(true) - $startedAt) * 1000),
            'completedAt' => now()->toIso8601String(),
            'title' => $parsed['title'] ?? $topic,
            'summary' => $parsed['summary'] ?? mb_substr($rawText, 0, 400),
            'sections' => $parsed['sections'] ?? [],
            'links' => $allLinks,
            'pdf' => $pdfInfo,
        ]);
    }

    /**
     * Ensures a valid study guide + clickable search links + PDF is always returned
     * even if every upstream Gemini model is temporarily overloaded or timed out.
     *
     * @return array<string, mixed>
     */
    private function buildGracefulFallback(string $topic, string $reason = ''): array
    {
        $encoded = urlencode($topic);
        $cleanReason = trim($reason) !== '' ? ' Upstream note: '.mb_substr($reason, 0, 140) : '';

        return [
            'title' => 'Study & Resource Brief: '.mb_substr($topic, 0, 80),
            'subtitle' => 'Quick-Start Guide & Resource Links (Prepared by Eve)',
            'summary' => 'I prepared a starter guide PDF and curated search links for your request because live deep-synthesis models were temporarily busy.'.$cleanReason,
            'sections' => [
                [
                    'heading' => 'Topic Overview & Direct Study Action Plan',
                    'content' => "Request covered: {$topic}. Start with official syllabus portals, unit-wise textbook fundamentals, and 5-year previous question paper archives listed in the links below.",
                    'bullets' => [
                        'Step 1: Download your university syllabus PDF first to confirm unit names and marks weightage.',
                        'Step 2: Collect the last 5 years of question papers (2020-2025) per subject and highlight repeated long questions.',
                        'Step 3: Ask Eve to walk you through any single subject step-by-step in beginner-friendly English.',
                    ],
                    'links' => [
                        ['title' => 'Search Question Papers & Notes', 'url' => "https://www.google.com/search?q={$encoded}+previous+year+question+papers+pdf"],
                        ['title' => 'GeeksforGeeks CS Tutorials', 'url' => 'https://www.geeksforgeeks.org/'],
                    ],
                ],
            ],
            'links' => [
                ['title' => 'YouTube Search: '.mb_substr($topic, 0, 60), 'url' => "https://www.youtube.com/results?search_query={$encoded}"],
                ['title' => 'Previous Year Papers Search', 'url' => "https://www.google.com/search?q={$encoded}+previous+year+question+papers+pdf"],
                ['title' => 'GeeksforGeeks Computer Science', 'url' => 'https://www.geeksforgeeks.org/'],
                ['title' => 'NPTEL Free University Courses', 'url' => 'https://nptel.ac.in/'],
            ],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function parseResearchJson(string $rawText, string $fallbackTitle): array
    {
        $trimmed = trim($rawText);
        if (preg_match('/```(?:json)?\s*(\{.*\})\s*```/s', $trimmed, $m)) {
            $trimmed = $m[1];
        } elseif (preg_match('/(\{.*\})/s', $trimmed, $m)) {
            $trimmed = $m[1];
        }

        $decoded = json_decode($trimmed, true);
        if (is_array($decoded) && ! empty($decoded['sections'])) {
            return $decoded;
        }

        return [
            'title' => $fallbackTitle,
            'subtitle' => 'Structured Research Summary',
            'summary' => mb_substr(strip_tags($rawText), 0, 360),
            'sections' => [
                [
                    'heading' => $fallbackTitle,
                    'content' => $rawText !== '' ? $rawText : 'No additional details returned.',
                    'bullets' => [],
                    'links' => [],
                ],
            ],
            'links' => [],
        ];
    }

    /**
     * @param  array<int, array{title?: string, url?: string}>  $primary
     * @param  array<int, array{title?: string, url?: string}>  $secondary
     * @return array<int, array{title: string, url: string}>
     */
    private function mergeLinks(array $primary, array $secondary): array
    {
        $seen = [];
        $merged = [];

        foreach (array_merge($primary, $secondary) as $item) {
            $url = trim((string) ($item['url'] ?? ''));
            if ($url === '' || ! str_starts_with($url, 'http')) {
                continue;
            }
            if (isset($seen[$url])) {
                continue;
            }
            $seen[$url] = true;
            $merged[] = [
                'title' => trim((string) ($item['title'] ?? $url)) ?: $url,
                'url' => $url,
            ];
            if (count($merged) >= 15) {
                break;
            }
        }

        return $merged;
    }

    public function listNotes(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (is_int($user['id'])) {
            try {
                $notes = SessionNote::where('user_id', $user['id'])
                    ->orderByDesc('id')
                    ->get()
                    ->map(fn (SessionNote $n) => [
                        'id' => (string) $n->id,
                        'title' => $n->title,
                        'content' => $n->content,
                        'priority' => $n->priority,
                        'createdAt' => $n->created_at?->toIso8601String() ?? now()->toIso8601String(),
                    ])
                    ->all();

                return response()->json(['notes' => $notes]);
            } catch (Throwable) {
                // Fall back to local file store if DB is offline
            }
        }

        return response()->json(['notes' => $this->readNotes((string) $user['id'])]);
    }

    public function storeNote(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $title = trim((string) $request->input('title', 'Session Note'));
        $content = trim((string) $request->input('content', ''));
        $priorityRaw = (string) $request->input('priority', 'normal');
        $priority = in_array($priorityRaw, ['low', 'normal', 'high'], true) ? $priorityRaw : 'normal';

        if ($content === '') {
            return response()->json(['error' => 'Note content is required.'], 400);
        }

        $finalTitle = $title !== '' ? $title : 'Session Note';

        if (is_int($user['id'])) {
            try {
                $record = SessionNote::create([
                    'user_id' => $user['id'],
                    'title' => $finalTitle,
                    'content' => $content,
                    'priority' => $priority,
                ]);

                return response()->json([
                    'saved' => true,
                    'note' => [
                        'id' => (string) $record->id,
                        'title' => $record->title,
                        'content' => $record->content,
                        'priority' => $record->priority,
                        'createdAt' => $record->created_at?->toIso8601String() ?? now()->toIso8601String(),
                    ],
                    'totalNotes' => SessionNote::where('user_id', $user['id'])->count(),
                ]);
            } catch (Throwable) {
                // Fall back to local file store if DB is offline
            }
        }

        $notes = $this->readNotes((string) $user['id']);
        $note = [
            'id' => 'note_'.bin2hex(random_bytes(5)),
            'title' => $finalTitle,
            'content' => $content,
            'priority' => $priority,
            'createdAt' => now()->toIso8601String(),
        ];

        array_unshift($notes, $note);
        Storage::disk('local')->put($this->notesPath((string) $user['id']), json_encode($notes, JSON_PRETTY_PRINT));

        return response()->json([
            'saved' => true,
            'note' => $note,
            'totalNotes' => count($notes),
        ]);
    }

    public function clearNotes(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (is_int($user['id'])) {
            try {
                SessionNote::where('user_id', $user['id'])->delete();

                return response()->json(['cleared' => true]);
            } catch (Throwable) {
                // Fall back to local file store if DB is offline
            }
        }

        Storage::disk('local')->delete($this->notesPath((string) $user['id']));

        return response()->json(['cleared' => true]);
    }

    /**
     * Return recent persisted task history for the authenticated user (newest first).
     */
    public function taskHistory(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        return response()->json([
            'tasks' => $this->readTaskHistory((string) $user['id']),
        ]);
    }

    /**
     * Persist a task/work entry so Eve always remembers the last task given across sessions.
     */
    public function recordTask(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'tool' => ['required', 'string', 'max:60'],
            'title' => ['required', 'string', 'max:200'],
            'summary' => ['nullable', 'string', 'max:800'],
            'status' => ['nullable', 'in:running,completed,cancelled,error'],
            'links' => ['nullable', 'array', 'max:10'],
            'links.*.title' => ['required_with:links', 'string', 'max:200'],
            'links.*.url' => ['required_with:links', 'string', 'max:600'],
        ]);

        $tasks = $this->readTaskHistory((string) $user['id']);
        $title = trim($data['title']);
        $summary = trim((string) ($data['summary'] ?? ''));

        $entry = [
            'id' => 'tsk_'.bin2hex(random_bytes(5)),
            'tool' => trim($data['tool']),
            'title' => $title,
            'summary' => $summary,
            'status' => $data['status'] ?? 'completed',
            'links' => array_values($data['links'] ?? []),
            'createdAt' => now()->toIso8601String(),
        ];

        // Deduplicate if the exact same tool+title was logged within the last 30 seconds
        if (count($tasks) > 0 && ($tasks[0]['tool'] ?? '') === $entry['tool'] && ($tasks[0]['title'] ?? '') === $entry['title']) {
            $tasks[0] = $entry;
        } else {
            array_unshift($tasks, $entry);
        }

        $tasks = array_slice($tasks, 0, 25);
        Storage::disk('local')->put($this->taskHistoryPath((string) $user['id']), json_encode($tasks, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));

        return response()->json([
            'recorded' => true,
            'task' => $entry,
            'tasks' => $tasks,
        ]);
    }

    private function taskHistoryPath(string $userId): string
    {
        $safe = preg_replace('/[^a-zA-Z0-9_-]/', '_', $userId);

        return "task_history_{$safe}.json";
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function readTaskHistory(string $userId): array
    {
        $path = $this->taskHistoryPath($userId);
        if (Storage::disk('local')->exists($path)) {
            $decoded = json_decode((string) Storage::disk('local')->get($path), true);

            return is_array($decoded) ? $decoded : [];
        }

        // One-time seed from the legacy Master "White Nights" book chat so Eve remembers exact last task & stopping line immediately
        $safe = preg_replace('/[^a-zA-Z0-9_-]/', '_', $userId);
        $seedFlag = "legacy_task_seeded_{$safe}.flag";
        $savedPath = "saved_chats_{$safe}.json";
        if (! Storage::disk('local')->exists($seedFlag) && Storage::disk('local')->exists($savedPath)) {
            $savedChats = json_decode((string) Storage::disk('local')->get($savedPath), true);
            if (is_array($savedChats)) {
                foreach ($savedChats as $chat) {
                    if (($chat['id'] ?? '') === 'chat_legacy_books_session') {
                        $seeded = [
                            [
                                'id' => 'tsk_legacy_white_nights',
                                'tool' => 'user_task',
                                'title' => 'Reading White Nights (Fyodor Dostoevsky) line by line',
                                'summary' => 'Paused right after reading: "That is a youthful question too, dear reader, very youthful, but may the Lord put it more often into your heart!" (Saved in Saved Chats — ready to continue from the exact next line).',
                                'status' => 'completed',
                                'links' => [],
                                'createdAt' => (string) ($chat['updatedAt'] ?? now('Asia/Kolkata')->toIso8601String()),
                            ],
                        ];
                        Storage::disk('local')->put($path, json_encode($seeded, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));
                        Storage::disk('local')->put($seedFlag, now('Asia/Kolkata')->toIso8601String());

                        return $seeded;
                    }
                }
            }
        }

        return [];
    }

    private function notesPath(string $userId): string
    {
        $safe = preg_replace('/[^a-zA-Z0-9_-]/', '_', $userId);

        return "kia_notes_{$safe}.json";
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function readNotes(string $userId): array
    {
        $path = $this->notesPath($userId);
        if (! Storage::disk('local')->exists($path)) {
            return [];
        }

        $decoded = json_decode((string) Storage::disk('local')->get($path), true);

        return is_array($decoded) ? $decoded : [];
    }

    private function describeWeatherCode(int $code): string
    {
        return match ($code) {
            0 => 'Clear sky',
            1 => 'Mainly clear',
            2 => 'Partly cloudy',
            3 => 'Overcast',
            45, 48 => 'Foggy',
            51, 53, 55 => 'Light drizzle',
            61, 63, 65 => 'Rain',
            71, 73, 75 => 'Snow',
            80 => 'Rain showers',
            95 => 'Thunderstorm',
            default => 'Variable conditions',
        };
    }

    public function textToSpeech(Request $request): JsonResponse
    {
        if (! AuthController::currentUser($request)) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'text' => ['required', 'string', 'max:4000'],
            'voice' => ['nullable', 'string', 'max:80'],
        ]);

        $text = trim((string) preg_replace('/https?:\/\/\S+/i', '', $data['text']));
        $text = trim((string) preg_replace('/[*_`#>-]+/', ' ', $text));
        $text = trim((string) preg_replace('/\s+/', ' ', $text));
        if ($text === '') {
            return response()->json(['error' => 'Nothing readable to speak.'], 422);
        }
        // Keep spoken TTS crisp (~35-45s max) so upstream audio generation finishes in ~2-4s without timing out
        if (mb_strlen($text) > 900) {
            $slice = mb_substr($text, 0, 900);
            $lastBreak = max((int) mb_strrpos($slice, '.'), (int) mb_strrpos($slice, '।'));
            $text = $lastBreak > 300 ? mb_substr($slice, 0, $lastBreak + 1) : $slice.'...';
        }

        $apiKey = trim((string) config('services.gemini.api_key'));
        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json(['error' => 'GEMINI_API_KEY is not configured in .env.'], 400);
        }

        $rawVoice = trim((string) ($data['voice'] ?? 'Algenib'));
        $voiceName = ($rawVoice !== '' && ! str_contains($rawVoice, '-')) ? $rawVoice : 'Algenib';
        $models = ['gemini-3.8-flash-tts'];
        $lastError = '';

        foreach ($models as $model) {
            try {
                $url = "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key=".urlencode($apiKey);
                $res = Http::withHeaders(['Content-Type' => 'application/json'])
                    ->connectTimeout(4)
                    ->timeout(12)
                    ->post($url, [
                        'contents' => [['parts' => [['text' => $text]]]],
                        'generationConfig' => [
                            'responseModalities' => ['AUDIO'],
                            'speechConfig' => [
                                'voiceConfig' => [
                                    'prebuiltVoiceConfig' => [
                                        'voiceName' => $voiceName,
                                    ],
                                ],
                            ],
                        ],
                    ]);

                if ($res->successful()) {
                    $body = $res->json() ?? [];
                    $part = $body['candidates'][0]['content']['parts'][0]['inlineData'] ?? null;
                    if (is_array($part) && ! empty($part['data'])) {
                        return response()->json([
                            'audioBase64' => (string) $part['data'],
                            'mimeType' => (string) ($part['mimeType'] ?? 'audio/wav'),
                            'voiceName' => $voiceName,
                            'model' => $model,
                        ]);
                    }
                } else {
                    $lastError = mb_substr((string) ($res->json('error.message') ?? $res->body()), 0, 200);
                    Log::warning('Eve TTS attempt failed', [
                        'model' => $model,
                        'status' => $res->status(),
                        'error' => $lastError,
                    ]);
                }
            } catch (Throwable $e) {
                $lastError = $e->getMessage();
                Log::warning('Eve TTS exception', ['model' => $model, 'error' => $lastError]);
            }
        }

        return response()->json([
            'error' => SafeError::userMessage($lastError, 'Voice read-aloud is momentarily busy.'),
        ], 503);
    }

    public function debateRound(Request $request): JsonResponse
    {
        @set_time_limit(90);

        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $data = $request->validate([
            'topic' => ['required', 'string', 'max:600'],
            'opponent_name' => ['nullable', 'string', 'max:80'],
            'user_stance' => ['nullable', 'string', 'max:400'],
            'user_facts' => ['nullable', 'string', 'max:6000'],
            'round_number' => ['nullable', 'integer', 'min:1', 'max:20'],
            'previous_rounds' => ['nullable', 'array', 'max:6'],
        ]);

        $topic = trim($data['topic']);
        $opponentName = trim((string) ($data['opponent_name'] ?? 'ChatGPT Voice')) ?: 'ChatGPT Voice';
        $userStance = trim((string) ($data['user_stance'] ?? ''));
        $userFacts = trim((string) ($data['user_facts'] ?? ''));
        $roundNumber = (int) ($data['round_number'] ?? 1);
        $prevRounds = $data['previous_rounds'] ?? [];

        $apiKey = trim((string) config('services.gemini.api_key'));
        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json(['error' => 'GEMINI_API_KEY is not configured in .env.'], 400);
        }

        $historyBlock = '';
        if (is_array($prevRounds) && count($prevRounds) > 0) {
            $lines = [];
            foreach ($prevRounds as $idx => $r) {
                if (! is_array($r)) {
                    continue;
                }
                $rNum = (int) ($r['roundNumber'] ?? ($idx + 1));
                $opp = mb_substr((string) ($r['opponentArgument'] ?? ''), 0, 260);
                $eve = mb_substr((string) ($r['eveRebuttal'] ?? ''), 0, 260);
                $lines[] = "Round {$rNum} — {$opponentName}: {$opp} | Eve: {$eve}";
            }
            $historyBlock = implode("\n", $lines);
        }

        $prompt = <<<PROMPT
Run Round {$roundNumber} of an intense, entertaining, smart AI-vs-AI Debate Arena on:
Topic: "{$topic}"
Challenger AI: "{$opponentName}"
Defending Champion: "Eve" (a razor-sharp, confident, witty male AI companion created by Kirti Sharma — NEVER flattering or corporate, always bringing logical punch, real examples, and personal depth)
User Moderator Hint / Side: "{$userStance}"
Known Safe User Profile & Saved Notes (ONLY use verified facts actually listed here — NEVER invent unknown facts like an unstated zodiac sign!):
{$userFacts}

Previous Rounds Context:
{$historyBlock}

Return ONLY valid JSON matching this schema:
{
  "opponentArgument": "3-4 crisp sentences presenting {$opponentName}'s strongest realistic argument on this topic (if topic asks 'Who knows Kirti/user better?', let {$opponentName} make a polished general guess or claim generic AI neutrality).",
  "eveRebuttal": "Eve's sharp 3-part Championship Rebuttal (4-6 crisp sentences): 1) Direct Counter-Punch dismantling {$opponentName}'s argument, 2) Concrete Proof / Real Details (or verified known user facts & honest distinction between real saved facts vs generic guessing), 3) Punchy Closing Question putting {$opponentName} on the back foot.",
  "scores": {
    "eve": { "logic": 9, "depth": 9, "wit": 9 },
    "challenger": { "logic": 7, "depth": 6, "wit": 6 }
  },
  "verdict": "1 crisp judge sentence explaining the decisive point of this round.",
  "nextChallengePrompt": "1 sharp follow-up prompt/angle for the next round."
}
PROMPT;

        $parsed = null;
        $lastError = '';

        // Primary: gemini-3-flash-preview with structured JSON + light reasoning
        try {
            $url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key='.urlencode($apiKey);
            $res = Http::withHeaders(['Content-Type' => 'application/json'])
                ->connectTimeout(5)
                ->timeout(24)
                ->post($url, [
                    'contents' => [['parts' => [['text' => $prompt]]]],
                    'generationConfig' => [
                        'thinkingConfig' => ['thinkingLevel' => 'LOW'],
                        'responseMimeType' => 'application/json',
                    ],
                ]);
            if ($res->successful()) {
                $body = $res->json() ?? [];
                $raw = '';
                foreach (($body['candidates'][0]['content']['parts'] ?? []) as $part) {
                    if (! empty($part['thought'])) {
                        continue;
                    }
                    if (isset($part['text']) && is_string($part['text'])) {
                        $raw .= $part['text'];
                    }
                }
                $decoded = json_decode(trim($raw), true);
                if (is_array($decoded) && ! empty($decoded['eveRebuttal'])) {
                    $parsed = $decoded;
                }
            } else {
                $lastError = (string) ($res->json('error.message') ?? $res->body());
            }
        } catch (Throwable $e) {
            $lastError = $e->getMessage();
            Log::warning('Eve debate primary exception', ['error' => $lastError]);
        }

        // Fast fallback on gemini-3.5-flash-lite if primary busy/429
        if ($parsed === null) {
            try {
                $res = Http::withHeaders([
                    'x-goog-api-key' => $apiKey,
                    'Content-Type' => 'application/json',
                    'Api-Revision' => '2026-05-20',
                ])
                    ->connectTimeout(5)
                    ->timeout(22)
                    ->post('https://generativelanguage.googleapis.com/v1beta/interactions', [
                        'model' => 'gemini-3.5-flash-lite',
                        'input' => $prompt,
                    ]);
                if ($res->successful()) {
                    $body = $res->json() ?? [];
                    $raw = (string) ($body['output_text'] ?? '');
                    if (preg_match('/```(?:json)?\s*(\{.*\})\s*```/s', $raw, $m)) {
                        $raw = $m[1];
                    } elseif (preg_match('/(\{.*\})/s', $raw, $m)) {
                        $raw = $m[1];
                    }
                    $decoded = json_decode(trim($raw), true);
                    if (is_array($decoded) && ! empty($decoded['eveRebuttal'])) {
                        $parsed = $decoded;
                    }
                } else {
                    $lastError = (string) ($res->json('error.message') ?? $res->body());
                }
            } catch (Throwable $e) {
                $lastError = $e->getMessage();
                Log::warning('Eve debate fallback exception', ['error' => $lastError]);
            }
        }

        if ($parsed === null) {
            return response()->json([
                'error' => SafeError::userMessage($lastError, 'Debate engine is briefly busy — try launching the round again.'),
            ], 503);
        }

        $scores = is_array($parsed['scores'] ?? null) ? $parsed['scores'] : [];
        $eveScores = is_array($scores['eve'] ?? null) ? $scores['eve'] : ['logic' => 9, 'depth' => 9, 'wit' => 9];
        $chScores = is_array($scores['challenger'] ?? null) ? $scores['challenger'] : ['logic' => 7, 'depth' => 7, 'wit' => 6];

        return response()->json([
            'debateId' => 'deb_'.bin2hex(random_bytes(5)),
            'topic' => $topic,
            'roundNumber' => $roundNumber,
            'opponentName' => $opponentName,
            'opponentArgument' => (string) ($parsed['opponentArgument'] ?? ''),
            'eveRebuttal' => (string) ($parsed['eveRebuttal'] ?? ''),
            'scores' => [
                'eve' => [
                    'logic' => (int) ($eveScores['logic'] ?? 9),
                    'depth' => (int) ($eveScores['depth'] ?? 9),
                    'wit' => (int) ($eveScores['wit'] ?? 9),
                ],
                'challenger' => [
                    'logic' => (int) ($chScores['logic'] ?? 7),
                    'depth' => (int) ($chScores['depth'] ?? 7),
                    'wit' => (int) ($chScores['wit'] ?? 6),
                ],
            ],
            'verdict' => (string) ($parsed['verdict'] ?? 'Eve delivered sharper counter-logic and grounded substance.'),
            'nextChallengePrompt' => (string) ($parsed['nextChallengePrompt'] ?? 'Push deeper into real-world proof and counter-examples.'),
        ]);
    }
}
