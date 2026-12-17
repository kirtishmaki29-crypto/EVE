<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;

class VoiceProfileController extends Controller
{
    private const VOICEPRINT_FILE = 'master_voiceprint.json';

    private const SESSION_VOICE_VERIFIED_KEY = 'eve_master_voice_verified_at';

    private const VERIFY_TTL_SECONDS = 900;

    private const MFCC_DIMS = 13;

    /**
     * Return enrollment status and Master nickname preferences (never exposes raw voiceprint data).
     */
    public function show(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        $canEnroll = AuthController::isMasterAccount($user);
        $profile = $this->readProfile();

        return response()->json([
            'enrolled' => $profile !== null && is_array($profile['descriptor'] ?? null),
            'canEnroll' => $canEnroll,
            'voiceUnlocked' => $canEnroll && $this->isVoiceUnlockedForModification($request, $profile),
            'version' => (int) ($profile['version'] ?? 1),
            'sampleCount' => (int) ($profile['sampleCount'] ?? 0),
            'enrolledAt' => $profile['enrolledAt'] ?? null,
            'nicknameMode' => $profile['nicknameMode'] ?? 'boss_cutie',
            'customNickname' => $profile['customNickname'] ?? '',
            'strictness' => $profile['strictness'] ?? 'balanced',
        ]);
    }

    /**
     * Store or overwrite the Master's enrolled acoustic voiceprint descriptor(s).
     */
    public function enroll(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (! AuthController::isMasterAccount($user)) {
            return response()->json(['error' => 'Only the Master account can enroll a Master voiceprint.'], 403);
        }

        $existing = $this->readProfile();
        if (! $this->isVoiceUnlockedForModification($request, $existing)) {
            return response()->json([
                'error' => 'Master voice confirmation is required before modifying Voice ID.',
            ], 403);
        }

        $data = $request->validate([
            'samples' => ['required', 'array', 'min:1', 'max:6'],
            'samples.*.mfccMean' => ['required', 'array', 'size:'.self::MFCC_DIMS],
            'samples.*.mfccMean.*' => ['numeric', 'between:-250,250'],
            'samples.*.mfccStd' => ['required', 'array', 'size:'.self::MFCC_DIMS],
            'samples.*.mfccStd.*' => ['numeric', 'between:0,250'],
            'samples.*.f0Median' => ['required', 'numeric', 'between:0,500'],
            'samples.*.f0Low' => ['nullable', 'numeric', 'between:0,500'],
            'samples.*.f0High' => ['nullable', 'numeric', 'between:0,500'],
            'samples.*.f0Iqr' => ['required', 'numeric', 'between:0,250'],
            'samples.*.centroidMean' => ['required', 'numeric', 'between:0,2'],
            'samples.*.rolloffMean' => ['required', 'numeric', 'between:0,2'],
            'samples.*.frameCount' => ['required', 'integer', 'min:6', 'max:20000'],
            'samples.*.voicedPitchCount' => ['required', 'integer', 'min:0', 'max:20000'],
            'nicknameMode' => ['nullable', 'in:boss_cutie,boss,cutie,custom'],
            'customNickname' => ['nullable', 'string', 'max:32'],
            'strictness' => ['nullable', 'in:balanced,strict'],
        ]);

        $merged = $this->mergeDescriptors($data['samples']);

        $profile = [
            'version' => 2,
            'enrolledAt' => now()->toIso8601String(),
            'sampleCount' => count($data['samples']),
            'nicknameMode' => $data['nicknameMode'] ?? ($existing['nicknameMode'] ?? 'boss_cutie'),
            'customNickname' => trim((string) ($data['customNickname'] ?? ($existing['customNickname'] ?? ''))),
            'strictness' => $data['strictness'] ?? ($existing['strictness'] ?? 'balanced'),
            'descriptor' => $merged,
            'sampleDescriptors' => array_values($data['samples']),
        ];

        Storage::disk('local')->put(self::VOICEPRINT_FILE, json_encode($profile, JSON_PRETTY_PRINT));

        return response()->json([
            'enrolled' => true,
            'version' => 2,
            'sampleCount' => $profile['sampleCount'],
            'enrolledAt' => $profile['enrolledAt'],
            'nicknameMode' => $profile['nicknameMode'],
            'customNickname' => $profile['customNickname'],
            'strictness' => $profile['strictness'],
        ]);
    }

