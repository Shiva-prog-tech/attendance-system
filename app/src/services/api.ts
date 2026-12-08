// Phase 1 test login (docs/05-server-crm-integration.md §3). Check-ins themselves are posted by native code.
import type { DetectionPolicy } from '../native/beacon';
import { isPhoneLocalHost, normalizeBaseUrl, parsePolicy, serverOrigin, type Session } from '../lib/session';

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

type TestLoginData = { token?: string; tester?: { id?: string; name?: string }; expires_at?: string; policy?: unknown };

/** This phone, as the server registers it (one phone per student). */
export type DeviceIdentity = { id: string; model: string; platform: string };

/** Accepts the CRM envelope `{ success, message, data }` or a bare object. */
export function parseTestLogin(body: unknown, testerId: string, apiBaseUrl: string): Session {
  const envelope = (body ?? {}) as { data?: TestLoginData; message?: string } & TestLoginData;
  const data: TestLoginData = envelope.data ?? envelope;
  if (!data.token) throw new ApiError(envelope.message ?? 'The server did not return a token', 200);
  return {
    mode: 'test',
    userId: data.tester?.id ?? testerId,
    displayName: data.tester?.name ?? data.tester?.id ?? testerId,
    apiBaseUrl,
    token: data.token,
    expiresAt: data.expires_at ?? null,
    policy: parsePolicy(data.policy),
  };
}

export async function testLogin(apiBaseUrlInput: string, testerId: string, accessCode: string, device?: DeviceIdentity): Promise<Session> {
  const apiBaseUrl = normalizeBaseUrl(apiBaseUrlInput);
  if (!apiBaseUrl) throw new ApiError('Enter the server address shown on the dashboard (Settings → Phone access), for example 192.168.1.40', 0);
  const origin = serverOrigin(apiBaseUrl);
  if (isPhoneLocalHost(apiBaseUrl)) {
    throw new ApiError(
      `"${origin}" means this phone itself, not the laptop. Type the laptop's address shown on the dashboard (Settings → Phone access), for example 192.168.1.40.`,
      0,
    );
  }
  const hosted = apiBaseUrl.startsWith('https://');
  const unreachable = (why: string) =>
    new ApiError(
      hosted
        ? `${why} Check that this phone has internet access, then open https://${origin} in the phone's browser: if the attendance sign-in ` +
            'page does not appear there either, the server is not running right now (ask staff), or it is waking up: try again in a minute.'
        : `${why} Check that this phone is on the same Wi-Fi as the laptop (not mobile data). Then open http://${origin} in the phone's browser: ` +
            "if the attendance sign-in page does not appear there either, the laptop is not reachable yet (the dashboard's Settings → Phone access says what to fix).",
      0,
    );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}/test-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        tester_id: testerId.trim(),
        access_code: accessCode,
        ...(device ? { device_id: device.id, device_model: device.model, platform: device.platform } : {}),
      }),
      signal: controller.signal,
    });
  } catch {
    throw unreachable(controller.signal.aborted ? `${origin} did not answer within 15 seconds.` : `Cannot reach ${origin}.`);
  } finally {
    clearTimeout(timer);
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // handled below
  }
  if (response.status === 401) throw new ApiError('Student ID or access code is wrong', 401);
  // 404/405: a web server answers but has no such API (405 is what a static site such as Vercel says to a POST).
  if (response.status === 404 || response.status === 405 || (response.ok && body === null)) {
    throw new ApiError(`${origin} answers, but it is not the attendance server. Type the address shown on the dashboard (Settings → Phone access).`, response.status);
  }
  // 5xx with an error page instead of JSON: a proxy (Vercel, a tunnel) answered, the attendance server behind it did not.
  if (response.status >= 500 && body === null) throw unreachable(`${origin} answers, but the attendance server behind it is not running.`);
  if (!response.ok) {
    const message = (body as { message?: string } | null)?.message;
    throw new ApiError(message ?? `Server error (HTTP ${response.status})`, response.status);
  }
  return parseTestLogin(body, testerId.trim(), apiBaseUrl);
}

/** The server's current detection rules, or null if it cannot be reached or sends none (never throws). */
export async function fetchPolicy(session: Session): Promise<DetectionPolicy | null> {
  if (session.mode !== 'test' || !session.token) return null;
  const apiBaseUrl = normalizeBaseUrl(session.apiBaseUrl);
  if (!apiBaseUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${apiBaseUrl}/policy`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${session.token}` },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: unknown };
    return parsePolicy(body?.data);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
