// IMS classroom beacon. Spec: docs/03-beacon-firmware.md
// States: NOT_PROVISIONED (never synced: room or key missing) -> WAITING_FOR_TIME (no valid clock) -> ADVERTISING.
//
// WHAT THIS PROGRAM IS FOR, IN SIMPLE WORDS
//   The ESP32 sits at a gate or classroom door and keeps shouting a small Bluetooth message, 10 times a second:
//   "I am room 1, and the code right now is 48213". A student's phone hears it and sends the room and code to the
//   server. The server knows the room's secret key, so it can check the code is the real one for this moment.
//   The code changes every 30 seconds, so a photo or recording of an old message is useless from home.
//
// HOW IT IS SET UP: NO CABLE, NO TYPING
//   Staff press Sync on the dashboard's Gates page near the beacon and pick its name (IMS-7F3A) from the Bluetooth
//   list. The server sends the room, the room key and the exact time, locked so only this board can open them.
//   The board stores them in flash and starts broadcasting. A DS3231 clock module, if fitted, keeps the time
//   through power cuts. Holding the BOOT button for 10 seconds forgets everything (factory reset).
//
// THE FLOW
//   setup()  runs once when the board gets power:
//            read saved settings -> load identity -> start Bluetooth + sync service -> clock module -> Wi-Fi (if set)
//   loop()   runs forever, thousands of times a second:
//            USB commands -> a package from Sync? -> BOOT button -> LED -> every 250 ms call tick()
//   tick()   decides what the beacon should be doing:
//            NOT_PROVISIONED   never synced                  -> "needs a sync" message, LED double-blinks
//            WAITING_FOR_TIME  synced but clock not set      -> "needs a sync" message, LED blinks fast
//            ADVERTISING       settings OK and clock correct -> iBeacon broadcast, LED solid on
//            In ADVERTISING, when a new 30-second slot starts, it makes the new code and broadcasts that instead.
//
// THE OTHER FILES
//   config.cpp           saves and loads settings (room, key, server, Wi-Fi) in flash, so they survive power off
//   device_identity.cpp  the board's name (IMS-7F3A) and its key pair, made on the first boot
//   ble_setup.cpp        the Bluetooth service the dashboard's Sync button talks to
//   sync_protocol.cpp    checks and unlocks the server's package (same layouts as the server)
//   rotating_code.cpp    makes the 30-second code from the secret key, room and time (same maths as the server)
//   advertiser.cpp       sends the Bluetooth messages; ibeacon_frame.h is the exact 30-byte iBeacon layout
//   rtc_ds3231.cpp       the optional battery clock module
//   serial_cli.cpp       the typed commands over USB: show, test, factory-reset, reboot
//   led.cpp              the blink patterns that show the state without a computer
#include <Arduino.h>
#include <WiFi.h>
#include <esp_sntp.h>
#include <sys/time.h>
#include <time.h>

#include "advertiser.h"
#include "ble_setup.h"
#include "config.h"
#include "device_identity.h"
#include "led.h"
#include "rotating_code.h"
#include "rtc_ds3231.h"
#include "serial_cli.h"
#include "sync_protocol.h"
#include "version.h"

#ifndef LED_PIN
#define LED_PIN 2
#endif
#ifndef RESET_BUTTON_PIN
#define RESET_BUTTON_PIN 0  // the BOOT button on ESP32 DevKit boards
#endif
#ifndef RTC_SDA_PIN
#define RTC_SDA_PIN 21
#endif
#ifndef RTC_SCL_PIN
#define RTC_SCL_PIN 22
#endif

