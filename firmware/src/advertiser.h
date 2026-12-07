#pragma once

#include <stdint.h>

// Non-connectable iBeacon advertising every 100 ms (docs/03 §3).
//
// IN SIMPLE WORDS
//   "Advertising" is Bluetooth's way of shouting a short message to everyone nearby, with no pairing or connection.
//   The ESP32 repeats the same message 10 times a second; every 30 seconds main.cpp calls advertise() again
//   with the new code.
namespace advertiser {

void begin();
// One of -12 -9 -6 -3 0 3 6 9 dBm. Applied immediately.
void setTxPower(int8_t dBm);
// Builds the raw frame and (re)starts advertising. Call again whenever the minor changes.
void advertise(const uint8_t uuid[16], uint16_t major, uint16_t minor, int8_t measuredPower);
void stop();
bool isAdvertising();

}  // namespace advertiser
