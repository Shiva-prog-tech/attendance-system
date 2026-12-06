// Can a student's phone reach this server? Works out the address students type into the app, and on
// Windows + WSL checks the three things that block phones: no port forward, no firewall rule, or Wi-Fi set to Public.
// Reads Windows settings through WSL interop (ipconfig, netsh, PowerShell); needs no admin rights.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { networkInterfaces, release } from 'node:os';

export const FIREWALL_RULE = (port: number) => `IMS Attendance POC (TCP ${port})`;

export type AccessCheck = { id: 'network' | 'forward' | 'firewall'; ok: boolean; title: string; detail: string };
export type PhoneAccess = {
  /** What students type into the app, e.g. 192.168.1.40 (the app adds http:// and :4000). */
  address: string | null;
  /** Full phone API URL for that address. */
  url: string | null;
  /** Open this in the phone's browser: if the dashboard's sign-in page appears, the app can connect. */
  testUrl: string | null;
  adapter: string | null;
  environment: 'public' | 'wsl-nat' | 'wsl-mirrored' | 'direct';
  /** true: every check passed. false: something blocks phones. null: this computer cannot be checked. */
  ready: boolean | null;
  checks: AccessCheck[];
  emulatorAddress: string;
  checkedAt: string;
};

type Ip = { adapter: string; ip: string; gateway: boolean };

// --- parsers (pure, unit-tested) -----------------------------------------------------------------
export const isPrivateIPv4 = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Loopback|Bluetooth|Docker|^veth|^br-|^docker/i;

/** Adapters and IPv4 addresses from `ipconfig` (English or other languages: matches "IPv4" and "gateway"). */
export function parseIpconfig(text: string): Ip[] {
  const out: Ip[] = [];
  let adapter: string | null = null;
  let ips: string[] = [];
  let gateway = false;
  let inGateway = false;
  const flush = () => {
    if (adapter) for (const ip of ips) out.push({ adapter, ip, gateway });
  };
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (/^\S.*:\s*$/.test(line)) {
      flush();
      adapter = line.replace(/:\s*$/, '').replace(/^.*?\badapter\s+/i, '').trim();
      ips = [];
      gateway = false;
      inGateway = false;
      continue;
    }
    if (!adapter) continue;
    const kv = line.match(/^\s+([^:]+?)[\s.]*:\s*(.*)$/);
    const ip4 = (kv ? kv[2]! : line).match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    if (kv) {
      inGateway = /gateway/i.test(kv[1]!);
      if (/IPv4/i.test(kv[1]!) && ip4) ips.push(ip4[1]!);
      if (inGateway && ip4) gateway = true;
    } else if (inGateway && ip4 && /^\s+\d/.test(line)) {
      gateway = true; // the IPv4 gateway is often on the line after an IPv6 one
    }
  }
  flush();
  return out;
}

/** Rows of `netsh interface portproxy show v4tov4`. */
export function parsePortproxy(text: string) {
  const rows: { listenAddress: string; listenPort: number; connectAddress: string; connectPort: number }[] = [];
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const m = line.match(/^\s*(\*|[\d.]+)\s+(\d+)\s+([\w.\-:]+)\s+(\d+)\s*$/);
    if (m) rows.push({ listenAddress: m[1]!, listenPort: Number(m[2]), connectAddress: m[3]!, connectPort: Number(m[4]) });
  }
  return rows;
}

/** `netsh advfirewall firewall show rule name=…`: enabled and which network types it covers. */
export function parseFirewallRule(text: string) {
  const enabled = /^\s*Enabled:\s*Yes/im.test(text);
  const profiles = (text.match(/^\s*Profiles:\s*(.+)$/im)?.[1] ?? '').trim();
  return { enabled, profiles: profiles.toLowerCase() === 'any' ? ['domain', 'private', 'public'] : profiles.toLowerCase().split(/\s*,\s*/).filter(Boolean) };
}

/** Best address for phones: a private address on a real adapter, preferring one with a router (gateway) and Wi-Fi/Ethernet. */
export function pickAddress(ips: Ip[]): Ip | null {
  const usable = ips.filter((i) => isPrivateIPv4(i.ip) && !VIRTUAL.test(i.adapter));
  const score = (i: Ip) => (i.gateway ? 2 : 0) + (/wi-?fi|wlan|wireless|ethernet|en\d|eth\d/i.test(i.adapter) ? 1 : 0);
  return usable.sort((a, b) => score(b) - score(a))[0] ?? null;
}

// --- the check ----------------------------------------------------------------------------------
const WIN = '/mnt/c/Windows/System32';
const run = (file: string, args: string[], timeout = 5000) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? Number((err as { code: number }).code) : -1) : 0;
      resolve({ code, out: String(stdout ?? '').replace(/\r/g, '') });
    });
  });

const linuxIps = (): Ip[] =>
  Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? []).filter((n) => n.family === 'IPv4' && !n.internal).map((n) => ({ adapter: name, ip: n.address, gateway: true })),
  );

const isWsl = () => Boolean(process.env.WSL_DISTRO_NAME) || /microsoft/i.test(release());

let cache: { at: number; value: PhoneAccess } | null = null;

export async function phoneAccess(opts: { port: number; publicUrl?: string }, fresh = false): Promise<PhoneAccess> {
  if (opts.publicUrl) return publicAccess(opts.publicUrl, opts.port);
  if (!fresh && cache && Date.now() - cache.at < 15_000) return cache.value;
  const value = await check(opts.port);
  cache = { at: Date.now(), value };
  return value;
}

