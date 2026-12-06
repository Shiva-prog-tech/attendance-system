// Parsers behind the dashboard's "Phone access" check (Windows ipconfig / netsh output).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseFirewallRule, parseIpconfig, parsePortproxy, pickAddress } from '../src/lib/phoneAccess.js';

const IPCONFIG = `
Windows IP Configuration


Ethernet adapter Ethernet:

   Media State . . . . . . . . . . . : Media disconnected
   Connection-specific DNS Suffix  . :

Unknown adapter Corp VPN:

   Connection-specific DNS Suffix  . :
   IPv4 Address. . . . . . . . . . . : 13.201.10.20
   Subnet Mask . . . . . . . . . . . : 255.255.255.255
   Default Gateway . . . . . . . . . :

Wireless LAN adapter Wi-Fi:

   Connection-specific DNS Suffix  . : home
   Link-local IPv6 Address . . . . . : fe80::1c2b:3d4e:5f60:7a8b%12
   IPv4 Address. . . . . . . . . . . : 192.168.1.40
   Subnet Mask . . . . . . . . . . . : 255.255.255.0
   Default Gateway . . . . . . . . . : fe80::1%12
                                       192.168.1.1

Ethernet adapter vEthernet (WSL (Hyper-V firewall)):

   Connection-specific DNS Suffix  . :
   IPv4 Address. . . . . . . . . . . : 172.29.192.1
   Subnet Mask . . . . . . . . . . . : 255.255.240.0
   Default Gateway . . . . . . . . . :
`.replace(/\n/g, '\r\n');

test('ipconfig: finds each adapter address and whether it has a router', () => {
  const ips = parseIpconfig(IPCONFIG);
  assert.deepEqual(ips, [
    { adapter: 'Corp VPN', ip: '13.201.10.20', gateway: false },
    { adapter: 'Wi-Fi', ip: '192.168.1.40', gateway: true },
    { adapter: 'vEthernet (WSL (Hyper-V firewall))', ip: '172.29.192.1', gateway: false },
  ]);
});

test('the address for phones is the Wi-Fi one, never a VPN or the WSL adapter', () => {
  assert.equal(pickAddress(parseIpconfig(IPCONFIG))?.ip, '192.168.1.40');
  assert.equal(pickAddress([{ adapter: 'Corp VPN', ip: '13.201.10.20', gateway: true }]), null);
  assert.equal(pickAddress([{ adapter: 'vEthernet (WSL)', ip: '172.29.192.1', gateway: false }]), null);
});

test('portproxy rows', () => {
  const out = `\r\nListen on ipv4:             Connect to ipv4:\r\n\r\nAddress         Port        Address         Port\r\n--------------- ----------  --------------- ----------\r\n0.0.0.0         4000        172.29.200.41   4000\r\n`;
  assert.deepEqual(parsePortproxy(out), [{ listenAddress: '0.0.0.0', listenPort: 4000, connectAddress: '172.29.200.41', connectPort: 4000 }]);
  assert.deepEqual(parsePortproxy('\r\n'), []);
});

test('firewall rule: enabled and which network types it covers', () => {
  const rule = 'Rule Name:                            IMS Attendance POC (TCP 4000)\r\nEnabled:                              Yes\r\nDirection:                            In\r\nProfiles:                             Domain,Private\r\nLocalPort:                            4000\r\n';
  assert.deepEqual(parseFirewallRule(rule), { enabled: true, profiles: ['domain', 'private'] });
  assert.deepEqual(parseFirewallRule('Enabled: No\nProfiles: Any\n'), { enabled: false, profiles: ['domain', 'private', 'public'] });
});
