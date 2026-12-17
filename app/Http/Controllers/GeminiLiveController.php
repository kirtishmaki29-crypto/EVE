<?php

namespace App\Http\Controllers;

use App\Support\SafeError;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Http;

class GeminiLiveController extends Controller
{
    private const CURATED_MALE_VOICES = [
        ['name' => 'Algenib', 'displayName' => 'Algenib — Deep, Husky & Grounded (Male)'],
        ['name' => 'Charon', 'displayName' => 'Charon — Deep, Steady & Calm (Male)'],
        ['name' => 'Algieba', 'displayName' => 'Algieba — Deep, Smooth & Polished (Male)'],
        ['name' => 'Alnilam', 'displayName' => 'Alnilam — Deep, Firm & Commanding (Male)'],
        ['name' => 'Fenrir', 'displayName' => 'Fenrir — Rich, Expressive & Warm (Male)'],
        ['name' => 'Orus', 'displayName' => 'Orus — Firm & Resonant (Male)'],
        ['name' => 'Enceladus', 'displayName' => 'Enceladus — Breathy & Low-Tone (Male)'],
        ['name' => 'Achird', 'displayName' => 'Achird — Warm & Approachable (Male)'],
        ['name' => 'en-in-techagent-4', 'displayName' => 'India Hinglish — Deep & Velvety (Male)'],
        ['name' => 'en-us-concierge-10', 'displayName' => 'US Concierge — Deep & Velvety (Male)'],
        ['name' => 'en-gb-concierge-1', 'displayName' => 'UK Concierge — Deep & Velvety (Male)'],
    ];

    public function health(): JsonResponse
    {
        $apiKey = trim((string) config('services.gemini.api_key'));

        return response()->json([
            'ok' => true,
            'appName' => 'Eve',
            'hasApiKey' => $apiKey !== '' && $apiKey !== 'your_gemini_api_key_here',
        ]);
    }

    public function token(Request $request): JsonResponse
    {
        if (! AuthController::currentUser($request)) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $apiKey = trim((string) config('services.gemini.api_key'));
        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json([
                'error' => 'GEMINI_API_KEY is not configured in .env.',
            ], 400);
        }

        $expireTime = now('UTC')->addMinutes(30)->format('Y-m-d\TH:i:s\Z');
        $newSessionExpireTime = now('UTC')->addMinutes(5)->format('Y-m-d\TH:i:s\Z');

        // v1beta is required for Ephemeral Auth Tokens (POST /v1beta/auth_tokens)
        try {
            $response = Http::withHeaders([
                'x-goog-api-key' => $apiKey,
                'Content-Type' => 'application/json',
            ])->connectTimeout(5)->timeout(15)->post('https://generativelanguage.googleapis.com/v1beta/auth_tokens', [
                'uses' => 1,
                'expireTime' => $expireTime,
                'newSessionExpireTime' => $newSessionExpireTime,
            ]);
        } catch (\Throwable $e) {
            return response()->json([
                'error' => SafeError::userMessage($e->getMessage(), 'Could not connect to live voice server right now.'),
            ], 503);
        }

        if ($response->failed()) {
            $body = $response->json();
            $message = $body['error']['message'] ?? $response->body() ?: 'Failed to mint ephemeral token.';

            return response()->json([
                'error' => SafeError::userMessage((string) $message, 'Could not start live voice session.'),
            ], $response->status());
        }

        $data = $response->json();
        if (empty($data['name'])) {
            return response()->json(['error' => 'Gemini returned an empty ephemeral token.'], 502);
        }

        return response()->json([
            'token' => $data['name'],
            'expireTime' => $expireTime,
            'newSessionExpireTime' => $newSessionExpireTime,
        ]);
    }

    public function voices(): JsonResponse
    {
        $apiKey = trim((string) config('services.gemini.api_key'));
        if ($apiKey === '' || $apiKey === 'your_gemini_api_key_here') {
            return response()->json([
                'voices' => self::CURATED_MALE_VOICES,
                'source' => 'fallback',
            ]);
        }

        $cached = Cache::get('eve_prebuilt_male_voices_v2');
        if (is_array($cached) && count($cached) > 0) {
            return response()->json(['voices' => $cached, 'source' => 'cache']);
        }

        try {
            $response = Http::withHeaders([
                'x-goog-api-key' => $apiKey,
            ])->timeout(10)->get('https://generativelanguage.googleapis.com/v1beta/voices', [
                'type' => 'prebuilt',
                'gender' => 'male',
                'pitch' => 'low',
                'pageSize' => 50,
            ]);

            if ($response->successful()) {
                $rawVoices = $response->json('voices') ?? [];
                $curatedIds = collect(self::CURATED_MALE_VOICES)
                    ->map(fn ($v) => strtolower($v['name']))
                    ->all();

                $extra = collect($rawVoices)
                    ->filter(function ($v) use ($curatedIds) {
                        $id = strtolower((string) ($v['id'] ?? ''));
                        $lang = (string) ($v['language_code'] ?? '');

                        return $id !== ''
                            && ! in_array($id, $curatedIds, true)
                            && (str_starts_with($lang, 'en') || str_starts_with($lang, 'hi'));
                    })
                    ->map(fn ($v) => [
                        'name' => (string) $v['id'],
                        'displayName' => sprintf(
                            '%s (%s · Deep Male)',
                            (string) ($v['display_name'] ?? $v['id']),
                            (string) ($v['language_code'] ?? 'en'),
                        ),
                    ])
                    ->take(15)
                    ->values()
                    ->all();

                $combined = array_merge(self::CURATED_MALE_VOICES, $extra);
                Cache::put('eve_prebuilt_male_voices_v2', $combined, now()->addMinutes(10));

                return response()->json(['voices' => $combined, 'source' => 'api']);
            }
        } catch (\Throwable) {
            // Fall back cleanly if offline
        }

        return response()->json([
            'voices' => self::CURATED_MALE_VOICES,
            'source' => 'fallback',
        ]);
    }

    /**
     * Lists user-provided background images in public/images/backgrounds/.
     */
    public function backgrounds(): JsonResponse
    {
        $dir = public_path('images/backgrounds');
        if (! File::isDirectory($dir)) {
            File::makeDirectory($dir, 0755, true);
        }

        $allowedExtensions = ['jpg', 'jpeg', 'png', 'webp', 'avif'];
        $files = collect(File::files($dir))
            ->filter(fn ($file) => in_array(strtolower($file->getExtension()), $allowedExtensions, true))
            ->map(fn ($file) => [
                'name' => $file->getFilename(),
                'url' => '/images/backgrounds/'.$file->getFilename(),
            ])
            ->values()
            ->all();

        return response()->json(['backgrounds' => $files]);
    }
}
