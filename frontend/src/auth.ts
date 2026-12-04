const TOKEN_KEY = 'opdesk_token';
const USER_KEY = 'opdesk_user';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function removeToken(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export type User = {
  id: number;
  username: string;
  name?: string;
  role: string;
  extension?: string | null;
  /** Call monitoring modes (multiple): listen, whisper, barge. From DB user_monitor_modes. */
  monitor_modes?: ('listen' | 'whisper' | 'barge')[];
  /** Admin: undefined (see all). Supervisor: list of extension numbers they can see. */
  allowed_agent_extensions?: string[] | null;
  /** Admin: undefined (see all). Supervisor: list of queue names they can see. */
  allowed_queue_names?: string[] | null;
  /** Extensions they may act on (break, DND, queue login, hang up, transfer); null = any. */
  control_agent_extensions?: string[] | null;
  /** Agents: colleagues are shown as presence only (the server sends nothing more). */
  presence_only?: boolean;
  /** True when the user's extension has queues to log in to (queue agent); false for
   *  a plain extension. Undefined on servers that predate the flag. */
  is_agent?: boolean;
};

export function setUser(user: User): void {
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function getUser(): User | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** True if current user has limited scope (supervisor with groups, or agent seeing only their extension). */
export function isFilteredScope(): boolean {
  const u = getUser();
  if (u?.role === 'agent') return true;
  return u?.role === 'supervisor' && (
    (Array.isArray(u.allowed_agent_extensions) && u.allowed_agent_extensions.length > 0) ||
    (Array.isArray(u.allowed_queue_names) && u.allowed_queue_names.length > 0)
  );
}

/**
 * Whether the signed-in user may act on `ext` (the server checks it again): admin any,
 * everyone their own, a supervisor what their assignments allow (view-only ones not).
 */
export function canControlExtension(ext: string): boolean {
  const u = getUser();
  if (!u) return false;
  if (u.role === 'admin') return true;
  if (u.extension && String(u.extension) === ext) return true;
  if (u.role === 'agent') return false;
  const list = u.control_agent_extensions;
  // A session from before the list existed: the server still decides.
  if (list === undefined) return true;
  return list === null || list.map(String).includes(ext);
}

/** Human-readable label for a single mode. */
export function getMonitorModeLabel(mode: string | undefined): string {
  switch (mode) {
    case 'listen': return 'Listen';
    case 'whisper': return 'Whisper';
    case 'barge': return 'Barge';
    default: return 'Listen';
  }
}

/** Human-readable label for monitor_modes list (e.g. "Listen, Whisper"). */
export function getMonitorModesLabel(modes: string[] | undefined): string {
  if (!modes || modes.length === 0) return 'Listen';
  const labels = modes.map(m => getMonitorModeLabel(m)).filter(Boolean);
  return labels.length ? labels.join(', ') : 'Listen';
}

/** Which supervisor action buttons to show based on monitor_modes from DB. Agents never
 *  supervise (the server refuses it), so they get none. */
export function getAllowedMonitorModes(): ('listen' | 'whisper' | 'barge')[] {
  const user = getUser();
  if (!user || user.role === 'agent') return [];
  const modes = user.monitor_modes;
  if (Array.isArray(modes) && modes.length > 0) return modes as ('listen' | 'whisper' | 'barge')[];
  return ['listen'];
}

export function isAuthenticated(): boolean {
  return !!getToken();
}

/** Headers for authenticated fetch requests */
export function getAuthHeaders(): Record<string, string> {
  const token = getToken();
  if (!token) return {};
  return { Authorization: `Bearer ${token}` };
}

/** Dispatch this event to trigger a global logout (e.g. on 401). */
export function dispatchUnauthorized(): void {
  removeToken();
  window.dispatchEvent(new CustomEvent('opdesk:unauthorized'));
}

/** Drop-in replacement for fetch that auto-logs out on 401. */
export async function fetchWithAuth(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = { ...getAuthHeaders(), ...(init?.headers as Record<string, string> | undefined) };
  const res = await fetch(input, { ...init, headers });
  if (res.status === 401) {
    dispatchUnauthorized();
  }
  return res;
}

/** Thrown by fetchRecordingStreamLink; `status` is the HTTP status, 0 for a network failure. */
export class RecordingFetchError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Recording request failed (${status || 'network'})`);
    this.name = 'RecordingFetchError';
    this.status = status;
  }
}

/**
 * A short-lived link that plays one recording, for `<audio src>` and downloads.
 *
 * The server runs the same scope checks as /api/recordings/... once and signs a link for that
 * one file (30 minutes). The browser then streams it with Range requests, so playback starts
 * at once and can seek anywhere; the access token itself never goes into a URL.
 */
export async function fetchRecordingStreamLink(path: string): Promise<{ url: string; expiresIn: number }> {
  let res: Response;
  try {
    res = await fetchWithAuth(`/api/recording/stream-link?path=${encodeURIComponent(path)}`);
  } catch {
    throw new RecordingFetchError(0);
  }
  if (!res.ok) throw new RecordingFetchError(res.status);
  const d = (await res.json()) as { url?: string; expires_in?: number };
  if (!d.url) throw new RecordingFetchError(500);
  return { url: d.url, expiresIn: Number(d.expires_in) || 0 };
}

