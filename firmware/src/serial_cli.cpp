#include "serial_cli.h"

#include "rotating_code.h"
#include "version.h"

namespace {

constexpr size_t kMaxLine = 200;

BeaconConfig* cfg = nullptr;
cli::Hooks hooks{};
String line;

void reply(const char* error) {
  if (error == nullptr) {
    Serial.println("ok");
  } else {
    Serial.print("error: ");
    Serial.println(error);
  }
}

void printHelp() {
  Serial.println(
      "commands:\r\n"
      "  show                      settings (key and password hidden), clock, current slot and minor\r\n"
      "  test <unix_time>          print slot, msg and minor for that time (compare with the server)\r\n"
#ifdef IMS_SERIAL_SETUP
      "  set room <0-65535>        room ID, broadcast as iBeacon major\r\n"
      "  set key <64 hex chars>    room key (never printed)\r\n"
      "  set uuid <uuid>           campus UUID, must match the app\r\n"
      "  set ssid <name>           Wi-Fi network (WPA2-PSK), used only for NTP time\r\n"
      "  set pass <password>       Wi-Fi password (never printed)\r\n"
      "  set ntp <host>            NTP server (default pool.ntp.org)\r\n"
      "  set txpower <dBm>         -12 -9 -6 -3 0 3 6 9\r\n"
      "  set measured <dBm>        RSSI at 1 m, -100..0 (start at -59)\r\n"
      "  settime <unix_time>       bench test without Wi-Fi: set the clock by hand (lost on reboot)\r\n"
#else
      "  (setup is done by Bluetooth: Gates page > Sync on the dashboard)\r\n"
#endif
      "  factory-reset             forget room, key, server and Wi-Fi (same as holding BOOT for 10 s)\r\n"
      "  reboot");
}

#ifdef IMS_SERIAL_SETUP
void handleSet(const String& rest) {
  const int space = rest.indexOf(' ');
  if (space <= 0) {
    reply("usage: set <name> <value>");
    return;
  }
  const String name = rest.substring(0, space);
  String value = rest.substring(space + 1);
  value.trim();

  bool affectsAdvertising = false;
  bool needsReboot = false;
  const char* error = nullptr;

  if (name == "ssid") {
    error = config::setSsid(*cfg, value);
    needsReboot = true;
  } else if (name == "pass") {
    error = config::setPass(*cfg, value);
    needsReboot = true;
  } else if (name == "ntp") {
    error = config::setNtp(*cfg, value);
    needsReboot = true;
  } else if (name == "room") {
    error = config::setRoom(*cfg, value);
    affectsAdvertising = true;
  } else if (name == "key") {
    error = config::setKey(*cfg, value);
    affectsAdvertising = true;
  } else if (name == "uuid") {
    error = config::setUuid(*cfg, value);
    affectsAdvertising = true;
  } else if (name == "txpower") {
    error = config::setTxPower(*cfg, value);
    affectsAdvertising = true;
  } else if (name == "measured") {
    error = config::setMeasured(*cfg, value);
    affectsAdvertising = true;
  } else {
    error = "unknown setting (type 'help')";
  }

  if (error != nullptr) {
    reply(error);
    return;
  }
  if (affectsAdvertising && hooks.advertisingChanged != nullptr) hooks.advertisingChanged();
  Serial.println(needsReboot ? "ok (type 'reboot' to apply)" : "ok");
}

#endif

void handleTest(const String& arg) {
  uint64_t t = 0;
  if (!rc::parseU64(arg.c_str(), &t)) {
    reply("usage: test <unix_time>");
    return;
  }
  if (!cfg->hasRoom || !cfg->hasKey) {
    reply("set room and key first");
    return;
  }
  const uint64_t slot = rc::slotFor(t);
  uint8_t msg[rc::kMsgLen];
  char msgHex[2 * rc::kMsgLen + 1];
  char slotText[21];
  uint16_t minor = 0;
  rc::buildMessage(cfg->room, slot, msg);
  rc::toHex(msg, sizeof msg, msgHex);
  rc::u64ToDec(slot, slotText);
  if (!rc::computeMinor(cfg->key, cfg->room, slot, &minor)) {
    reply("HMAC failed");
    return;
  }
  Serial.printf("slot=%s msg=%s minor=%u\r\n", slotText, msgHex, static_cast<unsigned>(minor));
}

#ifdef IMS_SERIAL_SETUP
void handleSetTime(const String& arg) {
  uint64_t t = 0;
  if (!rc::parseU64(arg.c_str(), &t)) {
    reply("usage: settime <unix_time>   (on a PC: date +%s)");
    return;
  }
  if (hooks.setClock == nullptr || !hooks.setClock(t)) {
    reply("time out of range");
    return;
  }
  reply(nullptr);
}
#endif

// One complete typed line: split it into the command and its argument, then run the matching handler.
void handleLine(String input) {
  input.trim();
  if (input.length() == 0) return;

  const int space = input.indexOf(' ');
  const String cmd = space < 0 ? input : input.substring(0, space);
  String arg = space < 0 ? String() : input.substring(space + 1);
  arg.trim();

  if (cmd == "help" || cmd == "?") {
    printHelp();
  } else if (cmd == "show") {
    cli::show();
  } else if (cmd == "test") {
    handleTest(arg);
#ifdef IMS_SERIAL_SETUP
  } else if (cmd == "set") {
    handleSet(arg);
  } else if (cmd == "settime") {
    handleSetTime(arg);
#else
  } else if (cmd == "set" || cmd == "settime") {
    reply("setup over USB is off in this firmware: use Sync on the dashboard's Gates page");
#endif
  } else if (cmd == "factory-reset") {
    if (hooks.factoryReset != nullptr) hooks.factoryReset();
  } else if (cmd == "reboot") {
    Serial.println("rebooting");
    Serial.flush();
    delay(100);
    ESP.restart();
  } else {
    reply("unknown command (type 'help')");
  }
}

}  // namespace

