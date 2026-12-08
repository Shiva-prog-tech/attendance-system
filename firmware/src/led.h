#pragma once

#include <stdint.h>

// The LED shows the beacon's state at a glance, without a computer.
// update() is called on every loop() pass and switches the LED on or off from the clock, so blinking never
// pauses the rest of the program.
// Status LED patterns (docs/03 §5):
//   NOT_PROVISIONED  two quick blinks every 2 s   never synced (no room or key): press Sync on the dashboard
//   WAITING_FOR_TIME blink at 2 Hz                no valid clock (power cut, no clock module): Sync again
//   ADVERTISING      solid on                     all good
//   WIFI_DOWN        one short flash every 3 s    advertising, but Wi-Fi is down (clock free-runs)
//   RESET_HOLD       fast flicker                 BOOT button held: keep holding to factory reset (10 s)
namespace led {

enum class Pattern { NOT_PROVISIONED, WAITING_FOR_TIME, ADVERTISING, WIFI_DOWN, RESET_HOLD };

void begin(int pin);
void set(Pattern p);
void update(uint32_t nowMs);

}  // namespace led
