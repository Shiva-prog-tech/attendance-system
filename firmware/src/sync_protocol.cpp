#include "sync_protocol.h"

#include <string.h>

#include "crypto.h"

namespace {

constexpr uint8_t kVersion = 1;
constexpr char kHkdfInfo[] = "ims-beacon-sync-v1";
constexpr uint64_t kMinValidMs = 1700000000ULL * 1000;  // 2023-11-14
constexpr uint64_t kMaxValidMs = 0x7FFFFFFFULL * 1000;  // time_t is 32-bit in this SDK: 2038

// Byte offsets inside PACKAGE (see sync_protocol.h).
constexpr size_t kOffDeviceId = 1;
constexpr size_t kOffNonce = 7;
constexpr size_t kOffServerKey = 23;
constexpr size_t kOffEphemeralKey = 88;
constexpr size_t kOffIv = 153;
constexpr size_t kOffCiphertext = 165;
constexpr size_t kOffTag = 225;
constexpr size_t kOffSignature = 241;
constexpr size_t kPlainLen = 60;

uint16_t readU16(const uint8_t* p) { return static_cast<uint16_t>((p[0] << 8) | p[1]); }

uint64_t readU64(const uint8_t* p) {
  uint64_t v = 0;
  for (int i = 0; i < 8; i++) v = (v << 8) | p[i];
  return v;
}

void writeU16(uint8_t* p, uint16_t v) {
  p[0] = static_cast<uint8_t>(v >> 8);
  p[1] = static_cast<uint8_t>(v);
}

void writeU32(uint8_t* p, uint32_t v) {
  for (int i = 3; i >= 0; i--, v >>= 8) p[i] = static_cast<uint8_t>(v);
}

void writeU64(uint8_t* p, uint64_t v) {
  for (int i = 7; i >= 0; i--, v >>= 8) p[i] = static_cast<uint8_t>(v);
}

// Compares without stopping at the first difference.
bool equalBytes(const uint8_t* a, const uint8_t* b, size_t n) {
  uint8_t diff = 0;
  for (size_t i = 0; i < n; i++) diff |= a[i] ^ b[i];
  return diff == 0;
}

}  // namespace

