// IMS classroom beacon. Spec: docs/03-beacon-firmware.md
// States: NOT_PROVISIONED (room or key missing) -> WAITING_FOR_TIME (no valid clock) -> ADVERTISING.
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

BeaconConfig cfg;
State state = State::NOT_PROVISIONED;
bool firstTick = true;
volatile bool ntpSynced = false;  // set from the SNTP task
ClockSource clockSource = ClockSource::NONE;

bool wifiConfigured = false;
bool wifiWasUp = false;
bool sntpStarted = false;

bool forceUpdate = true;
bool haveSlot = false;
uint64_t currentSlot = 0;
uint16_t currentMinor = 0;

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

bool clockValid() { return time(nullptr) > kMinValidTime; }

void formatTime(time_t t, char* out, size_t n) {
  struct tm tm;
  gmtime_r(&t, &tm);
  strftime(out, n, "%Y-%m-%dT%H:%M:%SZ", &tm);
}

void onTimeSync(struct timeval*) { ntpSynced = true; }

void startWifi() {
  wifiConfigured = cfg.ssid.length() > 0;
  if (!wifiConfigured) return;
  WiFi.persistent(false);  // credentials live in our own NVS namespace
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(cfg.ssid.c_str(), cfg.pass.c_str());
  Serial.printf("wifi: connecting to \"%s\"\r\n", cfg.ssid.c_str());
}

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

void hint(uint32_t nowMs, const char* text) {
  if (lastHintMs != 0 && nowMs - lastHintMs < kHintEveryMs) return;
  lastHintMs = nowMs;
  Serial.println(text);
}

void tick(uint32_t nowMs) {
  // Wi-Fi and NTP bookkeeping.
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

  // State machine.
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

void onAdvertisingChanged() {
  advertiser::setTxPower(cfg.txPower);
  forceUpdate = true;
}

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

void setup() {
  Serial.begin(115200);
  delay(200);
  led::begin(LED_PIN);
  config::load(cfg);
  Serial.printf("\r\nIMS beacon firmware %s. Type 'help' for commands.\r\n", kFirmwareVersion);

  advertiser::begin();
  advertiser::setTxPower(cfg.txPower);
  sntp_set_time_sync_notification_cb(onTimeSync);
  startWifi();

  cli::begin(&cfg, cli::Hooks{onAdvertisingChanged, printRuntime, setClock});
  tick(millis());  // settle the state first so the boot summary is accurate
  cli::show();
}

void loop() {
  cli::poll();
  const uint32_t now = millis();
  led::update(now);
  if (now - lastTickMs >= kTickMs) {
    lastTickMs = now;
    tick(now);
  }
  delay(5);
}
