import {
  buildNativeConfig,
  isSessionExpired,
  isValidUuid,
  isPhoneLocalHost,
  normalizeBaseUrl,
  parsePolicy,
  samePolicy,
  serverOrigin,
  signedOutNativeConfig,
  validateSettings,
  type Session,
  type Settings,
} from '../session';

const settings: Settings = { beaconUuid: '5E14B56C-C1CC-4E39-AD27-7569A20C3348', cooldownSeconds: 600, minRssi: -100 };

const testSession: Session = {
  mode: 'test',
  userId: 'tester-07',
  displayName: 'Tester Seven',
  apiBaseUrl: 'https://crm.example.test/api/v1/beacon/',
  token: 'tok123',
  expiresAt: null,
};

describe('server detection rules', () => {
  const raw = { heartbeat_seconds: 300, dwell_seconds: 30, stay_gap_seconds: 660, rooms: [{ room: 1, min_rssi: -80 }, { room: 2, min_rssi: null }] };

  it('reads the server policy; rooms without a limit are left out', () => {
    expect(parsePolicy(raw)).toEqual({ heartbeatSeconds: 300, dwellSeconds: 30, stayGapSeconds: 660, roomMinRssi: { '1': -80 } });
    expect(parsePolicy(undefined)).toBeNull(); // older server
    expect(parsePolicy({ rooms: [] })).toBeNull();
  });

  it('the server interval replaces the local cooldown, and the rules reach the native module', () => {
    const policy = parsePolicy(raw)!;
    const c = buildNativeConfig({ ...testSession, policy }, settings);
    expect(c.cooldownSeconds).toBe(300);
    expect(c.policy).toEqual(policy);
    expect(c.minRssi).toBe(-100); // the student's own setting can only add to the room limit (native takes the stricter)
    expect(buildNativeConfig(testSession, settings).cooldownSeconds).toBe(600);
    expect(buildNativeConfig({ ...testSession, mode: 'mock', apiBaseUrl: 'mock', token: null, policy }, settings).policy).toBeNull();
    expect(signedOutNativeConfig(settings).policy).toBeNull();
    expect(samePolicy(policy, parsePolicy(raw))).toBe(true);
    expect(samePolicy(policy, { ...policy, roomMinRssi: {} })).toBe(false);
  });
});

describe('buildNativeConfig', () => {
  it('sends the bearer token and a normalised URL in test mode', () => {
    const c = buildNativeConfig(testSession, settings);
    expect(c.apiBaseUrl).toBe('https://crm.example.test/api/v1/beacon');
    expect(c.headers).toEqual({ Authorization: 'Bearer tok123' });
    expect(c.userId).toBe('tester-07');
    expect(c.uuid).toBe(settings.beaconUuid);
    expect(c.cooldownSeconds).toBe(600);
  });

  it('uses the mock URL and sends no credentials in mock mode', () => {
    const c = buildNativeConfig({ ...testSession, mode: 'mock', apiBaseUrl: 'mock', token: null }, settings);
    expect(c.apiBaseUrl).toBe('mock');
    expect(c.headers).toEqual({});
  });

  it('produces an incomplete config (native will not post) when the URL is invalid', () => {
    expect(buildNativeConfig({ ...testSession, apiBaseUrl: 'not a url' }, settings).apiBaseUrl).toBe('');
  });

  it('wipes user and credentials on sign-out', () => {
    const c = signedOutNativeConfig(settings);
    expect(c.headers).toEqual({});
    expect(c.userId).toBe('');
    expect(c.apiBaseUrl).toBe('');
  });
});