    /**
     * Update Master nickname preference or verification strictness without re-recording.
     */
    public function updatePreferences(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (! AuthController::isMasterAccount($user)) {
            return response()->json(['error' => 'Only the Master account can update these preferences.'], 403);
        }

        $existing = $this->readProfile();
        if (! $this->isVoiceUnlockedForModification($request, $existing)) {
            return response()->json([
                'error' => 'Master voice confirmation is required before updating Voice ID preferences.',
            ], 403);
        }

        $data = $request->validate([
            'nicknameMode' => ['required', 'in:boss_cutie,boss,cutie,custom'],
            'customNickname' => ['nullable', 'string', 'max:32'],
            'strictness' => ['required', 'in:balanced,strict'],
        ]);

        $profile = $existing ?? [
            'version' => 2,
            'enrolledAt' => null,
            'sampleCount' => 0,
            'descriptor' => null,
        ];

        $profile['nicknameMode'] = $data['nicknameMode'];
        $profile['customNickname'] = trim((string) ($data['customNickname'] ?? ''));
        $profile['strictness'] = $data['strictness'];

        Storage::disk('local')->put(self::VOICEPRINT_FILE, json_encode($profile, JSON_PRETTY_PRINT));

        return response()->json([
            'saved' => true,
            'enrolled' => is_array($profile['descriptor'] ?? null),
            'nicknameMode' => $profile['nicknameMode'],
            'customNickname' => $profile['customNickname'],
            'strictness' => $profile['strictness'],
        ]);
    }

    /**
     * Verify whether a live spoken segment matches the enrolled Master voiceprint.
     */
    public function verify(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (! AuthController::isMasterAccount($user)) {
            return response()->json([
                'enrolled' => false,
                'matched' => false,
                'score' => 0.0,
                'threshold' => 1.0,
            ]);
        }

        $data = $request->validate([
            'descriptor' => ['required', 'array'],
            'descriptor.mfccMean' => ['required', 'array', 'size:'.self::MFCC_DIMS],
            'descriptor.mfccMean.*' => ['numeric', 'between:-250,250'],
            'descriptor.mfccStd' => ['required', 'array', 'size:'.self::MFCC_DIMS],
            'descriptor.mfccStd.*' => ['numeric', 'between:0,250'],
            'descriptor.f0Median' => ['required', 'numeric', 'between:0,500'],
            'descriptor.f0Low' => ['nullable', 'numeric', 'between:0,500'],
            'descriptor.f0High' => ['nullable', 'numeric', 'between:0,500'],
            'descriptor.f0Iqr' => ['required', 'numeric', 'between:0,250'],
            'descriptor.centroidMean' => ['required', 'numeric', 'between:0,2'],
            'descriptor.rolloffMean' => ['required', 'numeric', 'between:0,2'],
            'descriptor.frameCount' => ['required', 'integer', 'min:6', 'max:20000'],
            'descriptor.voicedPitchCount' => ['required', 'integer', 'min:0', 'max:20000'],
        ]);

        $profile = $this->readProfile();
        if (! $profile || ! is_array($profile['descriptor'] ?? null)) {
            return response()->json([
                'enrolled' => false,
                'matched' => false,
                'score' => 0.0,
                'threshold' => 0.70,
            ]);
        }

        $strictness = (string) ($profile['strictness'] ?? 'balanced');
        $sampleDescriptors = is_array($profile['sampleDescriptors'] ?? null)
            ? $profile['sampleDescriptors']
            : [];
        $result = $this->scoreMatch($profile['descriptor'], $sampleDescriptors, $data['descriptor'], $strictness);
        if ($result['matched']) {
            $request->session()->put(self::SESSION_VOICE_VERIFIED_KEY, time());
        }

        return response()->json([
            'enrolled' => true,
            'matched' => $result['matched'],
            'voiceUnlocked' => $this->isVoiceUnlockedForModification($request, $profile),
            'score' => $result['score'],
            'threshold' => $result['threshold'],
            'pitchDiffHz' => $result['pitchDiffHz'],
            'nicknameMode' => $profile['nicknameMode'] ?? 'boss_cutie',
            'customNickname' => $profile['customNickname'] ?? '',
        ]);
    }

    /**
     * Explicitly lock Master voice modification authorization in the current session.
     */
    public function lock(Request $request): JsonResponse
    {
        $request->session()->forget(self::SESSION_VOICE_VERIFIED_KEY);

        return response()->json([
            'locked' => true,
        ]);
    }

