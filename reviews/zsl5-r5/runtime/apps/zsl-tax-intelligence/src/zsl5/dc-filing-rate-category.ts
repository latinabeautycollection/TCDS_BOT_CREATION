import type {RuntimeFact} from './runtime-semantics.js';

const categories = [
  'GENERAL', 'COMMERCIAL_BINGO', 'SOFT_DRINKS_OFF_PREMISES', 'FOOD_IMMEDIATE_CONSUMPTION',
  'PREPAID_CALLING_CARDS', 'ALCOHOL_OFF_PREMISES', 'RENTAL_VEHICLES', 'TRANSIENT_LODGING', 'PARKING',
];

export function narrowDcFilingRates(
  rates: RuntimeFact[], sourcing: RuntimeFact, taxability: RuntimeFact | null,
): {rates: RuntimeFact[]; governedSelection: boolean} {
  const category = taxability?.predicate_document?.dc_filing_rate_category;
  const categorized = rates.filter(r => r.value_document?.dc_filing_rate_category != null);
  if (!categorized.length && category == null) return {rates, governedSelection: false};
  if (sourcing.state_code !== 'DC') throw new Error('DC_FILING_RATE_CATEGORY_STATE_MISMATCH');
  if (typeof category !== 'string' || !categories.includes(category)) {
    throw new Error('GOVERNED_DC_FILING_RATE_CATEGORY_REQUIRED');
  }
  for (const rate of categorized) {
    const value = rate.value_document;
    if (rate.family !== 'STATE_RATE' || !categories.includes(value.dc_filing_rate_category)
      || !['SALES', 'USE'].includes(value.legal_tax_kind) || value.component_type !== 'STATE'
      || value.rate_semantics !== 'COMBINED' || value.combined_scope !== 'STATE_ONLY') {
      throw new Error('INVALID_DC_FILING_RATE_COMPONENT');
    }
  }
  if (rates.some(rate => rate.family === 'LOCAL_RATE')) {
    throw new Error('DC_FILING_RATE_LOCAL_SCOPE_UNRESOLVED');
  }
  const selected = rates.filter(rate => {
    const filingCategory = rate.value_document?.dc_filing_rate_category;
    if (category !== 'GENERAL') return filingCategory === category;
    return filingCategory === 'GENERAL' || (filingCategory == null && rate.family === 'STATE_RATE'
      && rate.value_document?.component_type === 'STATE');
  });
  if (!selected.length) throw new Error('DC_FILING_RATE_CATEGORY_UNRESOLVED:' + category);
  if (selected.some(rate => !['SALES', 'USE'].includes(rate.value_document?.legal_tax_kind))) {
    throw new Error('DC_FILING_RATE_LEGAL_KIND_REQUIRED');
  }
  return {rates: selected, governedSelection: true};
}
