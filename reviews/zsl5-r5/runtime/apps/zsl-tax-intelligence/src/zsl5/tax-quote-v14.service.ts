import type {PoolClient} from 'pg';
import {selectApplicableRates} from './rate-selection.js';
import {ALABAMA_REDUCED_RATE_SCOPES,DC_PREPAID_WIRELESS_988,DC_PREPAID_WIRELESS_E911,TENNESSEE_SINGLE_ARTICLE,dcPrepaidWirelessChargeBase,tennesseeBandBase,type GovernedSpecialRateContext} from './governed-special-rates.js';
import {randomUUID} from 'node:crypto';
import type {QuoteInput,QuoteLine,TaxFamily} from '../core/types.js';
import {allocateProRata,divRound,dollarsToCents,mulCentsByOneMinusRate,mulCentsByRate,parseDecimalToScale,type RoundingMode} from '../core/money.js';
import {canonicalJson,sha256} from '../core/hash.js';
import {resolveJurisdictionsV14} from './jurisdiction-resolver-v14.js';
import type {GovernedStreetAddress} from './sst-street-range.js';
import {resolveTaxProductV14} from './tax-product-resolver-v14.js';
import {appliesChannel,appliesJurisdiction,assertIsoInstant,boolRequirement,enumRequired,matchesProduct,type RuntimeFact,val} from './runtime-semantics.js';

type Fact=RuntimeFact;
const toBig=(v:number,code='INVALID_CENTS')=>{if(!Number.isSafeInteger(v)||v<0)throw new Error(code);return BigInt(v)};
const toNum=(v:bigint)=>{const n=Number(v);if(!Number.isSafeInteger(n))throw new Error('CENTS_EXCEED_SAFE_INTEGER');return n};
const factVal=(f:Fact,k:string)=>val(f,k);
async function facts(c:PoolClient,b:string,state:string,family:TaxFamily,at:string):Promise<Fact[]>{return (await c.query(`select fact_id,family,state_code,tax_jurisdiction_code,tax_product_class,tax_product_subclass,purchase_channel,priority,predicate_document,value_document from zsl.zsl5_family_facts_v14 where build_run_id=$1 and state_code=$2 and family=$3 and (effective_from is null or effective_from<=$4::timestamptz) and (effective_to is null or effective_to>$4::timestamptz) order by priority,fact_id`,[b,state,family,at])).rows}
function pickTop(a:Fact[],code:string){if(!a.length)throw new Error(code+':0');const p=Math.min(...a.map(x=>Number(x.priority)));const top=a.filter(x=>Number(x.priority)===p);if(top.length!==1)throw new Error(code+':AMBIGUOUS:'+top.length);return top[0]}
function lineApplicable(f:Fact,l:QuoteLine,i:QuoteInput,j:string[]){if(!matchesProduct(f,l)||!appliesChannel(f,i.purchaseChannel)||!appliesJurisdiction(f,j))return false;const min=factVal(f,'price_min'),max=factVal(f,'price_max');const unit=BigInt(l.unitPriceCents);if(min!=null&&unit<dollarsToCents(String(min)))return false;if(max!=null&&unit>dollarsToCents(String(max)))return false;return true}
function allocationMethod(rules:Fact[],kind:'DISCOUNT'|'CHARGE',component:string){const type=kind==='DISCOUNT'?'DISCOUNT':(['SHIPPING','DELIVERY','HANDLING'].includes(component)?component:'OTHER');const matches=rules.filter(f=>String(factVal(f,'allocation_type'))===type);if(!matches.length)throw new Error('ALLOCATION_RULE_REQUIRED:'+type);return enumRequired(pickTop(matches,'ALLOCATION_RULE_AMBIGUOUS').value_document?.method,['DIRECT_LINE','PRO_RATA_GROSS','PRO_RATA_TAXABLE','PRO_RATA_QUANTITY','NO_ALLOCATION','SPECIAL_RULE'],'UNSUPPORTED_ALLOCATION_METHOD')}
function allocateTransaction(total:bigint,method:string,lines:QuoteLine[],gross:bigint[]){if(total===0n)return gross.map(()=>0n);if(method==='PRO_RATA_GROSS'||method==='PRO_RATA_TAXABLE')return allocateProRata(total,gross);if(method==='PRO_RATA_QUANTITY')return allocateProRata(total,lines.map(l=>BigInt(l.quantity)));if(method==='NO_ALLOCATION')throw new Error('TRANSACTION_ADJUSTMENT_NOT_ALLOCATABLE');throw new Error('UNSUPPORTED_ALLOCATION_METHOD:'+method)}
function baseRule(rules:Fact[],line:QuoteLine,component:string,j:string[]){const x=rules.filter(f=>matchesProduct(f,line)&&appliesJurisdiction(f,j)&&String(factVal(f,'component_type'))===component);return x.length?pickTop(x,'TAXABLE_BASE_RULE_AMBIGUOUS:'+component):null}
function applyBaseAdjustment(base:bigint,amount:bigint,kind:'CHARGE'|'DISCOUNT',rule:Fact|null,component:string){if(!rule)throw new Error('TAXABLE_BASE_RULE_UNRESOLVED:'+component);const t=enumRequired(factVal(rule,'treatment'),['INCLUDE','EXCLUDE','ALLOCATE','REDUCE_BASE','INCREASE_BASE'],'UNSUPPORTED_BASE_TREATMENT');if(t==='EXCLUDE')return base;if(t==='INCLUDE'||t==='INCREASE_BASE')return kind==='CHARGE'?base+amount:base;if(t==='REDUCE_BASE')return kind==='DISCOUNT'?(base>amount?base-amount:0n):base;return kind==='CHARGE'?base+amount:(base>amount?base-amount:0n)}
function collectionRequired(f:Fact|null,i:QuoteInput){if(!f)return false;const req=String(factVal(f,'collection_requirement'));if(req==='REQUIRED')return true;if(req==='NOT_REQUIRED')return false;if(req==='UNKNOWN')throw new Error('SELLER_COLLECTION_UNKNOWN');if(req!=='CONDITIONAL')throw new Error('SELLER_COLLECTION_INVALID');const sales=factVal(f,'sales_threshold_usd'),tx=factVal(f,'transaction_threshold');const sellerSales=(i.sellerContext as any).salesUsd, sellerTx=(i.sellerContext as any).transactionCount;if(sales!=null&&sellerSales==null)throw new Error('SELLER_SALES_THRESHOLD_INPUT_REQUIRED');if(tx!=null&&sellerTx==null)throw new Error('SELLER_TRANSACTION_THRESHOLD_INPUT_REQUIRED');const checks:boolean[]=[];if(sales!=null)checks.push(dollarsToCents(String(sellerSales))>=dollarsToCents(String(sales)));if(tx!=null)checks.push(Number(sellerTx)>=Number(tx));const logic=String(f.predicate_document?.threshold_logic??'ANY');if(!checks.length)throw new Error('SELLER_COLLECTION_CONDITION_UNMODELED');return logic==='ALL'?checks.every(Boolean):checks.some(Boolean)}
function marketplaceRequired(f:Fact|null){if(!f)throw new Error('MARKETPLACE_RULE_UNRESOLVED');const req=String(factVal(f,'facilitator_collection_required'));if(req==='REQUIRED')return true;if(req==='NOT_REQUIRED')return false;if(req==='UNKNOWN')throw new Error('MARKETPLACE_COLLECTION_UNKNOWN');throw new Error('MARKETPLACE_CONDITIONAL_UNMODELED')}