    /**
     * Remove the stored Master voiceprint so it can be re-recorded cleanly.
     */
    public function destroy(Request $request): JsonResponse
    {
        $user = AuthController::currentUser($request);
        if (! $user) {
            return response()->json(['error' => 'Authentication required.'], 401);
        }

        if (! AuthController::isMasterAccount($user)) {
            return response()->json(['error' => 'Only the Master account can clear this voiceprint.'], 403);
        }

        $existing = $this->readProfile();
        if (! $this->isVoiceUnlockedForModification($request, $existing)) {
            return response()->json([
                'error' => 'Master voice confirmation is required before resetting Voice ID.',
            ], 403);
        }

        Storage::disk('local')->delete(self::VOICEPRINT_FILE);

        return response()->json([
            'cleared' => true,
            'enrolled' => false,
        ]);
    }

    /**
     * Require active voice verification whenever a Master voiceprint already exists.
     *
     * @param  array<string, mixed>|null  $profile
     */
    private function isVoiceUnlockedForModification(Request $request, ?array $profile): bool
    {
        if (! $profile || ! is_array($profile['descriptor'] ?? null)) {
            return true;
        }

        $verifiedAt = (int) $request->session()->get(self::SESSION_VOICE_VERIFIED_KEY, 0);

        return $verifiedAt > 0 && (time() - $verifiedAt) <= self::VERIFY_TTL_SECONDS;
    }

    /**
     * @return array<string, mixed>|null
     */
    private function readProfile(): ?array
    {
        if (! Storage::disk('local')->exists(self::VOICEPRINT_FILE)) {
            return null;
        }

        $decoded = json_decode((string) Storage::disk('local')->get(self::VOICEPRINT_FILE), true);

        return is_array($decoded) ? $decoded : null;
    }

    /**
     * Combine multiple enrollment phrase descriptors weighted by frame count,
     * preserving the speaker's full expressive pitch band [f0Low .. f0High].
     *
     * @param  array<int, array<string, mixed>>  $samples
     * @return array<string, mixed>
     */
    private function mergeDescriptors(array $samples): array
    {
        $totalFrames = 0;
        $mfccMean = array_fill(0, self::MFCC_DIMS, 0.0);
        $mfccStd = array_fill(0, self::MFCC_DIMS, 0.0);
        $f0Medians = [];
        $f0Lows = [];
        $f0Highs = [];
        $f0Iqrs = [];
        $centroidSum = 0.0;
        $rolloffSum = 0.0;
        $voicedPitchCount = 0;

        foreach ($samples as $sample) {
            $frames = max(1, (int) ($sample['frameCount'] ?? 1));
            $totalFrames += $frames;

            for ($i = 0; $i < self::MFCC_DIMS; $i++) {
                $mfccMean[$i] += ((float) $sample['mfccMean'][$i]) * $frames;
                $mfccStd[$i] += ((float) $sample['mfccStd'][$i]) * $frames;
            }

            $f0 = (float) ($sample['f0Median'] ?? 0);
            if ($f0 > 40.0) {
                $f0Medians[] = $f0;
                $f0Lows[] = (float) (($sample['f0Low'] ?? 0) > 40.0 ? $sample['f0Low'] : max(60.0, $f0 - 25.0));
                $f0Highs[] = (float) (($sample['f0High'] ?? 0) > 40.0 ? $sample['f0High'] : min(420.0, $f0 + 25.0));
                $f0Iqrs[] = max(14.0, (float) ($sample['f0Iqr'] ?? 24.0));
            }
            $voicedPitchCount += (int) ($sample['voicedPitchCount'] ?? 0);
            $centroidSum += ((float) ($sample['centroidMean'] ?? 0)) * $frames;
            $rolloffSum += ((float) ($sample['rolloffMean'] ?? 0)) * $frames;
        }

        for ($i = 0; $i < self::MFCC_DIMS; $i++) {
            $mfccMean[$i] /= $totalFrames;
            $mfccStd[$i] = max(0.65, $mfccStd[$i] / $totalFrames);
        }

        // Capture inter-sample variance across English / Hinglish / expressive styles
        if (count($samples) > 1) {
            for ($i = 0; $i < self::MFCC_DIMS; $i++) {
                $interVar = 0.0;
                foreach ($samples as $sample) {
                    $diff = ((float) $sample['mfccMean'][$i]) - $mfccMean[$i];
                    $interVar += $diff * $diff;
                }
                $interStd = sqrt($interVar / count($samples));
                $mfccStd[$i] = max($mfccStd[$i], hypot($mfccStd[$i], $interStd));
            }
        }

        sort($f0Medians);
        $f0Count = count($f0Medians);
        $f0Median = $f0Count > 0
            ? ($f0Count % 2 === 1
                ? $f0Medians[intdiv($f0Count, 2)]
                : ($f0Medians[intdiv($f0Count, 2) - 1] + $f0Medians[intdiv($f0Count, 2)]) / 2.0)
            : 0.0;

        $f0Low = count($f0Lows) > 0 ? min($f0Lows) : 0.0;
        $f0High = count($f0Highs) > 0 ? max($f0Highs) : 0.0;

        $f0Iqr = count($f0Iqrs) > 0 ? array_sum($f0Iqrs) / count($f0Iqrs) : 26.0;
        if ($f0Count >= 2) {
            $spread = max($f0Medians) - min($f0Medians);
            $f0Iqr = max($f0Iqr, $spread * 0.75);
        }

        return [
            'mfccMean' => $mfccMean,
            'mfccStd' => $mfccStd,
            'f0Median' => round($f0Median, 2),
            'f0Low' => round($f0Low, 2),
            'f0High' => round($f0High, 2),
            'f0Iqr' => round($f0Iqr, 2),
            'centroidMean' => round($centroidSum / $totalFrames, 4),
            'rolloffMean' => round($rolloffSum / $totalFrames, 4),
            'frameCount' => $totalFrames,
            'voicedPitchCount' => $voicedPitchCount,
        ];
    }

