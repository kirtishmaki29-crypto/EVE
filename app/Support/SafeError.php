<?php

namespace App\Support;

class SafeError
{
    public static function userMessage(?string $raw, string $fallback = 'Temporary server hiccup — please try again in a few seconds.'): string
    {
        $text = trim(strip_tags((string) $raw));
        if ($text === '') {
            return $fallback;
        }

        $lower = strtolower($text);

        if (str_contains($lower, 'curl error 28') || str_contains($lower, 'timed out') || str_contains($lower, 'timeout')) {
            return 'Upstream AI service took too long to respond — please try again.';
        }

        if (str_contains($lower, 'curl error') || str_contains($lower, 'could not resolve host') || str_contains($lower, 'connection refused')) {
            return 'Temporary network hiccup while contacting AI servers — please try again.';
        }

        if (str_contains($lower, 'quota') || str_contains($lower, 'rate limit') || str_contains($lower, '429')) {
            return 'Free Tier rate limit reached briefly — wait a few seconds and retry.';
        }

        if (str_contains($lower, 'high demand') || str_contains($lower, 'unavailable') || str_contains($lower, '503')) {
            return 'AI servers are briefly busy right now — please try again in a few seconds.';
        }

        if (str_contains($lower, 'api_key') || str_contains($lower, 'api key') || str_contains($lower, 'unauthenticated')) {
            return 'Gemini API key needs attention in .env — please check your key.';
        }

        if (preg_match('/(sqlstate|stack trace|exception|c:\\\\|\/var\/|http:\/\/|https:\/\/)/i', $text)) {
            return $fallback;
        }

        return mb_substr($text, 0, 180);
    }
}
