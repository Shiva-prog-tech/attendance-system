#pragma once

#include <stdint.h>

// Bluetooth advertising every 100 ms (docs/03 §3).
//
// IN SIMPLE WORDS
//   "Advertising" is Bluetooth's way of shouting a short message to everyone nearby. The ESP32 repeats it 10 times
//   a second; every 30 seconds main.cpp calls advertiseBeacon() again with the new code.
//   Two kinds of message:
//     advertiseBeacon  the iBeacon message phones use for attendance (room + code). While nobody is connected it
//                      is "connectable", and a second packet (the scan response) carries the name IMS-7F3A and the
//                      sync service, so the dashboard's Bluetooth list can find it.
//     advertiseSetup   no room, key or clock yet: only "IMS-7F3A needs a sync". Phones ignore it.
//   While the dashboard is connected, the iBeacon message continues but nobody else can connect.
namespace advertiser {

// name: 8 characters, e.g. "IMS-7F3A". serviceUuidLE: the sync service UUID as sent on air (blesetup::serviceUuidLE).
// Starts Bluetooth.
void begin(const char* name, const uint8_t serviceUuidLE[16]);
// One of -12 -9 -6 -3 0 3 6 9 dBm. Applied immediately.
void setTxPower(int8_t dBm);
// Builds the raw iBeacon frame and (re)starts advertising. Call again whenever the minor changes.
void advertiseBeacon(const uint8_t uuid[16], uint16_t major, uint16_t minor, int8_t measuredPower, bool connectable);
// "Needs a sync". With connectable = false (someone is connected) it simply stops advertising.
void advertiseSetup(bool connectable);
void stop();
bool isAdvertising();

}  // namespace advertiser
