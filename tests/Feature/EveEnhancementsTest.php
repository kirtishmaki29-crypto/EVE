<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\LazilyRefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class EveEnhancementsTest extends TestCase
{
    use LazilyRefreshDatabase;

    public function test_unauthenticated_me_never_leaks_master_hint(): void
    {
        User::factory()->create([
            'name' => 'Kirtishmaki29',
            'email' => 'kirtishmaki29@gmail.com',
            'role' => 'master',
        ]);

        $response = $this->getJson('/api/me');

        $response->assertStatus(200)
            ->assertJson([
                'authenticated' => false,
                'user' => null,
                'masterHint' => null,
            ]);
    }

    public function test_login_hides_master_status_on_bad_password_and_creates_isolated_new_users(): void
    {
        User::factory()->create([
            'name' => 'Kirtishmaki29',
            'email' => 'kirtishmaki29@gmail.com',
            'password' => Hash::make('secret123'),
            'role' => 'master',
        ]);

        $badLogin = $this->postJson('/api/login', [
            'email' => 'kirtishmaki29@gmail.com',
            'password' => 'wrongpass',
        ]);

        $badLogin->assertStatus(422)
            ->assertJsonPath('errors.password.0', 'Incorrect password for this email.');

        $newUserLogin = $this->postJson('/api/login', [
            'email' => 'varun.jain@gmail.com',
            'password' => 'varunpass',
        ]);

        $newUserLogin->assertStatus(200)
            ->assertJsonPath('user.email', 'varun.jain@gmail.com')
            ->assertJsonPath('user.role', 'user')
            ->assertJsonPath('user.canEnrollVoice', false);
    }

    public function test_youtube_search_requires_auth_and_validates_query(): void
    {
        $this->postJson('/api/tools/youtube', ['query' => 'Laravel Live'])
            ->assertStatus(401);

        $user = User::factory()->create();

        $this->actingAs($user)
            ->postJson('/api/tools/youtube', ['query' => ''])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['query']);
    }

    public function test_youtube_search_extracts_clickable_videos_and_search_url(): void
    {
        Http::preventStrayRequests();

        $ytPayload = [
            'contents' => [
                'twoColumnSearchResultsRenderer' => [
                    'primaryContents' => [
                        'sectionListRenderer' => [
                            'contents' => [
                                [
                                    'itemSectionRenderer' => [
                                        'contents' => [
                                            [
                                                'videoRenderer' => [
                                                    'videoId' => 'dQw4w9WgXcQ',
                                                    'title' => ['runs' => [['text' => 'Vocal Mastery Warmup']]],
                                                    'ownerText' => ['runs' => [['text' => 'Coach Studio']]],
                                                    'lengthText' => ['simpleText' => '08:15'],
                                                ],
                                            ],
                                        ],
                                    ],
                                ],
                            ],
                        ],
                    ],
                ],
            ],
        ];

        $html = '<html><script>var ytInitialData = '.json_encode($ytPayload).';</script></html>';

        Http::fake([
            'https://www.youtube.com/results*' => Http::response($html, 200),
        ]);

        $user = User::factory()->create();

        $response = $this->actingAs($user)
            ->postJson('/api/tools/youtube', ['query' => 'Vocal Mastery Warmup']);

        $response->assertStatus(200)
            ->assertJsonPath('found', true)
            ->assertJsonPath('videos.0.videoId', 'dQw4w9WgXcQ')
            ->assertJsonPath('videos.0.url', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
            ->assertJsonPath('videos.0.embedUrl', 'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0')
            ->assertJsonPath('links.0.url', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
            ->assertJsonPath('links.1.url', 'https://www.youtube.com/results?search_query=Vocal+Mastery+Warmup');
    }

    public function test_youtube_search_gracefully_returns_direct_search_link_when_offline(): void
    {
        Http::preventStrayRequests();
        Http::fake([
            'https://www.youtube.com/results*' => Http::failedConnection(),
        ]);

        $user = User::factory()->create();

        $response = $this->actingAs($user)
            ->postJson('/api/tools/youtube', ['query' => 'Black Clover Season 2']);

        $response->assertStatus(200)
            ->assertJsonPath('found', true)
            ->assertJsonPath('searchUrl', 'https://www.youtube.com/results?search_query=Black+Clover+Season+2')
            ->assertJsonPath('links.0.url', 'https://www.youtube.com/results?search_query=Black+Clover+Season+2');
    }

    public function test_voice_profile_enrollment_verification_and_authorization(): void
    {
        Storage::fake('local');

        $guest = User::factory()->create(['role' => 'user']);
        $master = User::factory()->create([
            'email' => 'kirtishmaki29@gmail.com',
            'role' => 'master',
        ]);

        $masterSample = [
            'mfccMean' => [12.4, -4.1, 6.2, -2.5, 3.1, -1.8, 1.9, -0.7, 1.1, -0.5, 0.8, -0.3, 0.4],
            'mfccStd' => [2.2, 1.8, 1.6, 1.4, 1.3, 1.2, 1.1, 1.0, 0.9, 0.9, 0.8, 0.8, 0.7],
            'f0Median' => 215.0,
            'f0Iqr' => 24.0,
            'centroidMean' => 0.46,
            'rolloffMean' => 0.54,
            'frameCount' => 64,
            'voicedPitchCount' => 42,
        ];

        // Non-master user cannot enroll Master voiceprint
        $this->actingAs($guest)
            ->postJson('/api/voice-profile/enroll', ['samples' => [$masterSample]])
            ->assertStatus(403);

        // Master enrolls cleanly
        $this->actingAs($master)
            ->postJson('/api/voice-profile/enroll', [
                'samples' => [$masterSample],
                'nicknameMode' => 'boss_cutie',
                'strictness' => 'balanced',
            ])
            ->assertStatus(200)
            ->assertJson([
                'enrolled' => true,
                'sampleCount' => 1,
                'nicknameMode' => 'boss_cutie',
                'strictness' => 'balanced',
            ]);

        // Show endpoint omits raw descriptor features and reports voiceUnlocked=false before verify
        $showRes = $this->actingAs($master)->getJson('/api/voice-profile');
        $showRes->assertStatus(200)
            ->assertJsonPath('enrolled', true)
            ->assertJsonPath('voiceUnlocked', false)
            ->assertJsonMissingPath('descriptor');

        // Unverified session CANNOT overwrite, edit preferences, or delete existing Voice ID
        $this->actingAs($master)
            ->postJson('/api/voice-profile/enroll', ['samples' => [$masterSample]])
            ->assertStatus(403);
        $this->actingAs($master)
            ->patchJson('/api/voice-profile/preferences', [
                'nicknameMode' => 'boss',
                'customNickname' => '',
                'strictness' => 'balanced',
            ])
            ->assertStatus(403);
        $this->actingAs($master)
            ->deleteJson('/api/voice-profile')
            ->assertStatus(403);

        // Matching speaker passes verification and unlocks Voice ID modifications for session
        $matchingCandidate = [
            'mfccMean' => [12.1, -3.9, 6.0, -2.4, 3.0, -1.7, 1.8, -0.8, 1.0, -0.4, 0.7, -0.3, 0.4],
            'mfccStd' => [2.0, 1.6, 1.5, 1.3, 1.2, 1.1, 1.0, 0.9, 0.9, 0.8, 0.8, 0.7, 0.7],
            'f0Median' => 212.0,
            'f0Iqr' => 20.0,
            'centroidMean' => 0.45,
            'rolloffMean' => 0.53,
            'frameCount' => 38,
            'voicedPitchCount' => 24,
        ];

        $this->actingAs($master)
            ->postJson('/api/voice-profile/verify', ['descriptor' => $matchingCandidate])
            ->assertStatus(200)
            ->assertJsonPath('enrolled', true)
            ->assertJsonPath('matched', true)
            ->assertJsonPath('voiceUnlocked', true);

        // Different speaker (different timbre & 112 Hz pitch) is rejected
        $differentSpeaker = [
            'mfccMean' => [-6.0, 9.5, -5.2, 7.1, -4.4, 5.2, -3.3, 4.1, -2.5, 3.2, -1.9, 2.1, -1.4],
            'mfccStd' => [2.5, 2.0, 1.9, 1.8, 1.5, 1.4, 1.3, 1.2, 1.1, 1.0, 1.0, 0.9, 0.9],
            'f0Median' => 112.0,
            'f0Iqr' => 16.0,
            'centroidMean' => 0.22,
            'rolloffMean' => 0.31,
            'frameCount' => 40,
            'voicedPitchCount' => 28,
        ];

        $this->actingAs($master)
            ->postJson('/api/voice-profile/verify', ['descriptor' => $differentSpeaker])
            ->assertStatus(200)
            ->assertJsonPath('enrolled', true)
            ->assertJsonPath('matched', false);

        // Preferences update & delete succeed while session is voice-unlocked
        $this->actingAs($master)
            ->patchJson('/api/voice-profile/preferences', [
                'nicknameMode' => 'cutie',
                'customNickname' => '',
                'strictness' => 'strict',
            ])
            ->assertStatus(200)
            ->assertJson([
                'saved' => true,
                'nicknameMode' => 'cutie',
                'strictness' => 'strict',
            ]);

        // Locking session immediately blocks further deletes until voice verifies again
        $this->actingAs($master)->postJson('/api/voice-profile/lock')->assertStatus(200);
        $this->actingAs($master)->deleteJson('/api/voice-profile')->assertStatus(403);

        // Re-verify unlocks delete cleanly
        $this->actingAs($master)
            ->postJson('/api/voice-profile/verify', ['descriptor' => $matchingCandidate])
            ->assertStatus(200)
            ->assertJsonPath('voiceUnlocked', true);

        $this->actingAs($master)
            ->deleteJson('/api/voice-profile')
            ->assertStatus(200)
            ->assertJson([
                'cleared' => true,
                'enrolled' => false,
            ]);
    }

    public function test_voice_profile_matches_expressive_bilingual_pitch_and_pace_variations(): void
    {
        Storage::fake('local');

        $master = User::factory()->create([
            'email' => 'kirtishmaki29@gmail.com',
            'role' => 'master',
        ]);

        // Enroll 3 expressive samples (English calm/fast, Hinglish natural, soft-to-heavy range)
        $englishSample = [
            'mfccMean' => [1.8, -1.4, 3.6, -2.4, 0.5, 0.1, -0.6, -0.9, 1.8, -0.5, -1.4, -0.6, -1.0],
            'mfccStd' => [5.4, 4.1, 3.8, 2.8, 2.2, 1.6, 1.7, 1.6, 1.4, 1.5, 1.3, 1.3, 1.4],
            'f0Median' => 246.0,
            'f0Low' => 205.0,
            'f0High' => 282.0,
            'f0Iqr' => 42.0,
            'centroidMean' => 0.49,
            'rolloffMean' => 0.34,
            'frameCount' => 165,
            'voicedPitchCount' => 140,
        ];

        $hinglishSample = [
            'mfccMean' => [1.1, -1.9, 3.1, -2.7, 0.1, -0.2, -0.9, -1.1, 1.5, -0.7, -1.6, -0.8, -1.2],
            'mfccStd' => [5.8, 4.4, 4.0, 2.9, 2.4, 1.7, 1.8, 1.7, 1.5, 1.5, 1.4, 1.3, 1.5],
            'f0Median' => 226.0,
            'f0Low' => 182.0,
            'f0High' => 270.0,
            'f0Iqr' => 48.0,
            'centroidMean' => 0.47,
            'rolloffMean' => 0.32,
            'frameCount' => 180,
            'voicedPitchCount' => 162,
        ];

        $dynamicSample = [
            'mfccMean' => [2.2, -1.1, 3.9, -2.1, 0.7, 0.3, -0.4, -0.7, 2.0, -0.3, -1.2, -0.5, -0.8],
            'mfccStd' => [6.1, 4.6, 4.2, 3.1, 2.5, 1.8, 1.8, 1.7, 1.5, 1.6, 1.4, 1.4, 1.5],
            'f0Median' => 258.0,
            'f0Low' => 190.0,
            'f0High' => 305.0,
            'f0Iqr' => 56.0,
            'centroidMean' => 0.51,
            'rolloffMean' => 0.36,
            'frameCount' => 179,
            'voicedPitchCount' => 155,
        ];

        $this->actingAs($master)
            ->postJson('/api/voice-profile/enroll', [
                'samples' => [$englishSample, $hinglishSample, $dynamicSample],
                'nicknameMode' => 'boss_cutie',
                'strictness' => 'balanced',
            ])
            ->assertStatus(200)
            ->assertJsonPath('enrolled', true)
            ->assertJsonPath('version', 2);

        // Same speaker talking in a natural different sentence & slightly lower/softer Hindi tone
        $expressiveSameSpeaker = [
            'mfccMean' => [0.9, -2.1, 2.8, -2.9, -0.1, -0.3, -1.0, -1.2, 1.3, -0.8, -1.7, -0.9, -1.3],
            'mfccStd' => [5.2, 4.0, 3.7, 2.7, 2.1, 1.5, 1.6, 1.5, 1.4, 1.4, 1.3, 1.2, 1.4],
            'f0Median' => 202.0,
            'f0Low' => 176.0,
            'f0High' => 240.0,
            'f0Iqr' => 36.0,
            'centroidMean' => 0.45,
            'rolloffMean' => 0.31,
            'frameCount' => 42,
            'voicedPitchCount' => 36,
        ];

        $this->actingAs($master)
            ->postJson('/api/voice-profile/verify', ['descriptor' => $expressiveSameSpeaker])
            ->assertStatus(200)
            ->assertJsonPath('matched', true);

        // Stranger with a similar pitch (~240 Hz) but distinct vocal-tract timbre is still rejected
        $differentVocalTract = [
            'mfccMean' => [-4.2, 3.8, -2.5, 4.1, -3.2, 2.6, 2.1, 2.4, -2.8, 2.2, 2.7, 1.8, 2.3],
            'mfccStd' => [3.1, 2.5, 2.4, 2.1, 1.8, 1.5, 1.4, 1.3, 1.2, 1.2, 1.1, 1.1, 1.2],
            'f0Median' => 242.0,
            'f0Low' => 210.0,
            'f0High' => 270.0,
            'f0Iqr' => 30.0,
            'centroidMean' => 0.32,
            'rolloffMean' => 0.62,
            'frameCount' => 50,
            'voicedPitchCount' => 40,
        ];

        $this->actingAs($master)
            ->postJson('/api/voice-profile/verify', ['descriptor' => $differentVocalTract])
            ->assertStatus(200)
            ->assertJsonPath('matched', false);
    }

    public function test_saved_chats_are_opt_in_searchable_updatable_and_isolated(): void
    {
        Storage::fake('local');

        $userA = User::factory()->create(['role' => 'user']);
        $userB = User::factory()->create(['role' => 'user']);

        // Initially zero saved chats (nothing auto-saved)
        $this->actingAs($userA)
            ->getJson('/api/saved-chats')
            ->assertStatus(200)
            ->assertJsonCount(0, 'chats');

        // Explicitly save conversation including earlier turns
        $saveRes = $this->actingAs($userA)->postJson('/api/saved-chats', [
            'title' => 'White Nights Reading Session',
            'topic_tags' => ['books', 'White Nights', 'Dostoevsky'],
            'summary' => 'Started line-by-line Hinglish reading of White Nights.',
            'messages' => [
                ['role' => 'user', 'text' => 'I love Fyodor Dostoevsky and Franz Kafka.', 'timestamp' => 1700000001000],
                ['role' => 'model', 'text' => 'Great taste! White Nights is a wonderful choice.', 'timestamp' => 1700000002000],
            ],
        ]);

        $saveRes->assertStatus(200)
            ->assertJsonPath('saved', true)
            ->assertJsonPath('chat.title', 'White Nights Reading Session')
            ->assertJsonPath('chat.messageCount', 2);

        $chatId = (string) $saveRes->json('chat.id');

        // Append subsequent messages into the same saved chat
        $this->actingAs($userA)->postJson('/api/saved-chats', [
            'chat_id' => $chatId,
            'title' => 'White Nights Reading Session',
            'messages' => [
                ['role' => 'user', 'text' => 'I love Fyodor Dostoevsky and Franz Kafka.', 'timestamp' => 1700000001000],
                ['role' => 'model', 'text' => 'Great taste! White Nights is a wonderful choice.', 'timestamp' => 1700000002000],
                ['role' => 'user', 'text' => 'Continue from the starry sky line.', 'timestamp' => 1700000003000],
            ],
        ])
            ->assertStatus(200)
            ->assertJsonPath('chat.messageCount', 3);

        // User A can find & load it by natural topic query
        $this->actingAs($userA)->postJson('/api/saved-chats/find', [
            'topic_query' => 'humne Dostoevsky books ke baare mein baat ki thi',
        ])
            ->assertStatus(200)
            ->assertJsonPath('found', true)
            ->assertJsonPath('chat.id', $chatId)
            ->assertJsonCount(3, 'chat.messages');

        // User B cannot access or delete User A's saved chat
        $this->actingAs($userB)->getJson('/api/saved-chats')->assertJsonCount(0, 'chats');
        $this->actingAs($userB)->getJson("/api/saved-chats/{$chatId}")->assertStatus(404);
        $this->actingAs($userB)->deleteJson("/api/saved-chats/{$chatId}")->assertStatus(404);

        // User A deletes it cleanly
        $this->actingAs($userA)->deleteJson("/api/saved-chats/{$chatId}")
            ->assertStatus(200)
            ->assertJson(['deleted' => true]);
    }

    public function test_legacy_master_books_chat_is_imported_once_into_saved_chats(): void
    {
        Storage::fake('local');

        $master = User::factory()->create([
            'email' => 'kirtishmaki29@gmail.com',
            'role' => 'master',
        ]);

        Storage::disk('local')->put('kia_chat_local_45cb616cb3.json', json_encode([
            ['id' => 'm1', 'role' => 'user', 'text' => 'Fyodor Dostoevsky ki book White Nights padhni hai.', 'timestamp' => 1797089049030],
            ['id' => 'm2', 'role' => 'model', 'text' => 'Agli line hai, Cutie: That is a youthful question too, dear reader, very youthful, but may the Lord put it more often into your heart!', 'timestamp' => 1797089065387],
            ['id' => 'm3', 'role' => 'user', 'text' => 'Ruko, wait.', 'timestamp' => 1797089075387],
            ['id' => 'm4', 'role' => 'model', 'text' => 'I am right here whenever you are ready to continue.', 'timestamp' => 1797089085387],
        ]));

        $this->actingAs($master)
            ->getJson('/api/saved-chats')
            ->assertStatus(200)
            ->assertJsonCount(1, 'chats')
            ->assertJsonPath('chats.0.id', 'chat_legacy_books_session')
            ->assertJsonPath('chats.0.messageCount', 4);

        $savedRes = $this->actingAs($master)->getJson('/api/saved-chats')->json('chats.0');
        $this->assertStringContainsString('That is a youthful question too, dear reader', (string) ($savedRes['lastBookmark'] ?? ''));

        // Task history automatically seeds the legacy book stopping point once if empty
        $this->actingAs($master)
            ->getJson('/api/tools/history')
            ->assertStatus(200)
            ->assertJsonCount(1, 'tasks')
            ->assertJsonPath('tasks.0.title', 'Reading White Nights (Fyodor Dostoevsky) line by line');

        $this->assertFalse(Storage::disk('local')->exists('kia_chat_local_45cb616cb3.json'));
    }

    public function test_task_history_persists_last_tasks_across_requests_and_isolates_by_user(): void
    {
        Storage::fake('local');

        $userA = User::factory()->create(['role' => 'user']);
        $userB = User::factory()->create(['role' => 'user']);

        $this->actingAs($userA)->postJson('/api/tools/history', [
            'tool' => 'search_youtube',
            'title' => 'YouTube Search: White Nights Audiobook',
            'summary' => 'Returned clickable YouTube video links.',
            'links' => [
                ['title' => 'White Nights Full Audiobook', 'url' => 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
            ],
        ])->assertStatus(200)->assertJsonPath('recorded', true);

        $this->actingAs($userA)->postJson('/api/tools/history', [
            'tool' => 'user_task',
            'title' => 'Read White Nights line by line',
            'summary' => 'Explain each line in Hinglish.',
        ])->assertStatus(200)->assertJsonPath('recorded', true);

        $this->actingAs($userA)->getJson('/api/tools/history')
            ->assertStatus(200)
            ->assertJsonCount(2, 'tasks')
            ->assertJsonPath('tasks.0.title', 'Read White Nights line by line')
            ->assertJsonPath('tasks.1.title', 'YouTube Search: White Nights Audiobook');

        $this->actingAs($userB)->getJson('/api/tools/history')
            ->assertStatus(200)
            ->assertJsonCount(0, 'tasks');
    }

    public function test_trending_news_tool_fetches_india_world_and_khurja_headlines_in_ist(): void
    {
        Http::preventStrayRequests();

        $sampleRss = function (string $title, string $source, string $link): string {
            return <<<XML
<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Google News</title>
    <item>
      <title>{$title} - {$source}</title>
      <link>{$link}</link>
      <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate>
      <source>{$source}</source>
    </item>
  </channel>
</rss>
XML;
        };

        Http::fake([
            'https://news.google.com/rss/headlines/section/topic/NATION*' => Http::response(
                $sampleRss('Supreme Court issues landmark direction on women safety case', 'The Hindu', 'https://example.com/india-news'),
                200
            ),
            'https://news.google.com/rss/headlines/section/topic/WORLD*' => Http::response(
                $sampleRss('Global AI governance summit concludes with new accord', 'Reuters', 'https://example.com/world-news'),
                200
            ),
            'https://news.google.com/rss/search*' => Http::response(
                $sampleRss('Khurja pottery exporters announce winter logistics upgrade', 'Amar Ujala', 'https://example.com/khurja-news'),
                200
            ),
        ]);

        $user = User::factory()->create();

        $res = $this->actingAs($user)->postJson('/api/tools/news', [
            'scope' => 'all',
            'max_results' => 6,
        ]);

        $res->assertStatus(200)
            ->assertJsonPath('found', true)
            ->assertJsonPath('scope', 'all')
            ->assertJsonCount(3, 'articles')
            ->assertJsonFragment(['title' => 'Khurja pottery exporters announce winter logistics upgrade'])
            ->assertJsonFragment(['title' => 'Supreme Court issues landmark direction on women safety case']);

        $this->assertStringContainsString('IST', (string) $res->json('localTimeIst'));
        $this->assertStringContainsString('IST', (string) $res->json('articles.0.publishedIst'));
    }

    public function test_voice_verify_rejects_male_pitch_voice_even_when_enrollment_had_octave_outlier(): void
    {
        Storage::fake('local');

        $master = User::factory()->create([
            'email' => 'kirtishmaki29@gmail.com',
            'role' => 'master',
        ]);

        // Simulate enrolled Master female voice (~206 Hz) whose sample 2 contained a noisy 102.5 Hz octave outlier
        Storage::disk('local')->put('master_voiceprint.json', json_encode([
            'version' => 2,
            'enrolledAt' => now()->toIso8601String(),
            'sampleCount' => 1,
            'nicknameMode' => 'boss_cutie',
            'customNickname' => '',
            'strictness' => 'balanced',
            'descriptor' => [
                'mfccMean' => [5.37, -0.06, 4.07, -1.58, -0.68, -0.31, -1.07, -1.18, -0.85, -1.14, -0.30, 0.47, -0.07],
                'mfccStd' => [4.84, 3.71, 3.86, 2.90, 2.25, 1.69, 1.78, 1.65, 1.56, 1.50, 1.34, 1.38, 1.15],
                'f0Median' => 206.46,
                'f0Low' => 102.56,
                'f0High' => 266.67,
                'f0Iqr' => 66.51,
                'centroidMean' => 0.295,
                'rolloffMean' => 0.2342,
                'frameCount' => 500,
                'voicedPitchCount' => 500,
            ],
            'sampleDescriptors' => [],
        ]));

        // Even with somewhat close MFCC timbre, a brother/male speaker at 118 Hz must be rejected immediately
        $maleSpeakerCandidate = [
            'mfccMean' => [4.9, -0.2, 3.5, -1.2, -0.5, -0.2, -0.8, -0.9, -0.7, -0.9, -0.2, 0.3, -0.1],
            'mfccStd' => [3.5, 2.9, 3.0, 2.1, 1.8, 1.5, 1.5, 1.4, 1.3, 1.3, 1.2, 1.2, 1.1],
            'f0Median' => 118.0,
            'f0Low' => 102.0,
            'f0High' => 136.0,
            'f0Iqr' => 18.0,
            'centroidMean' => 0.24,
            'rolloffMean' => 0.20,
            'frameCount' => 45,
            'voicedPitchCount' => 30,
        ];

        $this->actingAs($master)
            ->postJson('/api/voice-profile/verify', ['descriptor' => $maleSpeakerCandidate])
            ->assertStatus(200)
            ->assertJsonPath('enrolled', true)
            ->assertJsonPath('matched', false);

        // Master speaking in a softer/heavier 172 Hz tone with her timbre must still match
        $expressiveMasterLowerTone = [
            'mfccMean' => [5.2, -0.1, 3.9, -1.5, -0.65, -0.3, -1.05, -1.15, -0.82, -1.1, -0.28, 0.45, -0.07],
            'mfccStd' => [4.5, 3.5, 3.7, 2.8, 2.2, 1.6, 1.7, 1.6, 1.5, 1.5, 1.3, 1.3, 1.1],
            'f0Median' => 172.0,
            'f0Low' => 154.0,
            'f0High' => 210.0,
            'f0Iqr' => 26.0,
            'centroidMean' => 0.28,
            'rolloffMean' => 0.22,
            'frameCount' => 45,
            'voicedPitchCount' => 30,
        ];

        $this->actingAs($master)
            ->postJson('/api/voice-profile/verify', ['descriptor' => $expressiveMasterLowerTone])
            ->assertStatus(200)
            ->assertJsonPath('enrolled', true)
            ->assertJsonPath('matched', true);
    }

    public function test_internal_history_keeps_work_and_uploads_separate_from_saved_chats(): void
    {
        Storage::fake('local');

        $master = User::factory()->create([
            'email' => 'kirtishmaki29@gmail.com',
            'role' => 'master',
        ]);

        // Simulate a Master upload & PDF generated earlier today (e.g. ~4:30 PM IST)
        Storage::disk('local')->put('uploads/1/file_0bad32bc2d94_bca-semester-1-simple-syllabus-guide.pdf', '%PDF-dummy');
        Storage::disk('local')->put('pdfs/pdf_demo123456.json', json_encode([
            'id' => 'pdf_demo123456',
            'userId' => '1',
            'title' => 'CCSU BCA 1st Semester PYQ Guide',
            'filename' => 'ccsu-bca-pyq.pdf',
            'createdAt' => '2026-12-12T16:30:00+05:30',
        ]));

        // Internal history backfills prior work & finds by keyword/time without polluting opt-in Saved Chats
        $res = $this->actingAs($master)->getJson('/api/internal-history?q=4:30');
        $res->assertStatus(200)
            ->assertJsonCount(1, 'items')
            ->assertJsonPath('items.0.title', 'Generated Study PDF: CCSU BCA 1st Semester PYQ Guide')
            ->assertJsonPath('items.0.timeLabelIst', '4:30 PM IST');

        $all = $this->actingAs($master)->getJson('/api/internal-history');
        $all->assertStatus(200)->assertJsonCount(2, 'items');

        // Store a background conversation checkpoint quietly
        $this->actingAs($master)->postJson('/api/internal-history', [
            'category' => 'conversation',
            'title' => 'Session Topic: BCA Unit 1 Study Plan',
            'summary' => 'Discussed Problem Solving Techniques Unit 1 and syllabus breakdown.',
        ])
            ->assertStatus(200)
            ->assertJsonPath('recorded', true);

        // Saved Chats remains completely empty unless explicitly saved!
        $this->actingAs($master)->getJson('/api/saved-chats')
            ->assertStatus(200)
            ->assertJsonCount(0, 'chats');

        // Verify upload of text/image/PDF file logs cleanly to internal history without touching Saved Chats
        $textFile = UploadedFile::fake()->createWithContent('syllabus_notes.txt', 'CCSU BCA Unit 1 Algorithm Notes');
        $this->actingAs($master)->postJson('/api/files/upload', [
            'file' => $textFile,
            'note' => 'Unit 1 algorithms',
        ])
            ->assertStatus(200)
            ->assertJsonPath('filename', 'syllabus_notes.txt');

        $this->actingAs($master)->getJson('/api/internal-history?q=syllabus_notes')
            ->assertStatus(200)
            ->assertJsonCount(1, 'items')
            ->assertJsonPath('items.0.title', 'Uploaded File: syllabus_notes.txt');

        $this->actingAs($master)->getJson('/api/saved-chats')
            ->assertStatus(200)
            ->assertJsonCount(0, 'chats');
    }
}
