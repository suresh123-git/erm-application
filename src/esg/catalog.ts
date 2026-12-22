/**
 * ESG metrics every tenant starts with (ESG-01). Wording is ours. The BRSR Core attribute numbers and
 * question references follow SEBI's BRSR Core format (circular SEBI/HO/CFD/CFD-SEC-2/P/CIR/2023/122,
 * 12 July 2023, Annexure I); check them against the circular in force before relying on them for a
 * filing. Intensities here are per ₹ crore of turnover; BRSR asks for turnover adjusted for PPP as well.
 */
export interface Formula {
  /** Sum of these metrics, divided by the sum of `den` (when given), times `scale`. */
  num: string[];
  den?: string[];
  scale?: number;
}
export interface MetricDef {
  code: string;
  name: string;
  pillar: 'E' | 'S' | 'G';
  topic: string;
  unit: string;
  aggregation?: 'sum' | 'avg' | 'max' | 'min';
  formula?: Formula;
  decimals?: number;
  higherIsBetter?: boolean;
  brsrAttribute?: number;
  brsrRef?: string;
  ghgScope?: number;
}

export const BRSR_ATTRIBUTES: Record<number, string> = {
  1: 'Greenhouse gas footprint',
  2: 'Water footprint',
  3: 'Energy footprint',
  4: 'Embracing circularity (waste)',
  5: 'Employee wellbeing and safety',
  6: 'Gender diversity',
  7: 'Inclusive development',
  8: 'Fairness with customers and suppliers',
  9: 'Openness of business',
};

export const ESG_METRICS: MetricDef[] = [
  { code: 'SCOPE1_EMISSIONS', name: 'Scope 1 emissions', pillar: 'E', topic: 'Climate', unit: 'tCO2e', aggregation: 'sum', higherIsBetter: false, brsrAttribute: 1, brsrRef: 'P6 EI Q7', ghgScope: 1 },
  { code: 'SCOPE2_EMISSIONS', name: 'Scope 2 emissions (location-based)', pillar: 'E', topic: 'Climate', unit: 'tCO2e', aggregation: 'sum', higherIsBetter: false, brsrAttribute: 1, brsrRef: 'P6 EI Q7', ghgScope: 2 },
  { code: 'SCOPE3_EMISSIONS', name: 'Scope 3 emissions', pillar: 'E', topic: 'Climate', unit: 'tCO2e', aggregation: 'sum', higherIsBetter: false, ghgScope: 3 },
  { code: 'ENERGY_TOTAL', name: 'Total energy consumed', pillar: 'E', topic: 'Energy', unit: 'GJ', aggregation: 'sum', higherIsBetter: false, brsrAttribute: 3, brsrRef: 'P6 EI Q1' },
  { code: 'ENERGY_RENEWABLE', name: 'Energy consumed from renewable sources', pillar: 'E', topic: 'Energy', unit: 'GJ', aggregation: 'sum', higherIsBetter: true, brsrAttribute: 3, brsrRef: 'P6 EI Q1' },
  { code: 'WATER_CONSUMPTION', name: 'Total water consumption', pillar: 'E', topic: 'Water', unit: 'kL', aggregation: 'sum', higherIsBetter: false, brsrAttribute: 2, brsrRef: 'P6 EI Q3' },
  { code: 'WATER_DISCHARGE', name: 'Water discharged', pillar: 'E', topic: 'Water', unit: 'kL', aggregation: 'sum', brsrAttribute: 2, brsrRef: 'P6 EI Q4' },
  { code: 'WASTE_GENERATED', name: 'Total waste generated', pillar: 'E', topic: 'Waste', unit: 't', aggregation: 'sum', higherIsBetter: false, brsrAttribute: 4 },
  { code: 'WASTE_RECOVERED', name: 'Waste recovered (recycled, re-used or otherwise recovered)', pillar: 'E', topic: 'Waste', unit: 't', aggregation: 'sum', higherIsBetter: true, brsrAttribute: 4 },
  { code: 'TURNOVER_CR', name: 'Revenue from operations', pillar: 'G', topic: 'Financial base', unit: '₹ crore', aggregation: 'sum' },
  { code: 'EMPLOYEES_TOTAL', name: 'Employees and workers (total)', pillar: 'S', topic: 'Workforce', unit: 'people', aggregation: 'sum', decimals: 0, brsrAttribute: 6 },
  { code: 'EMPLOYEES_WOMEN', name: 'Employees and workers who are women', pillar: 'S', topic: 'Workforce', unit: 'people', aggregation: 'sum', decimals: 0, higherIsBetter: true, brsrAttribute: 6 },
  { code: 'HOURS_WORKED', name: 'Person-hours worked', pillar: 'S', topic: 'Safety', unit: 'hours', aggregation: 'sum', decimals: 0, brsrAttribute: 5 },
  { code: 'LOST_TIME_INJURIES', name: 'Lost-time injuries', pillar: 'S', topic: 'Safety', unit: 'count', aggregation: 'sum', decimals: 0, higherIsBetter: false, brsrAttribute: 5 },
  { code: 'FATALITIES', name: 'Fatalities', pillar: 'S', topic: 'Safety', unit: 'count', aggregation: 'sum', decimals: 0, higherIsBetter: false, brsrAttribute: 5 },
  { code: 'CUSTOMER_DATA_BREACHES', name: 'Incidents of loss or breach of customer data', pillar: 'S', topic: 'Customers', unit: 'count', aggregation: 'sum', decimals: 0, higherIsBetter: false, brsrAttribute: 8 },
  { code: 'PURCHASES_FROM_MSME_PCT', name: 'Input material sourced from MSMEs and small producers', pillar: 'S', topic: 'Inclusive development', unit: '%', aggregation: 'avg', higherIsBetter: true, brsrAttribute: 7 },
  { code: 'RELATED_PARTY_PURCHASES_PCT', name: 'Purchases from related parties, share of total purchases', pillar: 'G', topic: 'Openness', unit: '%', aggregation: 'avg', brsrAttribute: 9 },
  { code: 'RELATED_PARTY_SALES_PCT', name: 'Sales to related parties, share of total sales', pillar: 'G', topic: 'Openness', unit: '%', aggregation: 'avg', brsrAttribute: 9 },
  // Derived: computed from the approved inputs above for the same scope and period.
  { code: 'GHG_INTENSITY', name: 'Scope 1 and 2 emissions per ₹ crore of turnover', pillar: 'E', topic: 'Climate', unit: 'tCO2e / ₹ crore', formula: { num: ['SCOPE1_EMISSIONS', 'SCOPE2_EMISSIONS'], den: ['TURNOVER_CR'] }, decimals: 4, higherIsBetter: false, brsrAttribute: 1, brsrRef: 'P6 EI Q7' },
  { code: 'ENERGY_INTENSITY', name: 'Energy per ₹ crore of turnover', pillar: 'E', topic: 'Energy', unit: 'GJ / ₹ crore', formula: { num: ['ENERGY_TOTAL'], den: ['TURNOVER_CR'] }, decimals: 4, higherIsBetter: false, brsrAttribute: 3 },
  { code: 'RENEWABLE_SHARE', name: 'Share of energy from renewable sources', pillar: 'E', topic: 'Energy', unit: '%', formula: { num: ['ENERGY_RENEWABLE'], den: ['ENERGY_TOTAL'], scale: 100 }, higherIsBetter: true, brsrAttribute: 3 },
  { code: 'WATER_INTENSITY', name: 'Water consumption per ₹ crore of turnover', pillar: 'E', topic: 'Water', unit: 'kL / ₹ crore', formula: { num: ['WATER_CONSUMPTION'], den: ['TURNOVER_CR'] }, decimals: 4, higherIsBetter: false, brsrAttribute: 2 },
  { code: 'WASTE_INTENSITY', name: 'Waste generated per ₹ crore of turnover', pillar: 'E', topic: 'Waste', unit: 't / ₹ crore', formula: { num: ['WASTE_GENERATED'], den: ['TURNOVER_CR'] }, decimals: 4, higherIsBetter: false, brsrAttribute: 4 },
  { code: 'WASTE_RECOVERY_RATE', name: 'Share of waste recovered', pillar: 'E', topic: 'Waste', unit: '%', formula: { num: ['WASTE_RECOVERED'], den: ['WASTE_GENERATED'], scale: 100 }, higherIsBetter: true, brsrAttribute: 4 },
  { code: 'WOMEN_SHARE', name: 'Share of women in the workforce', pillar: 'S', topic: 'Workforce', unit: '%', formula: { num: ['EMPLOYEES_WOMEN'], den: ['EMPLOYEES_TOTAL'], scale: 100 }, higherIsBetter: true, brsrAttribute: 6 },
  { code: 'LTIFR', name: 'Lost-time injury frequency rate (per million person-hours)', pillar: 'S', topic: 'Safety', unit: 'per 1,000,000 hours', formula: { num: ['LOST_TIME_INJURIES'], den: ['HOURS_WORKED'], scale: 1_000_000 }, decimals: 3, higherIsBetter: false, brsrAttribute: 5 },
];

