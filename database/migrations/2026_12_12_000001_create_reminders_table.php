<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('reminders', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('title', 200);
            $table->text('message');
            $table->string('category', 32)->default('general');
            $table->timestamp('remind_at');
            $table->string('repeat_rule', 24)->default('once');
            $table->boolean('notify_email')->default(true);
            $table->boolean('notify_popup')->default(true);
            $table->timestamp('popup_shown_at')->nullable();
            $table->timestamp('emailed_at')->nullable();
            $table->boolean('is_completed')->default(false);
            $table->timestamps();

            $table->index(['user_id', 'is_completed', 'remind_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('reminders');
    }
};
