import {dollarsToCents} from '../core/money.js';
import {val, type RuntimeFact} from './runtime-semantics.js';

export type AlabamaRateCategory = 'STANDARD' | 'MANUFACTURING' | 'FARM_MACHINERY';

export type DcPrepaidWirelessChargeContext = {treatment: 'NOT_APPLICABLE'} | {
  treatment: 'APPLIES';
  sales: readonly {
    lineIds: readonly string[];
    salesPriceCents: number;
    basis: 'SALE_PRICE' | 'DISCLOSED_SERVICE_PRICE' | 'BOOKS_AND_RECORDS' | 'MINIMAL_SERVICE_ELECTION';
    servicePriceCents?: number;
    nonItemizedWirelessDeviceBundle?: boolean;
    serviceMinutes?: number;
    denominationCents?: number;
  }[];
};

/** Resolve from application authority before calling the quote service. These facts are separate from QuoteInput. */
export interface GovernedSpecialRateContext {
  alabamaSellerId?: string;
  alabamaRateCategoryByLineId?: Readonly<Partial<Record<string, AlabamaRateCategory>>>;
  tennesseeSingleArticleByLineId?: Readonly<Partial<Record<string, boolean>>>;
  louisianaUseTaxPath?: 'ORDINARY' | 'INDIVIDUAL_DIRECT';
  dcPrepaidWireless988?: DcPrepaidWirelessChargeContext;
  dcPrepaidWirelessE911?: DcPrepaidWirelessChargeContext;
}

export const TENNESSEE_SINGLE_ARTICLE = 'TN_SINGLE_ARTICLE';
export const ALABAMA_REDUCED_RATE_SCOPES = ['AL_MANUFACTURING', 'AL_FARM_MACHINERY'] as const;
export const DC_PREPAID_WIRELESS_988 = 'DC_PREPAID_WIRELESS_988';
export const DC_PREPAID_WIRELESS_E911 = 'DC_PREPAID_WIRELESS_E911';

export function dcPrepaidWirelessChargeBase(context: DcPrepaidWirelessChargeContext, lineIds: ReadonlySet<string>,
                                            code: 'DC_988' | 'DC_E911'): bigint {
  if (context.treatment === 'NOT_APPLICABLE') return 0n;
  if (context.treatment !== 'APPLIES' || !Array.isArray(context.sales) || context.sales.length === 0)
    throw new Error(code + '_GOVERNED_CHARGE_BASIS_REQUIRED');
  const used = new Set<string>();
  let base = 0n;
  for (const sale of context.sales) {
    if (!Array.isArray(sale.lineIds) || !sale.lineIds.length
        || sale.lineIds.some((id: unknown) => typeof id !== 'string' || !lineIds.has(id) || used.has(id))
        || new Set(sale.lineIds).size !== sale.lineIds.length
        || !Number.isSafeInteger(sale.salesPriceCents) || sale.salesPriceCents < 0)
      throw new Error(code + '_GOVERNED_SALE_INVALID');
    sale.lineIds.forEach((id: string) => used.add(id));
    switch (sale.basis) {
      case 'SALE_PRICE':
        base += BigInt(sale.salesPriceCents);
        break;
      case 'DISCLOSED_SERVICE_PRICE':
      case 'BOOKS_AND_RECORDS':
        if (!Number.isSafeInteger(sale.servicePriceCents) || sale.servicePriceCents! < 0
            || sale.servicePriceCents! > sale.salesPriceCents)
          throw new Error(code + '_GOVERNED_SERVICE_ALLOCATION_INVALID');
        base += BigInt(sale.servicePriceCents!);
        break;
      case 'MINIMAL_SERVICE_ELECTION':
        if (sale.nonItemizedWirelessDeviceBundle !== true || !(
          (Number.isSafeInteger(sale.serviceMinutes) && sale.serviceMinutes! >= 0 && sale.serviceMinutes! <= 10)
          || (Number.isSafeInteger(sale.denominationCents) && sale.denominationCents! >= 0 && sale.denominationCents! <= 500)
        )) throw new Error(code + '_MINIMAL_SERVICE_ELECTION_INVALID');
        break;
      default:
        throw new Error(code + '_GOVERNED_CHARGE_BASIS_REQUIRED');
    }
  }
  return base;
}

export function tennesseeBandBase(rule: RuntimeFact, lineBase: bigint, quantity: number) {
  const lower = val(rule, 'threshold_amount');
  const upper = val(rule, 'cap_amount');
  const effect = val(rule, 'threshold_effect');
  if (val(rule, 'cap_type') !== 'THRESHOLD' || val(rule, 'currency') !== 'USD'
      || val(rule, 'threshold_operator') !== 'GT' || typeof lower !== 'number'
      || typeof upper !== 'number' || effect?.effect_type !== 'ADDITIVE_RATE'
      || typeof effect.rate !== 'number' || !Number.isFinite(effect.rate) || effect.rate <= 0 || effect.rate > 0.35
      || !Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error('TN_SINGLE_ARTICLE_RULE_INVALID');
  }
  const low = dollarsToCents(String(lower));
  const high = dollarsToCents(String(upper));
  if (low < 0n || high <= low) throw new Error('TN_SINGLE_ARTICLE_BAND_INVALID');

  // Quote lines hold identical units. Split adjusted line cents equally and assign each remainder cent to one unit.
  const units = BigInt(quantity);
  const whole = lineBase / units;
  const remainder = lineBase % units;
  const inBand = (amount: bigint) => amount <= low ? 0n : (amount < high ? amount : high) - low;
  return {base: inBand(whole) * (units - remainder) + inBand(whole + 1n) * remainder, rate: String(effect.rate)};
}
