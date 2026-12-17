<?php

namespace App\Http\Controllers;

use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Throwable;

class AuthController extends Controller
{
    private const LOCAL_USERS_FILE = 'kia_users.json';

    /**
     * Resolve the currently authenticated user (MySQL Eloquent or local fallback).
     *
     * @return array{id: int|string, name: string, email: string, role: string}|null
     */
    public static function currentUser(Request $request): ?array
    {
        try {
            $user = Auth::user();
            if ($user) {
                return [
                    'id' => $user->id,
                    'name' => $user->name,
                    'email' => $user->email,
                    'role' => $user->role ?? 'user',
                ];
            }
        } catch (Throwable) {
            // Fall through to local session user when MySQL is unavailable
        }

        $localUser = $request->session()->get('kia_local_user');

        return is_array($localUser) ? $localUser : null;
    }

    /**
     * Determine whether an authenticated user record corresponds to the configured Master account.
     *
     * @param  array{id?: int|string, name?: string, email?: string, role?: string}|null  $user
     */
    public static function isMasterAccount(?array $user): bool
    {
        if (! is_array($user)) {
            return false;
        }

        if (($user['role'] ?? 'user') === 'master') {
            return true;
        }

        $masterEmail = strtolower(trim((string) config('services.eve.master_email', 'kirtishmaki29@gmail.com')));
        $userEmail = strtolower(trim((string) ($user['email'] ?? '')));

        return $masterEmail !== '' && $userEmail !== '' && $userEmail === $masterEmail;
    }

    public function me(Request $request): JsonResponse
    {
        $user = self::currentUser($request);
        if ($user !== null) {
            $user['canEnrollVoice'] = self::isMasterAccount($user);
        }

        return response()->json([
            'authenticated' => $user !== null,
            'user' => $user,
            'masterHint' => null,
            'csrfToken' => $request->session()->token(),
        ]);
    }

    public function login(Request $request): JsonResponse
    {
        $credentials = $request->validate([
            'email' => ['required', 'email'],
            'password' => ['required', 'string'],
        ]);

        $email = strtolower(trim($credentials['email']));
        $password = $credentials['password'];

        try {
            $existing = User::whereRaw('LOWER(email) = ?', [$email])->first();

            if ($existing) {
                if (Auth::attempt(['email' => $existing->email, 'password' => $password], true)) {
                    $request->session()->regenerate();
                    $user = Auth::user();

                    $userPayload = [
                        'id' => $user->id,
                        'name' => $user->name,
                        'email' => $user->email,
                        'role' => $user->role ?? 'user',
                    ];
                    $userPayload['canEnrollVoice'] = self::isMasterAccount($userPayload);

                    return response()->json([
                        'user' => $userPayload,
                        'csrfToken' => $request->session()->token(),
                    ]);
                }

                throw ValidationException::withMessages([
                    'password' => ['Incorrect password for this email.'],
                ]);
            }

            // Auto-create an isolated standard user profile for any new email (Master remains protected)
            $user = User::create([
                'name' => $this->deriveDisplayName($email),
                'email' => $email,
                'password' => Hash::make($password),
                'role' => 'user',
            ]);

            Auth::login($user, true);
            $request->session()->regenerate();

            $userPayload = [
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'role' => $user->role ?? 'user',
            ];
            $userPayload['canEnrollVoice'] = self::isMasterAccount($userPayload);

            return response()->json([
                'user' => $userPayload,
                'csrfToken' => $request->session()->token(),
            ]);
        } catch (ValidationException $e) {
            throw $e;
        } catch (Throwable) {
            return $this->loginLocal($request, $email, $password);
        }
    }

    private function deriveDisplayName(string $email): string
    {
        $localPart = explode('@', $email)[0] ?? 'User';
        $cleaned = trim((string) preg_replace('/[._-]+/', ' ', $localPart));

        return $cleaned !== '' ? Str::title(Str::limit($cleaned, 48, '')) : 'Guest User';
    }

    public function logout(Request $request): JsonResponse
    {
        try {
            Auth::logout();
        } catch (Throwable) {
            // Ignore when DB is offline
        }

        $request->session()->forget('kia_local_user');
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return response()->json([
            'ok' => true,
            'csrfToken' => $request->session()->token(),
        ]);
    }

    private function loginLocal(Request $request, string $email, string $password): JsonResponse
    {
        $users = $this->readLocalUsers();
        $normalized = strtolower(trim($email));

        foreach ($users as $record) {
            if (strtolower($record['email']) === $normalized) {
                if (Hash::check($password, $record['password'])) {
                    $userPayload = [
                        'id' => $record['id'],
                        'name' => $record['name'],
                        'email' => $record['email'],
                        'role' => $record['role'] ?? 'user',
                    ];
                    $userPayload['canEnrollVoice'] = self::isMasterAccount($userPayload);
                    $request->session()->put('kia_local_user', $userPayload);
                    $request->session()->regenerate();

                    return response()->json([
                        'user' => $userPayload,
                        'csrfToken' => $request->session()->token(),
                    ]);
                }

                return response()->json([
                    'message' => 'Incorrect password for this email.',
                    'errors' => ['password' => ['Incorrect password for this email.']],
                ], 422);
            }
        }

        $newUser = [
            'id' => 'local_'.bin2hex(random_bytes(5)),
            'name' => $this->deriveDisplayName($normalized),
            'email' => $normalized,
            'password' => Hash::make($password),
            'role' => 'user',
        ];
        $users[] = $newUser;
        Storage::disk('local')->put(self::LOCAL_USERS_FILE, json_encode($users, JSON_PRETTY_PRINT));

        $userPayload = [
            'id' => $newUser['id'],
            'name' => $newUser['name'],
            'email' => $newUser['email'],
            'role' => 'user',
            'canEnrollVoice' => false,
        ];
        $request->session()->put('kia_local_user', $userPayload);
        $request->session()->regenerate();

        return response()->json([
            'user' => $userPayload,
            'csrfToken' => $request->session()->token(),
        ]);
    }

    /**
     * @return array<int, array{id: string, name: string, email: string, password: string, role?: string}>
     */
    private function readLocalUsers(): array
    {
        if (! Storage::disk('local')->exists(self::LOCAL_USERS_FILE)) {
            return [];
        }

        $decoded = json_decode((string) Storage::disk('local')->get(self::LOCAL_USERS_FILE), true);

        return is_array($decoded) ? $decoded : [];
    }
}
