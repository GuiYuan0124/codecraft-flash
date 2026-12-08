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

/**
 * 有 variants 的板型缺省变体：优先 gx（SenseCAP Indicator 产品默认），否则取列表第一项。
 * variants 为空时返回 undefined（如 Sticky，不要求 variant）。
 */
export function defaultBoardVariant(profile: {variants: readonly string[]}): string | undefined {
  if (!profile.variants.length) return undefined;
  if ((profile.variants as readonly string[]).includes('gx')) return 'gx';
  return profile.variants[0];
}

/**
 * 解析 board variant：显式传入须合法；缺省时用 defaultBoardVariant，避免 Indicator Muse
 * 等路径因 flashSegments 未带 variant 而必然 prepare 失败。
 */
export function resolveBoardVariant(profile: EspProfile, requested?: string): string | undefined {
  if (!profile.variants.length) {
    if (requested !== undefined) throw invalidManifest('Unknown or missing board variant');
    return undefined;
  }
  if (requested !== undefined && requested !== '') {
    if (!(profile.variants as readonly string[]).includes(requested)) {
      throw invalidManifest('Unknown or missing board variant');
    }
    return requested;
  }
  return defaultBoardVariant(profile);
}
