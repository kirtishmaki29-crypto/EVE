<?php

use App\Support\SafeError;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        //
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->shouldRenderJsonWhen(
            fn (Request $request) => $request->is('api/*') || $request->expectsJson(),
        );
        $exceptions->render(function (\Throwable $e, Request $request) {
            if (! $request->is('api/*') && ! $request->expectsJson()) {
                return null;
            }
            if ($e instanceof ValidationException) {
                return null; // Let Laravel return standard 422 validation errors
            }
            $status = $e instanceof HttpExceptionInterface ? $e->getStatusCode() : 500;
            if ($status >= 500) {
                \Illuminate\Support\Facades\Log::error('Unhandled Eve API exception', [
                    'path' => $request->path(),
                    'error' => $e->getMessage(),
                ]);
                return response()->json([
                    'error' => SafeError::userMessage($e->getMessage()),
                ], $status);
            }
            return response()->json([
                'error' => $status === 419
                    ? 'Session refreshed — please retry.'
                    : SafeError::userMessage($e->getMessage(), 'Request could not be completed.'),
            ], $status);
        });
    })->create();
