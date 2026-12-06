// Host tests: pio test -e native
#include <string.h>
#include <unity.h>

#include "ibeacon_frame.h"
#include "rotating_code.h"
#include "vectors.h"

void setUp() {}
void tearDown() {}

static void test_shared_vectors() {
  for (const Vector& v : kVectors) {
    uint8_t key[rc::kKeyLen];
    TEST_ASSERT_TRUE_MESSAGE(rc::parseKeyHex(v.keyHex, key), v.name);

    const uint64_t slot = rc::slotFor(v.unixTime);
    TEST_ASSERT_EQUAL_UINT64_MESSAGE(v.slot, slot, v.name);

    uint8_t msg[rc::kMsgLen];
    char msgHex[2 * rc::kMsgLen + 1];
    rc::buildMessage(v.room, slot, msg);
    rc::toHex(msg, sizeof msg, msgHex);
    TEST_ASSERT_EQUAL_STRING_MESSAGE(v.msgHex, msgHex, v.name);

    uint16_t minor = 0;
    TEST_ASSERT_TRUE_MESSAGE(rc::computeMinor(key, v.room, slot, &minor), v.name);
    TEST_ASSERT_EQUAL_UINT16_MESSAGE(v.minor, minor, v.name);

    char fp[9];
    TEST_ASSERT_TRUE_MESSAGE(rc::keyFingerprint(key, fp), v.name);
    TEST_ASSERT_EQUAL_STRING_MESSAGE(v.keyFingerprint, fp, v.name);
  }
}

static void test_parse_key_rejects_bad_input() {
  uint8_t key[rc::kKeyLen];
  memset(key, 0xAA, sizeof key);
  TEST_ASSERT_FALSE(rc::parseKeyHex(nullptr, key));
  TEST_ASSERT_FALSE(rc::parseKeyHex("", key));
  TEST_ASSERT_FALSE(rc::parseKeyHex("00", key));  // too short
  TEST_ASSERT_FALSE(rc::parseKeyHex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f00", key));  // 66
  TEST_ASSERT_FALSE(rc::parseKeyHex("g00102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1", key));   // non-hex
  TEST_ASSERT_EQUAL_HEX8(0xAA, key[0]);  // untouched on failure
  TEST_ASSERT_TRUE(rc::parseKeyHex("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF", key));
  TEST_ASSERT_EQUAL_HEX8(0xFF, key[31]);
}

static void test_ibeacon_frame_layout() {
  // App default campus UUID 5E14B56C-C1CC-4E39-AD27-7569A20C3348, room 4660 (0x1234), minor 25759 (0x649F), -59 dBm.
  const uint8_t uuid[16] = {0x5E, 0x14, 0xB5, 0x6C, 0xC1, 0xCC, 0x4E, 0x39,
                            0xAD, 0x27, 0x75, 0x69, 0xA2, 0x0C, 0x33, 0x48};
  const uint8_t expected[ibeacon::kFrameLen] = {
      0x02, 0x01, 0x06, 0x1A, 0xFF, 0x4C, 0x00, 0x02, 0x15,                          // header
      0x5E, 0x14, 0xB5, 0x6C, 0xC1, 0xCC, 0x4E, 0x39, 0xAD, 0x27, 0x75, 0x69, 0xA2,  // UUID
      0x0C, 0x33, 0x48,                                                              //
      0x12, 0x34,                                                                    // major
      0x64, 0x9F,                                                                    // minor
      0xC5,                                                                          // -59
  };
  uint8_t frame[ibeacon::kFrameLen];
  ibeacon::buildFrame(uuid, 4660, 25759, -59, frame);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(expected, frame, ibeacon::kFrameLen);
  TEST_ASSERT_EQUAL_UINT8(ibeacon::kFrameLen - 4, frame[3]);  // AD length covers type + 25 bytes of data
}

static void test_u64_text_round_trip() {
  char buf[21];
  rc::u64ToDec(0, buf);
  TEST_ASSERT_EQUAL_STRING("0", buf);
  rc::u64ToDec(UINT64_C(4294967296), buf);  // first slot that needs > 32 bits
  TEST_ASSERT_EQUAL_STRING("4294967296", buf);
  rc::u64ToDec(UINT64_MAX, buf);
  TEST_ASSERT_EQUAL_STRING("18446744073709551615", buf);

  uint64_t v = 0;
  TEST_ASSERT_TRUE(rc::parseU64("1796441400", &v));
  TEST_ASSERT_EQUAL_UINT64(UINT64_C(1796441400), v);
  TEST_ASSERT_TRUE(rc::parseU64("18446744073709551615", &v));
  TEST_ASSERT_FALSE(rc::parseU64("18446744073709551616", &v));  // overflow
  TEST_ASSERT_FALSE(rc::parseU64("-1", &v));
  TEST_ASSERT_FALSE(rc::parseU64("12 ", &v));
  TEST_ASSERT_FALSE(rc::parseU64("", &v));
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_shared_vectors);
  RUN_TEST(test_parse_key_rejects_bad_input);
  RUN_TEST(test_ibeacon_frame_layout);
  RUN_TEST(test_u64_text_round_trip);
  return UNITY_END();
}