namespace beaconsync {

const char* statusName(Status s) {
  switch (s) {
    case Status::IDLE: return "idle";
    case Status::BUSY: return "busy";
    case Status::OK: return "ok";
    case Status::BAD_FORMAT: return "bad_format";
    case Status::WRONG_DEVICE: return "wrong_device";
    case Status::STALE_NONCE: return "stale_nonce";
    case Status::WRONG_SERVER: return "wrong_server";
    case Status::BAD_SIGNATURE: return "bad_signature";
    case Status::DECRYPT_FAILED: return "decrypt_failed";
    case Status::BAD_VALUES: return "bad_values";
    case Status::SAVE_FAILED: return "save_failed";
  }
  return "?";
}

bool isValidTxPower(int dBm) {
  return dBm == -12 || dBm == -9 || dBm == -6 || dBm == -3 || dBm == 0 || dBm == 3 || dBm == 6 || dBm == 9;
}

void wipe(void* p, size_t n) {
  volatile uint8_t* b = static_cast<volatile uint8_t*>(p);
  while (n--) *b++ = 0;
}

bool fingerprint4(const uint8_t* data, size_t len, uint8_t out[4]) {
  uint8_t hash[32];
  if (!crypto::sha256(data, len, hash)) return false;
  memcpy(out, hash, 4);
  return true;
}

Status openPackage(const uint8_t* pkg, size_t len, const Identity& id, const uint8_t nonce[kNonceLen],
                   const uint8_t* claimedServerKey, Opened* out) {
  // 1. Shape, then "is it for me, for this connection, from my server?" (cheap checks before any crypto).
  if (pkg == nullptr || len != kPackageLen || pkg[0] != kVersion) return Status::BAD_FORMAT;
  if (!equalBytes(pkg + kOffDeviceId, id.deviceId, kDeviceIdLen)) return Status::WRONG_DEVICE;
  if (!equalBytes(pkg + kOffNonce, nonce, kNonceLen)) return Status::STALE_NONCE;
  const uint8_t* serverKey = pkg + kOffServerKey;
  if (claimedServerKey != nullptr && !equalBytes(serverKey, claimedServerKey, kPublicKeyLen)) return Status::WRONG_SERVER;

  // 2. Signed by that server, and not one bit changed since?
  if (!crypto::p256VerifySha256(serverKey, pkg, kOffSignature, pkg + kOffSignature)) return Status::BAD_SIGNATURE;

  // 3. Unlock: shared secret -> keys -> AES-GCM.
  uint8_t shared[32];
  uint8_t keys[64];
  uint8_t plain[kPlainLen];
  bool unlocked = crypto::p256Ecdh(id.privateKey, pkg + kOffEphemeralKey, shared) &&
                  crypto::hkdfSha256(nonce, kNonceLen, shared, sizeof shared, reinterpret_cast<const uint8_t*>(kHkdfInfo),
                                     sizeof kHkdfInfo - 1, keys, sizeof keys) &&
                  crypto::aes256GcmDecrypt(keys, pkg + kOffIv, pkg, kOffCiphertext, pkg + kOffCiphertext, kPlainLen,
                                           pkg + kOffTag, plain);
  wipe(shared, sizeof shared);
  if (!unlocked) {
    wipe(keys, sizeof keys);
    wipe(plain, sizeof plain);
    return Status::DECRYPT_FAILED;
  }

  // 4. Values in range?
  Settings s;
  s.room = readU16(plain);
  memcpy(s.key, plain + 2, sizeof s.key);
  s.unixMs = readU64(plain + 34);
  memcpy(s.uuid, plain + 42, sizeof s.uuid);
  s.txPower = static_cast<int8_t>(plain[58]);
  s.measured = static_cast<int8_t>(plain[59]);
  wipe(plain, sizeof plain);
  const bool valuesOk = isValidTxPower(s.txPower) && s.measured >= -100 && s.measured <= 0 && s.unixMs > kMinValidMs &&
                        s.unixMs <= kMaxValidMs;
  if (!valuesOk) {
    wipe(&s, sizeof s);
    wipe(keys, sizeof keys);
    return Status::BAD_VALUES;
  }

  out->settings = s;
  memcpy(out->serverKey, serverKey, kPublicKeyLen);
  memcpy(out->macKey, keys + 32, 32);
  wipe(&s, sizeof s);
  wipe(keys, sizeof keys);
  return Status::OK;
}

void buildInfo(const Identity& id, const InfoFields& f, const uint8_t nonce[kNonceLen], uint8_t out[kInfoLen]) {
  memset(out, 0, kInfoLen);
  out[0] = kVersion;
  memcpy(out + 1, id.deviceId, kDeviceIdLen);
  out[7] = static_cast<uint8_t>(f.state);
  out[8] = (f.hasRoom ? 1 : 0) | (f.hasKey ? 2 : 0) | (f.clockValid ? 4 : 0) | (f.claimed ? 8 : 0) | (f.rtcPresent ? 16 : 0) |
           (f.wifiConfigured ? 32 : 0);
  out[9] = static_cast<uint8_t>(f.clockSource);
  writeU16(out + 10, f.room);
  memcpy(out + 12, f.keyFp, 4);
  writeU64(out + 16, f.unixMs);
  memcpy(out + 24, nonce, kNonceLen);
  memcpy(out + 40, id.publicKey, kPublicKeyLen);
  memcpy(out + 105, f.serverKeyFp, 4);
  writeU32(out + 109, f.uptimeSeconds);
  out[113] = static_cast<uint8_t>(f.txPower);
  out[114] = static_cast<uint8_t>(f.measured);
  if (f.firmware != nullptr) {
    const size_t n = strlen(f.firmware);
    memcpy(out + 115, f.firmware, n < 12 ? n : 12);  // byte 127 stays NUL
  }
}

void buildResult(Status status, const uint8_t nonce[kNonceLen], uint16_t room, const uint8_t keyFp[4], uint64_t unixMs,
                 const uint8_t* macKey, uint8_t out[kResultLen]) {
  memset(out, 0, kResultLen);
  out[0] = kVersion;
  out[1] = static_cast<uint8_t>(status);
  memcpy(out + 2, nonce, kNonceLen);
  writeU16(out + 18, room);
  memcpy(out + 20, keyFp, 4);
  writeU64(out + 24, unixMs);
  if (status == Status::OK && macKey != nullptr) crypto::hmacSha256(macKey, 32, out, 32, out + 32);
}

}  // namespace beaconsync