namespace {

using beaconsync::ClockSource;

enum class State { NOT_PROVISIONED, WAITING_FOR_TIME, ADVERTISING };

constexpr time_t kMinValidTime = 1700000000;  // 2023-11-14: anything earlier means the clock was never set
constexpr uint32_t kTickMs = 250;             // the minor changes within 250 ms of each slot boundary
constexpr uint32_t kHintEveryMs = 30000;
constexpr uint32_t kResetHoldMs = 10000;      // BOOT button held this long = factory reset
constexpr uint32_t kResetFeedbackMs = 2000;   // LED starts flickering after this, so a short press does nothing

// --- What the beacon remembers while it runs (lost on restart; saved settings live in cfg / flash) ---

BeaconConfig cfg;                         // the saved settings: room, key, server, Wi-Fi, UUID, power
beaconsync::Identity ident;               // device ID and key pair (device_identity.cpp)
char deviceName[9] = "IMS-????";          // what the dashboard's Bluetooth list shows
bool identityOk = false;
State state = State::NOT_PROVISIONED;     // which of the three states we are in now
bool firstTick = true;
volatile bool ntpSynced = false;          // set from the SNTP task
ClockSource clockSource = ClockSource::NONE;  // where the time came from
bool rtcPresent = false;                  // DS3231 clock module answered at start-up

bool wifiConfigured = false;              // true if a Wi-Fi name was saved (developer builds only)
bool wifiWasUp = false;                   // Wi-Fi state at the last tick, to print a line only when it changes
bool sntpStarted = false;                 // internet time sync is started once, after Wi-Fi first connects

bool forceUpdate = true;                  // true = rebuild the broadcast now (a setting, state or connection changed)
bool haveSlot = false;                    // true while a code is being broadcast
uint64_t currentSlot = 0;                 // which 30-second window the broadcast code belongs to
uint16_t currentMinor = 0;                // the code being broadcast (called "minor" in iBeacon terms)

uint32_t lastTickMs = 0;
uint32_t lastHintMs = 0;
uint32_t buttonDownSinceMs = 0;           // 0 = BOOT button not pressed

const char* stateName(State s) {
  switch (s) {
    case State::NOT_PROVISIONED: return "NOT_PROVISIONED";
    case State::WAITING_FOR_TIME: return "WAITING_FOR_TIME";
    case State::ADVERTISING: return "ADVERTISING";
  }
  return "?";
}

const char* clockSourceName() {
  switch (clockSource) {
    case ClockSource::NTP: return "ntp";
    case ClockSource::MANUAL: return "manual";
    case ClockSource::SYNC: return "bluetooth-sync";
    case ClockSource::RTC: return "clock-module";
    case ClockSource::NONE: break;
  }
  return "not-set";
}

// After power on, the ESP32 clock starts at 1970. The code depends on the time, so a wrong clock means wrong codes.
bool clockValid() { return time(nullptr) > kMinValidTime; }

uint64_t nowMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return static_cast<uint64_t>(tv.tv_sec) * 1000 + static_cast<uint64_t>(tv.tv_usec) / 1000;
}

void formatTime(time_t t, char* out, size_t n) {
  struct tm tm;
  gmtime_r(&t, &tm);
  strftime(out, n, "%Y-%m-%dT%H:%M:%SZ", &tm);
}

// Set the system clock. Every source except the clock module itself also updates the module, so it stays right.
bool setClockMs(uint64_t unixMs, ClockSource source) {
  if (unixMs <= static_cast<uint64_t>(kMinValidTime) * 1000 || unixMs > 0x7FFFFFFFULL * 1000) return false;  // 2038
  struct timeval tv;
  tv.tv_sec = static_cast<time_t>(unixMs / 1000);
  tv.tv_usec = static_cast<suseconds_t>((unixMs % 1000) * 1000);
  if (settimeofday(&tv, nullptr) != 0) return false;
  clockSource = source;
  forceUpdate = true;
  if (rtcPresent && source != ClockSource::RTC && !rtc::write(tv.tv_sec)) Serial.println("rtc: write failed");
  return true;
}

// Called by the ESP32 system when the correct time arrives from the internet. tick() prints it.
void onTimeSync(struct timeval*) { ntpSynced = true; }

// Wi-Fi is optional and only used to get the correct time from the internet (NTP). Normal beacons get the time
// from Sync (and keep it with the clock module); a Wi-Fi name can only be saved by a developer build.
void startWifi() {
  wifiConfigured = cfg.ssid.length() > 0;
  if (!wifiConfigured) return;
  WiFi.persistent(false);  // credentials live in our own NVS namespace
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(cfg.ssid.c_str(), cfg.pass.c_str());
  Serial.printf("wifi: connecting to \"%s\"\r\n", cfg.ssid.c_str());
}

// Make the code for this 30-second slot and start broadcasting it.
//   1. code = rotating code from (secret key, room, slot)     -> rotating_code.cpp
//   2. broadcast: campus UUID + room (major) + code (minor)   -> advertiser.cpp
//      connectable only while the dashboard is not connected, so Sync can find it but only one at a time
//   3. remember what we broadcast, and print one line on USB
void advertiseSlot(uint64_t slot) {
  uint16_t minor = 0;
  if (!rc::computeMinor(cfg.key, cfg.room, slot, &minor)) {
    Serial.println("error: HMAC failed, not advertising");
    advertiser::advertiseSetup(!blesetup::connected());
    haveSlot = false;
    return;
  }
  advertiser::advertiseBeacon(cfg.uuid, cfg.room, minor, cfg.measured, !blesetup::connected());
  currentSlot = slot;
  currentMinor = minor;
  haveSlot = true;

  char when[24];
  char slotText[21];
  formatTime(time(nullptr), when, sizeof when);
  rc::u64ToDec(slot, slotText);
  Serial.printf("[%s] advertising room=%u slot=%s minor=%u\r\n", when, static_cast<unsigned>(cfg.room), slotText,
                static_cast<unsigned>(minor));
}

