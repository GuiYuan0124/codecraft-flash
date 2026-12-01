const owners = new WeakSet<SerialPort>();
export function claim(port: SerialPort) {
  if (owners.has(port)) throw Error('Port already in use');
  owners.add(port);
}
export function release(port: SerialPort) { owners.delete(port); }
