# 03 · ESP32 beacon firmware

Status: implemented in [`firmware/`](../firmware) (v0.1.1: host tests pass; boots on an ESP32-D0WD-V3 board; advertising not yet confirmed with a phone) · updated 2026-12-06 · Implements the spec's Part 1. Decisions: D1, D8 in [01](01-analysis.md).

## 1. Hardware

| Item | Choice | Notes |
|---|---|---|
| Board | **ESP32-DevKitC with ESP32-WROOM-32E**, USB-powered | **Not ESP32-S2**: the S2 has no Bluetooth. ESP32-C3/S3 would work but are not covered here. |
| LED | configurable GPIO, default **GPIO2** | A genuine DevKitC V4 has only a power LED. Wire an LED + 330 Ω resistor from the chosen GPIO to GND, or use a clone board that has an LED on GPIO2. |
| Power | 5 V USB wall adapter, ≥ 500 mA | Mount out of reach. Label the unit with its room ID. |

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
| Type | **non-connectable** (`ADV_TYPE_NONCONN_IND`) |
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

## 5. Time sync

1. Connect to Wi-Fi (**WPA2-PSK** only; WPA2-Enterprise/eduroam is out of scope. Ask IT for a separate network).
2. `configTime(0, 0, ntp_server)` (UTC; the code does not depend on time zones). SNTP re-syncs on its own (default every hour).
3. **Do not advertise until time has synced at least once.** Treat time as valid when the
   SNTP sync callback has fired or `time(nullptr) > 1700000000`. While waiting, blink the LED at 2 Hz.
4. After the first sync, keep advertising through Wi-Fi outages. ESP32 crystal drift is
   about 20 ppm, under 2 s a day, well inside the ±30 s window. Show a slow blink (every 3 s)
   while Wi-Fi is down so staff can spot it.
5. After a power loss the RTC is lost. The beacon waits for sync again (test plan #9).

## 6. USB provisioning (no secrets in code)

Every device runs the same firmware. Values are stored in NVS via `Preferences` (namespace `beacon`).

| Command | Validation | Notes |
|---|---|---|
| `set ssid <ssid>` | 1–32 bytes | |
| `set pass <password>` | 8–63 chars | never printed |
| `set ntp <host>` | hostname | default `pool.ntp.org`; prefer IT's NTP server |
| `set room <0-65535>` | uint16 | |
| `set key <64 hex chars>` | exactly 64 hex | never printed |
| `set uuid <uuid>` | canonical 8-4-4-4-12 | |
| `set txpower <dBm>` | one of the 8 levels | applied live |
| `set measured <-100..0>` | int8 | |
| `show` | | prints all settings **except** `key` and `pass`, which show as `set`/`not set`. Prints `key_fp` = first 8 hex chars of SHA-256(key), time-sync state, current slot and minor, firmware version. |
| `test <unix_time>` | uint64 | prints `slot`, `msg` hex and `minor` for that time, for comparison with the server |
| `settime <unix_time>` | > 1700000000 | **bench tests only**: sets the clock by hand when no Wi-Fi is available (`date +%s` on a PC). Not saved; lost on reboot. NTP overrides it. |
| `reboot` | | |

Example session:

```
> set room 4660
ok
> set key 3f1c9a7e5b2d4c6e8a0b1d3f5e7c9a2b4d6f8e0a1c3b5d7f9e2a4c6b8d0f1e3a
ok
> show
fw=0.1.0 room=4660 uuid=… txpower=-6 measured=-59 ssid=IMS-BEACON pass=set key=set key_fp=a8336977
time=synced 2026-12-05T03:30:12Z slot=59881380 minor=25759
> test 1796441400
slot=59881380 msg=1234000000000391b7a4 minor=25759
```

**Key handling:**
* Generate per room: `openssl rand -hex 32`. Store it in AWS Secrets Manager under the room ID
  first, then paste it into the serial terminal. Never save it to a file in a repo.
* `key_fp` must equal the server's `keyFingerprint` for the room. This is how staff verify a
  provisioning without seeing the key.
* **Before production:** enable flash encryption and secure boot, otherwise anyone with the
  board can read the key. Flash encryption is hard to undo, so **do not enable it on prototype boards.**

## 7. Firmware structure

```
firmware/
  platformio.ini             env esp32dev (device) and env native (host tests)
  src/main.cpp               setup/loop, state machine: NOT_PROVISIONED → WAITING_FOR_TIME → ADVERTISING
  src/config.{h,cpp}         Preferences load/save, validation
  src/serial_cli.{h,cpp}     command parser
  src/rotating_code.{h,cpp}  slot/msg/HMAC (pure, unit-tested)
  src/crypto.{h,cpp}         HMAC-SHA256 / SHA-256: mbedtls on the device, OpenSSL in host tests
  src/ibeacon_frame.h        raw 30-byte frame (pure, unit-tested)
  src/advertiser.{h,cpp}     BLE advertising, TX power, restart on minor change
  src/led.{h,cpp}            blink patterns
  test/test_rotating_code/   host tests; vectors.h is generated from the same cases as test-vectors.json
```

**LED patterns:** two quick blinks every 2 s = not provisioned (room or key missing) · 2 Hz blink =
waiting for time, not advertising · solid on = advertising · one short flash every 3 s = advertising,
Wi-Fi down.

**Limits:** `time_t` is 32-bit in Arduino core 2.x, so this firmware works until 2038. The ESP32 only
joins **2.4 GHz** Wi-Fi.

## 8. Connect, flash and provision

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
   `esptool.py --chip esp32 merge_bin` using the offsets from `pio run -t upload -v`.)
3. Disconnect, switch to the **Console** tab at 115200 baud, press the board's EN/RST button.
   The firmware echoes what you type (key and password as `*`) and ends lines with CR LF, so browser consoles and PuTTY display it correctly.

**Provision** (in either serial terminal):

```
set room 1
set key <64 hex chars>        # test: openssl rand -hex 32. Real rooms: the key from the server's room registry
set ssid <2.4 GHz Wi-Fi>      # a phone hotspot works; turn on its 2.4 GHz / "maximise compatibility" option
set pass <password>
reboot
show                          # expect state=ADVERTISING and a minor that changes every 30 s
```

**Check it with the app:** sign in with *Detection-only (mock server)*, start detection, and hold
the phone near the board. Status → *Last beacon* shows the room and a code that changes every 30 s.
Mock mode accepts any key. A real server only accepts codes made with that room's key: compare
`key_fp` in `show` with the server's fingerprint.