// Print a help message on USB at most once every 30 seconds, so the screen is not flooded.
void hint(uint32_t nowMsSinceBoot, const char* text) {
  if (lastHintMs != 0 && nowMsSinceBoot - lastHintMs < kHintEveryMs) return;
  lastHintMs = nowMsSinceBoot;
  Serial.println(text);
}

// The beacon's "brain", called every 250 ms from loop().
//   Step 1  Wi-Fi (if configured): print a line when it connects or drops; once up, ask the internet for the time
//   Step 2  Bluetooth: the dashboard connected or left -> rebuild the broadcast
//   Step 3  Decide the state: never synced? clock not set? otherwise ADVERTISING
//   Step 4  Act on the state: LED pattern, help message, and the right broadcast
void tick(uint32_t nowMsSinceBoot) {
  // Step 1: Wi-Fi and NTP bookkeeping.
  const bool wifiUp = wifiConfigured && WiFi.status() == WL_CONNECTED;
  if (wifiUp != wifiWasUp) {
    if (wifiUp) {
      Serial.printf("wifi: connected, ip=%s\r\n", WiFi.localIP().toString().c_str());
    } else {
      Serial.println("wifi: disconnected (advertising continues on the internal clock)");
    }
    wifiWasUp = wifiUp;
  }
  if (wifiUp && !sntpStarted) {
    configTime(0, 0, cfg.ntp.c_str());  // UTC; SNTP re-syncs on its own (hourly by default)
    sntpStarted = true;
    Serial.printf("ntp: syncing with %s\r\n", cfg.ntp.c_str());
  }
  if (ntpSynced) {
    ntpSynced = false;
    clockSource = ClockSource::NTP;
    forceUpdate = true;
    if (rtcPresent) rtc::write(time(nullptr));
    char now[24];
    formatTime(time(nullptr), now, sizeof now);
    Serial.printf("ntp: time synced %s\r\n", now);
  }

  // Step 2: connected or disconnected since the last tick?
  if (blesetup::poll(nowMsSinceBoot)) {
    Serial.println(blesetup::connected() ? "bluetooth: dashboard connected" : "bluetooth: dashboard left");
    forceUpdate = true;
  }

  // Step 3: state machine. Pick the state from the facts.
  State next = State::ADVERTISING;
  if (!cfg.readyToAdvertise()) {
    next = State::NOT_PROVISIONED;
  } else if (!clockValid()) {
    next = State::WAITING_FOR_TIME;  // never broadcast codes before the clock has been set
  }
  if (next != state || firstTick) {
    Serial.printf("state: %s\r\n", stateName(next));
    state = next;
    forceUpdate = true;
    haveSlot = false;
    lastHintMs = 0;
    firstTick = false;
  }

  // Step 4: act on the state.
  switch (state) {
    case State::NOT_PROVISIONED:
    case State::WAITING_FOR_TIME:
      if (forceUpdate) {
        forceUpdate = false;
        advertiser::advertiseSetup(!blesetup::connected());  // "IMS-7F3A needs a sync"
      }
      if (buttonDownSinceMs == 0) {
        led::set(state == State::NOT_PROVISIONED ? led::Pattern::NOT_PROVISIONED : led::Pattern::WAITING_FOR_TIME);
      }
      hint(nowMsSinceBoot, state == State::NOT_PROVISIONED
                               ? "needs a sync: dashboard > Gates > Sync, then pick this beacon's name"
                               : "clock not set (power cut?): press Sync on the dashboard again");
      break;
    case State::ADVERTISING: {
      // Which 30-second window is it? (seconds since 1970, divided by 30). A new window means a new code.
      const uint64_t slot = rc::slotFor(static_cast<uint64_t>(time(nullptr)));
      if (forceUpdate || !haveSlot || slot != currentSlot) {
        forceUpdate = false;
        advertiseSlot(slot);
      }
      if (buttonDownSinceMs == 0) {
        led::set(wifiConfigured && !wifiUp ? led::Pattern::WIFI_DOWN : led::Pattern::ADVERTISING);
      }
      break;
    }
  }
}

// --- Bluetooth sync ---

