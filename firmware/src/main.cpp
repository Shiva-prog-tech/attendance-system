// IMS classroom beacon. Spec: docs/03-beacon-firmware.md
// States: NOT_PROVISIONED (room or key missing) -> WAITING_FOR_TIME (no valid clock) -> ADVERTISING.
//
// WHAT THIS PROGRAM IS FOR, IN SIMPLE WORDS
//   The ESP32 sits at a gate or classroom door and keeps shouting a small Bluetooth message, 10 times a second:
//   "I am room 1, and the code right now is 48213". A student's phone hears it and sends the room and code to the
//   server. The server knows the room's secret key, so it can check the code is the real one for this moment.
//   The code changes every 30 seconds, so a photo or recording of an old message is useless from home.
//
// THE FLOW
//   setup()  runs once when the board gets power:
//            read saved settings -> start Bluetooth -> start Wi-Fi (only to get the correct time) -> print a summary
//   loop()   runs forever, thousands of times a second:
//            read typed USB commands -> update the LED -> every 250 ms call tick()
//   tick()   decides what the beacon should be doing:
//            NOT_PROVISIONED   no room or no key saved yet       -> stay silent, LED double-blinks
//            WAITING_FOR_TIME  settings OK but clock not set     -> stay silent, LED blinks fast
//            ADVERTISING       settings OK and clock correct     -> broadcast, LED solid on
//            In ADVERTISING, when a new 30-second slot starts, it makes the new code and broadcasts that instead.
//
// THE OTHER FILES
//   config.cpp         saves and loads settings (room, key, Wi-Fi) in flash, so they survive power off
//   rotating_code.cpp  makes the 30-second code from the secret key, room and time (same maths as the server)
//   advertiser.cpp     sends the Bluetooth message; ibeacon_frame.h is its exact 30-byte layout
//   serial_cli.cpp     the typed commands over USB: show, set room, set key, reboot...
//   led.cpp            the blink patterns that show the state without a computer
#include <Arduino.h>
#include <WiFi.h>
#include <esp_sntp.h>
#include <sys/time.h>
#include <time.h>

#include "advertiser.h"
#include "config.h"
#include "led.h"
#include "rotating_code.h"
#include "serial_cli.h"
#include "version.h"

#ifndef LED_PIN
#define LED_PIN 2
#endif

namespace {

enum class State { NOT_PROVISIONED, WAITING_FOR_TIME, ADVERTISING };
enum class ClockSource { NONE, NTP, MANUAL };

constexpr time_t kMinValidTime = 1700000000;  // 2023-11-14: anything earlier means the clock was never set
constexpr uint32_t kTickMs = 250;             // the minor changes within 250 ms of each slot boundary
constexpr uint32_t kHintEveryMs = 30000;

// --- What the beacon remembers while it runs (lost on restart; saved settings live in cfg / flash) ---

BeaconConfig cfg;                         // the saved settings: room, key, Wi-Fi, UUID, power
State state = State::NOT_PROVISIONED;     // which of the three states we are in now
bool firstTick = true;
volatile bool ntpSynced = false;  // set from the SNTP task
ClockSource clockSource = ClockSource::NONE;  // where the time came from: internet (NTP), typed by hand, or not set

bool wifiConfigured = false;              // true if a Wi-Fi name was saved
bool wifiWasUp = false;                   // Wi-Fi state at the last tick, to print a line only when it changes
bool sntpStarted = false;                 // internet time sync is started once, after Wi-Fi first connects

bool forceUpdate = true;                  // true = rebuild the broadcast now (a setting changed or the state changed)
bool haveSlot = false;                    // true while a code is being broadcast
uint64_t currentSlot = 0;                 // which 30-second window the broadcast code belongs to
uint16_t currentMinor = 0;                // the code being broadcast (called "minor" in iBeacon terms)

uint32_t lastTickMs = 0;
uint32_t lastHintMs = 0;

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
    case ClockSource::NTP: return "synced";
    case ClockSource::MANUAL: return "manual";
    case ClockSource::NONE: break;
  }
  return "not-set";
}

// After power on, the ESP32 clock starts at 1970. The code depends on the time, so a wrong clock means wrong codes.
bool clockValid() { return time(nullptr) > kMinValidTime; }

void formatTime(time_t t, char* out, size_t n) {
  struct tm tm;
  gmtime_r(&t, &tm);
  strftime(out, n, "%Y-%m-%dT%H:%M:%SZ", &tm);
}

// Called by the ESP32 system when the correct time arrives from the internet. tick() prints it.
void onTimeSync(struct timeval*) { ntpSynced = true; }

