// Bluetooth Sync of a gate beacon from this browser (docs/03 §6).
// Works in Chrome and Edge on Windows, macOS, ChromeOS and Android, on https:// or localhost. Not on iPhone browsers
// or Firefox (no Web Bluetooth there).
//
// IN SIMPLE WORDS
//   This page is only the messenger. It reads "who are you" (INFO) from the beacon, hands it to the server, carries
//   the server's sealed package back to the beacon in small pieces, and returns the beacon's answer (RESULT).
//   The room key is inside the sealed package: this page never sees it.
//   UUIDs and byte layouts must match firmware/src/ble_setup.h and server/src/lib/beaconSync.ts.

export const SERVICE_UUID = 'f77c5826-16a3-4147-9904-d58b2b9f0cdb';
const INFO_UUID = 'ce678cf8-e8b7-4116-af00-e2b78e16166c';
const CONFIG_UUID = '9fd7ddf9-a56a-42da-b39a-8d529820382f';
const RESULT_UUID = '1b630dfc-9ea6-4c5f-813c-026cbe9c27a5';
const NAME_PREFIX = 'IMS-';
const PIECE = 18; // + 2 offset bytes = 20, fits every Bluetooth link
const RESULT_TIMEOUT_MS = 15_000;

// --- the few Web Bluetooth types this file uses (not in TypeScript's DOM library) ---
interface BtCharacteristic {
  readValue(): Promise<DataView>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValue(value: BufferSource): Promise<void>;
}
interface BtService {
  getCharacteristic(uuid: string): Promise<BtCharacteristic>;
}
interface BtServer {
  connected: boolean;
  connect(): Promise<BtServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<BtService>;
}
export interface BtDevice {
  id: string;
  name?: string;
  gatt?: BtServer;
}
interface BtNavigator {
  bluetooth?: {
    requestDevice(options: { filters: ({ services: string[] } | { namePrefix: string })[]; optionalServices: string[] }): Promise<BtDevice>;
  };
}

/** Why Sync cannot run here, or 'ok'. */
export function bluetoothSupport(): 'ok' | 'insecure' | 'unsupported' {
  if (!window.isSecureContext) return 'insecure';
  return (navigator as unknown as BtNavigator).bluetooth ? 'ok' : 'unsupported';
}

export class BluetoothError extends Error {
  constructor(
    readonly kind: 'cancelled' | 'unsupported' | 'old-firmware' | 'lost' | 'timeout' | 'failed',
    message: string,
  ) {
    super(message);
  }
}

const errorName = (e: unknown) => (e instanceof Error ? e.name : '');

/**
 * Opens the browser's Bluetooth list (names starting with IMS-). Call it straight from a click: browsers only show
 * the list in direct answer to the user.
 */
export async function pickBeacon(): Promise<BtDevice> {
  const bt = (navigator as unknown as BtNavigator).bluetooth;
  if (!bt) throw new BluetoothError('unsupported', 'This browser cannot use Bluetooth. Open the dashboard in Chrome or Edge.');
  try {
    return await bt.requestDevice({ filters: [{ services: [SERVICE_UUID] }, { namePrefix: NAME_PREFIX }], optionalServices: [SERVICE_UUID] });
  } catch (e) {
    if (errorName(e) === 'NotFoundError') throw new BluetoothError('cancelled', 'No beacon was chosen.');
    if (errorName(e) === 'SecurityError') throw new BluetoothError('unsupported', 'Bluetooth is blocked on this page. Use the https:// address of the dashboard.');
    throw new BluetoothError('failed', `Bluetooth did not start: ${e instanceof Error ? e.message : String(e)}. Is Bluetooth switched on?`);
  }
}

const toHex = (view: DataView) => Array.from(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), (b) => b.toString(16).padStart(2, '0')).join('');

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One beacon, chosen from the list. open() can be called again after the link dropped. */
export class BeaconLink {
  private chars: { info: BtCharacteristic; config: BtCharacteristic; result: BtCharacteristic } | null = null;

  constructor(readonly device: BtDevice) {}

  get name(): string {
    return this.device.name ?? 'the beacon';
  }

  async open(): Promise<void> {
    const gatt = this.device.gatt;
    if (!gatt) throw new BluetoothError('failed', 'This device cannot be connected to.');
    if (gatt.connected && this.chars) return;
    this.chars = null;
    let server: BtServer | null = null;
    for (let attempt = 1; attempt <= 2 && !server; attempt++) {
      try {
        server = await gatt.connect();
      } catch (e) {
        if (attempt === 2) throw new BluetoothError('lost', `Could not connect to ${this.name}. Move closer to it and press Sync again. (${e instanceof Error ? e.message : e})`);
        await sleep(500); // the first try often fails on Windows right after the list closes
      }
    }
    let service: BtService;
    try {
      service = await server!.getPrimaryService(SERVICE_UUID);
    } catch {
      gatt.disconnect();
      throw new BluetoothError('old-firmware', `${this.name} has no Sync service. Its firmware is older than 0.2.0: flash the new firmware once by USB.`);
    }
    this.chars = {
      info: await service.getCharacteristic(INFO_UUID),
      config: await service.getCharacteristic(CONFIG_UUID),
      result: await service.getCharacteristic(RESULT_UUID),
    };
  }

  close(): void {
    this.chars = null;
    if (this.device.gatt?.connected) this.device.gatt.disconnect();
  }

  private need() {
    if (!this.chars) throw new BluetoothError('lost', 'Not connected to the beacon.');
    return this.chars;
  }

  private async guard<T>(what: Promise<T>): Promise<T> {
    try {
      return await what;
    } catch (e) {
      if (e instanceof BluetoothError) throw e;
      this.chars = null;
      throw new BluetoothError('lost', `Lost the Bluetooth connection to ${this.name}. Move closer and press Sync again.`);
    }
  }

  /** INFO as hex, for the server. */
  async readInfo(): Promise<string> {
    return toHex(await this.guard(this.need().info.readValue()));
  }

  /** Sends the server's package in pieces, then "commit". */
  async sendPackage(packageHex: string, onProgress?: (fraction: number) => void): Promise<void> {
    const { config } = this.need();
    const bytes = fromHex(packageHex);
    const write = (piece: Uint8Array<ArrayBuffer>) => this.guard(config.writeValueWithResponse ? config.writeValueWithResponse(piece) : config.writeValue(piece));
    for (let offset = 0; offset < bytes.length; offset += PIECE) {
      const data = bytes.subarray(offset, offset + PIECE);
      const piece = new Uint8Array(new ArrayBuffer(2 + data.length));
      piece[0] = offset >> 8;
      piece[1] = offset & 0xff;
      piece.set(data, 2);
      await write(piece);
      onProgress?.(Math.min(1, (offset + data.length) / bytes.length));
    }
    await write(new Uint8Array([0xff, 0xff]));
  }

  /** Waits for the beacon's answer (status no longer idle or busy) and returns it as hex. */
  async waitResult(): Promise<string> {
    const { result } = this.need();
    const deadline = Date.now() + RESULT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const view = await this.guard(result.readValue());
      const status = view.byteLength >= 2 ? view.getUint8(1) : 0;
      if (status !== 0 && status !== 1) return toHex(view); // 0 idle, 1 busy
      await sleep(250);
    }
    throw new BluetoothError('timeout', `${this.name} did not answer in time. Press Sync again.`);
  }
}