// INFO for the dashboard. Runs in the Bluetooth task, so it only reads.
void fillInfo(beaconsync::InfoFields& f) {
  f.state = state == State::ADVERTISING        ? beaconsync::BeaconState::ADVERTISING
            : state == State::WAITING_FOR_TIME ? beaconsync::BeaconState::WAITING_FOR_TIME
                                               : beaconsync::BeaconState::NEEDS_SYNC;
  f.hasRoom = cfg.hasRoom;
  f.hasKey = cfg.hasKey;
  f.clockValid = clockValid();
  f.claimed = cfg.claimed;
  f.rtcPresent = rtcPresent;
  f.wifiConfigured = wifiConfigured;
  f.clockSource = clockSource;
  f.room = cfg.hasRoom ? cfg.room : 0;
  if (!cfg.hasKey || !beaconsync::fingerprint4(cfg.key, sizeof cfg.key, f.keyFp)) memset(f.keyFp, 0, sizeof f.keyFp);
  f.unixMs = clockValid() ? nowMs() : 0;
  if (!cfg.claimed || !beaconsync::fingerprint4(cfg.serverKey, sizeof cfg.serverKey, f.serverKeyFp)) {
    memset(f.serverKeyFp, 0, sizeof f.serverKeyFp);
  }
  f.uptimeSeconds = millis() / 1000;
  f.txPower = cfg.txPower;
  f.measured = cfg.measured;
  f.firmware = kFirmwareVersion;
}

// After "set room / key / uuid / txpower / measured" or a sync: apply the power and rebuild the broadcast.
void onAdvertisingChanged() {
  advertiser::setTxPower(cfg.txPower);
  forceUpdate = true;
}

// A whole package arrived from the dashboard: check it, save it, set the clock, answer.
void processSync() {
  static uint8_t pkg[512];
  size_t len = 0;
  uint8_t nonce[beaconsync::kNonceLen];
  if (!blesetup::takePackage(pkg, sizeof pkg, &len, nonce)) return;

  beaconsync::Opened opened;
  beaconsync::Status status = identityOk ? beaconsync::openPackage(pkg, len, ident, nonce, cfg.claimed ? cfg.serverKey : nullptr, &opened)
                                         : beaconsync::Status::DECRYPT_FAILED;
  const bool firstClaim = !cfg.claimed;
  if (status == beaconsync::Status::OK) {
    if (!config::applySync(cfg, opened.settings, opened.serverKey)) {
      status = beaconsync::Status::SAVE_FAILED;
    } else {
      setClockMs(opened.settings.unixMs, ClockSource::SYNC);
      onAdvertisingChanged();
    }
  }

  uint8_t keyFp[4] = {0, 0, 0, 0};
  if (cfg.hasKey) beaconsync::fingerprint4(cfg.key, sizeof cfg.key, keyFp);
  uint8_t result[beaconsync::kResultLen];
  beaconsync::buildResult(status, nonce, cfg.hasRoom ? cfg.room : 0, keyFp, clockValid() ? nowMs() : 0,
                          status == beaconsync::Status::OK ? opened.macKey : nullptr, result);
  blesetup::setResult(result);
  blesetup::newNonce();  // one package per nonce, whatever the outcome
  beaconsync::wipe(&opened, sizeof opened);
  beaconsync::wipe(pkg, sizeof pkg);

  if (status == beaconsync::Status::OK) {
    char fp[9];
    rc::toHex(keyFp, sizeof keyFp, fp);
    Serial.printf("sync: ok, room=%u key_fp=%s%s\r\n", static_cast<unsigned>(cfg.room), fp,
                  firstClaim ? " (claimed by this server)" : "");
  } else {
    Serial.printf("sync: refused (%s)\r\n", beaconsync::statusName(status));
  }
}

// --- factory reset ---

void factoryResetNow() {
  Serial.println("factory reset: forgetting room, key, server and Wi-Fi; restarting");
  Serial.flush();
  config::factoryReset();
  delay(200);
  ESP.restart();
}

// BOOT button held 10 s -> factory reset. The LED flickers from 2 s on, so you know to keep holding.
void checkResetButton(uint32_t nowMsSinceBoot) {
  if (digitalRead(RESET_BUTTON_PIN) != LOW) {
    if (buttonDownSinceMs != 0) forceUpdate = true;  // released early: restore the normal LED at the next tick
    buttonDownSinceMs = 0;
    return;
  }
  if (buttonDownSinceMs == 0) {
    buttonDownSinceMs = nowMsSinceBoot == 0 ? 1 : nowMsSinceBoot;
    return;
  }
  const uint32_t held = nowMsSinceBoot - buttonDownSinceMs;
  if (held >= kResetHoldMs) factoryResetNow();
  if (held >= kResetFeedbackMs) led::set(led::Pattern::RESET_HOLD);
}

