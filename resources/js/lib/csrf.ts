export function getCsrfToken(): string {
  return document.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ?? '';
}

export function setCsrfToken(token?: string | null): void {
  if (!token) return;
  const meta = document.querySelector('meta[name="csrf-token"]');
  if (meta) {
    meta.setAttribute('content', token);
  }
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const buildHeaders = (tokenOverride?: string): Headers => {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json');
    }
    const method = (init.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      const token = tokenOverride ?? getCsrfToken();
      if (token) {
        headers.set('X-CSRF-TOKEN', token);
      }
      if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
    }
    return headers;
  };

  const res = await fetch(input, {
    ...init,
    credentials: 'same-origin',
    headers: buildHeaders(),
  });

  // Automatically recover from stale CSRF token (419) after server restarts or long idle tabs
  if (res.status === 419 && typeof input === 'string' && !input.includes('/api/me')) {
    try {
      const meRes = await fetch('/api/me', {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (meRes.ok) {
        const meData = (await meRes.json()) as { csrfToken?: string };
        if (meData.csrfToken) {
          setCsrfToken(meData.csrfToken);
          return fetch(input, {
            ...init,
            credentials: 'same-origin',
            headers: buildHeaders(meData.csrfToken),
          });
        }
      }
    } catch {
      // Ignore refresh failure and return original response
    }
  }

  return res;
}

/**
 * Safely parse JSON responses even if a Windows/XAMPP PHP SAPI prepended a startup
 * Notice/Warning HTML fragment (e.g. `<br /> <b>Notice</b>: ...`) before the JSON body.
 */
export async function parseJsonResponse<T>(res: Response): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {} as T;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const jsonOffset = trimmed.search(/(\{\s*"|\{\s*\}|\[)/);
    if (jsonOffset > 0) {
      try {
        return JSON.parse(trimmed.slice(jsonOffset)) as T;
      } catch {
        // Fall through to clean text error below
      }
    }

    const stripped = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const safeHint =
      /not found|404|syntax|exception|fatal|stack trace|<!doctype/i.test(stripped)
        ? 'Eve just updated — please refresh the page once if anything looks off.'
        : stripped.slice(0, 160);
    throw new Error(safeHint || `Server busy (${res.status}) — please try again.`);
  }
}