/** ESG and climate risk categories under the seeded ESG category (physical and transition, as in TCFD). */
export const ESG_CATEGORIES: { code: string; name: string }[] = [
  { code: 'ESG_CLIMATE_PHYSICAL_ACUTE', name: 'Climate: acute physical (floods, cyclones, heatwaves)' },
  { code: 'ESG_CLIMATE_PHYSICAL_CHRONIC', name: 'Climate: chronic physical (heat, water stress, sea level)' },
  { code: 'ESG_CLIMATE_TRANSITION_POLICY', name: 'Climate transition: policy and legal' },
  { code: 'ESG_CLIMATE_TRANSITION_TECHNOLOGY', name: 'Climate transition: technology' },
  { code: 'ESG_CLIMATE_TRANSITION_MARKET', name: 'Climate transition: market' },
  { code: 'ESG_CLIMATE_TRANSITION_REPUTATION', name: 'Climate transition: reputation' },
  { code: 'ESG_ENVIRONMENT', name: 'Pollution, water, waste and biodiversity' },
  { code: 'ESG_SOCIAL_WORKFORCE', name: 'Workforce: health, safety, diversity and labour practices' },
  { code: 'ESG_SOCIAL_COMMUNITY', name: 'Human rights, communities and the value chain' },
  { code: 'ESG_GOVERNANCE', name: 'Business ethics, disclosure and board oversight' },
];

/** Computes a derived metric from aggregated inputs; null when an input is missing or the divisor is 0. */
export function derive(f: Formula, values: Map<string, number | null>): number | null {
  const total = (codes: string[]) => {
    let s = 0;
    for (const c of codes) {
      const v = values.get(c);
      if (v === null || v === undefined) return null;
      s += v;
    }
    return s;
  };
  const n = total(f.num);
  if (n === null) return null;
  if (!f.den?.length) return n * (f.scale ?? 1);
  const d = total(f.den);
  if (d === null || d === 0) return null;
  return (n / d) * (f.scale ?? 1);
}
