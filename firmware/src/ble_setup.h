#pragma once

#include <stddef.h>
#include <stdint.h>

#include "sync_protocol.h"

// The Bluetooth "door" the dashboard's Sync button opens (docs/03 §6). A GATT service with three values:
//   INFO    read   who this beacon is, its state and a fresh nonce (built by the fillInfo hook on every read)
//   CONFIG  write  the server's package, in pieces of at most 18 bytes: [offset hi][offset lo][data...]
//                  The piece with offset 0xFFFF ("commit") says the package is complete.
//   RESULT  read   the beacon's answer; status BUSY while the package is being checked
// Pieces of 20 bytes fit any Bluetooth link, so this works the same on every laptop and phone.
//
// IN SIMPLE WORDS
//   Bluetooth calls these functions from its own task. They only copy bytes; the real work (checking the package,
//   saving, setting the clock) happens in loop(), through takePackage() and setResult().
//   Each connection gets a new nonce, and so does each package, so nothing recorded earlier can be replayed.
//   A connection is closed after 2 minutes, so nobody can keep the beacon busy.
namespace blesetup {

// Must match dashboard/src/lib/bluetooth.ts.
constexpr const char* kServiceUuid = "f77c5826-16a3-4147-9904-d58b2b9f0cdb";
constexpr const char* kInfoUuid = "ce678cf8-e8b7-4116-af00-e2b78e16166c";
constexpr const char* kConfigUuid = "9fd7ddf9-a56a-42da-b39a-8d529820382f";
constexpr const char* kResultUuid = "1b630dfc-9ea6-4c5f-813c-026cbe9c27a5";

// The service UUID as sent in advertisements (16 bytes, least significant byte first).
void serviceUuidLE(uint8_t out[16]);

struct Hooks {
  void (*fillInfo)(beaconsync::InfoFields& f);  // called from the Bluetooth task: only read state
};

// Call after advertiser::begin() (which starts Bluetooth).
void begin(const beaconsync::Identity* id, Hooks hooks);
bool connected();

// loop(): true when the dashboard has sent a whole package. nonce = the one it must have been made for.
bool takePackage(uint8_t* pkg, size_t maxLen, size_t* len, uint8_t nonce[beaconsync::kNonceLen]);
void setResult(const uint8_t result[beaconsync::kResultLen]);
void newNonce();

// loop(): closes a connection open too long. Returns true once after each connect or disconnect, so the caller
// rebuilds its advertising (connectable only while nobody is connected).
bool poll(uint32_t nowMs);

}  // namespace blesetup
