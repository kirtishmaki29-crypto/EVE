<?php

namespace App\Mail;

use App\Models\Reminder;
use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Mail\Mailables\Content;
use Illuminate\Mail\Mailables\Envelope;
use Illuminate\Queue\SerializesModels;

class EveReminderMail extends Mailable
{
    use Queueable, SerializesModels;

    public function __construct(public readonly Reminder $reminder)
    {
    }

    public function envelope(): Envelope
    {
        return new Envelope(
            subject: '[Eve Reminder] '.$this->reminder->title,
        );
    }

    public function content(): Content
    {
        $title = e($this->reminder->title);
        $message = nl2br(e($this->reminder->message));
        $category = e(strtoupper($this->reminder->category));
        $appUrl = e((string) config('app.url', 'http://eve.localhost'));

        $html = <<<HTML
<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#0f0c14;color:#f6f1eb;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#191522;border:1px solid rgba(229,193,167,0.28);border-radius:16px;padding:24px;">
    <div style="font-size:11px;letter-spacing:2px;color:#e5c1a7;font-weight:bold;margin-bottom:8px;">
      EVE · {$category} REMINDER
    </div>
    <h2 style="margin:0 0 12px 0;color:#fff7ef;font-size:20px;">{$title}</h2>
    <p style="margin:0 0 20px 0;color:#d6ccd8;font-size:14px;line-height:1.6;">{$message}</p>
    <a href="{$appUrl}" style="display:inline-block;padding:10px 18px;border-radius:10px;background:#e5c1a7;color:#161015;text-decoration:none;font-weight:600;font-size:13px;">
      Open Eve Dashboard
    </a>
  </div>
</body>
</html>
HTML;

        return new Content(htmlString: $html);
    }
}
