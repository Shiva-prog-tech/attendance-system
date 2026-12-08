#pragma once

#include <stddef.h>
#include <stdint.h>

// Bluetooth "Sync" from the dashboard (docs/03 §6). Same byte layouts as server/src/lib/beaconSync.ts.
// Pure code (no Bluetooth, no flash), so it runs in the host tests against docs/sync-test-vectors.json.
//
// IN SIMPLE WORDS
//   The dashboard connects over Bluetooth but only carries messages; it never sees the room key.
//   1. INFO     the beacon says who it is (device ID, public key), its state, and a fresh random number (nonce)
//   2. PACKAGE  the server's answer: room, room key, exact time, ... locked so only this beacon can open it
//               and signed so the beacon knows it really comes from the server it trusts
//   3. RESULT   the beacon says "done, my key fingerprint is ..." with a MAC only this beacon could make
//   A beacon that was never synced trusts the first server that syncs it ("claim"). From then on it accepts
//   packages from that server only, until someone holds its BOOT button for 10 seconds (factory reset).
//
// PACKAGE layout (305 bytes):
//   0 version=1 | 1 device id (6) | 7 nonce (16) | 23 server public key (65) | 88 ephemeral public key (65)
//   153 iv (12) | 165 ciphertext (60) | 225 GCM tag (16) | 241 ECDSA signature r||s (64) over bytes 0..240
// Settings inside the ciphertext (60 bytes):
//   0 room u16 BE | 2 room key (32) | 34 unix time in ms u64 BE | 42 campus uuid (16) | 58 tx power i8 | 59 measured i8
// Keys: shared = ECDH(beacon key, ephemeral key); 64 bytes = HKDF-SHA256(salt=nonce, ikm=shared, "ims-beacon-sync-v1")
//       -> AES-256-GCM key (first 32, additional data = bytes 0..164) and RESULT MAC key (last 32)
namespace beaconsync {

constexpr size_t kInfoLen = 128;
constexpr size_t kPackageLen = 305;
constexpr size_t kResultLen = 64;
constexpr size_t kNonceLen = 16;
constexpr size_t kPublicKeyLen = 65;
constexpr size_t kDeviceIdLen = 6;

enum class Status : uint8_t {
  IDLE = 0,             // nothing received yet
  BUSY = 1,             // package received, being checked
  OK = 2,               // saved; the beacon broadcasts with the new settings
  BAD_FORMAT = 16,      // wrong length or version, or the pieces arrived out of order
  WRONG_DEVICE = 17,    // made for another beacon
  STALE_NONCE = 18,     // made for an earlier connection: read INFO again and ask the server for a new one
  WRONG_SERVER = 19,    // this beacon belongs to another server (factory reset to move it)
  BAD_SIGNATURE = 20,   // not signed by that server, or changed on the way
  DECRYPT_FAILED = 21,  // could not be unlocked with this beacon's key
  BAD_VALUES = 22,      // a setting is out of range (tx power, measured power or time)
  SAVE_FAILED = 23,     // flash write failed
};
const char* statusName(Status s);

enum class BeaconState : uint8_t { NEEDS_SYNC = 0, WAITING_FOR_TIME = 1, ADVERTISING = 2 };
enum class ClockSource : uint8_t { NONE = 0, NTP = 1, MANUAL = 2, SYNC = 3, RTC = 4 };

// This board's identity: factory MAC address and the key pair made on its first boot (device_identity.cpp).
struct Identity {
  uint8_t deviceId[kDeviceIdLen];
  uint8_t privateKey[32];
  uint8_t publicKey[kPublicKeyLen];
};

// The settings a package carries, after they have been checked and unlocked.
struct Settings {
  uint16_t room;
  uint8_t key[32];
  uint64_t unixMs;
  uint8_t uuid[16];
  int8_t txPower;
  int8_t measured;
};

struct Opened {
  Settings settings;
  uint8_t serverKey[kPublicKeyLen];  // the server that signed it (stored on the first sync: the "claim")
  uint8_t macKey[32];                // signs the RESULT
};

// Checks and unlocks a package. claimedServerKey: the server this beacon trusts, or nullptr if never synced.
// Checks in this order: format, device, nonce, server, signature, decryption, values. Only OK fills out.
Status openPackage(const uint8_t* pkg, size_t len, const Identity& id, const uint8_t nonce[kNonceLen],
                   const uint8_t* claimedServerKey, Opened* out);

struct InfoFields {
  BeaconState state;
  bool hasRoom, hasKey, clockValid, claimed, rtcPresent, wifiConfigured;
  ClockSource clockSource;
  uint16_t room;
  uint8_t keyFp[4];        // zeros if no key
  uint64_t unixMs;         // 0 if the clock is not set
  uint8_t serverKeyFp[4];  // zeros if not claimed
  uint32_t uptimeSeconds;
  int8_t txPower, measured;
  const char* firmware;    // at most 12 characters are sent
};

// INFO layout (128 bytes):
//   0 version=1 | 1 device id (6) | 7 state | 8 flags (bit0 room, 1 key, 2 clock valid, 3 claimed, 4 rtc, 5 wifi)
//   9 clock source | 10 room u16 BE | 12 key fingerprint (4) | 16 unix ms u64 BE | 24 nonce (16)
//   40 public key (65) | 105 server key fingerprint (4) | 109 uptime s u32 BE | 113 tx power | 114 measured
//   115 firmware version (13, NUL padded)
void buildInfo(const Identity& id, const InfoFields& f, const uint8_t nonce[kNonceLen], uint8_t out[kInfoLen]);

// RESULT layout (64 bytes):
//   0 version=1 | 1 status | 2 nonce (16) | 18 room u16 BE | 20 key fingerprint (4) | 24 unix ms u64 BE
//   32 HMAC-SHA256(macKey, bytes 0..31), zeros unless OK
void buildResult(Status status, const uint8_t nonce[kNonceLen], uint16_t room, const uint8_t keyFp[4], uint64_t unixMs,
                 const uint8_t* macKey, uint8_t out[kResultLen]);

// First 4 bytes of SHA-256(data): shown on the dashboard as 8 hex characters.
bool fingerprint4(const uint8_t* data, size_t len, uint8_t out[4]);

bool isValidTxPower(int dBm);

// Overwrites secrets in memory so they do not linger after use.
void wipe(void* p, size_t n);

}  // namespace beaconsync
