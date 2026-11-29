export class UnitConversionError extends Error {
  readonly code = 'UNIT_CONVERSION_ERROR' as const;
  readonly fromUnit: string;
  readonly toUnit: string;

  constructor(fromUnit: string, toUnit: string) {
    super(`Incompatible inventory units: cannot convert '${fromUnit}' to '${toUnit}'`);
    this.name = 'UnitConversionError';
    this.fromUnit = fromUnit;
    this.toUnit = toUnit;
  }
}

type Dimension = 'mass' | 'volume' | 'count';

interface UnitSpec {
  canonical: string;
  dimension: Dimension;
  /** Factor to convert 1 of this unit into the dimension base (g for mass, ml for volume, 1 for count). */
  toBase: number;
}

const UNIT_SPECS: Record<string, UnitSpec> = {
  // Mass (base: g)
  mg: { canonical: 'mg', dimension: 'mass', toBase: 0.001 },
  milligram: { canonical: 'mg', dimension: 'mass', toBase: 0.001 },
  milligrams: { canonical: 'mg', dimension: 'mass', toBase: 0.001 },
  g: { canonical: 'g', dimension: 'mass', toBase: 1 },
  gr: { canonical: 'g', dimension: 'mass', toBase: 1 },
  gam: { canonical: 'g', dimension: 'mass', toBase: 1 },
  gram: { canonical: 'g', dimension: 'mass', toBase: 1 },
  grams: { canonical: 'g', dimension: 'mass', toBase: 1 },
  kg: { canonical: 'kg', dimension: 'mass', toBase: 1000 },
  kgs: { canonical: 'kg', dimension: 'mass', toBase: 1000 },
  kilogram: { canonical: 'kg', dimension: 'mass', toBase: 1000 },
  kilograms: { canonical: 'kg', dimension: 'mass', toBase: 1000 },
  oz: { canonical: 'oz', dimension: 'mass', toBase: 28.349523125 },
  lb: { canonical: 'lb', dimension: 'mass', toBase: 453.59237 },
  lbs: { canonical: 'lb', dimension: 'mass', toBase: 453.59237 },

  // Volume (base: ml)
  ml: { canonical: 'ml', dimension: 'volume', toBase: 1 },
  cc: { canonical: 'ml', dimension: 'volume', toBase: 1 },
  milliliter: { canonical: 'ml', dimension: 'volume', toBase: 1 },
  milliliters: { canonical: 'ml', dimension: 'volume', toBase: 1 },
  millilitre: { canonical: 'ml', dimension: 'volume', toBase: 1 },
  millilitres: { canonical: 'ml', dimension: 'volume', toBase: 1 },
  cl: { canonical: 'cl', dimension: 'volume', toBase: 10 },
  dl: { canonical: 'dl', dimension: 'volume', toBase: 100 },
  l: { canonical: 'l', dimension: 'volume', toBase: 1000 },
  lit: { canonical: 'l', dimension: 'volume', toBase: 1000 },
  liter: { canonical: 'l', dimension: 'volume', toBase: 1000 },
  liters: { canonical: 'l', dimension: 'volume', toBase: 1000 },
  litre: { canonical: 'l', dimension: 'volume', toBase: 1000 },
  litres: { canonical: 'l', dimension: 'volume', toBase: 1000 },
  tsp: { canonical: 'tsp', dimension: 'volume', toBase: 5 },
  tbsp: { canonical: 'tbsp', dimension: 'volume', toBase: 15 },
  cup: { canonical: 'cup', dimension: 'volume', toBase: 240 },
  fl_oz: { canonical: 'fl_oz', dimension: 'volume', toBase: 29.5735 },
  floz: { canonical: 'fl_oz', dimension: 'volume', toBase: 29.5735 },

  // Discrete piece/cup synonyms (base: pcs)
  pc: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  pcs: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  piece: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  pieces: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  unit: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  units: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  ea: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  each: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  cai: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  chiec: { canonical: 'pcs', dimension: 'count', toBase: 1 },
  ly: { canonical: 'pcs', dimension: 'count', toBase: 1 },
};

const PACKAGING_ALIASES: Record<string, string> = {
  goi: 'goi',
  pack: 'goi',
  packet: 'goi',
  tui: 'tui',
  bag: 'tui',
  hop: 'hop',
  box: 'hop',
  carton: 'hop',
  lon: 'lon',
  can: 'lon',
  chai: 'chai',
  bottle: 'chai',
  shot: 'shot',
  shots: 'shot',
  portion: 'portion',
  portions: 'portion',
  phan: 'portion',
  suat: 'portion',
};

function stripDiacritics(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/đ/gi, 'd');
}

export function normalizeUnit(unit?: string | null): string {
  const cleaned = stripDiacritics(String(unit ?? '').trim().toLowerCase()).replace(/\s+/g, '_');
  if (!cleaned) return '';
  if (UNIT_SPECS[cleaned]) return UNIT_SPECS[cleaned].canonical;
  if (PACKAGING_ALIASES[cleaned]) return PACKAGING_ALIASES[cleaned];
  return cleaned;
}

/**
 * Converts quantity from recipe/source unit to stock/target unit.
 * Supports Vietnamese F&B mass, volume, count, and packaging units.
 * Throws UnitConversionError when dimensions are incompatible.
 */
export function convertUnit(
  quantity: number,
  fromUnit?: string | null,
  toUnit?: string | null
): number {
  const fromNorm = normalizeUnit(fromUnit);
  const toNorm = normalizeUnit(toUnit);
  if (!fromNorm || !toNorm || fromNorm === toNorm) {
    return quantity;
  }

  const fromSpec = UNIT_SPECS[fromNorm];
  const toSpec = UNIT_SPECS[toNorm];
  if (fromSpec && toSpec && fromSpec.dimension === toSpec.dimension) {
    const converted = (quantity * fromSpec.toBase) / toSpec.toBase;
    return Math.round(converted * 1_000_000) / 1_000_000;
  }

  throw new UnitConversionError(String(fromUnit ?? ''), String(toUnit ?? ''));
}

export const convertRecipeQuantity = convertUnit;
