#pragma once

#include <Arduino.h>

#include "config.h"

// USB serial console (115200 baud, one command per line). docs/03 §6.
//
// IN SIMPLE WORDS
//   Normal beacons are set up by Bluetooth Sync from the dashboard, so over USB they only answer questions:
//   "show" (settings and state), "test <unix_time>" (compare a code with the server), "factory-reset", "reboot".
//   Developer builds (pio run -e esp32dev-serial) also accept the old setup commands: set room/key/ssid...,
//   settime. poll() collects typed characters until Enter, then runs the command and answers "ok" or "error: ...".
namespace cli {

struct Hooks {
  void (*advertisingChanged)();            // room, key, uuid, measured or txpower changed
  void (*printRuntime)(Print& out);         // second line of `show`: clock, slot, minor, state, Wi-Fi
  bool (*setClock)(uint64_t unixSeconds);   // `settime`; false if the value is out of range
  void (*factoryReset)();                   // `factory-reset`; does not return
};

void begin(BeaconConfig* cfg, Hooks hooks);
void poll();
void show();

}  // namespace cli
