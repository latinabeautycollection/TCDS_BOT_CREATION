import type {RuntimeFact} from './runtime-semantics.js';
import {narrowDcFilingRates} from './dc-filing-rate-category.js';

const rateContexts = [
 'GENERAL_INTRASTATE', 'GENERAL_INTERSTATE', 'FOOD_DRUG_INTRASTATE', 'FOOD_DRUG_INTERSTATE',
 'QUALIFYING_FOOD_INTRASTATE', 'QUALIFYING_FOOD_INTERSTATE',
];

type Selection={direction:'INTRASTATE'|'INTERSTATE';legalTaxKind:'SALES'|'USE'};
function selection(sourcing:RuntimeFact):Selection {
 const p=sourcing.predicate_document?.rate_selection;
 // Read only the resolved sourcing fact, never an advisory caller attribute.
 if(!p||p.contractVersion!=='zsl5-rate-selection-v1')throw new Error('GOVERNED_RATE_SELECTION_REQUIRED');
 if(!['INTRASTATE','INTERSTATE'].includes(p.direction))throw new Error('RATE_DIRECTION_REQUIRED');
 if(!['SALES','USE'].includes(p.legalTaxKind))throw new Error('LEGAL_TAX_KIND_REQUIRED');
 return p;
}

export function selectApplicableRates(candidateRates:RuntimeFact[],sourcing:RuntimeFact,taxability:RuntimeFact|null,
 transactionDate:string):RuntimeFact[]{
 const {rates,governedSelection:dcFilingSelection}=narrowDcFilingRates(candidateRates,sourcing,taxability);
 const group=taxability?.predicate_document?.rate_group;
 const qualifyingFood=group==='QUALIFYING_FOOD';
 if(sourcing.state_code==='NC'&&group==='FOOD_DRUG')throw new Error('NC_FOOD_CLASSIFICATION_REQUIRED');
 if(qualifyingFood&&sourcing.state_code!=='NC')throw new Error('QUALIFYING_FOOD_RATE_GROUP_UNSUPPORTED');
 const hasContext=rates.some(r=>r.value_document?.rate_context!=null);
 const hasKind=rates.some(r=>r.value_document?.legal_tax_kind!=null);
 const resolved=(hasContext||hasKind||qualifyingFood)?selection(sourcing):null;
 let context:string|null=null;
 if(hasContext||qualifyingFood){
   if(!['GENERAL','FOOD_DRUG','QUALIFYING_FOOD'].includes(group))throw new Error('GOVERNED_PRODUCT_RATE_GROUP_REQUIRED');
   context=group+'_'+resolved!.direction;
 }
 const selected:RuntimeFact[]=[];
 const identities=new Set<string>();
 for(const rate of rates){
   const v=rate.value_document??{};
   if(qualifyingFood&&v.rate_context!==context)continue;
   if(v.rate_context!=null){
     if(!rateContexts.includes(v.rate_context))
       throw new Error('UNSUPPORTED_RATE_CONTEXT');
     if(v.rate_context!==context)continue;
   }
   if(v.legal_tax_kind!=null){
     if(!['SALES','USE'].includes(v.legal_tax_kind))throw new Error('UNSUPPORTED_LEGAL_TAX_KIND');
     if(v.legal_tax_kind!==resolved!.legalTaxKind)continue;
   }
   if(qualifyingFood&&(rate.family!=='LOCAL_RATE'||v.component_type!=='COUNTY'||v.rate_semantics!=='COMPONENT'))
     throw new Error('NC_QUALIFYING_FOOD_REQUIRES_COUNTY_COMPONENT');
   if(v.source_date_blocks!=null){
     if(!Array.isArray(v.source_date_blocks)||v.source_date_blocks.some((d:unknown)=>typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)))
       throw new Error('INVALID_SOURCE_DATE_BLOCKS');
     if(v.source_date_blocks.length){
       if(typeof v.source_timezone!=='string'||!v.source_timezone)throw new Error('SOURCE_TIMEZONE_REQUIRED');
       const at=new Date(transactionDate);if(!Number.isFinite(at.getTime()))throw new Error('INVALID_TRANSACTION_DATE');
       let parts:Intl.DateTimeFormatPart[];
       try{parts=new Intl.DateTimeFormat('en-US',{timeZone:v.source_timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at);}
       catch{throw new Error('INVALID_SOURCE_TIMEZONE');}
       const get=(type:string)=>parts.find(p=>p.type===type)?.value;
       if(v.source_date_blocks.includes(`${get('year')}-${get('month')}-${get('day')}`))continue;
     }
   }
   // Contextual alternatives must identify their physical component explicitly.
   if((hasContext||hasKind||dcFilingSelection)&&(!v.component_code||typeof v.component_code!=='string'))
     throw new Error('CONTEXTUAL_RATE_COMPONENT_ID_REQUIRED');
   const component=v.component_code??rate.fact_id;
   const key=JSON.stringify([rate.tax_jurisdiction_code,v.component_type??null,component]);
   if(identities.has(key))throw new Error('DUPLICATE_APPLICABLE_RATE_COMPONENT');
   identities.add(key);selected.push(rate);
 }
 if(dcFilingSelection){
   if(selected.length!==1)throw new Error('DC_FILING_RATE_REQUIRES_ONE_APPLICABLE_COMPONENT');
   return selected;
 }
 if(qualifyingFood){
   if(selected.length!==1)throw new Error('NC_QUALIFYING_FOOD_COUNTY_RATE_REQUIRED');
   return selected;
 }
 // Rates exclusive to the qualifying-food group do not participate in other contexts.
 // Require every referenced physical component to have an explicit matching
 // alternative. Missing food/use/direction coverage never silently becomes zero.
 for(const r of rates){
   const v=r.value_document??{};
   if(typeof v.rate_context==='string'&&v.rate_context.startsWith('QUALIFYING_FOOD_'))continue;
   const component=v.component_code??r.fact_id;
   const key=JSON.stringify([r.tax_jurisdiction_code,v.component_type??null,component]);
   if(!identities.has(key))throw new Error('NO_APPLICABLE_RATE_COMPONENT:'+String(component));
 }
 return selected;
}