// --- serial CLI hooks ---
// serial_cli.cpp calls these, so the typed commands can reach the beacon's running state.

// The second line of "show": identity, clock, current slot and code, state, Wi-Fi.
void printRuntime(Print& out) {
  char id[13];
  identity::idHex(ident, id);
  out.printf("device=%s id=%s rtc=%s time=%s", deviceName, identityOk ? id : "error", rtcPresent ? "yes" : "no",
             clockSourceName());
  if (clockValid()) {
    char now[24];
    formatTime(time(nullptr), now, sizeof now);
    out.printf(" %s", now);
  }
  if (state == State::ADVERTISING && haveSlot) {
    char slotText[21];
    rc::u64ToDec(currentSlot, slotText);
    out.printf(" slot=%s minor=%u", slotText, static_cast<unsigned>(currentMinor));
  }
  out.printf(" state=%s bluetooth=%s", stateName(state), blesetup::connected() ? "connected" : "waiting");
  if (!wifiConfigured) {
    out.println(" wifi=not-configured");
  } else if (WiFi.status() == WL_CONNECTED) {
    out.printf(" wifi=connected ip=%s rssi=%d\r\n", WiFi.localIP().toString().c_str(), static_cast<int>(WiFi.RSSI()));
  } else {
    out.println(" wifi=disconnected");
  }
}

// "settime <unix_time>" (developer builds): set the clock by hand for a bench test.
bool setClock(uint64_t unixSeconds) { return setClockMs(unixSeconds * 1000, ClockSource::MANUAL); }

}  // namespace

// Runs ONCE when the board gets power or restarts.
void setup() {
  Serial.begin(115200);                  // 1. open the USB serial line (115200 baud) for messages and commands
  delay(200);
  led::begin(LED_PIN);                   // 2. get the status LED ready
  pinMode(RESET_BUTTON_PIN, INPUT_PULLUP);
  config::load(cfg);                     // 3. read the saved settings (room, key, server, Wi-Fi) from flash
  identityOk = identity::load(&ident);   // 4. who am I? (makes the key pair on the very first boot)
  if (identityOk) identity::name(ident, deviceName);
  Serial.printf("\r\nIMS beacon firmware %s, %s. Type 'help' for commands.\r\n", kFirmwareVersion, deviceName);
  if (!identityOk) Serial.println("error: could not load or create the device key; Sync will not work");

  uint8_t serviceUuid[16];
  blesetup::serviceUuidLE(serviceUuid);
  advertiser::begin(deviceName, serviceUuid);  // 5. switch on Bluetooth under this name
  advertiser::setTxPower(cfg.txPower);
  blesetup::begin(&ident, blesetup::Hooks{fillInfo});  // 6. the service the dashboard's Sync button talks to

  rtcPresent = rtc::begin(RTC_SDA_PIN, RTC_SCL_PIN);   // 7. clock module: start with its time if it has one
  time_t rtcTime = 0;
  if (rtcPresent && rtc::read(&rtcTime)) {
    setClockMs(static_cast<uint64_t>(rtcTime) * 1000, ClockSource::RTC);
    Serial.println("rtc: clock module found, time restored");
  } else if (rtcPresent) {
    Serial.println("rtc: clock module found, but its time is not set (Sync sets it)");
  }

  sntp_set_time_sync_notification_cb(onTimeSync);
  startWifi();                           // 8. Wi-Fi only if a developer build saved a network

  cli::begin(&cfg, cli::Hooks{onAdvertisingChanged, printRuntime, setClock, factoryResetNow});  // 9. typed commands
  tick(millis());  // settle the state first so the boot summary is accurate
  cli::show();                           // 10. print the settings and state, same as typing "show"
}

// Runs FOREVER after setup(). Each pass is very short, so the board stays responsive.
void loop() {
  cli::poll();                           // 1. handle any characters typed over USB
  processSync();                         // 2. a package from the dashboard's Sync? check, save, answer
  const uint32_t now = millis();         //    (milliseconds since power on)
  checkResetButton(now);                 // 3. BOOT button held 10 s = factory reset
  led::update(now);                      // 4. turn the LED on or off for the current blink pattern
  if (now - lastTickMs >= kTickMs) {     // 5. every 250 ms: decide the state and update the broadcast
    lastTickMs = now;
    tick(now);
  }
  delay(5);                              // 6. rest 5 ms so Wi-Fi and Bluetooth get processor time
}