const TAX_RATE_PRECISION = 12;
const TAX_RATE_DENOMINATOR = 10n ** BigInt(TAX_RATE_PRECISION);

type TaxComponent = {
  lineId: string;
  rateFactId: string;
  jurisdictionCode: string | null;
  rate: string;
  taxableBaseCents: number;
  relationship: string;
  amount: bigint;
};

function settleTaxComponents(components: TaxComponent[], denominator: bigint, mode: RoundingMode) {
  const total = divRound(components.reduce((sum, component) => sum + component.amount, 0n), denominator, mode);
  const cents = components.map(component => component.amount / denominator);
  let remaining = total - cents.reduce((sum, amount) => sum + amount, 0n);
  if (remaining > 0n) {
    // Attribute the rounded total to the components with the largest fractional remainders.
    const remainders = components.map(({amount}, index) => ({index, remainder: amount % denominator}));
    remainders.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
    for (const {index} of remainders) {
      if (remaining === 0n) break;
      cents[index] += 1n;
      remaining -= 1n;
    }
  }
  return {
    total,
    ledger: components.map(({amount, ...component}, index) => ({...component, taxAmountCents: toNum(cents[index])})),
  };
}

async function quoteTaxV14Internal(c:PoolClient,buildRunId:string,i:QuoteInput,persist:boolean,mode:'ACTIVE'|'CERTIFICATION',governedAddress?:GovernedStreetAddress,specialRates?:GovernedSpecialRateContext){
 assertIsoInstant(i.transactionDate,'TRANSACTION_DATE_INVALID');assertIsoInstant(i.evaluationAsOf,'EVALUATION_AS_OF_INVALID');if(!i.lines.length)throw new Error('LINE_ITEMS_REQUIRED');if(!/^[A-Z]{2}$/.test(i.stateCode))throw new Error('STATE_CODE_REQUIRED');
 if(mode==='ACTIVE'){if(!(await c.query(`select 1 from zsl.zsl5_current_authority where build_run_id=$1 and engine_version='zsl5-v1.4.0'`,[buildRunId])).rowCount)throw new Error('ZSL5_V14_BUILD_NOT_ACTIVE')}else{if(!(await c.query(`select 1 from zsl.zsl5_build_runs b where b.build_run_id=$1 and b.engine_version='zsl5-v1.4.0' and zsl.zsl5_bindings_still_valid($1)`,[buildRunId])).rowCount)throw new Error('ZSL5_V14_CANDIDATE_BINDINGS_INVALID')}
 const pub=(await c.query(`select publication_id from zsl.zsl5_national_publication_bindings_v14 where build_run_id=$1`,[buildRunId])).rows[0];if(!pub)throw new Error('NATIONAL_PUBLICATION_BINDING_REQUIRED');
 const governed=await Promise.all(i.lines.map(async l=>{const g=await resolveTaxProductV14(c,buildRunId,l);return {...l,taxProductClass:g.taxProductClass,taxProductSubclass:g.taxProductSubclass,__mappingId:g.mappingId,__mappingSha256:g.mappingSha256}}));
 const jurisdictions=await resolveJurisdictionsV14(c,buildRunId,i,governedAddress);const used=new Set<string>();
 // The NC county result also falls within the statewide jurisdiction for the NC base rate.
 const ncCountyResolved = i.stateCode === 'NC'
   && jurisdictions.some(code => /^US:TAX:NC:SST:COUNTY:37[0-9]{3}$/.test(code));
 const stateRateJurisdictions = ncCountyResolved ? [...jurisdictions, 'US:TAX:STATE:37'] : jurisdictions;
 const get=async(f:TaxFamily)=>facts(c,buildRunId,i.stateCode,f,i.transactionDate);
 const regime=pickTop((await get('TAX_REGIME')).filter(x=>factVal(x,'general_sales_tax_applies')!==undefined),'TAX_REGIME_UNRESOLVED');
 const regimeCode=factVal(regime,'regime_code');
 if(regimeCode==='TRANSACTION_PRIVILEGE_TAX'||regimeCode==='GENERAL_EXCISE_TAX'||regimeCode==='GROSS_RECEIPTS_TAX'){
   throw new Error('ZSL5_V14_SPECIAL_TAX_REGIME_UNSUPPORTED:'+regimeCode);
 }
 used.add(regime.fact_id);const generalApplies=Boolean(factVal(regime,'general_sales_tax_applies'));
 const sourcing=pickTop((await get('SOURCING_RULE')).filter(x=>String(factVal(x,'purchase_channel'))===i.purchaseChannel&&!x.tax_product_class),'SOURCING_UNRESOLVED');used.add(sourcing.fact_id);
 const rounding=pickTop(await get('ROUNDING_RULE'),'ROUNDING_RULE_UNRESOLVED');used.add(rounding.fact_id);const roundingMode=enumRequired(factVal(rounding,'rounding_mode'),['HALF_UP','HALF_EVEN','HALF_AWAY_FROM_ZERO','TRUNCATE','CEILING','FLOOR'],'ROUNDING_MODE_UNSUPPORTED') as RoundingMode;const precision=Number(factVal(rounding,'precision'));if(precision!==2||factVal(rounding,'round_at_line')!==true)throw new Error('ROUNDING_POLICY_UNSUPPORTED_FOR_FINAL_FREEZE');
 const componentRounding: unknown = factVal(rounding, 'component_rounding');
 if (componentRounding !== undefined && typeof componentRounding !== 'boolean') {
   throw new Error('ROUNDING_COMPONENT_POLICY_INVALID');
 }
 const aggregateComponents = componentRounding === false;
 const taxDenominator = aggregateComponents ? TAX_RATE_DENOMINATOR : 1n;
 // Prefer the governed invoice basis when the source permits it for combined tax.
 const invoiceBasisAllowed = factVal(rounding, 'round_at_invoice') === true;
 const lineBasisDeclared = typeof factVal(rounding, 'round_at_line') === 'boolean';
 const roundOnInvoice = aggregateComponents && invoiceBasisAllowed && lineBasisDeclared;
 const invoiceComponents: TaxComponent[] = [];
 const componentAmount = (base: bigint, rate: string) => aggregateComponents
   ? base * parseDecimalToScale(rate, TAX_RATE_PRECISION)
   : mulCentsByRate(base, rate, roundingMode);

 const [taxability,baseRules,holidays,exemptions,certReq,stateRates,localRates,compRules,caps,bundleRules,allocRules,credits,fees,collectionFacts,marketplaceFacts,electionFacts]=await Promise.all(['PRODUCT_TAXABILITY','TAXABLE_BASE_RULE','TAX_HOLIDAY','EXEMPTION_RULE','EXEMPTION_CERTIFICATE_REQUIREMENT','STATE_RATE','LOCAL_RATE','RATE_COMPONENT_RULE','RATE_CAP_THRESHOLD_RULE','BUNDLED_TRANSACTION_RULE','ALLOCATION_RULE','TAX_CREDIT_RULE','MANDATORY_TRANSACTION_FEE','SELLER_COLLECTION_RULE','MARKETPLACE_RULE','SELLER_TAX_ELECTION'].map(x=>get(x as TaxFamily)));
 const directUseRates=stateRates.filter(f=>factVal(f,'louisiana_use_tax_path')==='INDIVIDUAL_DIRECT');
 const louisianaPath=specialRates?.louisianaUseTaxPath;
 const legalTaxKind=sourcing.predicate_document?.rate_selection?.legalTaxKind;
 if((directUseRates.length||louisianaPath)&&i.stateCode!=='LA')throw new Error('LA_DIRECT_USE_STATE_MISMATCH');
 if(i.stateCode==='LA'&&directUseRates.length&&legalTaxKind==='USE'&&louisianaPath!=='ORDINARY'&&louisianaPath!=='INDIVIDUAL_DIRECT')
   throw new Error('LA_GOVERNED_USE_PATH_REQUIRED');
 const directLouisianaUse=louisianaPath==='INDIVIDUAL_DIRECT';
 if(directLouisianaUse){
   if(legalTaxKind!=='USE'||i.purchaseChannel==='PHYSICAL_PICKUP'||(i.adjustments??[]).some(a=>a.kind==='PRIOR_TAX'&&a.amountCents>0))
     throw new Error('LA_DIRECT_USE_SCOPE_MISMATCH');
   if(directUseRates.length!==1||directUseRates.some(f=>factVal(f,'legal_tax_kind')!=='USE'
      ||factVal(f,'rate_semantics')!=='COMBINED'||factVal(f,'combined_scope')!=='STATE_PLUS_LOCAL'
      ||factVal(f,'component_type')!=='STATE'||!f.tax_jurisdiction_code))
     throw new Error('LA_DIRECT_USE_RATE_UNRESOLVED');
 }
 const transactionRates=directLouisianaUse?directUseRates:[...stateRates.filter(f=>!directUseRates.includes(f)),...localRates];
 const localRateIds=new Set(localRates.map(x=>x.fact_id));
 const electionCode=String(i.sellerContext.taxElectionCode??'');
 let election:Fact|null=null;
 let electionLocalRate:string|null=null;
 let electionCombinedRate:string|null=null;
 if(electionCode){
   const choices=electionFacts.filter(f=>factVal(f,'election_code')===electionCode);
   const alabamaSsut=i.stateCode==='AL'&&electionCode==='AL_SSUT';
   if(alabamaSsut){
     const sellerId=specialRates?.alabamaSellerId;
     if(!sellerId)throw new Error('AL_SSUT_GOVERNED_SELLER_REQUIRED');
     election=pickTop(choices.filter(f=>factVal(f,'seller_identifier')===sellerId
        &&factVal(f,'eligibility')?.approvedParticipant===true),'AL_SSUT_ENROLLMENT_UNRESOLVED');
   }else{
     election=choices[0]??null;
     if(!election)throw new Error('SELLER_ELECTION_UNKNOWN');
   }
   if(factVal(election,'effect_type')!=='RATE_OVERRIDE')throw new Error('SELLER_ELECTION_EFFECT_UNSUPPORTED');
   const scope=String(factVal(election,'override_value')??election.predicate_document?.scope??'');
   if(scope!==(alabamaSsut?'STATE_AND_LOCAL':'LOCAL'))throw new Error('SELLER_ELECTION_RATE_SCOPE_REQUIRED');
   const electedRate=String(factVal(election,'elected_rate')??'');
   if(!/^\d+(\.\d+)?$/.test(electedRate))throw new Error('SELLER_ELECTION_RATE_REQUIRED');
   if(alabamaSsut){
     if(sourcing.predicate_document?.rate_selection?.legalTaxKind!=='USE')
       throw new Error('AL_SSUT_GOVERNED_USE_CONTEXT_REQUIRED');
     electionCombinedRate=electedRate;
   }else electionLocalRate=electedRate;
   used.add(election.fact_id);
 }
 const tennesseeRules=caps.filter(f=>i.stateCode==='TN'&&factVal(f,'scope')===TENNESSEE_SINGLE_ARTICLE);
 const alabamaRules=caps.filter(f=>i.stateCode==='AL'&&ALABAMA_REDUCED_RATE_SCOPES.some(scope=>scope===factVal(f,'scope')));
 const ordinaryCaps=caps.filter(f=>!tennesseeRules.includes(f)&&!alabamaRules.includes(f));
 if(ordinaryCaps.some(f=>factVal(f,'threshold_effect')?.effect_type==='ADDITIVE_RATE'))
   throw new Error('ADDITIVE_THRESHOLD_SCOPE_UNSUPPORTED');
 if(directLouisianaUse&&electionCode)throw new Error('LA_DIRECT_USE_ELECTION_UNSUPPORTED');
 const gross=governed.map(l=>toBig(l.unitPriceCents)*BigInt(l.quantity));const txDiscount=toBig((i.adjustments??[]).filter(a=>a.kind==='DISCOUNT'&&!a.lineId).reduce((s,a)=>s+a.amountCents,0));const txCharge=toBig((i.adjustments??[]).filter(a=>a.kind==='CHARGE'&&!a.lineId).reduce((s,a)=>s+a.amountCents,0));
 const discountAlloc=txDiscount?allocateTransaction(txDiscount,allocationMethod(allocRules,'DISCOUNT','DISCOUNT'),governed,gross):gross.map(()=>0n);const chargeComponent=(i.adjustments??[]).find(a=>a.kind==='CHARGE'&&!a.lineId)?.componentType??'OTHER';const chargeAlloc=txCharge?allocateTransaction(txCharge,allocationMethod(allocRules,'CHARGE',chargeComponent),governed,gross):gross.map(()=>0n);
 const rateSelectionLedger:any[]=[],componentLedger:any[]=[],baseLedger:any[]=[],holidayLedger:any[]=[],exemptionLedger:any[]=[],capLedger:any[]=[],bundleLedger:any[]=[],allocationLedger:any[]=[];let legalTax=0n,totalBase=0n;
 const bundleGroups=new Map<string,typeof governed>();for(const l of governed)if(l.bundleId)bundleGroups.set(l.bundleId,[...(bundleGroups.get(l.bundleId)??[]),l]);for(const [id,lines] of bundleGroups){const br=bundleRules.filter(f=>lines.some(l=>matchesProduct(f,l)));if(!br.length)throw new Error('BUNDLE_RULE_UNRESOLVED:'+id);const treatment=String(factVal(pickTop(br,'BUNDLE_RULE_AMBIGUOUS'),'treatment'));if(!['SEPARATELY_STATED_COMPONENTS','PRO_RATA'].includes(treatment))throw new Error('BUNDLE_TREATMENT_NOT_IMPLEMENTED:'+treatment);used.add(pickTop(br,'BUNDLE_RULE_AMBIGUOUS').fact_id)}
 for(let idx=0;idx<governed.length;idx++){
   const line=governed[idx];const tf=taxability.filter(f=>lineApplicable(f,line,i,jurisdictions));if(generalApplies&&!tf.length)throw new Error('TAXABILITY_UNRESOLVED:'+line.lineId);const taxFact=generalApplies?pickTop(tf,'TAXABILITY_AMBIGUOUS:'+line.lineId):null;if(taxFact)used.add(taxFact.fact_id);const taxableFraction=generalApplies?String(factVal(taxFact!,'taxable_fraction')):'0';
   let base=gross[idx];if(discountAlloc[idx])base=applyBaseAdjustment(base,discountAlloc[idx],'DISCOUNT',baseRule(baseRules,line,'RETAILER_COUPON',jurisdictions),'RETAILER_COUPON');if(chargeAlloc[idx])base=applyBaseAdjustment(base,chargeAlloc[idx],'CHARGE',baseRule(baseRules,line,chargeComponent,jurisdictions),chargeComponent);
   for(const a of (i.adjustments??[]).filter(a=>a.lineId===line.lineId&&a.kind!=='PRIOR_TAX'))base=applyBaseAdjustment(base,toBig(a.amountCents),a.kind as 'CHARGE'|'DISCOUNT',baseRule(baseRules,line,a.componentType,jurisdictions),a.componentType);
   let exemptFraction='0';if(Boolean((i.buyerTaxProfile as any).resaleExemption)){const er=exemptions.filter(f=>lineApplicable(f,line,i,jurisdictions)&&factVal(f,'exemption_type')==='RESALE'&&factVal(f,'eligible')===true);const cr=certReq.filter(f=>factVal(f,'exemption_type')==='RESALE');if(!er.length||!cr.length)throw new Error('RESALE_EXEMPTION_RULE_UNRESOLVED');const e=pickTop(er,'RESALE_EXEMPTION_AMBIGUOUS'),cert=pickTop(cr,'RESALE_CERTIFICATE_RULE_AMBIGUOUS');used.add(e.fact_id);used.add(cert.fact_id);if(factVal(cert,'certificate_required')===true&&!Boolean((i.buyerTaxProfile as any).resaleCertificateValid))throw new Error('RESALE_CERTIFICATE_REQUIRED');exemptFraction=String(factVal(e,'exempt_fraction')??'1');exemptionLedger.push({lineId:line.lineId,ruleId:e.fact_id,certificateRuleId:cert.fact_id,exemptFraction})}
   let effectiveBase=mulCentsByRate(base,taxableFraction,roundingMode);if(exemptFraction!=='0')effectiveBase=mulCentsByOneMinusRate(effectiveBase,exemptFraction,roundingMode);
   let holidayRateOverride:string|null=null;for(const h of holidays.filter(f=>lineApplicable(f,line,i,jurisdictions))){const start=String(factVal(h,'start_at')??''),end=String(factVal(h,'end_at')??'');if(!start||!end||i.transactionDate<start||i.transactionDate>=end)continue;const local=String(factVal(h,'local_participation'));if(local==='UNKNOWN')throw new Error('HOLIDAY_LOCAL_PARTICIPATION_UNKNOWN');if(local==='OPTIONAL'&&(i.sellerContext as any).holidayLocalParticipates===undefined)throw new Error('HOLIDAY_LOCAL_PARTICIPATION_INPUT_REQUIRED');if(local==='OPTIONAL'&&!Boolean((i.sellerContext as any).holidayLocalParticipates))continue;const max=factVal(h,'max_item_price');if(max!=null&&BigInt(line.unitPriceCents)>dollarsToCents(String(max)))continue;const treatment=String(factVal(h,'treatment'));if(treatment==='EXEMPT')effectiveBase=0n;else if(treatment==='FIXED_EXEMPT_AMOUNT'){const ex=dollarsToCents(String(factVal(h,'fixed_exempt_amount')??'0'));effectiveBase=effectiveBase>ex?effectiveBase-ex:0n}else if(treatment==='REDUCED_RATE'){const scope=String(h.predicate_document?.rate_scope??'');if(scope!=='ALL_COMPONENTS')throw new Error('HOLIDAY_REDUCED_RATE_SCOPE_REQUIRED');holidayRateOverride=String(factVal(h,'reduced_rate'));}else throw new Error('HOLIDAY_TREATMENT_UNSUPPORTED');used.add(h.fact_id);holidayLedger.push({lineId:line.lineId,ruleId:h.fact_id,treatment})}
   let lineBase=effectiveBase;
   if(!electionCombinedRate)for(const cap of ordinaryCaps.filter(f=>appliesJurisdiction(f,jurisdictions))){const type=String(factVal(cap,'cap_type'));const amount=factVal(cap,'cap_amount');if(['TAXABLE_BASE_CAP','PER_ITEM_BASE_CAP'].includes(type)&&amount!=null){const m=dollarsToCents(String(amount));if(lineBase>m){lineBase=m;used.add(cap.fact_id);capLedger.push({lineId:line.lineId,ruleId:cap.fact_id,type,capCents:toNum(m)})}}}
   let rates=electionCombinedRate?[]:selectApplicableRates([
     ...transactionRates.filter(f => lineApplicable(f, line, i, directLouisianaUse
       ? [directUseRates[0].tax_jurisdiction_code!]
       : f.family==='STATE_RATE'?stateRateJurisdictions:jurisdictions)),
   ],sourcing,taxFact,i.transactionDate);rateSelectionLedger.push({lineId:line.lineId,sourcingFactId:sourcing.fact_id,taxabilityFactId:taxFact?.fact_id??null,selection:sourcing.predicate_document?.rate_selection??null,productRateGroup:taxFact?.predicate_document?.rate_group??null,...(taxFact?.predicate_document?.dc_filing_rate_category?{dcFilingRateCategory:taxFact.predicate_document.dc_filing_rate_category}:{}),selectedRateFactIds:rates.map(r=>r.fact_id)});if(electionLocalRate)rates=rates.filter(f=>!localRateIds.has(f.fact_id));if(generalApplies&&!rates.length&&!electionCombinedRate)throw new Error('RATE_UNRESOLVED:'+line.lineId);const combined=rates.filter(f=>factVal(f,'rate_semantics')==='COMBINED');const component=rates.filter(f=>factVal(f,'rate_semantics')!=='COMBINED');if(combined.length&&component.length)throw new Error('MIXED_COMBINED_COMPONENT_RATE_AMBIGUITY');if(combined.length>1)rates=[pickTop(combined,'COMBINED_RATE_AMBIGUOUS')];
   let reducedRate:Fact|null=null;
   if(i.stateCode==='AL'&&!electionCombinedRate&&effectiveBase>0n&&(alabamaRules.length||specialRates?.alabamaRateCategoryByLineId)){
     const category=specialRates?.alabamaRateCategoryByLineId?.[line.lineId];
     if(category!=='STANDARD'&&category!=='MANUFACTURING'&&category!=='FARM_MACHINERY')
       throw new Error('AL_GOVERNED_RATE_CATEGORY_REQUIRED:'+line.lineId);
     if(category!=='STANDARD'){
       reducedRate=pickTop(alabamaRules.filter(f=>factVal(f,'scope')==='AL_'+category
         &&lineApplicable(f,line,i,stateRateJurisdictions)),'AL_REDUCED_RATE_UNRESOLVED:'+category);
       const amount=factVal(reducedRate,'cap_rate');
       if(factVal(reducedRate,'cap_type')!=='RATE_CAP'||factVal(reducedRate,'currency')!=='USD'
         ||typeof amount!=='number'||!Number.isFinite(amount)||amount<=0||amount>0.35
         ||holidayRateOverride!==null
         ||rates.filter(r=>r.family==='STATE_RATE'&&factVal(r,'component_type')==='STATE'
           &&factVal(r,'rate_semantics')==='COMPONENT').length!==1)
         throw new Error('AL_REDUCED_RATE_BINDING_INVALID');
     }
   }
   const lineComponents: TaxComponent[] = [];
   for (const rf of rates) {
     used.add(rf.fact_id);
     let rate = holidayRateOverride ?? String(factVal(rf, 'rate') ?? '');
     if (!/^\d+(\.\d+)?$/.test(rate)) throw new Error('INVALID_RATE_FACT');
     const relation = compRules.find(x => String(factVal(x, 'component_type')) === String(factVal(rf, 'component_type')));
     const relationship = String(relation ? factVal(relation, 'relationship') : 'ADDITIVE');
     if (relation) used.add(relation.fact_id);
     if (relationship === 'INCLUDED_IN_PARENT') continue;
     if (relationship !== 'ADDITIVE' && relationship !== 'OVERRIDE') {
       throw new Error('RATE_RELATIONSHIP_UNIMPLEMENTED:' + relationship);
     }
     for (const cap of ordinaryCaps) {
       if (!appliesJurisdiction(cap, jurisdictions) || factVal(cap, 'cap_type') !== 'RATE_CAP' || factVal(cap, 'cap_rate') == null) continue;
       if (Number(rate) > Number(factVal(cap, 'cap_rate'))) rate = String(factVal(cap, 'cap_rate'));
       used.add(cap.fact_id);
     }
     if(reducedRate&&rf.family==='STATE_RATE'&&factVal(rf,'component_type')==='STATE'){
       rate=String(factVal(reducedRate,'cap_rate'));
       used.add(reducedRate.fact_id);
       capLedger.push({lineId:line.lineId,ruleId:reducedRate.fact_id,type:factVal(reducedRate,'scope'),rate});
     }
     let amount = componentAmount(lineBase, rate);
     for (const cap of ordinaryCaps) {
       if (!appliesJurisdiction(cap, jurisdictions) || factVal(cap, 'cap_type') !== 'TAX_AMOUNT_CAP' || factVal(cap, 'cap_amount') == null) continue;
       const limit = dollarsToCents(String(factVal(cap, 'cap_amount')));
       if (amount <= limit * taxDenominator) continue;
       amount = limit * taxDenominator;
       used.add(cap.fact_id);
       capLedger.push({lineId: line.lineId, ruleId: cap.fact_id, type: 'TAX_AMOUNT_CAP', capCents: toNum(limit)});
     }
     lineComponents.push({lineId: line.lineId, rateFactId: rf.fact_id, jurisdictionCode: rf.tax_jurisdiction_code,
       rate, taxableBaseCents: toNum(lineBase), relationship, amount});
   }
   if(i.stateCode==='TN'&&effectiveBase>0n&&(tennesseeRules.length||specialRates?.tennesseeSingleArticleByLineId)){
     const qualifies=specialRates?.tennesseeSingleArticleByLineId?.[line.lineId];
     if(typeof qualifies!=='boolean')throw new Error('TN_GOVERNED_SINGLE_ARTICLE_REQUIRED:'+line.lineId);
     if(qualifies){
       if(line.bundleId)throw new Error('TN_SINGLE_ARTICLE_BUNDLE_REQUIRES_SEPARATE_LINES');
       const band=pickTop(tennesseeRules.filter(f=>lineApplicable(f,line,i,stateRateJurisdictions)),
         'TN_SINGLE_ARTICLE_RULE_UNRESOLVED');
       const {base:bandBase,rate:bandRate}=tennesseeBandBase(band,effectiveBase,line.quantity);
       used.add(band.fact_id);
       capLedger.push({lineId:line.lineId,ruleId:band.fact_id,type:TENNESSEE_SINGLE_ARTICLE,taxableBaseCents:toNum(bandBase)});
       if(bandBase>0n)lineComponents.push({lineId:line.lineId,rateFactId:band.fact_id,
         jurisdictionCode:band.tax_jurisdiction_code,rate:bandRate,taxableBaseCents:toNum(bandBase),
         relationship:'ADDITIVE',amount:componentAmount(bandBase,bandRate)});
     }
   }
   if(electionCombinedRate&&election){
     if(holidayRateOverride!==null)throw new Error('AL_SSUT_HOLIDAY_RATE_OVERRIDE_UNSUPPORTED');
     lineComponents.push({lineId:line.lineId,rateFactId:election.fact_id,
       jurisdictionCode:election.tax_jurisdiction_code,rate:electionCombinedRate,taxableBaseCents:toNum(lineBase),
       relationship:'OVERRIDE',amount:componentAmount(lineBase,electionCombinedRate)});
   }
   if (electionLocalRate && election) {
     lineComponents.push({lineId: line.lineId, rateFactId: election.fact_id, jurisdictionCode: 'SELLER_ELECTION_LOCAL',
       rate: electionLocalRate, taxableBaseCents: toNum(lineBase), relationship: 'OVERRIDE',
       amount: componentAmount(lineBase, electionLocalRate)});
   }
   if (roundOnInvoice) {
     for (const component of lineComponents) invoiceComponents.push(component);
   } else {
     const {total, ledger} = settleTaxComponents(lineComponents, taxDenominator, roundingMode);
     componentLedger.push(...ledger);
     legalTax += total;
   }
   totalBase+=lineBase;baseLedger.push({lineId:line.lineId,grossCents:toNum(gross[idx]),allocatedDiscountCents:toNum(discountAlloc[idx]),allocatedChargeCents:toNum(chargeAlloc[idx]),taxableBaseCents:toNum(lineBase),taxableFraction});allocationLedger.push({lineId:line.lineId,allocatedDiscountCents:toNum(discountAlloc[idx]),allocatedChargeCents:toNum(chargeAlloc[idx])});bundleLedger.push({lineId:line.lineId,bundleId:line.bundleId??null})
 }
 if (roundOnInvoice) {
   const {total, ledger} = settleTaxComponents(invoiceComponents, taxDenominator, roundingMode);
   for (const component of ledger) componentLedger.push(component);
   legalTax = total;
 }
 const priorTax=toBig((i.adjustments??[]).filter(a=>a.kind==='PRIOR_TAX').reduce((s,a)=>s+a.amountCents,0));let credit=0n;if(priorTax){if(!credits.length)throw new Error('TAX_CREDIT_RULE_REQUIRED');const cr=pickTop(credits,'TAX_CREDIT_RULE_AMBIGUOUS');used.add(cr.fact_id);const method=String(factVal(cr,'calculation_method'));if(method==='MIN_OF_PRIOR_AND_LIABILITY'||method==='FULL_PRIOR_TAX')credit=priorTax<legalTax?priorTax:legalTax;else if(method==='FIXED_AMOUNT'){const m=dollarsToCents(String(factVal(cr,'max_credit_amount')??'0'));credit=m<legalTax?m:legalTax}else if(method==='PERCENTAGE'){credit=mulCentsByRate(legalTax,String(factVal(cr,'max_credit_rate')??'0'),roundingMode)}else throw new Error('TAX_CREDIT_METHOD_UNSUPPORTED:'+method);legalTax=legalTax>credit?legalTax-credit:0n}
 let mandatoryFees=0n;const feeLedger:any[]=[];
 const dcPrepaidCharges=[
   {feeCode:DC_PREPAID_WIRELESS_988,errorPrefix:'DC_988',context:specialRates?.dcPrepaidWireless988},
   {feeCode:DC_PREPAID_WIRELESS_E911,errorPrefix:'DC_E911',context:specialRates?.dcPrepaidWirelessE911},
 ] as const;
 for(const {feeCode,errorPrefix,context} of dcPrepaidCharges){
   const applicableRules=fees.filter(f=>factVal(f,'fee_code')===feeCode);
   if(!applicableRules.length&&!context)continue;
   if(i.stateCode!=='DC')throw new Error(errorPrefix+'_STATE_MISMATCH');
   if(!context)throw new Error(errorPrefix+'_GOVERNED_SITUS_AND_SALE_REQUIRED');
   if(context.treatment==='NOT_APPLICABLE')continue;
   if(legalTaxKind!=='SALES')throw new Error(errorPrefix+'_RETAIL_SALE_REQUIRED');
   const rule=pickTop(applicableRules,errorPrefix+'_RULE_UNRESOLVED');
   const rate=factVal(rule,'rate');
   if(factVal(rule,'calculation_method')!=='SPECIAL_RULE'||factVal(rule,'currency')!=='USD'
     ||factVal(rule,'taxable_itself')!==false||factVal(rule,'collection_responsibility')!=='SELLER'
     ||typeof rate!=='number'||!Number.isFinite(rate)||rate<=0||rate>0.35)
     throw new Error(errorPrefix+'_RULE_INVALID');
   const base=dcPrepaidWirelessChargeBase(context,new Set(governed.map(l=>l.lineId)),errorPrefix);
   const amount=mulCentsByRate(base,String(rate),roundingMode);
   mandatoryFees+=amount;
   used.add(rule.fact_id);
   feeLedger.push({factId:rule.fact_id,method:'SPECIAL_RULE',feeCode,
     chargeBaseCents:toNum(base),amountCents:toNum(amount)});
 }
 for(const f of fees.filter(f=>!dcPrepaidCharges.some(rule=>rule.feeCode===factVal(f,'fee_code')))){const applicable=governed.filter(l=>matchesProduct(f,l));if(!applicable.length)continue;const method=String(factVal(f,'calculation_method'));let cents=0n;if(method==='FIXED')cents=dollarsToCents(String(factVal(f,'amount')??'0'));else if(method==='PER_ITEM'||method==='PER_UNIT')cents=dollarsToCents(String(factVal(f,'amount')??'0'))*BigInt(applicable.reduce((n,l)=>n+l.quantity,0));else if(method==='PERCENTAGE_OF_BASE')cents=mulCentsByRate(totalBase,String(factVal(f,'rate')??'0'),roundingMode);else throw new Error('MANDATORY_FEE_METHOD_UNSUPPORTED:'+method);mandatoryFees+=cents;used.add(f.fact_id);feeLedger.push({factId:f.fact_id,method,amountCents:toNum(cents)})}
 const sellerClass=String((i.sellerContext as any).sellerClass??'ANY');const collectionMatches=collectionFacts.filter(f=>['ANY',sellerClass].includes(String(factVal(f,'seller_class'))));const collection=generalApplies?pickTop(collectionMatches,'SELLER_COLLECTION_RULE_UNRESOLVED'):null;if(collection)used.add(collection.fact_id);const sellerMustCollect=!directLouisianaUse&&generalApplies&&(Boolean(electionCombinedRate)||collectionRequired(collection,i));const marketplace=Boolean((i.sellerContext as any).marketplace);let marketplaceCollect=false;let marketplaceFact:Fact|null=null;if(marketplace&&!directLouisianaUse){marketplaceFact=pickTop(marketplaceFacts,'MARKETPLACE_RULE_UNRESOLVED');used.add(marketplaceFact.fact_id);marketplaceCollect=marketplaceRequired(marketplaceFact)}
 const checkoutTax=(sellerMustCollect||marketplaceCollect)?legalTax:null;const useTax=checkoutTax===null?legalTax:(legalTax>checkoutTax?legalTax-checkoutTax:0n);const totalGov=legalTax+mandatoryFees;const txId=randomUUID();const governedInput={...i,lines:governed.map(({__mappingId,__mappingSha256,...l}:any)=>l)};const mappingLedger=governed.map((l:any)=>({lineId:l.lineId,tcdsCategoryCode:l.tcdsCategoryCode,taxProductClass:l.taxProductClass,taxProductSubclass:l.taxProductSubclass??null,mappingId:l.__mappingId,mappingSha256:l.__mappingSha256}));
 const evidence={contractVersion:'zsl5-tax-quote-v1.2-final-freeze',engineVersion:'zsl5-v1.4.0',buildRunId,publicationId:pub.publication_id,evaluationAsOf:i.evaluationAsOf,input:governedInput,productMappingLedger:mappingLedger,regimeFactId:regime.fact_id,sourcingFactId:sourcing.fact_id,jurisdictionCodes:jurisdictions,...(governedAddress?{governedStreetAddressSha256:sha256(canonicalJson(governedAddress))}:{}),...(specialRates?{governedSpecialRateContextSha256:sha256(canonicalJson(specialRates))}:{}),rateSelectionLedger,componentLedger,baseLedger,holidayLedger,exemptionLedger,capLedger,bundleLedger,allocationLedger,collectionLedger:{factId:collection?.fact_id??null,sellerMustCollect},marketplaceLedger:{factId:marketplaceFact?.fact_id??null,marketplace,marketplaceCollect},electionLedger:{factId:election?.fact_id??null,electionCode:electionCode||null},creditLedger:{priorTaxCents:toNum(priorTax),creditCents:toNum(credit)},feeLedger,roundingLedger:{factId:rounding.fact_id,mode:roundingMode,precision,...(aggregateComponents?{componentRounding:false}:{}),...(roundOnInvoice?{basis:'INVOICE'}:{})},totals:{taxableBaseCents:toNum(totalBase),checkoutTaxEstimateCents:checkoutTax===null?null:toNum(checkoutTax),estimatedLegalTaxBurdenCents:toNum(legalTax),potentialUseTaxCents:toNum(useTax),mandatoryGovernmentFeesCents:toNum(mandatoryFees),totalGovernmentAcquisitionCostCents:toNum(totalGov)}};const evidenceSha=sha256(canonicalJson(evidence));
 if(persist){const inputSha=sha256(canonicalJson(governedInput));await c.query(`insert into zsl.zsl5_quote_transactions_v14(transaction_id,build_run_id,external_correlation_id,transaction_datetime,evaluation_as_of,purchase_channel,seller_context,buyer_tax_profile,location_context,input_document,input_sha256) values($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11)`,[txId,buildRunId,i.externalCorrelationId??null,i.transactionDate,i.evaluationAsOf,i.purchaseChannel,JSON.stringify(i.sellerContext),JSON.stringify(i.buyerTaxProfile),JSON.stringify({stateCode:i.stateCode,taxAddressId:i.taxAddressId,zip9:i.zip9,zip5:i.zip5,zsl2LocationId:i.zsl2LocationId,latitude:i.latitude,longitude:i.longitude}),JSON.stringify(governedInput),inputSha]);for(const l of governed)await c.query(`insert into zsl.zsl5_quote_line_items_v14(transaction_id,line_id,sku,quantity,unit_price_cents,tcds_category_code,tax_product_class,tax_product_subclass,tax_attributes) values($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[txId,l.lineId,l.sku,l.quantity,l.unitPriceCents,l.tcdsCategoryCode,l.taxProductClass,l.taxProductSubclass??null,JSON.stringify(l.attributes??{})]);for(const a of i.adjustments??[])await c.query(`insert into zsl.zsl5_quote_adjustments_v14(transaction_id,line_id,adjustment_kind,component_type,amount_cents,adjustment_document) values($1,$2,$3,$4,$5,$6::jsonb)`,[txId,a.lineId??null,a.kind,a.componentType,a.amountCents,JSON.stringify(a)]);await c.query(`insert into zsl.zsl5_tax_quote_evidence_v14(transaction_id,build_run_id,evaluation_as_of,state_code,jurisdiction_codes,taxable_base_cents,checkout_tax_estimate_cents,estimated_legal_tax_burden_cents,potential_use_tax_cents,mandatory_government_fees_cents,total_government_acquisition_cost_cents,component_ledger,taxable_base_ledger,sourcing_ledger,collection_ledger,marketplace_ledger,election_ledger,bundle_ledger,allocation_ledger,exemption_ledger,holiday_ledger,cap_ledger,credit_ledger,fee_ledger,rounding_ledger,confidence_score,confidence_label,missingness_status,source_fact_ids,evidence_document,evidence_sha256) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16::jsonb,$17::jsonb,$18::jsonb,$19::jsonb,$20::jsonb,$21::jsonb,$22::jsonb,$23::jsonb,$24::jsonb,$25::jsonb,1,'HIGH','PRESENT',$26::uuid[],$27::jsonb,$28)`,[txId,buildRunId,i.evaluationAsOf,i.stateCode,jurisdictions,toNum(totalBase),checkoutTax===null?null:toNum(checkoutTax),toNum(legalTax),toNum(useTax),toNum(mandatoryFees),toNum(totalGov),JSON.stringify(componentLedger),JSON.stringify(baseLedger),JSON.stringify({factId:sourcing.fact_id,sourcingBasis:factVal(sourcing,'sourcing_basis')}),JSON.stringify(evidence.collectionLedger),JSON.stringify(evidence.marketplaceLedger),JSON.stringify(evidence.electionLedger),JSON.stringify(bundleLedger),JSON.stringify(allocationLedger),JSON.stringify(exemptionLedger),JSON.stringify(holidayLedger),JSON.stringify(capLedger),JSON.stringify(evidence.creditLedger),JSON.stringify(feeLedger),JSON.stringify(evidence.roundingLedger),[...used],JSON.stringify(evidence),evidenceSha])}
 return {transactionId:txId,buildRunId,publicationId:String(pub.publication_id),evidenceSha256:evidenceSha,...evidence.totals,jurisdictionCodes:jurisdictions,confidenceLabel:'HIGH' as const}
}
export async function quoteTaxV14(c:PoolClient,b:string,i:QuoteInput,persist=true,governedAddress?:GovernedStreetAddress,specialRates?:GovernedSpecialRateContext){return quoteTaxV14Internal(c,b,i,persist,'ACTIVE',governedAddress,specialRates)}
export async function quoteTaxV14Candidate(c:PoolClient,b:string,i:QuoteInput,persist=false,governedAddress?:GovernedStreetAddress,specialRates?:GovernedSpecialRateContext){return quoteTaxV14Internal(c,b,i,persist,'CERTIFICATION',governedAddress,specialRates)}
