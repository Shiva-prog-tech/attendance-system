#include "rtc_ds3231.h"

#include <Wire.h>

namespace {

constexpr uint8_t kAddress = 0x68;
constexpr uint8_t kRegSeconds = 0x00;
constexpr uint8_t kRegStatus = 0x0F;
constexpr uint8_t kOscillatorStopped = 0x80;
constexpr time_t kMinValidTime = 1700000000;  // 2023-11-14

bool found = false;

uint8_t fromBcd(uint8_t v) { return static_cast<uint8_t>((v >> 4) * 10 + (v & 0x0F)); }
uint8_t toBcd(int v) { return static_cast<uint8_t>(((v / 10) << 4) | (v % 10)); }

// Days since 1970-01-01 for a civil date (H. Hinnant's algorithm), so no time zone setting is involved.
long daysFromCivil(int y, int m, int d) {
  y -= m <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const int yoe = y - era * 400;
  const int doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
  const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return static_cast<long>(era) * 146097 + doe - 719468;
}

bool readRegs(uint8_t reg, uint8_t* out, size_t n) {
  Wire.beginTransmission(kAddress);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(kAddress, static_cast<uint8_t>(n)) != n) return false;
  for (size_t i = 0; i < n; i++) out[i] = static_cast<uint8_t>(Wire.read());
  return true;
}

bool writeRegs(uint8_t reg, const uint8_t* data, size_t n) {
  Wire.beginTransmission(kAddress);
  Wire.write(reg);
  Wire.write(data, n);
  return Wire.endTransmission() == 0;
}

}  // namespace

namespace rtc {

bool begin(int sdaPin, int sclPin) {
  Wire.begin(sdaPin, sclPin, 100000);
  Wire.beginTransmission(kAddress);
  found = Wire.endTransmission() == 0;
  return found;
}

bool present() { return found; }

bool read(time_t* out) {
  if (!found) return false;
  uint8_t status = 0;
  uint8_t r[7];
  if (!readRegs(kRegStatus, &status, 1) || (status & kOscillatorStopped) != 0) return false;
  if (!readRegs(kRegSeconds, r, sizeof r)) return false;
  const int sec = fromBcd(r[0] & 0x7F);
  const int min = fromBcd(r[1] & 0x7F);
  const int hour = fromBcd(r[2] & 0x3F);  // written in 24-hour mode
  const int day = fromBcd(r[4] & 0x3F);
  const int month = fromBcd(r[5] & 0x1F);
  const int year = 2000 + fromBcd(r[6]);
  if (sec > 59 || min > 59 || hour > 23 || day < 1 || day > 31 || month < 1 || month > 12) return false;
  const time_t t = static_cast<time_t>(daysFromCivil(year, month, day) * 86400L + hour * 3600L + min * 60L + sec);
  if (t <= kMinValidTime) return false;
  *out = t;
  return true;
}

bool write(time_t t) {
  if (!found) return false;
  struct tm tm;
  gmtime_r(&t, &tm);
  const uint8_t r[7] = {toBcd(tm.tm_sec),        toBcd(tm.tm_min),     toBcd(tm.tm_hour),           toBcd(tm.tm_wday + 1),
                        toBcd(tm.tm_mday),       toBcd(tm.tm_mon + 1), toBcd((tm.tm_year + 1900) % 100)};
  uint8_t status = 0;
  if (!writeRegs(kRegSeconds, r, sizeof r) || !readRegs(kRegStatus, &status, 1)) return false;
  status &= static_cast<uint8_t>(~kOscillatorStopped);  // the time is valid again
  return writeRegs(kRegStatus, &status, 1);
}

}  // namespace rtc
