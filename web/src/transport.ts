import {espProfile, type EspProfile} from './targets.js';

export function matchesPort(profile: EspProfile, port: SerialPort): boolean {
  if (!('usb' in profile)) return true;
  const info = port.getInfo();
  return info.usbVendorId === profile.usb.usbVendorId && info.usbProductId === profile.usb.usbProductId;
}
export async function grantedPorts(target: string) {
  const profile = espProfile(target);
  return (await navigator.serial.getPorts()).filter(p => matchesPort(profile,p));
}
export function requestPort(target: string) {
  const profile = espProfile(target);
  return navigator.serial.requestPort('usb' in profile ? {filters:[profile.usb]} : {});
}
// Keep the rc.1 public helpers for existing callers.
export async function grantedWatcherPort() {
  const ports = await grantedPorts('esp-idf/sensecap-watcher');
  return ports.length === 1 ? ports[0] : undefined;
}
export function requestWatcherPort() { return requestPort('esp-idf/sensecap-watcher'); }
