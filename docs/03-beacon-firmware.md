# 03 · ESP32 beacon firmware

Status: implemented in [`firmware/`](../firmware) (v0.2.0: set up by Bluetooth Sync from the dashboard, no USB in the room; 10 host tests pass, including the shared sync vectors; builds for the ESP32; **not yet run on a board or confirmed with a phone**) · updated 2026-12-07 · Implements the spec's Part 1. Decisions: D1, D8 in [01](01-analysis.md).

## 1. Hardware

| Item | Choice | Notes |
|---|---|---|
| Board | **ESP32-DevKitC with ESP32-WROOM-32E**, USB-powered | **Not ESP32-S2**: the S2 has no Bluetooth. ESP32-C3/S3 would work but are not covered here. |
| LED | configurable GPIO, default **GPIO2** | A genuine DevKitC V4 has only a power LED. Wire an LED + 330 Ω resistor from the chosen GPIO to GND, or use a clone board that has an LED on GPIO2. |
| Power | 5 V USB wall adapter, ≥ 500 mA | Mount out of reach. Label the unit with its name (`IMS-xxxx`) and room. |
| Clock module (optional) | **DS3231** board with a CR2032 coin cell, I2C on GPIO21/22 | Keeps the time through power cuts, so the beacon restarts by itself (§5). Without it, press Sync after each power cut. |
| Button | the board's **BOOT** button (GPIO0) | Held 10 s = factory reset (§6). |

## 2. Toolchain

`firmware/platformio.ini`:

```ini
[env:esp32dev]
platform = espressif32@6.13.0          ; pinned: bundles Arduino-ESP32 core 2.0.17 (BLE API differs in 3.x)
board = esp32dev
framework = arduino
board_build.partitions = min_spiffs.csv ; Wi-Fi + BLE do not fit the default layout
monitor_speed = 115200
build_flags = -DCORE_DEBUG_LEVEL=1
```

Do not move to `espressif32@8.x` or later without porting: those releases ship Arduino core 3.x/4.x.

## 3. Advertising