/** On a real server (PUBLIC_URL set) students type the public address; nothing on this machine to check. */
function publicAccess(publicUrl: string, port: number): PhoneAccess {
  return {
    address: publicUrl,
    url: `${publicUrl}/api/v1/beacon`,
    testUrl: publicUrl,
    adapter: null,
    environment: 'public',
    ready: null,
    checks: [{ id: 'network', ok: true, title: 'Public address', detail: `${publicUrl} (PUBLIC_URL)` }],
    emulatorAddress: `10.0.2.2${port === 4000 ? '' : `:${port}`}`,
    checkedAt: new Date().toISOString(),
  };
}

async function check(port: number): Promise<PhoneAccess> {
  const base = (ip: Ip | null, environment: PhoneAccess['environment'], ready: boolean | null, checks: AccessCheck[]): PhoneAccess => ({
    address: ip?.ip ?? null,
    url: ip ? `http://${ip.ip}:${port}/api/v1/beacon` : null,
    testUrl: ip ? `http://${ip.ip}:${port}` : null,
    adapter: ip?.adapter ?? null,
    environment,
    ready,
    checks,
    emulatorAddress: `10.0.2.2${port === 4000 ? '' : `:${port}`}`,
    checkedAt: new Date().toISOString(),
  });
  const networkCheck = (ip: Ip | null): AccessCheck =>
    ip
      ? { id: 'network', ok: true, title: 'Laptop is on the local network', detail: `${ip.adapter} · ${ip.ip}` }
      : { id: 'network', ok: false, title: 'Laptop is on the local network', detail: 'No Wi-Fi or Ethernet address found. Connect this laptop to the same Wi-Fi as the phones.' };

  if (!isWsl() || !existsSync(`${WIN}/ipconfig.exe`)) {
    const ip = pickAddress(linuxIps());
    // Not Windows + WSL: nothing more to check from here; the phone-browser test tells the rest.
    return base(ip, 'direct', ip ? null : false, [networkCheck(ip)]);
  }

  const rule = FIREWALL_RULE(port);
  const [ipconfig, proxy, fw, prof] = await Promise.all([
    run(`${WIN}/ipconfig.exe`, []),
    run(`${WIN}/netsh.exe`, ['interface', 'portproxy', 'show', 'v4tov4']),
    run(`${WIN}/netsh.exe`, ['advfirewall', 'firewall', 'show', 'rule', `name=${rule}`]),
    run(`${WIN}/WindowsPowerShell/v1.0/powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', 'Get-NetConnectionProfile | ForEach-Object { "$($_.InterfaceAlias)|$($_.NetworkCategory)" }'], 8000),
  ]);

  const windowsIps = parseIpconfig(ipconfig.out);
  const ip = pickAddress(windowsIps);
  const wslIps = linuxIps().map((i) => i.ip);
  const mirrored = Boolean(ip && wslIps.includes(ip.ip));
  const checks: AccessCheck[] = [networkCheck(ip)];

  if (!mirrored) {
    const wslIp = wslIps.find((a) => isPrivateIPv4(a)) ?? wslIps[0];
    const fwd = parsePortproxy(proxy.out).find((r) => r.listenPort === port && (r.listenAddress === '0.0.0.0' || r.listenAddress === '*' || r.listenAddress === ip?.ip));
    checks.push(
      !fwd
        ? { id: 'forward', ok: false, title: `Windows forwards port ${port} to the server`, detail: 'Not set up yet. Run tools/expose-server.ps1 as administrator.' }
        : fwd.connectAddress !== wslIp || fwd.connectPort !== port
          ? { id: 'forward', ok: false, title: `Windows forwards port ${port} to the server`, detail: `It points to ${fwd.connectAddress}, but the server is now at ${wslIp} (WSL changes its address after a restart). Run tools/expose-server.ps1 again.` }
          : { id: 'forward', ok: true, title: `Windows forwards port ${port} to the server`, detail: `${port} → WSL ${wslIp}` },
    );
  }

  const category = prof.out
    .split('\n')
    .map((l) => l.split('|'))
    .find(([alias]) => alias?.trim() === ip?.adapter)?.[1]
    ?.trim()
    .toLowerCase();
  const network = category === 'domainauthenticated' ? 'domain' : category; // public | private | domain | undefined
  if (fw.code !== 0) {
    checks.push({
      id: 'firewall',
      ok: false,
      title: 'Windows Firewall lets phones in',
      detail: `No firewall rule for port ${port} yet. Run tools/expose-server.ps1 as administrator.${network === 'public' ? ` "${ip?.adapter}" is also set to Public, which blocks phones: the script offers to make it Private.` : ''}`,
    });
  } else {
    const r = parseFirewallRule(fw.out);
    if (!r.enabled) checks.push({ id: 'firewall', ok: false, title: 'Windows Firewall lets phones in', detail: `The rule "${rule}" is switched off. Run tools/expose-server.ps1 again.` });
    else if (network && !r.profiles.includes(network))
      checks.push({
        id: 'firewall',
        ok: false,
        title: 'Windows Firewall lets phones in',
        detail: `Windows treats "${ip?.adapter}" as a ${network} network, and the rule only covers ${r.profiles.join(' and ')} networks. Run tools/expose-server.ps1 again: it offers to set the Wi-Fi to Private.`,
      });
    else checks.push({ id: 'firewall', ok: true, title: 'Windows Firewall lets phones in', detail: `Rule "${rule}"${network ? ` · ${ip?.adapter} is ${network}` : ''}` });
  }

  return base(ip, mirrored ? 'wsl-mirrored' : 'wsl-nat', checks.every((c) => c.ok), checks);
}