    /**
     * Score candidate speech against both the merged Master profile and individual expressive samples.
     *
     * @param  array<string, mixed>  $master
     * @param  array<int, array<string, mixed>>  $sampleDescriptors
     * @param  array<string, mixed>  $candidate
     * @return array{matched: bool, score: float, threshold: float, pitchDiffHz: float|null}
     */
    private function scoreMatch(
        array $master,
        array $sampleDescriptors,
        array $candidate,
        string $strictness,
    ): array {
        $mergedEval = $this->scoreAgainstDescriptor($master, $candidate, $master['f0Low'] ?? null, $master['f0High'] ?? null);

        $bestSampleScore = $mergedEval['score'];
        foreach ($sampleDescriptors as $sample) {
            // Inherit Master's expressive pitch band so fast/high/low expressions still match across samples
            $eval = $this->scoreAgainstDescriptor(
                $sample,
                $candidate,
                $master['f0Low'] ?? ($sample['f0Low'] ?? null),
                $master['f0High'] ?? ($sample['f0High'] ?? null),
            );
            if ($eval['score'] > $bestSampleScore) {
                $bestSampleScore = $eval['score'];
            }
        }

        $score = count($sampleDescriptors) > 0
            ? (0.55 * $mergedEval['score']) + (0.45 * $bestSampleScore)
            : $mergedEval['score'];

        $isStrict = $strictness === 'strict';
        $threshold = $isStrict ? 0.78 : 0.70;
        $maxPitchBandDiff = $isStrict ? 42.0 : 56.0;

        $bandDiff = $mergedEval['bandDiffHz'];
        $pitchPassed = $bandDiff === null || $bandDiff <= $maxPitchBandDiff;

        $masterF0 = (float) ($master['f0Median'] ?? 0.0);
        $candF0 = (float) ($candidate['f0Median'] ?? 0.0);
        $candPitchCount = (int) ($candidate['voicedPitchCount'] ?? 0);
        if ($masterF0 >= 165.0 && $candF0 > 50.0 && $candPitchCount >= 4) {
            // Unconditionally reject male-register median pitch (e.g. brother speaking) against higher female Master profile
            if ($candF0 <= ($masterF0 * 0.70) || ($candF0 <= ($masterF0 * 0.74) && $score < 0.88)) {
                $pitchPassed = false;
            }
        }

        $matched = $score >= $threshold && $pitchPassed;

        return [
            'matched' => $matched,
            'score' => round($score, 4),
            'threshold' => $threshold,
            'pitchDiffHz' => $mergedEval['pitchDiffHz'],
        ];
    }

