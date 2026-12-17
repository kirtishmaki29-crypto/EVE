<?php

use App\Http\Controllers\AuthController;
use App\Http\Controllers\ChatController;
use App\Http\Controllers\FileUploadController;
use App\Http\Controllers\GeminiLiveController;
use App\Http\Controllers\InternalHistoryController;
use App\Http\Controllers\PdfController;
use App\Http\Controllers\ReminderController;
use App\Http\Controllers\SavedChatController;
use App\Http\Controllers\ToolsController;
use App\Http\Controllers\VisualStudioController;
use App\Http\Controllers\VoiceProfileController;
use Illuminate\Support\Facades\Route;

Route::prefix('api')->group(function () {
    Route::get('/health', [GeminiLiveController::class, 'health']);
    Route::get('/voices', [GeminiLiveController::class, 'voices']);
    Route::get('/backgrounds', [GeminiLiveController::class, 'backgrounds']);

    Route::get('/me', [AuthController::class, 'me']);
    Route::post('/login', [AuthController::class, 'login']);
    Route::post('/logout', [AuthController::class, 'logout']);

    Route::post('/token', [GeminiLiveController::class, 'token']);

    Route::get('/voice-profile', [VoiceProfileController::class, 'show']);
    Route::post('/voice-profile/enroll', [VoiceProfileController::class, 'enroll']);
    Route::patch('/voice-profile/preferences', [VoiceProfileController::class, 'updatePreferences']);
    Route::post('/voice-profile/verify', [VoiceProfileController::class, 'verify']);
    Route::post('/voice-profile/lock', [VoiceProfileController::class, 'lock']);
    Route::delete('/voice-profile', [VoiceProfileController::class, 'destroy']);

    Route::get('/tools/history', [ToolsController::class, 'taskHistory']);
    Route::post('/tools/history', [ToolsController::class, 'recordTask']);
    Route::get('/internal-history', [InternalHistoryController::class, 'index']);
    Route::post('/internal-history', [InternalHistoryController::class, 'store']);
    Route::get('/tools/weather', [ToolsController::class, 'weather']);
    Route::post('/tools/news', [ToolsController::class, 'trendingNews']);
    Route::post('/tools/youtube', [ToolsController::class, 'youtubeSearch']);
    Route::post('/tools/research', [ToolsController::class, 'research']);
    Route::post('/tools/debate', [ToolsController::class, 'debateRound']);
    Route::post('/tools/tts', [ToolsController::class, 'textToSpeech']);
    Route::post('/tools/visual', [VisualStudioController::class, 'generateVisual']);
    Route::post('/tools/explainer', [VisualStudioController::class, 'generateExplainer']);
    Route::get('/visuals/{id}/file', [VisualStudioController::class, 'serveFile']);
    Route::post('/tools/pdf', [PdfController::class, 'store']);
    Route::get('/pdfs/{id}/download', [PdfController::class, 'download']);
    Route::post('/files/upload', [FileUploadController::class, 'upload']);
    Route::post('/files/{fileId}/analyze', [FileUploadController::class, 'analyze']);
    Route::get('/tools/notes', [ToolsController::class, 'listNotes']);
    Route::post('/tools/notes', [ToolsController::class, 'storeNote']);
    Route::delete('/tools/notes', [ToolsController::class, 'clearNotes']);

    Route::get('/reminders', [ReminderController::class, 'index']);
    Route::post('/reminders', [ReminderController::class, 'store']);
    Route::post('/reminders/{id}/ack', [ReminderController::class, 'acknowledge']);
    Route::post('/reminders/{id}/send-email', [ReminderController::class, 'sendEmailNow']);

    Route::get('/chat/messages', [ChatController::class, 'index']);
    Route::post('/chat/messages', [ChatController::class, 'store']);
    Route::post('/chat/text', [ChatController::class, 'respondText']);
    Route::delete('/chat/messages', [ChatController::class, 'clear']);

    Route::get('/saved-chats', [SavedChatController::class, 'index']);
    Route::post('/saved-chats', [SavedChatController::class, 'store']);
    Route::post('/saved-chats/find', [SavedChatController::class, 'findAndLoad']);
    Route::get('/saved-chats/{id}', [SavedChatController::class, 'show']);
    Route::delete('/saved-chats/{id}', [SavedChatController::class, 'destroy']);
});

Route::view('/{any?}', 'app')->where('any', '^(?!api).*$');
