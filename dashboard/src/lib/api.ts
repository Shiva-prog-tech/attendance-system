// Every server reply is { success, message, data }.
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

interface Envelope<T> {
  success: boolean;
  message: string;
  data: T;
}

async function request<T>(path: string, method = 'GET', body?: unknown): Promise<Envelope<T>> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Cannot reach the server. Is it running?', 0);
  }
  let json: Envelope<T> | null = null;
  try {
    json = (await res.json()) as Envelope<T>;
  } catch {
    // not JSON
  }
  if (!res.ok || !json) {
    const issues = (json?.data as { issues?: { path: string; message: string }[] } | undefined)?.issues;
    const detail = issues?.length ? `: ${issues.map((i) => `${i.path} ${i.message}`).join(', ')}` : '';
    throw new ApiError((json?.message ?? `Request failed (${res.status})`) + detail, res.status, json?.data);
  }
  return json;
}

export const api = {
  get: async <T>(path: string) => (await request<T>(path)).data,
  send: <T = unknown>(path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown) =>
    request<T>(path, method, method === 'DELETE' && body === undefined ? undefined : (body ?? {})),
};
