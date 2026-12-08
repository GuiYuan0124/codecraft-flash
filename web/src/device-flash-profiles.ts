/**
 * 静态设备 Flash 能力表（来自《固件烧录按设备》矩阵）。
 * 供前端查默认应用地址、Muse 段列表、是否支持全量；本轮不做远程能力库查询。
 */

export type MuseSegmentKind =
  | 'bootloader'
  | 'partition-table'
  | 'ota_data_initial'
  | 'phy_init_data'
  | 'application';

export interface MuseSegmentTemplate {
  kind: MuseSegmentKind;
  /** 芯片绝对写入地址 */
  address: number;
}

export interface DeviceFlashProfile {
  /** 产品显示名 */
  name: string;
  /** 代表 SKU（可多值） */
  skus: string[];
  /** 对应 codecraft-flash target id；非 ESP 板可为 null */
  target: string | null;
  /** 未勾 Muse 时地址栏选项 */
  addressOptions: number[];
  /** 未勾 Muse 时默认地址 */
  defaultAddress: number;
  /** 是否 Muse 白名单 */
  museCapable: boolean;
  /** Muse 勾选后的分段模板（不含文件内容） */
  museSegments?: MuseSegmentTemplate[];
  /** 未勾 Muse 时是否展示/默认全量 */
  fullFlash: 'default-on' | 'forced-on' | 'hidden-off' | 'none';
  /** Watcher 出厂多段（应用 @0x110000）主路径尚未接线，仅能力标注 */
  watcherStockSupported?: boolean;
  notesZh?: string;
}

/** Muse 五段：E100x / Indicator */
const MUSE_FIVE: MuseSegmentTemplate[] = [
  {kind: 'bootloader', address: 0x0},
  {kind: 'partition-table', address: 0x10000},
  {kind: 'ota_data_initial', address: 0x17000},
  {kind: 'phy_init_data', address: 0x19000},
  {kind: 'application', address: 0x20000},
];

/** Muse 四段：Watcher / Sticky / XIAO 1.47"（无 phy 文件） */
const MUSE_FOUR: MuseSegmentTemplate[] = [
  {kind: 'bootloader', address: 0x0},
  {kind: 'partition-table', address: 0x10000},
  {kind: 'ota_data_initial', address: 0x1d000},
  {kind: 'application', address: 0x20000},
];

/** E100x 全量补段（站点 hmi-stock）+ 用户应用 @0x90000 */
export const E100X_FULL_FLASH_SEGMENTS: MuseSegmentTemplate[] = [
  {kind: 'bootloader', address: 0x0},
  {kind: 'partition-table', address: 0x8000},
  {kind: 'application', address: 0x90000},
];

/** Watcher 出厂布局（能力表标注；主路径未接） */
export const WATCHER_STOCK_SEGMENTS: MuseSegmentTemplate[] = [
  {kind: 'bootloader', address: 0x0},
  {kind: 'partition-table', address: 0x8000},
  {kind: 'ota_data_initial', address: 0x10d000},
  {kind: 'application', address: 0x110000},
];

export const deviceFlashProfiles: readonly DeviceFlashProfile[] = [
  {
    name: 'reTerminal E1001',
    skus: ['100073581'],
    target: 'esp-idf/reterminal-e1001',
    addressOptions: [0x90000],
    defaultAddress: 0x90000,
    museCapable: true,
    museSegments: MUSE_FIVE,
    fullFlash: 'default-on',
    // address=0x90000 为芯片起始；ranges 须用 BIN 内 0..size，勿把 0x90000 写入 ranges.offset
    notesZh: '未勾 Muse 仅应用区 0x90000；全量=擦盘+出厂引导/分区+应用；ranges 为文件内偏移',
  },
  {
    name: 'reTerminal E1002',
    skus: ['100017057'],
    target: 'esp-idf/reterminal-e1002',
    addressOptions: [0x90000],
    defaultAddress: 0x90000,
    museCapable: true,
    museSegments: MUSE_FIVE,
    fullFlash: 'default-on',
  },
  {
    name: 'SenseCAP Indicator',
    skus: ['114993068'],
    target: 'esp-idf/sensecap-indicator',
    addressOptions: [0x0],
    defaultAddress: 0x0,
    museCapable: true,
    museSegments: MUSE_FIVE,
    fullFlash: 'forced-on',
    // Indicator target 强制 dx/gx；flashSegments 缺省补 gx（见 resolveBoardVariant）
    // 多段用 selected-ranges，@0 boot 不再按厂测 full-image layout 校验
    notesZh: 'Muse/flashSegments 缺省 variant=gx；多段跳过厂测 layout',
  },
  {
    name: 'SenseCAP Watcher',
    skus: ['113991315', '113991275'],
    target: 'esp-idf/sensecap-watcher',
    addressOptions: [0x0],
    defaultAddress: 0x0,
    museCapable: true,
    museSegments: MUSE_FOUR,
    fullFlash: 'hidden-off',
    watcherStockSupported: true,
    notesZh: '出厂多段 @0x110000 能力可查，主路径尚未接线',
  },
  {
    name: 'reTerminal Sticky',
    skus: ['100056818'],
    target: 'esp-idf/reterminal-sticky',
    addressOptions: [0x0],
    defaultAddress: 0x0,
    museCapable: true,
    museSegments: MUSE_FOUR,
    fullFlash: 'forced-on',
  },
  {
    name: 'XIAO 1.47" Touch',
    skus: ['100069905'],
    target: 'esp-idf/xiao-s3-147',
    addressOptions: [0x0],
    defaultAddress: 0x0,
    museCapable: true,
    museSegments: MUSE_FOUR,
    fullFlash: 'forced-on',
  },
  {
    name: 'XIAO 电子纸 / EE DIY',
    skus: [],
    target: null,
    addressOptions: [0x90000],
    defaultAddress: 0x90000,
    museCapable: false,
    fullFlash: 'none',
    notesZh: '按名称规则判定；仅应用区 0x90000',
  },
  {
    name: '普通 XIAO ESP32',
    skus: [],
    target: null,
    addressOptions: [0x0, 0x10000],
    defaultAddress: 0x0,
    museCapable: false,
    fullFlash: 'none',
    notesZh: 'URL 含 application 时可倾向 0x10000',
  },
  {
    name: 'Wio Terminal',
    skus: ['102991299'],
    target: null,
    addressOptions: [0x4000],
    defaultAddress: 0x4000,
    museCapable: false,
    fullFlash: 'none',
    notesZh: 'SAM-BA，非 esptool',
  },
] as const;

/** 按 SKU 查找静态能力；找不到返回 undefined。 */
export function lookupDeviceFlashProfile(sku: string): DeviceFlashProfile | undefined {
  const id = String(sku ?? '').trim();
  if (!id) return undefined;
  return deviceFlashProfiles.find(p => p.skus.includes(id));
}