    /**
     * Compute similarity against a single reference descriptor using standardized MFCC distance,
     * cosine similarity, spectral shape, and expressive pitch band tolerance.
     *
     * @param  array<string, mixed>  $ref
     * @param  array<string, mixed>  $candidate
     * @return array{score: float, pitchDiffHz: float|null, bandDiffHz: float|null}
     */
    private function scoreAgainstDescriptor(
        array $ref,
        array $candidate,
        mixed $bandLow,
        mixed $bandHigh,
    ): array {
        $mVec = $ref['mfccMean'] ?? [];
        $mStd = $ref['mfccStd'] ?? [];
        $cVec = $candidate['mfccMean'] ?? [];

        $dot = 0.0;
        $normM = 0.0;
        $normC = 0.0;
        $zSum = 0.0;

        for ($i = 0; $i < self::MFCC_DIMS; $i++) {
            $mv = (float) ($mVec[$i] ?? 0.0);
            $cv = (float) ($cVec[$i] ?? 0.0);
            $std = max(0.85, (float) ($mStd[$i] ?? 1.2));

            $dot += $mv * $cv;
            $normM += $mv * $mv;
            $normC += $cv * $cv;
            $zSum += abs($cv - $mv) / $std;
        }

        $rawCosine = ($normM > 1e-8 && $normC > 1e-8)
            ? $dot / (sqrt($normM) * sqrt($normC))
            : 0.0;

        $cosineSim = max(0.0, min(1.0, ($rawCosine - 0.35) / 0.60));
        $meanZ = $zSum / self::MFCC_DIMS;
        $zScoreSim = exp(-0.32 * $meanZ);

        $centroidDiff = abs((float) ($candidate['centroidMean'] ?? 0) - (float) ($ref['centroidMean'] ?? 0));
        $rolloffDiff = abs((float) ($candidate['rolloffMean'] ?? 0) - (float) ($ref['rolloffMean'] ?? 0));
        $timbreSim = max(0.0, 1.0 - (($centroidDiff + $rolloffDiff) * 1.15));

        $masterF0 = (float) ($ref['f0Median'] ?? 0);
        $candF0 = (float) ($candidate['f0Median'] ?? 0);
        $candPitchCount = (int) ($candidate['voicedPitchCount'] ?? 0);

        $hasPitch = $masterF0 > 50.0 && $candF0 > 50.0 && $candPitchCount >= 4;
        $pitchDiffHz = $hasPitch ? round(abs($candF0 - $masterF0), 1) : null;
        $bandDiffHz = null;

        if ($hasPitch) {
            // Clamp octave-halved enrollment outliers so low male/different voices cannot slip into Master's pitch band
            $safeLowerBound = $masterF0 >= 145.0 ? ($masterF0 * 0.72) : ($masterF0 * 0.65);
            $rawLow = is_numeric($bandLow) && (float) $bandLow > 40.0
                ? (float) $bandLow - 12.0
                : $masterF0 - max(22.0, ((float) ($ref['f0Iqr'] ?? 24.0)) * 0.85);
            $low = max($rawLow, $safeLowerBound);

            $rawHigh = is_numeric($bandHigh) && (float) $bandHigh > 40.0
                ? (float) $bandHigh + 18.0
                : $masterF0 + max(22.0, ((float) ($ref['f0Iqr'] ?? 24.0)) * 0.9);
            $high = min($rawHigh, $masterF0 * 1.48);

            if ($candF0 >= $low && $candF0 <= $high) {
                $bandDiffHz = 0.0;
                $pitchSim = 1.0;
            } else {
                $bandDiffHz = round($candF0 < $low ? ($low - $candF0) : ($candF0 - $high), 1);
                $sigma = max(16.0, min(28.0, ((float) ($ref['f0Iqr'] ?? 24.0)) * 0.55));
                $pitchSim = exp(-($bandDiffHz * $bandDiffHz) / (2.0 * $sigma * $sigma));
            }

            $score = (0.35 * $cosineSim) + (0.31 * $zScoreSim) + (0.26 * $pitchSim) + (0.08 * $timbreSim);
        } else {
            $score = (0.46 * $cosineSim) + (0.42 * $zScoreSim) + (0.12 * $timbreSim);
        }

        return [
            'score' => $score,
            'pitchDiffHz' => $pitchDiffHz,
            'bandDiffHz' => $bandDiffHz,
        ];
    }
}
