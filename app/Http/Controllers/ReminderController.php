<?php

namespace App\Http\Controllers;

use App\Mail\EveReminderMail;
use App\Models\Reminder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Mail;
use Throwable;

class ReminderController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (! is_int($user['id'])) {
            return response()->json([
                'duePopups' => [],
                'reminders' => [],
                'gmailConfigured' => $this->isGmailSmtpConfigured(),
            ]);
        }

        $this->seedMasterDefaults((int) $user['id'], $user['role'] ?? 'user', $user['email']);

        $all = Reminder::where('user_id', $user['id'])
            ->where('is_completed', false)
            ->orderBy('remind_at')
            ->get();

        $now = now();
        $duePopups = $all
            ->filter(fn (Reminder $r) => $r->notify_popup && $r->remind_at->lessThanOrEqualTo($now))
            ->values()
            ->map(fn (Reminder $r) => $this->serialize($r))
            ->all();

        $reminders = $all->map(fn (Reminder $r) => $this->serialize($r))->values()->all();

        return response()->json([
            'duePopups' => $duePopups,
            'reminders' => $reminders,
            'gmailConfigured' => $this->isGmailSmtpConfigured(),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user || ! is_int($user['id'])) {
            return response()->json(['error' => 'Authenticated DB user required.'], 401);
        }

        $data = $request->validate([
            'title' => ['required', 'string', 'max:200'],
            'message' => ['required', 'string', 'max:2000'],
            'category' => ['nullable', 'in:anime,news,skill,study,general'],
            'remind_at' => ['nullable', 'string'],
            'repeat_rule' => ['nullable', 'in:once,daily,weekly'],
            'notify_email' => ['nullable', 'boolean'],
            'notify_popup' => ['nullable', 'boolean'],
        ]);

        $remindAt = now();
        if (! empty($data['remind_at'])) {
            try {
                $remindAt = Carbon::parse($data['remind_at']);
            } catch (Throwable) {
                $remindAt = now();
            }
        }

        $reminder = Reminder::create([
            'user_id' => $user['id'],
            'title' => trim($data['title']),
            'message' => trim($data['message']),
            'category' => $data['category'] ?? 'general',
            'remind_at' => $remindAt,
            'repeat_rule' => $data['repeat_rule'] ?? 'once',
            'notify_email' => $data['notify_email'] ?? true,
            'notify_popup' => $data['notify_popup'] ?? true,
        ]);

        return response()->json([
            'saved' => true,
            'reminder' => $this->serialize($reminder),
            'gmailConfigured' => $this->isGmailSmtpConfigured(),
        ]);
    }

    public function acknowledge(Request $request, int $id): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user || ! is_int($user['id'])) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $reminder = Reminder::where('id', $id)->where('user_id', $user['id'])->first();
        if (! $reminder) {
            return response()->json(['error' => 'Reminder not found.'], 404);
        }

        $action = (string) $request->input('action', 'done');
        if ($action === 'snooze') {
            $reminder->remind_at = now()->addHours(4);
            $reminder->popup_shown_at = now();
            $reminder->save();
        } else {
            $reminder->advanceOrComplete();
        }

        return response()->json([
            'ok' => true,
            'reminder' => $this->serialize($reminder),
        ]);
    }

    public function sendEmailNow(Request $request, int $id): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user || ! is_int($user['id'])) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $reminder = Reminder::where('id', $id)->where('user_id', $user['id'])->first();
        if (! $reminder) {
            return response()->json(['error' => 'Reminder not found.'], 404);
        }

        try {
            Mail::to($user['email'])->send(new EveReminderMail($reminder));
            $reminder->emailed_at = now();
            $reminder->save();

            return response()->json([
                'sent' => true,
                'mailer' => config('mail.default'),
                'gmailConfigured' => $this->isGmailSmtpConfigured(),
                'to' => $user['email'],
            ]);
        } catch (Throwable $e) {
            return response()->json([
                'sent' => false,
                'error' => $e->getMessage(),
                'gmailConfigured' => $this->isGmailSmtpConfigured(),
            ], 502);
        }
    }

    private function isGmailSmtpConfigured(): bool
    {
        $mailer = (string) config('mail.default');
        $pass = (string) config('mail.mailers.smtp.password');
        return $mailer === 'smtp' && $pass !== '' && $pass !== 'null';
    }

    /**
     * Seed starter Master reminders once if Kirti has zero reminders yet.
     */
    private function seedMasterDefaults(int $userId, string $role, string $email): void
    {
        $isMaster = $role === 'master' || strtolower(trim($email)) === 'kirtishmaki29@gmail.com';
        if (! $isMaster || Reminder::where('user_id', $userId)->exists()) {
            return;
        }

        Reminder::create([
            'user_id' => $userId,
            'title' => 'Black Clover Season 2 — Episode 11 Is Out!',
            'message' => 'You watched Episodes 1-10. Episode 11 released today (Dec 12, 2026) on Crunchyroll. Mark done after watching to shift to Episode 12 next week!',
            'category' => 'anime',
            'remind_at' => now(),
            'repeat_rule' => 'weekly',
            'notify_email' => true,
            'notify_popup' => true,
        ]);

        Reminder::create([
            'user_id' => $userId,
            'title' => 'WEBTOON 138-Site DMCA Watch & Safe Manga Sites Check',
            'message' => 'Check post-Dec 31 status on WEBTOON Entertainment\'s 138-domain DMCA subpoena & review active BL/Yaoi/Yuri/Josei reading options (Manta, Tappytoon, Lezhin, Tapas, WEBTOON).',
            'category' => 'news',
            'remind_at' => Carbon::create(2026, 12, 31, 18, 0, 0),
            'repeat_rule' => 'once',
            'notify_email' => true,
            'notify_popup' => true,
        ]);

        Reminder::create([
            'user_id' => $userId,
            'title' => 'Daily 4 Communication Skills Micro-Check',
            'message' => 'Ask Eve for a quick 2-minute drill or speaker reference in: 1) Vocal Mastery (Be Heard), 2) Body Language (Be Seen), 3) Storytelling (Connect), 4) Active Listening.',
            'category' => 'skill',
            'remind_at' => now()->addHours(12),
            'repeat_rule' => 'daily',
            'notify_email' => false,
            'notify_popup' => true,
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(Reminder $r): array
    {
        return [
            'id' => $r->id,
            'title' => $r->title,
            'message' => $r->message,
            'category' => $r->category,
            'remindAt' => $r->remind_at->toIso8601String(),
            'repeatRule' => $r->repeat_rule,
            'notifyEmail' => $r->notify_email,
            'notifyPopup' => $r->notify_popup,
            'emailedAt' => $r->emailed_at?->toIso8601String(),
        ];
    }
}
