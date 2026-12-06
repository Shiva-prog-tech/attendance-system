#pragma once

#include <stddef.h>
#include <stdint.h>

// The rotating code (docs/03 §4). Must match tools/rotating-code/rotatingCode.mjs and the server:
//   slot  = floor(unix_seconds / 30)
//   msg   = room_id (u16 BE) || slot (u64 BE)          10 bytes
//   minor = HMAC-SHA256(room_key, msg)[0..2] as u16 BE
namespace rc {

constexpr uint64_t kSlotSeconds = 30;
constexpr size_t kKeyLen = 32;
constexpr size_t kMsgLen = 10;

inline uint64_t slotFor(uint64_t unixSeconds) { return unixSeconds / kSlotSeconds; }

void buildMessage(uint16_t roomId, uint64_t slot, uint8_t out[kMsgLen]);

// Returns false only if the crypto library fails.
bool computeMinor(const uint8_t key[kKeyLen], uint16_t roomId, uint64_t slot, uint16_t* minor);

// First 8 hex chars of SHA-256(key bytes), lower case. out: 9 bytes incl. NUL. Equals the server's keyFingerprint.
bool keyFingerprint(const uint8_t key[kKeyLen], char out[9]);

// Exactly 64 hex characters (either case) -> 32 bytes. Returns false on any other input.
bool parseKeyHex(const char* hex, uint8_t out[kKeyLen]);

// Lower-case hex. out must hold 2 * len + 1 bytes.
void toHex(const uint8_t* data, size_t len, char* out);

// Decimal text of a uint64 (printf's %llu is not reliable on every libc). out: 21 bytes.
void u64ToDec(uint64_t v, char out[21]);

// Strict decimal parse: digits only, no sign or spaces, must fit in uint64.
bool parseU64(const char* s, uint64_t* out);

}  // namespace rc
