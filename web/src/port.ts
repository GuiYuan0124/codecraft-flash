import {hostFailure} from './errors.js';
const owners = new WeakSet<SerialPort>();
export function claim(port: SerialPort) {
  if (owners.has(port)) throw hostFailure('transport.busy','connect','Port already in use');
  owners.add(port);
}
export function release(port: SerialPort) { owners.delete(port); }

/**
 * 判断 port.open() 的失败是不是「串口已被占用」。
 *
 * Web Serial 只给 DOMException 名称，不给系统错误码：
 * - InvalidStateError：本页面已经打开过这个口（上一次烧录没关、别的模块占着）。
 * - NetworkError：系统拒绝打开，最常见是别的程序（串口助手、IDE 串口监视器）占着。
 *   设备在选择后被拔掉也会走这里，但概率远低于被占用。
 * 只看异常名称，不解析 message，和 SDK 约定一致。
 *
 * @param cause port.open() 抛出的异常
 * @returns true 表示应报 transport.busy
 */
export function openBusy(cause: unknown): boolean {
  return cause instanceof DOMException && (cause.name === 'InvalidStateError' || cause.name === 'NetworkError');
}
