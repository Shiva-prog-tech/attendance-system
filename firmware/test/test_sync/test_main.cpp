// Host tests for the Bluetooth sync: pio test -e native
// The packages in sync_vectors.h were made by the server's code (server/src/lib/beaconSync.ts), so passing here
// means the firmware and the server agree byte for byte.
#include <stdio.h>
#include <string.h>
#include <unity.h>

#include "crypto.h"
#include "sync_protocol.h"
#include "sync_vectors.h"

void setUp() {}
void tearDown() {}

static size_t fromHex(const char* hex, uint8_t* out, size_t max) {
  const size_t n = strlen(hex) / 2;
  TEST_ASSERT_TRUE_MESSAGE(n <= max, "hex too long for buffer");
  for (size_t i = 0; i < n; i++) {
    unsigned v = 0;
    sscanf(hex + 2 * i, "%2x", &v);
    out[i] = static_cast<uint8_t>(v);
  }
  return n;
}

static beaconsync::Identity identityWith(const char* deviceIdHex) {
  beaconsync::Identity id;
  fromHex(deviceIdHex, id.deviceId, sizeof id.deviceId);
  fromHex(kBeaconPrivateKeyHex, id.privateKey, sizeof id.privateKey);
  fromHex(kBeaconPublicKeyHex, id.publicKey, sizeof id.publicKey);
  return id;
}

static void test_every_case_gets_the_expected_status() {
  for (const SyncCase& c : kSyncCases) {
    uint8_t pkg[400];
    const size_t len = fromHex(c.packageHex, pkg, sizeof pkg);
    uint8_t nonce[16];
    fromHex(c.nonceHex, nonce, sizeof nonce);
    uint8_t claimed[65];
    const bool isClaimed = c.claimedServerKeyHex[0] != '\0';
    if (isClaimed) fromHex(c.claimedServerKeyHex, claimed, sizeof claimed);
    const beaconsync::Identity id = identityWith(c.deviceIdHex);
    beaconsync::Opened opened;
    const beaconsync::Status got = beaconsync::openPackage(pkg, len, id, nonce, isClaimed ? claimed : nullptr, &opened);
    TEST_ASSERT_EQUAL_STRING_MESSAGE(beaconsync::statusName(c.expected), beaconsync::statusName(got), c.name);
  }
}

static void test_ok_package_unlocks_the_server_settings_and_result_matches() {
  const SyncCase& c = kSyncCases[0];
  uint8_t pkg[400];
  const size_t len = fromHex(c.packageHex, pkg, sizeof pkg);
  uint8_t nonce[16];
  fromHex(kNonceHex, nonce, sizeof nonce);
  const beaconsync::Identity id = identityWith(kDeviceIdHex);
  beaconsync::Opened opened;
  TEST_ASSERT_EQUAL(static_cast<int>(beaconsync::Status::OK), static_cast<int>(beaconsync::openPackage(pkg, len, id, nonce, nullptr, &opened)));

  uint8_t key[32], uuid[16], serverKey[65], macKey[32];
  fromHex(kRoomKeyHex, key, sizeof key);
  fromHex(kUuidHex, uuid, sizeof uuid);
  fromHex(kServerPublicKeyHex, serverKey, sizeof serverKey);
  fromHex(kMacKeyHex, macKey, sizeof macKey);
  TEST_ASSERT_EQUAL_UINT16(kRoom, opened.settings.room);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(key, opened.settings.key, 32);
  TEST_ASSERT_EQUAL_UINT64(kUnixMs, opened.settings.unixMs);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(uuid, opened.settings.uuid, 16);
  TEST_ASSERT_EQUAL_INT8(kTxPower, opened.settings.txPower);
  TEST_ASSERT_EQUAL_INT8(kMeasured, opened.settings.measured);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(serverKey, opened.serverKey, 65);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(macKey, opened.macKey, 32);

  // The reply the server expects, byte for byte (its MAC proves this beacon unlocked the package).
  uint8_t fp[4];
  TEST_ASSERT_TRUE(beaconsync::fingerprint4(opened.settings.key, 32, fp));
  uint8_t result[beaconsync::kResultLen];
  beaconsync::buildResult(beaconsync::Status::OK, nonce, opened.settings.room, fp, opened.settings.unixMs, opened.macKey, result);
  uint8_t expected[beaconsync::kResultLen];
  fromHex(kOkResultHex, expected, sizeof expected);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(expected, result, sizeof expected);
}

