#pragma once

#include <Arduino.h>

#include "config.h"

// USB serial provisioning (115200 baud, one command per line). docs/03 §6.
//
// IN SIMPLE WORDS
//   This is how a person sets up the board: plug in USB, open a serial console (or run provision-beacon.ps1,
//   which types the commands for you) and type e.g. "set room 1", "set key ...", "show". Type "help" for all.
//   poll() collects typed characters until Enter, then runs the command and answers "ok" or "error: ...".
namespace cli {

struct Hooks {
  void (*advertisingChanged)();            // room, key, uuid, measured or txpower changed
  void (*printRuntime)(Print& out);         // second line of `show`: clock, slot, minor, state, Wi-Fi
  bool (*setClock)(uint64_t unixSeconds);   // `settime`; false if the value is out of range
};

void begin(BeaconConfig* cfg, Hooks hooks);
void poll();
void show();

}  // namespace cli
