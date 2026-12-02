import {hostFailure} from './errors.js';
const owners = new WeakSet<SerialPort>();
export function claim(port: SerialPort) {
  if (owners.has(port)) throw hostFailure('transport.busy','connect','Port already in use');
  owners.add(port);
}
export function release(port: SerialPort) { owners.delete(port); }