// Wi-Fi is used ONLY to get the correct time from the internet (NTP). Check-ins never go through the ESP32:
// the student's phone sends them to the server. If Wi-Fi drops, the beacon keeps working on its own clock.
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
//   3. remember what we broadcast, and print one line on USB
void advertiseSlot(uint64_t slot) {
  uint16_t minor = 0;
  if (!rc::computeMinor(cfg.key, cfg.room, slot, &minor)) {
    Serial.println("error: HMAC failed, not advertising");
    advertiser::stop();
    haveSlot = false;
    return;
  }
  advertiser::advertise(cfg.uuid, cfg.room, minor, cfg.measured);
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
void hint(uint32_t nowMs, const char* text) {
  if (lastHintMs != 0 && nowMs - lastHintMs < kHintEveryMs) return;
  lastHintMs = nowMs;
  Serial.println(text);
}

// The beacon's "brain", called every 250 ms from loop().
//   Step 1  Wi-Fi: print a line when it connects or drops
//   Step 2  Time: once Wi-Fi is up, ask the internet for the correct time (once; it re-syncs by itself)
//   Step 3  Decide the state: settings missing? clock not set? otherwise ADVERTISING
//   Step 4  Act on the state: LED pattern, help message, or broadcast the code for the current 30-second slot
void tick(uint32_t nowMs) {
  // Step 1 and 2: Wi-Fi and NTP bookkeeping.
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
    char now[24];
    formatTime(time(nullptr), now, sizeof now);
    Serial.printf("ntp: time synced %s\r\n", now);
  }

  // Step 3: state machine. Pick the state from the facts; on a change, stop the radio unless we may broadcast.
  State next = State::ADVERTISING;
  if (!cfg.readyToAdvertise()) {
    next = State::NOT_PROVISIONED;
  } else if (!clockValid()) {
    next = State::WAITING_FOR_TIME;  // never advertise before the clock has been set at least once
  }
  if (next != state || firstTick) {
    Serial.printf("state: %s\r\n", stateName(next));
    if (next != State::ADVERTISING) {
      advertiser::stop();
      haveSlot = false;
    }
    state = next;
    forceUpdate = true;
    lastHintMs = 0;
    firstTick = false;
  }

  // Step 4: act on the state.
  switch (state) {
    case State::NOT_PROVISIONED:
      led::set(led::Pattern::NOT_PROVISIONED);
      hint(nowMs, "not provisioned: set room and key (type 'help')");
      break;
    case State::WAITING_FOR_TIME:
      led::set(led::Pattern::WAITING_FOR_TIME);
      hint(nowMs, wifiConfigured ? "waiting for NTP time (check ssid/pass with 'show')"
                                 : "waiting for time: set ssid and pass then reboot, or 'settime <unix_time>' for a bench test");
      break;
    case State::ADVERTISING: {
      // Which 30-second window is it? (seconds since 1970, divided by 30). A new window means a new code.
      const uint64_t slot = rc::slotFor(static_cast<uint64_t>(time(nullptr)));
      if (forceUpdate || !haveSlot || slot != currentSlot) {
        forceUpdate = false;
        advertiseSlot(slot);
      }
      led::set(wifiConfigured && !wifiUp ? led::Pattern::WIFI_DOWN : led::Pattern::ADVERTISING);
      break;
    }
  }
}

// --- serial CLI hooks ---
// serial_cli.cpp calls these three functions, so the typed commands can reach the beacon's running state.

// After "set room / key / uuid / txpower / measured": apply the power and rebuild the broadcast at the next tick.
void onAdvertisingChanged() {
  advertiser::setTxPower(cfg.txPower);
  forceUpdate = true;
}

// The second line of "show": clock, current slot and code, state, Wi-Fi.
void printRuntime(Print& out) {
  out.printf("time=%s", clockSourceName());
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
  out.printf(" state=%s", stateName(state));
  if (!wifiConfigured) {
    out.println(" wifi=not-configured");
  } else if (WiFi.status() == WL_CONNECTED) {
    out.printf(" wifi=connected ip=%s rssi=%d\r\n", WiFi.localIP().toString().c_str(), static_cast<int>(WiFi.RSSI()));
  } else {
    out.println(" wifi=disconnected");
  }
}

// "settime <unix_time>": set the clock by hand for a bench test without Wi-Fi (provision-beacon.ps1 -SetTime).
// It is lost when the board restarts, because the ESP32 has no battery-backed clock.
bool setClock(uint64_t unixSeconds) {
  // time_t is 32-bit in this SDK (Arduino core 2.x): valid until 2038.
  if (unixSeconds <= static_cast<uint64_t>(kMinValidTime) || unixSeconds > 0x7FFFFFFFULL) return false;
  struct timeval tv;
  tv.tv_sec = static_cast<time_t>(unixSeconds);
  tv.tv_usec = 0;
  if (settimeofday(&tv, nullptr) != 0) return false;
  clockSource = ClockSource::MANUAL;
  forceUpdate = true;
  return true;
}

}  // namespace

// Runs ONCE when the board gets power or restarts.
void setup() {
  Serial.begin(115200);                  // 1. open the USB serial line (115200 baud) for messages and commands
  delay(200);
  led::begin(LED_PIN);                   // 2. get the status LED ready
  config::load(cfg);                     // 3. read the saved settings (room, key, Wi-Fi) from flash
  Serial.printf("\r\nIMS beacon firmware %s. Type 'help' for commands.\r\n", kFirmwareVersion);

  advertiser::begin();                   // 4. switch on Bluetooth (silent until tick() says ADVERTISING)
  advertiser::setTxPower(cfg.txPower);
  sntp_set_time_sync_notification_cb(onTimeSync);
  startWifi();                           // 5. connect to Wi-Fi in the background, only to get the time

  cli::begin(&cfg, cli::Hooks{onAdvertisingChanged, printRuntime, setClock});  // 6. accept typed commands
  tick(millis());  // settle the state first so the boot summary is accurate
  cli::show();                           // 7. print the settings and state, same as typing "show"
}

// Runs FOREVER after setup(). Each pass is very short, so the board stays responsive.
void loop() {
  cli::poll();                           // 1. handle any characters typed over USB
  const uint32_t now = millis();         //    (milliseconds since power on)
  led::update(now);                      // 2. turn the LED on or off for the current blink pattern
  if (now - lastTickMs >= kTickMs) {     // 3. every 250 ms: decide the state and update the broadcast
    lastTickMs = now;
    tick(now);
  }
  delay(5);                              // 4. rest 5 ms so Wi-Fi and Bluetooth get processor time
}
