import { runCore, type FlashProgress } from './esp-rom.js';
import { FlashError, hostFailure } from './errors.js';
import { withOperationLog, type FlashLogEvent } from './log.js';

export type ArduinoTarget =
  'arduino/wio-terminal' | 'arduino/grove-beginner-kit';
export interface ArduinoImage {
  target: ArduinoTarget;
  chip: string;
  format: 'bin' | 'ihex';
  sha256: string;
  fileBytes: number;
  firmwareBytes: number;
  address: number;
  blockBytes: number;
  status: 'validated' | 'verified';
  backend: 'rust-wasm';
}
export interface ArduinoResult extends ArduinoImage {
  status: 'verified';
  programmedBytes: number;
  verifiedBytes: number;
  connectMs: number;
  writeMs: number;
  verifyMs: number;
  elapsedMs: number;
  portSelectionMs: number;
}
export interface ArduinoOptions {
  signal?: AbortSignal;
  workerURL?: URL;
  onProgress?: (event: FlashProgress) => void;
  onLog?: (event: FlashLogEvent) => void;
  /** Resolve with the same Wio Terminal's bootloader port, selected in a fresh user gesture. */
  onBootloaderPort?: (select: () => Promise<SerialPort>) => Promise<SerialPort>;
}
const wioBoot = { usbVendorId: 0x2886, usbProductId: 0x002d };
const wioApp = { usbVendorId: 0x2886, usbProductId: 0x802d };
async function selectPort(filters?: SerialPortFilter[]): Promise<SerialPort> {
  if (!globalThis.navigator?.serial)
    throw hostFailure(
      'transport.unavailable',
      'connect',
      'Web Serial requires Chrome on HTTPS or localhost'
    );
  try {
    return await navigator.serial.requestPort(filters ? { filters } : {});
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'NotFoundError')
      throw hostFailure(
        'operation.cancelled',
        'connect',
        'No serial port selected',
        cause
      );
    throw hostFailure(
      'transport.open_failed',
      'connect',
      'Could not select the serial port',
      cause
    );
  }
}
export async function requestArduinoPort(
  target: ArduinoTarget
): Promise<SerialPort> {
  if (target === 'arduino/wio-terminal') return selectPort([wioBoot, wioApp]);
  if (target === 'arduino/grove-beginner-kit') return selectPort();
  throw hostFailure('request.invalid', 'prepare', 'Unknown Arduino target');
}
async function selectBootloader(
  callback: NonNullable<ArduinoOptions['onBootloaderPort']>,
  signal?: AbortSignal
): Promise<SerialPort> {
  const cancelled = () =>
    hostFailure(
      'operation.cancelled',
      'connect',
      'Bootloader port selection cancelled'
    );
  if (signal?.aborted) throw cancelled();
  let abort: (() => void) | undefined;
  const waiting = new Promise<never>((_, reject) => {
    abort = () => reject(cancelled());
    signal?.addEventListener('abort', abort, { once: true });
  });
  try {
    const port = callback(() => {
      if (signal?.aborted) return Promise.reject(cancelled());
      return selectPort([wioBoot]);
    });
    return await Promise.race([waiting, port]);
  } catch (cause) {
    if (signal?.aborted) throw cancelled();
    if (cause instanceof FlashError) throw cause;
    throw hostFailure(
      'arduino.reselect',
      'connect',
      'Bootloader port selection interrupted',
      cause
    );
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
  }
}
export function inspectArduino(
  target: ArduinoTarget,
  image: Uint8Array,
  opts: Pick<ArduinoOptions, 'workerURL' | 'signal'> = {}
): Promise<ArduinoImage> {
  return runCore(
    undefined,
    { op: 'arduino-inspect', port: 'offline', target },
    image,
    opts
  );
}
export function flashArduino(
  port: SerialPort,
  target: ArduinoTarget,
  image: Uint8Array,
  opts: ArduinoOptions = {}
): Promise<ArduinoResult> {
  return withOperationLog(
    'arduino.flash',
    opts.onLog,
    opts.signal,
    async (emit) => {
      const started = performance.now(),
        info = port.getInfo();
      let portSelectionMs = 0;
      const request = { op: 'arduino-flash', port: 'web-serial', target };
      if (
        target === 'arduino/wio-terminal' &&
        info.usbVendorId === wioApp.usbVendorId &&
        info.usbProductId === wioApp.usbProductId
      ) {
        if (!opts.onBootloaderPort)
          throw hostFailure(
            'arduino.reselect',
            'connect',
            'Use the bootloader port or provide onBootloaderPort'
          );
        // Snapshot the file before releasing the application port.
        image = Uint8Array.from(image);
        await runCore(
          port,
          { ...request, op: 'arduino-touch' },
          image,
          opts,
          emit
        );
        if (opts.signal?.aborted)
          throw hostFailure(
            'operation.cancelled',
            'connect',
            'Operation cancelled'
          );
        const selectionStart = performance.now();
        port = await selectBootloader(opts.onBootloaderPort, opts.signal);
        portSelectionMs = performance.now() - selectionStart;
        const next = port.getInfo();
        if (
          next.usbVendorId !== wioBoot.usbVendorId ||
          next.usbProductId !== wioBoot.usbProductId
        )
          throw hostFailure(
            'transport.bridge_mismatch',
            'connect',
            'Select the Wio Terminal bootloader port'
          );
      }
      const result = await runCore<ArduinoResult>(
        port,
        request,
        image,
        opts,
        emit
      );
      return {
        ...result,
        elapsedMs: Math.round(performance.now() - started - portSelectionMs),
        portSelectionMs: Math.round(portSelectionMs)
      };
    }
  );
}
