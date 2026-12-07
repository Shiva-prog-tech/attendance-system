#pragma once

#include <stdint.h>
#include <string.h>

// Raw 30-byte iBeacon advertisement (docs/03 §3). Built by hand because the Arduino BLEBeacon
// helper in core 2.x byte-swaps major/minor and reverses the UUID.
//
// IN SIMPLE WORDS: this is the exact message the phone hears. iBeacon is Apple's standard beacon format, which
// both iPhones and Android phones understand. It carries three numbers:
//   UUID  = "this is an IMS beacon" (same on every board on campus)
//   major = the room number
//   minor = the rotating code for the current 30 seconds
//
//   02 01 06                 flags (LE General Discoverable, BR/EDR not supported)
//   1A FF 4C 00 02 15        length 26, manufacturer data, Apple (0x004C, LE), iBeacon type + length
//   <16 bytes UUID>          in printed order
//   <major BE> <minor BE>
//   <measured power, int8>   RSSI at 1 m
//
// The Android app's AltBeacon layout "m:2-3=0215,i:4-19,i:20-21,i:22-23,p:24-24" reads the same
// bytes, counting from the company ID (byte 5 here).
namespace ibeacon {

constexpr size_t kFrameLen = 30;

inline void buildFrame(const uint8_t uuid[16], uint16_t major, uint16_t minor, int8_t measuredPower,
                       uint8_t out[kFrameLen]) {
  static const uint8_t header[9] = {0x02, 0x01, 0x06, 0x1A, 0xFF, 0x4C, 0x00, 0x02, 0x15};
  memcpy(out, header, sizeof header);
  memcpy(out + 9, uuid, 16);
  out[25] = static_cast<uint8_t>(major >> 8);
  out[26] = static_cast<uint8_t>(major);
  out[27] = static_cast<uint8_t>(minor >> 8);
  out[28] = static_cast<uint8_t>(minor);
  out[29] = static_cast<uint8_t>(measuredPower);
}

}  // namespace ibeacon
