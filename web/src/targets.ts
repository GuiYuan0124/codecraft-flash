import {invalidManifest} from './errors.js';
import data from './targets-data.js';
export const targets = data;
export type TargetID = typeof targets[number]['id'];
export type TargetProfile = typeof targets[number];
export type EspProfile = Extract<TargetProfile,{driver:'esp-rom'}>;
export function targetProfile(id: string): TargetProfile {
  const profile = targets.find(t => t.id === id);
  if (!profile) throw invalidManifest('Unknown MCU target');
  return profile;
}
export function espProfile(id: string): EspProfile {
  const profile = targetProfile(id);
  if (profile.driver !== 'esp-rom') throw invalidManifest('Target has no ESP ROM adapter');
  return profile;
}
export function resolveDeploymentTarget(id: unknown, sku: unknown): EspProfile {
  const match = data.find(p => p.driver === 'esp-rom' && (p.skus as readonly string[]).includes(String(sku)));
  if (id === undefined && !match) throw invalidManifest('Missing MCU target identity');
  const profile = espProfile(id === undefined ? match!.id : String(id));
  if (sku !== undefined && (typeof sku !== 'string' || !sku || (match && match.id !== profile.id) ||
      (profile.skus.length && !(profile.skus as readonly string[]).includes(sku)))) throw invalidManifest('SKU and MCU target disagree');
  return profile;
}
