import { ApiError, fetchPolicy, parseTestLogin, testLogin } from '../api';

describe('parseTestLogin', () => {
  it('reads the CRM envelope', () => {
    const s = parseTestLogin(
      { success: true, message: 'ok', data: { token: 't', tester: { id: 'tester-07', name: 'Seven' }, expires_at: '2026-12-05T21:00:00Z' } },
      'typed-id',
      'https://x.test/api/v1/beacon',
    );
    expect(s).toEqual({
      mode: 'test',
      userId: 'tester-07',
      displayName: 'Seven',
      apiBaseUrl: 'https://x.test/api/v1/beacon',
      token: 't',
      expiresAt: '2026-12-05T21:00:00Z',
      policy: null,
    });
  });

  it('keeps the detection rules sent with the sign-in', () => {
    const s = parseTestLogin({ data: { token: 't', policy: { heartbeat_seconds: 300, dwell_seconds: 30, stay_gap_seconds: 660, rooms: [{ room: 1, min_rssi: -85 }] } } }, 'a', 'u');
    expect(s.policy).toEqual({ heartbeatSeconds: 300, dwellSeconds: 30, stayGapSeconds: 660, roomMinRssi: { '1': -85 } });
  });

  it('reads a bare object and falls back to the typed ID', () => {
    expect(parseTestLogin({ token: 't' }, 'tester-01', 'u').userId).toBe('tester-01');
  });

  it('throws without a token', () => {
    expect(() => parseTestLogin({ success: false, message: 'nope' }, 'a', 'u')).toThrow('nope');
  });
});

describe('testLogin', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const respond = (status: number, body: unknown) =>
    (globalThis.fetch = jest.fn().mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as typeof fetch);

  it('posts tester_id and access_code to {base}/test-login', async () => {
    respond(200, { data: { token: 'abc' } });
    const s = await testLogin('https://x.test/api/v1/beacon/', ' tester-07 ', 'secret');
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://x.test/api/v1/beacon/test-login',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ tester_id: 'tester-07', access_code: 'secret' }) }),
    );
    expect(s.token).toBe('abc');
  });

  it('sends the phone ID for "one phone per student", and shows the server reason when another phone is registered', async () => {
    respond(200, { data: { token: 'abc' } });
    await testLogin('https://x.test/api/v1/beacon', 'IMS1', '111111', { id: 'android-id', model: 'Pixel 7', platform: 'android' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://x.test/api/v1/beacon/test-login',
      expect.objectContaining({
        body: JSON.stringify({ tester_id: 'IMS1', access_code: '111111', device_id: 'android-id', device_model: 'Pixel 7', platform: 'android' }),
      }),
    );
    respond(403, { message: 'Your ID is registered to another phone (Moto G84) since 7 Dec 2026. Ask staff to approve this phone, then sign in again.', data: { reason: 'device_mismatch' } });
    await expect(testLogin('https://x.test', 'IMS1', '111111', { id: 'x', model: 'y', platform: 'android' })).rejects.toThrow(/registered to another phone/);
  });

  it('fetches the current rules, and never throws', async () => {
    const session = { mode: 'test' as const, userId: 'a', displayName: 'a', apiBaseUrl: 'https://x.test/api/v1/beacon', token: 'tok', expiresAt: null };
    respond(200, { data: { heartbeat_seconds: 300, dwell_seconds: 30, stay_gap_seconds: 660, rooms: [] } });
    await expect(fetchPolicy(session)).resolves.toEqual({ heartbeatSeconds: 300, dwellSeconds: 30, stayGapSeconds: 660, roomMinRssi: {} });
    expect(globalThis.fetch).toHaveBeenCalledWith('https://x.test/api/v1/beacon/policy', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok' }) }));
    respond(404, {});
    await expect(fetchPolicy(session)).resolves.toBeNull();
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    await expect(fetchPolicy(session)).resolves.toBeNull();
  });

  it('maps 401 and 404 to clear messages', async () => {
    respond(401, {});
    await expect(testLogin('https://x.test', 'a', 'b')).rejects.toThrow('Student ID or access code is wrong');
    respond(404, {});
    await expect(testLogin('https://x.test', 'a', 'b')).rejects.toThrow('x.test answers, but it is not the attendance server');
    respond(405, null);
    await expect(testLogin('https://x.test', 'a', 'b')).rejects.toThrow('x.test answers, but it is not the attendance server');
    respond(530, null); // Cloudflare/Vercel error page: the laptop server is off
    await expect(testLogin('https://x.test', 'a', 'b')).rejects.toThrow(/x\.test answers, but the attendance server behind it is not running\. .*not running right now/);
    respond(500, { message: 'Database unavailable' });
    await expect(testLogin('https://x.test', 'a', 'b')).rejects.toThrow('Database unavailable');
  });

  it('posts to the beacon API when the Vercel address is typed without https://', async () => {
    respond(200, { data: { token: 'abc' } });
    await testLogin('attendance-system-ashen-phi.vercel.app', 'IMS1', '123456');
    expect(globalThis.fetch).toHaveBeenCalledWith('https://attendance-system-ashen-phi.vercel.app/api/v1/beacon/test-login', expect.anything());
  });

  it('posts to the beacon API when only the laptop address is typed', async () => {
    respond(200, { data: { token: 'abc' } });
    const s = await testLogin('192.168.1.40', 'IMS1', '123456');
    expect(globalThis.fetch).toHaveBeenCalledWith('http://192.168.1.40:4000/api/v1/beacon/test-login', expect.anything());
    expect(s.apiBaseUrl).toBe('http://192.168.1.40:4000/api/v1/beacon');
  });

  it('explains an unreachable laptop and what to try', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
    await expect(testLogin('192.168.1.40', 'a', 'b')).rejects.toThrow(/Cannot reach 192\.168\.1\.40:4000\. .*same Wi-Fi.*http:\/\/192\.168\.1\.40:4000/);
    // A hosted server: no Wi-Fi advice, but internet access and "the server is not running or waking up".
    await expect(testLogin('https://attendance.example.com', 'a', 'b')).rejects.toThrow(/Cannot reach attendance\.example\.com\. .*internet access.*not running right now/);
  });

  it('rejects unusable addresses without calling the network', async () => {
    globalThis.fetch = jest.fn() as unknown as typeof fetch;
    await expect(testLogin('ftp://crm.example', 'a', 'b')).rejects.toBeInstanceOf(ApiError);
    await expect(testLogin('localhost:4000', 'a', 'b')).rejects.toThrow('means this phone itself');
    await expect(testLogin('http://127.0.0.1:4000/api/v1/beacon', 'a', 'b')).rejects.toThrow('means this phone itself');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
