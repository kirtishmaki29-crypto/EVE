<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Carbon;

class Reminder extends Model
{
    protected $fillable = [
        'user_id',
        'title',
        'message',
        'category',
        'remind_at',
        'repeat_rule',
        'notify_email',
        'notify_popup',
        'popup_shown_at',
        'emailed_at',
        'is_completed',
    ];

    protected function casts(): array
    {
        return [
            'remind_at' => 'datetime',
            'popup_shown_at' => 'datetime',
            'emailed_at' => 'datetime',
            'notify_email' => 'boolean',
            'notify_popup' => 'boolean',
            'is_completed' => 'boolean',
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /**
     * Advance repeating reminders or mark one-off reminders complete.
     */
    public function advanceOrComplete(): void
    {
        $now = Carbon::now();
        if ($this->repeat_rule === 'daily') {
            $next = $this->remind_at->copy()->addDay();
            while ($next->lessThanOrEqualTo($now)) {
                $next->addDay();
            }
            $this->remind_at = $next;
            $this->popup_shown_at = null;
            $this->emailed_at = null;
            $this->is_completed = false;
            $this->save();
            return;
        }

        if ($this->repeat_rule === 'weekly') {
            $next = $this->remind_at->copy()->addWeek();
            while ($next->lessThanOrEqualTo($now)) {
                $next->addWeek();
            }
            $this->remind_at = $next;
            $this->popup_shown_at = null;
            $this->emailed_at = null;
            $this->is_completed = false;
            $this->save();
            return;
        }

        $this->is_completed = true;
        $this->save();
    }
}
