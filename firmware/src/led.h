#pragma once

#include <stdint.h>

// Status LED patterns (docs/03 §5):
//   NOT_PROVISIONED  two quick blinks every 2 s   room or key missing
//   WAITING_FOR_TIME blink at 2 Hz                no valid clock yet, not advertising
//   ADVERTISING      solid on                     all good
//   WIFI_DOWN        one short flash every 3 s    advertising, but Wi-Fi is down (clock free-runs)
namespace led {

enum class Pattern { NOT_PROVISIONED, WAITING_FOR_TIME, ADVERTISING, WIFI_DOWN };

void begin(int pin);
void set(Pattern p);
void update(uint32_t nowMs);

}  // namespace led