static void test_info_matches_the_server_parser() {
  const beaconsync::Identity id = identityWith(kDeviceIdHex);
  uint8_t nonce[16];
  fromHex(kNonceHex, nonce, sizeof nonce);
  uint8_t key[32];
  fromHex(kRoomKeyHex, key, sizeof key);
  beaconsync::InfoFields f{};
  f.state = beaconsync::BeaconState::ADVERTISING;
  f.hasRoom = f.hasKey = f.clockValid = f.claimed = f.rtcPresent = true;
  f.wifiConfigured = false;
  f.clockSource = beaconsync::ClockSource::SYNC;
  f.room = kRoom;
  TEST_ASSERT_TRUE(beaconsync::fingerprint4(key, sizeof key, f.keyFp));
  f.unixMs = kUnixMs;
  fromHex(kServerKeyFingerprintHex, f.serverKeyFp, sizeof f.serverKeyFp);
  f.uptimeSeconds = kInfoUptime;
  f.txPower = kTxPower;
  f.measured = kMeasured;
  f.firmware = kInfoFirmware;
  uint8_t info[beaconsync::kInfoLen];
  beaconsync::buildInfo(id, f, nonce, info);
  uint8_t expected[beaconsync::kInfoLen];
  fromHex(kInfoHex, expected, sizeof expected);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(expected, info, sizeof expected);
}

static void test_hkdf_rfc5869_case_1() {
  // RFC 5869 Appendix A.1
  uint8_t ikm[22];
  memset(ikm, 0x0b, sizeof ikm);
  const uint8_t salt[13] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c};
  const uint8_t info[10] = {0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9};
  uint8_t okm[42];
  TEST_ASSERT_TRUE(crypto::hkdfSha256(salt, sizeof salt, ikm, sizeof ikm, info, sizeof info, okm, sizeof okm));
  uint8_t expected[42];
  fromHex("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865", expected, sizeof expected);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(expected, okm, sizeof okm);
}

static void test_ecdh_rejects_a_point_off_the_curve() {
  const beaconsync::Identity id = identityWith(kDeviceIdHex);
  uint8_t bad[65];
  memcpy(bad, id.publicKey, sizeof bad);
  bad[64] ^= 0x01;  // y no longer matches x
  uint8_t shared[32];
  TEST_ASSERT_FALSE(crypto::p256Ecdh(id.privateKey, bad, shared));
}

static void test_generated_keys_agree() {
  uint8_t a[32], aPub[65], b[32], bPub[65], s1[32], s2[32];
  TEST_ASSERT_TRUE(crypto::p256Generate(a, aPub));
  TEST_ASSERT_TRUE(crypto::p256Generate(b, bPub));
  TEST_ASSERT_TRUE(crypto::p256Ecdh(a, bPub, s1));
  TEST_ASSERT_TRUE(crypto::p256Ecdh(b, aPub, s2));
  TEST_ASSERT_EQUAL_HEX8_ARRAY(s1, s2, 32);
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_every_case_gets_the_expected_status);
  RUN_TEST(test_ok_package_unlocks_the_server_settings_and_result_matches);
  RUN_TEST(test_info_matches_the_server_parser);
  RUN_TEST(test_hkdf_rfc5869_case_1);
  RUN_TEST(test_ecdh_rejects_a_point_off_the_curve);
  RUN_TEST(test_generated_keys_agree);
  return UNITY_END();
}
