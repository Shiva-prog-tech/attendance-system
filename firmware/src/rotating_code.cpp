#include "rotating_code.h"

#include <string.h>

#include "crypto.h"

namespace rc {

// The 10 bytes that get signed: room number (2 bytes) then slot number (8 bytes), biggest byte first.
void buildMessage(uint16_t roomId, uint64_t slot, uint8_t out[kMsgLen]) {
  out[0] = static_cast<uint8_t>(roomId >> 8);
  out[1] = static_cast<uint8_t>(roomId);
  for (int i = 0; i < 8; i++) {
    out[2 + i] = static_cast<uint8_t>(slot >> (56 - 8 * i));
  }
}

// The code for one room and one 30-second slot.
bool computeMinor(const uint8_t key[kKeyLen], uint16_t roomId, uint64_t slot, uint16_t* minor) {
  uint8_t msg[kMsgLen];
  uint8_t mac[32];
  buildMessage(roomId, slot, msg);                                          // 1. room + slot -> 10 bytes
  if (!crypto::hmacSha256(key, kKeyLen, msg, kMsgLen, mac)) return false;   // 2. sign them with the secret key
  *minor = static_cast<uint16_t>((mac[0] << 8) | mac[1]);                   // 3. first 2 bytes = the code
  memset(mac, 0, sizeof mac);                                               //    wipe the rest from memory
  return true;
}

// A short "fingerprint" of the key (first 8 hex characters of its SHA-256). "show" prints it so a person can
// check the board and the dashboard hold the same key without ever showing the key itself.
bool keyFingerprint(const uint8_t key[kKeyLen], char out[9]) {
  uint8_t digest[32];
  if (!crypto::sha256(key, kKeyLen, digest)) return false;
  toHex(digest, 4, out);
  return true;
}

static int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

bool parseKeyHex(const char* hex, uint8_t out[kKeyLen]) {
  if (hex == nullptr || strlen(hex) != 2 * kKeyLen) return false;
  uint8_t tmp[kKeyLen];
  for (size_t i = 0; i < kKeyLen; i++) {
    int hi = hexValue(hex[2 * i]);
    int lo = hexValue(hex[2 * i + 1]);
    if (hi < 0 || lo < 0) return false;
    tmp[i] = static_cast<uint8_t>((hi << 4) | lo);
  }
  memcpy(out, tmp, kKeyLen);
  memset(tmp, 0, sizeof tmp);
  return true;
}

void toHex(const uint8_t* data, size_t len, char* out) {
  static const char digits[] = "0123456789abcdef";
  for (size_t i = 0; i < len; i++) {
    out[2 * i] = digits[data[i] >> 4];
    out[2 * i + 1] = digits[data[i] & 0x0f];
  }
  out[2 * len] = '\0';
}

void u64ToDec(uint64_t v, char out[21]) {
  char tmp[21];
  size_t n = 0;
  do {
    tmp[n++] = static_cast<char>('0' + v % 10);
    v /= 10;
  } while (v != 0);
  for (size_t i = 0; i < n; i++) out[i] = tmp[n - 1 - i];
  out[n] = '\0';
}

bool parseU64(const char* s, uint64_t* out) {
  if (s == nullptr || *s == '\0') return false;
  uint64_t v = 0;
  for (const char* p = s; *p != '\0'; p++) {
    if (*p < '0' || *p > '9') return false;
    const uint64_t digit = static_cast<uint64_t>(*p - '0');
    if (v > (UINT64_MAX - digit) / 10) return false;  // overflow
    v = v * 10 + digit;
  }
  *out = v;
  return true;
}

}  // namespace rc
