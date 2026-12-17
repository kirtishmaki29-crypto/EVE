<?php

namespace App\Console\Commands;

use App\Mail\EveReminderMail;
use App\Models\Reminder;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Throwable;

class DispatchDueReminders extends Command
{
    protected $signature = 'reminders:dispatch';

    protected $description = 'Send due email notifications for Eve reminders via configured mailer (Gmail SMTP when enabled)';

    public function handle(): int
    {
        $due = Reminder::with('user')
            ->where('is_completed', false)
            ->where('notify_email', true)
            ->whereNull('emailed_at')
            ->where('remind_at', '<=', now())
            ->get();

        if ($due->isEmpty()) {
            $this->info('No due email reminders.');
            return self::SUCCESS;
        }

        $sent = 0;
        foreach ($due as $reminder) {
            $email = $reminder->user?->email;
            if (! $email) {
                continue;
            }

            try {
                Mail::to($email)->send(new EveReminderMail($reminder));
                $reminder->emailed_at = now();
                $reminder->save();
                $sent++;
                $this->info("Dispatched reminder #{$reminder->id} to {$email}");
            } catch (Throwable $e) {
                Log::warning('Failed to dispatch Eve reminder email', [
                    'reminder_id' => $reminder->id,
                    'email' => $email,
                    'error' => $e->getMessage(),
                ]);
                $this->warn("Failed reminder #{$reminder->id}: {$e->getMessage()}");
            }
        }

        $this->info("Processed {$sent} reminder(s).");
        return self::SUCCESS;
    }
}