describe('normalizeBaseUrl / isValidUuid', () => {
  it('accepts http(s) URLs and strips trailing slashes', () => {
    expect(normalizeBaseUrl('  https://a.b/api/v1/beacon//  ')).toBe('https://a.b/api/v1/beacon');
    expect(normalizeBaseUrl('http://192.168.1.20:3000/api/v1/beacon')).toBe('http://192.168.1.20:3000/api/v1/beacon');
    expect(normalizeBaseUrl('ftp://a.b')).toBeNull();
    expect(normalizeBaseUrl('')).toBeNull();
    expect(normalizeBaseUrl('http://')).toBeNull();
  });

  it('accepts the laptop address in any form a student might type', () => {
    const want = 'http://192.168.1.40:4000/api/v1/beacon';
    expect(normalizeBaseUrl('192.168.1.40')).toBe(want);
    expect(normalizeBaseUrl(' 192.168.1.40:4000 ')).toBe(want);
    expect(normalizeBaseUrl('http://192.168.1.40')).toBe(want);
    expect(normalizeBaseUrl('http://192.168.1.40:4000')).toBe(want);
    expect(normalizeBaseUrl('HTTP://192.168.1.40:4000/settings')).toBe(want);
    expect(normalizeBaseUrl('192.168.1.40:4000/api/v1/beacon/')).toBe(want);
    expect(normalizeBaseUrl('10.0.2.2')).toBe('http://10.0.2.2:4000/api/v1/beacon');
    expect(normalizeBaseUrl('https://crm.example.com')).toBe('https://crm.example.com/api/v1/beacon');
    expect(normalizeBaseUrl('https://crm.example.com/crm/api/v1/beacon')).toBe('https://crm.example.com/crm/api/v1/beacon');
  });

  it('treats a typed name as a hosted https server, and one-word or .local names as a laptop', () => {
    const vercel = 'https://attendance-system-ashen-phi.vercel.app/api/v1/beacon';
    expect(normalizeBaseUrl('attendance-system-ashen-phi.vercel.app')).toBe(vercel);
    expect(normalizeBaseUrl('Attendance-System-Ashen-Phi.vercel.app/')).toBe(vercel);
    expect(normalizeBaseUrl('https://attendance-system-ashen-phi.vercel.app')).toBe(vercel);
    expect(normalizeBaseUrl('https://attendance-system-ashen-phi.vercel.app/students')).toBe(vercel);
    expect(normalizeBaseUrl('attendance.example.com:8443')).toBe('https://attendance.example.com:8443/api/v1/beacon');
    expect(normalizeBaseUrl('http://attendance.example.com')).toBe('http://attendance.example.com/api/v1/beacon');
    expect(normalizeBaseUrl('mylaptop')).toBe('http://mylaptop:4000/api/v1/beacon');
    expect(normalizeBaseUrl('mylaptop.local')).toBe('http://mylaptop.local:4000/api/v1/beacon');
  });

  it('spots addresses that mean the phone itself', () => {
    expect(isPhoneLocalHost(normalizeBaseUrl('localhost:4000')!)).toBe(true);
    expect(isPhoneLocalHost(normalizeBaseUrl('http://127.0.0.1:4000')!)).toBe(true);
    expect(isPhoneLocalHost(normalizeBaseUrl('192.168.1.40')!)).toBe(false);
    expect(serverOrigin('http://192.168.1.40:4000/api/v1/beacon')).toBe('192.168.1.40:4000');
  });

  it('validates canonical UUIDs in either case', () => {
    expect(isValidUuid('5e14b56c-c1cc-4e39-ad27-7569a20c3348')).toBe(true);
    expect(isValidUuid('5E14B56CC1CC4E39AD277569A20C3348')).toBe(false);
  });
});

describe('validateSettings', () => {
  it('upper-cases the UUID and parses numbers', () => {
    const r = validateSettings({ beaconUuid: ' 5e14b56c-c1cc-4e39-ad27-7569a20c3348 ', cooldownSeconds: '300', minRssi: '-80' });
    expect(r).toEqual({ ok: true, settings: { beaconUuid: '5E14B56C-C1CC-4E39-AD27-7569A20C3348', cooldownSeconds: 300, minRssi: -80 } });
  });

  it.each([
    [{ beaconUuid: 'nope', cooldownSeconds: '600', minRssi: '-100' }, /UUID/],
    [{ beaconUuid: settings.beaconUuid, cooldownSeconds: '1.5', minRssi: '-100' }, /Cooldown/],
    [{ beaconUuid: settings.beaconUuid, cooldownSeconds: '600', minRssi: '5' }, /RSSI/],
  ])('rejects %j', (input, message) => {
    const r = validateSettings(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(message);
  });
});

describe('isSessionExpired', () => {
  it('is false without an expiry and true after it', () => {
    expect(isSessionExpired(testSession)).toBe(false);
    const s = { ...testSession, expiresAt: '2026-12-05T10:00:00.000Z' };
    expect(isSessionExpired(s, new Date('2026-12-05T09:59:59Z'))).toBe(false);
    expect(isSessionExpired(s, new Date('2026-12-05T10:00:00Z'))).toBe(true);
  });
});
