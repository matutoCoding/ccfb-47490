import type { ColonyColorClass } from './types';

/** 培养基定义：琼脂底色（sRGB）与该培养基上常见菌落颜色倾向 */
export interface MediumDef {
  id: string;
  name: string;
  /** 琼脂底色 RGB */
  agar: [number, number, number];
  /** 琼脂底色的简要描述 */
  agarTone: string;
  /** 该培养基仿真板的菌落颜色权重 */
  colorWeights: Partial<Record<ColonyColorClass, number>>;
}

export const MEDIA: MediumDef[] = [
  {
    id: 'PCA',
    name: '平板计数琼脂 PCA',
    agar: [244, 233, 202],
    agarTone: '浅奶黄',
    colorWeights: { cream: 0.42, white: 0.2, yellow: 0.2, amber: 0.12, pink: 0.04, red: 0.02 },
  },
  {
    id: 'NA',
    name: '营养琼脂 NA',
    agar: [239, 223, 190],
    agarTone: '麦秆黄',
    colorWeights: { cream: 0.4, white: 0.18, yellow: 0.22, amber: 0.14, pink: 0.04, red: 0.02 },
  },
  {
    id: 'TSA',
    name: '胰蛋白胨大豆琼脂 TSA',
    agar: [241, 228, 198],
    agarTone: '淡琥珀',
    colorWeights: { cream: 0.36, white: 0.22, yellow: 0.18, amber: 0.18, pink: 0.04, green: 0.02 },
  },
  {
    id: 'VRBA',
    name: '结晶紫中性红胆盐琼脂 VRBA',
    agar: [216, 128, 142],
    agarTone: '紫红',
    colorWeights: { red: 0.5, pink: 0.3, amber: 0.12, yellow: 0.06, cream: 0.02 },
  },
  {
    id: 'RBC',
    name: '孟加拉红琼脂 RBC',
    agar: [228, 158, 168],
    agarTone: '玫瑰红',
    colorWeights: { white: 0.34, cream: 0.3, green: 0.18, pink: 0.1, yellow: 0.08 },
  },
];

export function getMedium(id: string): MediumDef {
  return MEDIA.find((m) => m.id === id) ?? MEDIA[0];
}

/** 测试数据集的 5 个样品配置（批号 / 样品 / 培养基 / 稀释度 / 接种量） */
export const TEST_SAMPLE_DEFS: {
  id: string;
  batchNo: string;
  productName: string;
  mediumId: string;
  dilutionFactor: number;
  volumeMl: number;
  note: string;
}[] = [
  {
    id: 'test-sample-1',
    batchNo: 'BH-20261207-01',
    productName: '巴氏杀菌乳',
    mediumId: 'PCA',
    dilutionFactor: 100,
    volumeMl: 1,
    note: '测试数据集 · 10 块平行板',
  },
  {
    id: 'test-sample-2',
    batchNo: 'BH-20261207-02',
    productName: '熟卤牛肉',
    mediumId: 'VRBA',
    dilutionFactor: 1000,
    volumeMl: 1,
    note: '测试数据集 · 大肠菌群计数（VRBA）',
  },
  {
    id: 'test-sample-3',
    batchNo: 'BH-20261207-03',
    productName: '速冻水饺',
    mediumId: 'PCA',
    dilutionFactor: 10,
    volumeMl: 1,
    note: '测试数据集 · 10 块平行板',
  },
  {
    id: 'test-sample-4',
    batchNo: 'BH-20261207-04',
    productName: '饮用纯净水',
    mediumId: 'RBC',
    dilutionFactor: 10,
    volumeMl: 1,
    note: '测试数据集 · 霉菌酵母（RBC）',
  },
  {
    id: 'test-sample-5',
    batchNo: 'BH-20261207-05',
    productName: '生日蛋糕',
    mediumId: 'TSA',
    dilutionFactor: 100,
    volumeMl: 1,
    note: '测试数据集 · 10 块平行板',
  },
];
