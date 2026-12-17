// In-memory session token holder for optional server-side passcode auth.
// Tokens are kept strictly in JavaScript memory (never localStorage or sessionStorage)
// and are only attached to same-origin /api/* requests.

let memoryToken: string | null = null;
const authListeners = new Set<() => void>();

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function onUnauthorized(listener: () => void): () => void {
  authListeners.add(listener);
  return () => {
    authListeners.delete(listener);
  };
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const isSameOriginApi = input.startsWith('/api/');
  const headers = new Headers(init.headers);

  if (isSameOriginApi && memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }

  const res = await fetch(input, { ...init, headers });

  if (isSameOriginApi && res.status === 401 && input !== '/api/auth/login') {
    memoryToken = null;
    authListeners.forEach((cb) => cb());
  }

  return res;
}

export async function requestOneTimeTicket(purpose: 'packets' | 'download'): Promise<string | null> {
  if (!memoryToken) return null;
  const endpoint = purpose === 'packets' ? '/api/packets/ticket' : '/api/download/ticket';
  try {
    const res = await apiFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ticket?: string };
    return typeof data.ticket === 'string' ? data.ticket : null;
  } catch {
    return null;
  }
}

export async function triggerProtectedDownload(baseUrl: string, filename: string): Promise<void> {
  const ticket = await requestOneTimeTicket('download');
  const sep = baseUrl.includes('?') ? '&' : '?';
  const finalUrl = ticket ? `${baseUrl}${sep}ticket=${encodeURIComponent(ticket)}` : baseUrl;
  const anchor = document.createElement('a');
  anchor.href = finalUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
