// 菌落总数(CFU)换算与分级规则,遵循 GB 4789.2 平板计数法的常用做法

export interface CfuInput {
  /** 平板上最终确认的菌落数(人工复核后) */
  count: number;
  /** 稀释倍数,如 100 表示 10^-2 */
  dilution: number;
  /** 接种体积 mL,标准涂布 1mL,覆膜法常见 0.1mL */
  inoculumMl?: number;
}

export interface CfuResult {
  cfuPerMl: number;
  cfuLabel: string;
  countable: boolean;
  note: string;
}

/** 标准可计数区间 30~300(菌落总数测定) */
export const COUNTABLE_MIN = 30;
export const COUNTABLE_MAX = 300;

export function computeCfu(input: CfuInput): CfuResult {
  const vol = input.inoculumMl ?? 1;
  const cfuPerMl = (input.count * input.dilution) / vol;
  const exp = Math.round(Math.log10(input.dilution));
  const cfuLabel = `${formatScientific(cfuPerMl)} CFU/mL(10^-${exp} 稀释)`;

  let countable = true;
  let note = '';
  if (input.count < COUNTABLE_MIN) {
    countable = false;
    note = `平板菌落数 ${input.count} < ${COUNTABLE_MIN},低于可计数下限,结果仅供参考`;
  } else if (input.count > COUNTABLE_MAX) {
    countable = false;
    note = `平板菌落数 ${input.count} > ${COUNTABLE_MAX},超出可计数上限,建议提高稀释度`;
  } else {
    note = '落在 30~300 标准可计数区间';
  }
  return { cfuPerMl, cfuLabel, countable, note };
}

function formatScientific(v: number): string {
  if (v === 0) return '0';
  if (v < 1000 && Number.isInteger(v)) return String(v);
  const exp = Math.floor(Math.log10(v));
  const mantissa = v / 10 ** exp;
  return `${mantissa.toFixed(2)}×10^${exp}`;
}