| Field | Value |
|---|---|
| UUID | one campus-wide UUID, generated once with `uuidgen`, provisioned with `set uuid` |
| Major | room ID (uint16), `set room` |
| Minor | rotating code (section 4) |
| Measured power | RSSI at 1 m, calibrated per device, `set measured` (start at −59) |
| Type | **connectable** (`ADV_IND`) while nobody is connected, so the dashboard's Sync can find it; **non-connectable** (`ADV_NONCONN_IND`) while the dashboard is connected (one connection at a time). The scan response carries the name `IMS-xxxx` and the sync service UUID (§6). **To check on an iPhone** (test plan #1): Core Location must still range a connectable iBeacon. If it does not, alternate non-connectable and connectable windows, or move to ESP32-C3/S3, which can run both advertisements at once (`BLEMultiAdvertising`). |
| Before the first Sync | no room or key, or no clock: only a "needs a sync" advertisement (flags + sync service + name, 31 bytes). Phones ignore it. |
| Interval | **100 ms** (`min = max = 0xA0`, in units of 0.625 ms) |
| TX power | `set txpower` in {−12, −9, −6, −3, 0, 3, 6, 9} dBm (`ESP_PWR_LVL_N12` … `ESP_PWR_LVL_P9`), applied with `esp_ble_tx_power_set(ESP_BLE_PWR_TYPE_ADV, …)`. Tune it so the signal covers the room but not the hallway (test plan #5). |

**Build the advertisement bytes yourself.** The Arduino `BLEBeacon` helper in core 2.x has
byte-order quirks (the stock example byte-swaps major/minor and reverses the UUID). Writing
the 30 bytes directly avoids that whole class of bugs:

```
02 01 06                         flags
1A FF 4C 00 02 15                length 26, manufacturer data, Apple company ID (LE), iBeacon type + length
<16 bytes UUID, in printed order>
<major hi> <major lo>            big-endian
<minor hi> <minor lo>            big-endian
<measured power, int8>
```

Set it with `BLEAdvertisementData::addData()` and `setAdvertisementData()`. To change the
minor: `stop()`, set the new data, `start()`. Test plan #1 checks the result in nRF Connect.

## 4. Rotating code

```
slot  = floor(unix_time_seconds / 30)
msg   = room_id (uint16 BE) || slot (uint64 BE)       10 bytes
mac   = HMAC-SHA256(room_key, msg)
minor = (mac[0] << 8) | mac[1]
```

* Use **mbedtls** from the ESP32 SDK (`mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), …)`). Do not write your own HMAC.
* `slot` must be a 64-bit integer. Vector "slot needs > 32 bits" catches a 32-bit truncation.
* Main loop: compute the current slot every 250 ms. When it changes, recompute the minor and
  re-advertise. The update lands within 250 ms of the boundary.
* **Test vectors:** [`test-vectors.json`](test-vectors.json). Build a native unit test
  (`pio test -e native`) or run `test <unix_time>` on the device against each vector. Examples
  (public test keys only):

| Vector | Room | Unix time | `msg` hex | Minor |
|---|---|---|---|---|
| baseline (key `00 01 … 1f`) | 1 | 1700000000 | `0001000000000360aa2a` | **27307** |
| next slot boundary | 1 | 1700000010 | `0001000000000360aa2b` | **20400** |
| room byte order (0x0102) | 258 | 1700000000 | `0102000000000360aa2a` | **4095** |
| unix epoch (key `ff…ff`) | 0 | 0 | `00000000000000000000` | **28600** |
| class start 2026-12-05 09:00 IST | 4660 | 1796441400 | `1234000000000391b7a4` | **25759** |

## 5. Time

The code depends on the time, so the beacon never broadcasts codes until its clock is set.

1. **Sync sets it.** Every Sync carries the server's time in milliseconds. The beacon ends up 1 to 3 seconds
   behind (the time the package takes to arrive), well inside the ±30 s the server accepts. The dashboard shows the
   beacon's clock offset measured at the end of each Sync, and warns above 10 s.
2. **A DS3231 clock module keeps it through power cuts** (optional, strongly recommended; a few hundred rupees with
   a CR2032 coin cell). Wiring: VCC → 3V3, GND → GND, SDA → GPIO21, SCL → GPIO22 (`RTC_SDA_PIN` / `RTC_SCL_PIN`).
   At power on the firmware reads the module and starts broadcasting straight away. Sync and NTP write the time back
   to it. The DS3231 drifts about ±2 ppm (about 1 minute a year), so a Sync every few months keeps it well inside
   the window. The firmware finds the module by itself; without one, nothing else changes.
3. **Without the module, a power cut stops the beacon** until someone presses Sync again (state `WAITING_FOR_TIME`,
   LED blinking fast, "needs a sync" advertisement). Between power cuts, ESP32 crystal drift is about 20 ppm,
   under 2 s a day.
4. **Wi-Fi + NTP is optional** and only available in developer builds (`set ssid`, `set pass`, `set ntp`; §6).
   WPA2-PSK only, 2.4 GHz only.

## 6. Bluetooth Sync (no cable, nothing to type)

Every board runs the same firmware. A board gets its room, room key and time from the dashboard: **Gates → Sync**,
pick the beacon's name (`IMS-` + the last 4 hex digits of its MAC, e.g. `IMS-7F3A`) from the browser's Bluetooth list.
Chrome or Edge on Windows, macOS or Android (Web Bluetooth); not iPhone browsers or Firefox.

**The dashboard only carries messages; the room key never reaches it.** Layouts:
[`sync_protocol.h`](../firmware/src/sync_protocol.h) = [`server/src/lib/beaconSync.ts`](../server/src/lib/beaconSync.ts).

```
browser                         beacon (GATT service f77c5826-16a3-4147-9904-d58b2b9f0cdb)     server
read INFO  ──────────────────▶  128 bytes: device ID, state, key/server fingerprints, clock,
                                fresh 16-byte nonce, the board's P-256 public key
POST /v1/admin/beacons/prepare ───────────────────────────────────────────────────────────▶  checks it, seals:
                                                                                             room, key, time, uuid,
                                                                                             tx power, measured
write PACKAGE (305 bytes) ────▶ in 20-byte pieces [offset hi][offset lo][18 bytes], then [FF FF] = commit
                                checks: device, nonce, server, ECDSA signature, AES-GCM, values
                                saves to NVS, sets the clock, broadcasts with the new settings
read RESULT (64 bytes) ◀──────  status + key fingerprint + time + HMAC (only this board can make it)
POST /v1/admin/beacons/confirm ───────────────────────────────────────────────────────────▶  verifies, records
                                                                                             "IMS-7F3A set up"
```

| Piece | How |
|---|---|
| Board identity | On the first boot the board makes a P-256 key pair and keeps it in NVS namespace `identity`. The private key never leaves the board. |
| Locked for one board | Server: new ephemeral P-256 key, ECDH with the board's public key, HKDF-SHA256 (salt = nonce, info `ims-beacon-sync-v1`) → AES-256-GCM key + RESULT MAC key. The GCM additional data covers the header bytes. |
| Signed by the server | ECDSA P-256 / SHA-256 over the whole package. The server's key: env `BEACON_SIGNING_KEY`, else made once and kept in the database (`server_secrets`; `npm run reset` keeps it). |
| Claim on first use | A board that was never synced trusts the first server that syncs it and stores its public key. From then on it accepts packages signed by that server only. |
| No replay | Every connection, and every package, gets a new nonce. A package made for an earlier connection is refused (`stale_nonce`). |
| Proof it worked | The RESULT's HMAC can only be made by the board that unlocked the package. The server also checks room, key fingerprint and nonce. |
| One beacon per gate | Moving a beacon to another gate, or replacing a gate's beacon, asks staff to confirm first. |
| Busy link | One connection at a time (advertising goes non-connectable). A connection is closed after 2 minutes. |
| Move to another server | **Factory reset:** hold the BOOT button for 10 seconds (the LED flickers after 2 s). Forgets room, key, server and Wi-Fi; keeps the identity. Same as `factory-reset` over USB. |

Status codes in RESULT: `ok`, `bad_format`, `wrong_device`, `stale_nonce`, `wrong_server`, `bad_signature`,
`decrypt_failed`, `bad_values`, `save_failed` (the dashboard shows each as a plain sentence).
Shared test vectors: [`sync-test-vectors.json`](sync-test-vectors.json) (`cd server && npm run sync-vectors`), checked
by the server tests and the firmware host tests.

**Limits:** a board that was never synced can be claimed by anyone with the protocol: mount it after its first Sync,
or factory-reset it if a Sync is refused with `wrong_server`. Pinning the server's public key at build time would
close this; it is not done yet. **Before production:** enable flash encryption and secure boot, otherwise anyone
with the board can read the key from flash. Flash encryption is hard to undo, so **do not enable it on prototype boards.**

### USB console

Over USB (115200 baud) a normal build only answers: `show` (settings without secrets, `key_fp`, `server=` the
claimed server's fingerprint, device name, clock source, state), `test <unix_time>` (slot, msg and minor for that
time, to compare with the server), `factory-reset` and `reboot`.

Developer build, for bench tests without the dashboard: `pio run -e esp32dev-serial -t upload`. It also accepts:

| Command | Validation | Notes |
|---|---|---|
| `set room <0-65535>` | uint16 | |
| `set key <64 hex chars>` | exactly 64 hex | never printed; echoes as `*` |
| `set uuid <uuid>` | canonical 8-4-4-4-12 | |
| `set txpower <dBm>` | -12 -9 -6 -3 0 3 6 9 | applied live |
| `set measured <-100..0>` | int8 | |
| `set ssid <ssid>` / `set pass <password>` / `set ntp <host>` | 1–32 bytes / 8–63 chars / hostname | Wi-Fi for NTP time; `reboot` to apply |
| `settime <unix_time>` | > 1700000000 | sets the clock by hand (`date +%s` on a PC); writes the clock module if fitted |

`tools/provision-beacon.ps1` types these commands for you on Windows (developer build only; a normal build refuses
them). It is a bench tool, not part of setting up a room: staff use Sync.

## 7. Firmware structure

```
firmware/
  platformio.ini             env esp32dev (device), esp32dev-serial (developer: USB setup commands), native (host tests)
  src/main.cpp               setup/loop, state machine: NOT_PROVISIONED → WAITING_FOR_TIME → ADVERTISING, sync, reset button
  src/config.{h,cpp}         Preferences load/save, validation, applySync, factoryReset
  src/device_identity.{h,cpp} device ID (MAC), name IMS-xxxx, P-256 key pair made on the first boot
  src/ble_setup.{h,cpp}      GATT service for Sync: INFO / CONFIG / RESULT, nonce, 2-minute connection limit
  src/sync_protocol.{h,cpp}  INFO, PACKAGE checks and unlock, RESULT (pure, unit-tested against the server's vectors)
  src/serial_cli.{h,cpp}     USB console
  src/rotating_code.{h,cpp}  slot/msg/HMAC (pure, unit-tested)
  src/crypto.{h,cpp}         SHA-256, HMAC, HKDF, P-256 ECDH/ECDSA, AES-GCM: mbedtls on the device, OpenSSL in host tests
  src/ibeacon_frame.h        raw 30-byte frame (pure, unit-tested)
  src/advertiser.{h,cpp}     iBeacon (connectable + scan response) and "needs a sync" advertising, TX power
  src/rtc_ds3231.{h,cpp}     optional battery clock module
  src/led.{h,cpp}            blink patterns
  test/test_rotating_code/   host tests; vectors.h is generated from the same cases as test-vectors.json
  test/test_sync/            host tests; sync_vectors.h is generated by server/scripts/syncVectors.ts
```

**LED patterns:** two quick blinks every 2 s = never synced (press Sync) · 2 Hz blink = clock not set (power cut
without a clock module: press Sync) · solid on = broadcasting · one short flash every 3 s = broadcasting, Wi-Fi down
(developer builds with Wi-Fi) · fast flicker = BOOT button held, keep holding for a factory reset.

**Limits:** `time_t` is 32-bit in Arduino core 2.x, so this firmware works until 2038. The ESP32 only
joins **2.4 GHz** Wi-Fi.

## 8. Flash once, then Sync

USB is needed **once per board, at a desk, to install the firmware** (a new ESP32 is empty). Every board gets the
same file; nothing per board is typed. After that the board only needs power: any 5 V USB charger.

The board connects over USB: data cable, not a charge-only cable. Windows shows it as a COM port
(CP210x or CH340 USB-to-serial chip; install the vendor driver if no COM port appears).

**Option A: from WSL with PlatformIO** (for developers):

1. Windows, once: `winget install usbipd`. Then in an **admin** PowerShell: `usbipd list`, find the
   board (`CP210x` or `CH340`), `usbipd bind --busid <id>`.
2. Each time you plug it in: `usbipd attach --wsl --busid <id>` (normal PowerShell). WSL now has `/dev/ttyUSB0`.
3. WSL, once: `sudo usermod -aG dialout $USER`, then restart WSL.
4. `cd firmware && pio run -t upload && pio device monitor`

**Option B: from Windows in a browser** (no tools to install):

1. Open https://espressif.github.io/esptool-js/ in Chrome or Edge. Baud 921600 → **Connect** → pick the COM port.
2. Flash `ims-beacon-<version>-merged.bin` at address **0x0**. (Build it with `pio run`, then
   `esptool.py --chip esp32 merge_bin` using the offsets from `pio run -t upload -v`.) Flashing at 0x0 also wipes the
   saved settings: Sync the board again afterwards.
3. Optional: switch to the **Console** tab at 115200 baud and press EN/RST. The first lines show the name, e.g.
   `IMS beacon firmware 0.2.0, IMS-7F3A`. Write it on a sticker on the board.

**Set it up** (no cable to the laptop):

1. Power the board where it will be mounted. LED: two quick blinks = waiting for its first Sync.
2. Dashboard → **Gates** → **Sync** on the gate → **Choose beacon** → pick `IMS-7F3A` → wait about 5 seconds.
3. The dashboard shows "IMS-7F3A is set up for <gate>"; the LED stays on. Over USB, `show` would print the same
   `key_fp` as the Gates page.

**Check it with the app:** sign in, start detection and hold the phone near the board. Status → *Last beacon* shows
the room and a code that changes every 30 s, and the check-in is accepted.