namespace cli {

void begin(BeaconConfig* config, Hooks h) {
  cfg = config;
  hooks = h;
  line.reserve(kMaxLine);
}

// Called from loop(). Reads whatever has arrived on USB, one character at a time:
//   Enter      -> run the line that was typed
//   Backspace  -> remove the last character
//   anything   -> add it to the line and echo it back (key and password echo as *)
void poll() {
  while (Serial.available() > 0) {
    const int c = Serial.read();
    if (c == '\r' || c == '\n') {
      // Terminals send CR, LF or CRLF for Enter: act on the first, ignore the empty second.
      if (line.length() > 0) {
        Serial.print("\r\n");
        handleLine(line);
        line = "";
      }
    } else if (c == 0x08 || c == 0x7f) {  // backspace
      if (line.length() > 0) {
        line.remove(line.length() - 1);
        Serial.print("\b \b");
      }
    } else if (c >= 0x20 && c < 0x7f && line.length() < kMaxLine) {
      line += static_cast<char>(c);
      // Echo what is typed (many serial consoles do not), but mask the key and the Wi-Fi password.
      const bool secret = (line.startsWith("set key ") && line.length() > 8) ||
                          (line.startsWith("set pass ") && line.length() > 9);
      Serial.print(secret ? '*' : static_cast<char>(c));
    }
  }
}

// "show": line 1 = saved settings (key and password only as "set", plus the key fingerprint),
//         line 2 = what is happening now (clock, slot, code, state, Wi-Fi), printed by main.cpp.
void show() {
  char uuid[37];
  config::formatUuid(cfg->uuid, uuid);
  Serial.printf("fw=%s room=", kFirmwareVersion);
  if (cfg->hasRoom) {
    Serial.print(cfg->room);
  } else {
    Serial.print("not-set");
  }
  Serial.printf(" uuid=%s txpower=%d measured=%d ssid=%s pass=%s ntp=%s key=%s key_fp=", uuid,
                static_cast<int>(cfg->txPower), static_cast<int>(cfg->measured),
                cfg->ssid.length() > 0 ? cfg->ssid.c_str() : "not-set", cfg->pass.length() > 0 ? "set" : "not-set",
                cfg->ntp.c_str(), cfg->hasKey ? "set" : "not-set");
  char fp[9];
  Serial.print(cfg->hasKey && rc::keyFingerprint(cfg->key, fp) ? fp : "-");
  uint8_t serverFp[4];
  if (cfg->claimed && beaconsync::fingerprint4(cfg->serverKey, sizeof cfg->serverKey, serverFp)) {
    Serial.printf(" server=%02x%02x%02x%02x\r\n", serverFp[0], serverFp[1], serverFp[2], serverFp[3]);
  } else {
    Serial.println(" server=not-claimed");
  }
  if (hooks.printRuntime != nullptr) hooks.printRuntime(Serial);
}

}  // namespace cli
