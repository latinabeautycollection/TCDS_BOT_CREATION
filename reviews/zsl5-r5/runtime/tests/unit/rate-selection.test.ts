import test from 'node:test';import assert from 'node:assert/strict';
import {selectApplicableRates} from '../../apps/zsl-tax-intelligence/src/zsl5/rate-selection.js';
import {quoteTaxV14Candidate} from '../../apps/zsl-tax-intelligence/src/zsl5/tax-quote-v14.service.js';
import type {RuntimeFact} from '../../apps/zsl-tax-intelligence/src/zsl5/runtime-semantics.js';
import type {PoolClient} from 'pg';

const fact=(family:string,value:Record<string,unknown>={},predicate:Record<string,unknown>={}):RuntimeFact=>({
 fact_id:family,family,state_code:'MA',tax_jurisdiction_code:'MA',tax_product_class:null,tax_product_subclass:null,
 purchase_channel:null,priority:100,value_document:value,predicate_document:predicate});
const source=(kind='SALES',direction='INTRASTATE')=>fact('SOURCING_RULE',
 {purchase_channel:'DELIVERY',sourcing_basis:'DELIVERY_DESTINATION'},
 {rate_selection:{contractVersion:'zsl5-rate-selection-v1',legalTaxKind:kind,direction}});
const product=(group='GENERAL')=>fact('PRODUCT_TAXABILITY',{taxable_fraction:'1'},{rate_group:group});
const rate=(kind:string,context='GENERAL_INTRASTATE',amount='0.0625',component='MA_BASE')=>fact('STATE_RATE',
 {rate:amount,rate_context:context,component_code:component,component_type:'STATE',rate_semantics:'COMPONENT',legal_tax_kind:kind});
const at='2026-11-02T12:00:00Z';
test('sales/use alternatives select one 6.25% base, never sum 12.5%',()=>{
 for(const kind of ['SALES','USE']){
  const r=selectApplicableRates([rate('SALES'),rate('USE')],source(kind),product(),at);
  assert.equal(r.length,1);assert.equal(r[0].value_document.legal_tax_kind,kind);assert.equal(r[0].value_document.rate,'0.0625');
 }
});
test('each of four explicit contexts selects the matching alternative',()=>{
 const rates=['GENERAL','FOOD_DRUG'].flatMap(group=>['INTRASTATE','INTERSTATE'].map(direction=>rate('SALES',group+'_'+direction)));
 for(const group of ['GENERAL','FOOD_DRUG'])for(const direction of ['INTRASTATE','INTERSTATE']){
  const selected=selectApplicableRates(rates,source('SALES',direction),product(group),at);
  assert.equal(selected.length,1);assert.equal(selected[0].value_document.rate_context,group+'_'+direction);
 }
});
test('sales versus use cannot substitute for missing transaction direction',()=>{
 assert.throws(()=>selectApplicableRates([rate('USE')],source('USE',''),product(),at),/RATE_DIRECTION/);
});
test('contextual rates need resolved sourcing and product facts',()=>{
 assert.throws(()=>selectApplicableRates([rate('SALES')],fact('SOURCING_RULE'),product(),at),/GOVERNED_RATE_SELECTION/);
 assert.throws(()=>selectApplicableRates([rate('SALES')],source(),fact('PRODUCT_TAXABILITY'),at),/GOVERNED_PRODUCT/);
});
test('mismatching and duplicate alternatives fail closed',()=>{
 assert.throws(()=>selectApplicableRates([rate('USE')],source('SALES'),product(),at),/NO_APPLICABLE/);
 assert.throws(()=>selectApplicableRates([rate('SALES'),rate('SALES')],source(),product(),at),/DUPLICATE/);
});
test('missing selected local component is rejected even if another local component matches',()=>{
 const local1=rate('SALES','GENERAL_INTRASTATE','0.01','CITY1');local1.family='LOCAL_RATE';
 const local2=rate('USE','GENERAL_INTRASTATE','0.01','CITY2');local2.family='LOCAL_RATE';
 assert.throws(()=>selectApplicableRates([rate('SALES'),local1,local2],source(),product(),at),/NO_APPLICABLE_RATE_COMPONENT:CITY2/);
});
test('legacy uncontexted rate remains compatible',()=>{
 const r=fact('STATE_RATE',{rate:'0.0625',component_type:'STATE'});
 assert.deepEqual(selectApplicableRates([r],fact('SOURCING_RULE'),null,at),[r]);
});
test('source calendar exclusion uses its explicit timezone',()=>{
 const r=rate('SALES');r.value_document.source_date_blocks=['2026-11-01'];r.value_document.source_timezone='America/New_York';
 assert.throws(()=>selectApplicableRates([r],source(),product(),'2026-11-02T02:00:00Z'),/NO_APPLICABLE/);
 assert.equal(selectApplicableRates([r],source(),product(),'2026-11-02T12:00:00Z').length,1);
});
test('invalid context and source timezone are rejected',()=>{
 assert.throws(()=>selectApplicableRates([rate('SALES','OTHER')],source(),product(),at),/UNSUPPORTED_RATE_CONTEXT/);
 const r=rate('SALES');r.value_document.source_date_blocks=['2026-11-02'];r.value_document.source_timezone='Wrong/Zone';
 assert.throws(()=>selectApplicableRates([r],source(),product(),at),/INVALID_SOURCE_TIMEZONE/);
});

function fixture(kind='SALES',direction='INTRASTATE',group='GENERAL'){
 const facts:Record<string,RuntimeFact[]>={
 TAX_REGIME:[fact('TAX_REGIME',{general_sales_tax_applies:true})],
 SOURCING_RULE:[source(kind,direction)],ROUNDING_RULE:[fact('ROUNDING_RULE',{rounding_mode:'HALF_UP',precision:2,round_at_line:true})],
 PRODUCT_TAXABILITY:[product(group)],STATE_RATE:[rate('SALES'),rate('USE')],
 SELLER_COLLECTION_RULE:[fact('SELLER_COLLECTION_RULE',{seller_class:'ANY',collection_requirement:'REQUIRED'})]};
 const queries:string[]=[];
 const quoteEvidence:unknown[][]=[];
 const client={query:async(sql:string,args:unknown[]=[])=>{
  queries.push(sql);let rows:unknown[];
  if(sql.includes('from zsl.zsl5_build_runs'))rows=[{build_run_id:'fixture-build'}];
  else if(sql.includes('from zsl.zsl5_national_publication_bindings_v14'))rows=[{publication_id:'fixture-publication'}];
  else if(sql.includes('from zsl.zsl5_tax_product_mappings_v14'))rows=[{mapping_id:'fixture-mapping',tax_product_class:'ELECTRONICS',tax_product_subclass:null,mapping_document:{},mapping_sha256:'f'.repeat(64)}];
  else if(sql.includes("family='TAX_JURISDICTION_ASSIGNMENT'"))rows=facts.TAX_JURISDICTION_ASSIGNMENT??[{fact_id:'fixture-location',value_document:{assignment_method:'STATEWIDE',assignment_value:'MA',jurisdiction_code:'MA'}}];
  else if(sql.includes('family=$3'))rows=facts[String(args[2])]??[];
  else if(sql.includes('insert into zsl.zsl5_tax_quote_evidence_v14')){quoteEvidence.push(args);rows=[];}
  else if(sql.includes('insert into zsl.zsl5_quote_transactions_v14')||sql.includes('insert into zsl.zsl5_quote_line_items_v14'))rows=[];
  else throw new Error('UNEXPECTED_FIXTURE_QUERY');
  return {rows,rowCount:rows.length};
 }} as unknown as PoolClient;
 const input={transactionDate:at,evaluationAsOf:at,purchaseChannel:'DELIVERY' as const,stateCode:'MA',
  sellerContext:{},buyerTaxProfile:{},lines:[{lineId:'line',sku:'synthetic-item',quantity:1,unitPriceCents:10000,tcdsCategoryCode:'ELECTRONICS'}]};
 return {client,input,facts,queries,quoteEvidence};
}
test('actual candidate quote entrypoint returns 625 cents for either resolved tax kind',async()=>{
 for(const kind of ['SALES','USE']){
  const f=fixture(kind);const r=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false);
  assert.equal(r.estimatedLegalTaxBurdenCents,625);assert.equal(r.checkoutTaxEstimateCents,625);
  assert.equal(f.queries.some(q=>/^\s*(insert|update|delete)/i.test(q)),false);
 }
});
test('advisory caller attributes cannot override resolved selection',async()=>{
 const f=fixture('SALES');f.input.sellerContext={legalTaxKind:'USE',direction:'INTERSTATE'};
 f.facts.STATE_RATE[1].value_document.rate='0.10';
 const r=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false);assert.equal(r.estimatedLegalTaxBurdenCents,625);
});
test('actual entrypoint rejects missing product binding and missing matching rate',async()=>{
 const p=fixture();p.facts.PRODUCT_TAXABILITY[0].predicate_document={};
 await assert.rejects(()=>quoteTaxV14Candidate(p.client,'fixture-build',p.input,false),/GOVERNED_PRODUCT/);
 const r=fixture('USE');r.facts.STATE_RATE=[rate('SALES')];
 await assert.rejects(()=>quoteTaxV14Candidate(r.client,'fixture-build',r.input,false),/NO_APPLICABLE/);
});
test('actual entrypoint selects each governed product and direction context',async()=>{
 const contexts=['GENERAL_INTRASTATE','GENERAL_INTERSTATE','FOOD_DRUG_INTRASTATE','FOOD_DRUG_INTERSTATE'];
 const amounts=['0.0625','0.06','0.03','0.02'];
 for(let n=0;n<contexts.length;n++){
  const group=n<2?'GENERAL':'FOOD_DRUG',direction=n%2===0?'INTRASTATE':'INTERSTATE';
  const f=fixture('SALES',direction,group);
  f.facts.STATE_RATE=contexts.map((c,i)=>rate('SALES',c,amounts[i]));
  const r=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false);
  assert.equal(r.estimatedLegalTaxBurdenCents,[625,600,300,200][n]);
 }
});
test('actual entrypoint excludes rates bound to a different product or channel',async()=>{
 const f=fixture();const other=rate('SALES','GENERAL_INTRASTATE','0.20','OTHER');other.tax_product_class='CLOTHING';
 const channel=rate('SALES','GENERAL_INTRASTATE','0.20','PICKUP');channel.purchase_channel='PHYSICAL_PICKUP';
 f.facts.STATE_RATE.push(other,channel);
 const r=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false);assert.equal(r.estimatedLegalTaxBurdenCents,625);
});

test('quote rounds the combined state and local tax once per line when required',async()=>{
 const f=fixture();
 f.input.lines[0].unitPriceCents=10;
 f.input.lines.push({...f.input.lines[0],lineId:'second-line'});
 const state=rate('SALES','GENERAL_INTRASTATE','0.04');
 const local=rate('SALES','GENERAL_INTRASTATE','0.03','COUNTY');
 local.family='LOCAL_RATE';
 local.fact_id='county-rate';
 local.value_document.component_type='COUNTY';
 f.facts.STATE_RATE=[state];
 f.facts.LOCAL_RATE=[local];
 f.facts.ROUNDING_RULE[0].value_document.component_rounding=false;
 f.facts.ROUNDING_RULE[0].value_document.round_at_invoice=false;
 const combined=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,true);
 assert.equal(combined.estimatedLegalTaxBurdenCents,2);
 assert.equal(combined.checkoutTaxEstimateCents,2);
 const [evidence]=f.quoteEvidence;
 const ledger=JSON.parse(String(evidence[11]));
 assert.deepEqual(ledger.map((entry:{taxAmountCents:number})=>entry.taxAmountCents),[1,0,1,0]);
 assert.equal(JSON.parse(String(evidence.at(-2))).roundingLedger.componentRounding,false);
 for(const policy of [true,undefined]){
  f.facts.ROUNDING_RULE[0].value_document.component_rounding=policy;
  const perComponent=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false);
  assert.equal(perComponent.estimatedLegalTaxBurdenCents,0);
 }
});

test('Indiana invoice rounding retains tax lost to item-by-item rounding',async()=>{
 const f=fixture();
 f.input.stateCode='IN';
 f.input.lines[0].unitPriceCents=20;
 f.input.lines.push({...f.input.lines[0],lineId:'second-line'});
 f.facts.TAX_JURISDICTION_ASSIGNMENT=[fact('TAX_JURISDICTION_ASSIGNMENT',{
  assignment_method:'STATEWIDE',assignment_value:'IN',jurisdiction_code:'IN',
 })];
 f.facts.STATE_RATE=[rate('SALES','GENERAL_INTRASTATE','0.07','IN_BASE')];
 Object.assign(f.facts.ROUNDING_RULE[0].value_document,{round_at_invoice:true,component_rounding:false});
 for (const rows of Object.values(f.facts)) {
  for (const row of rows) {
   row.state_code='IN';
   row.tax_jurisdiction_code='IN';
  }
 }
 const quote=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,true);
 assert.equal(quote.estimatedLegalTaxBurdenCents,3);
 assert.equal(JSON.parse(String(f.quoteEvidence[0].at(-2))).roundingLedger.basis,'INVOICE');
});

test('Florida invoice rounding combines sales tax and surtax across items',async()=>{
 const f=fixture();
 f.input.stateCode='FL';
 f.input.lines[0].unitPriceCents=8;
 f.input.lines.push({...f.input.lines[0],lineId:'second-line'});
 f.facts.TAX_JURISDICTION_ASSIGNMENT=[fact('TAX_JURISDICTION_ASSIGNMENT',{
  assignment_method:'STATEWIDE',assignment_value:'FL',jurisdiction_code:'FL',
 })];
 f.facts.STATE_RATE=[rate('SALES','GENERAL_INTRASTATE','0.06','FL_BASE')];
 const surtax=rate('SALES','GENERAL_INTRASTATE','0.005','FL_TEST_SURTAX');
 surtax.family='LOCAL_RATE';
 surtax.fact_id='fixture-surtax';
 surtax.value_document.component_type='COUNTY';
 f.facts.LOCAL_RATE=[surtax];
 Object.assign(f.facts.ROUNDING_RULE[0].value_document,{round_at_invoice:true,component_rounding:false});
 for (const rows of Object.values(f.facts)) {
  for (const row of rows) {
   row.state_code='FL';
   row.tax_jurisdiction_code='FL';
  }
 }
 const quote=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,true);
 assert.equal(quote.estimatedLegalTaxBurdenCents,1);
 assert.equal(JSON.parse(String(f.quoteEvidence[0].at(-2))).roundingLedger.basis,'INVOICE');
});

test('aggregate rounding applies the governed rate cap before summing',async()=>{
 const f=fixture();
 f.input.lines[0].unitPriceCents=10;
 f.facts.STATE_RATE=[rate('SALES','GENERAL_INTRASTATE','0.45')];
 f.facts.ROUNDING_RULE[0].value_document.component_rounding=false;
 f.facts.RATE_CAP_THRESHOLD_RULE=[fact('RATE_CAP_THRESHOLD_RULE',{cap_type:'RATE_CAP',cap_rate:'0.04'})];
 const result=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false);
 assert.equal(result.estimatedLegalTaxBurdenCents,0);
});

test('special tax regimes fail closed before computing a zero general-sales quote',async()=>{
 for(const regime_code of ['TRANSACTION_PRIVILEGE_TAX','GENERAL_EXCISE_TAX','GROSS_RECEIPTS_TAX']){
  const f=fixture();
  f.facts.TAX_REGIME=[fact('TAX_REGIME',{regime_code,general_sales_tax_applies:false})];
  await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false),
   {message:'ZSL5_V14_SPECIAL_TAX_REGIME_UNSUPPORTED:'+regime_code});
 }
});

test('district street range takes precedence over ZIP9 and requires a governed address',async()=>{
 const f=fixture();
 const range={zip5:'89109',zip4:'4310',street:'S LAS VEGAS BLVD',city:'LAS VEGAS',from:3833,to:3833,parity:'B'};
 f.facts.TAX_JURISDICTION_ASSIGNMENT=[
  fact('TAX_JURISDICTION_ASSIGNMENT',{assignment_method:'ZIP9',assignment_value:'891094310',jurisdiction_code:'COUNTY'}),
  fact('TAX_JURISDICTION_ASSIGNMENT',{assignment_method:'ADDRESS_RULE',jurisdiction_code:'DISTRICT',
   predicate:{sst_street_range:range}}),
 ];
 f.facts.STATE_RATE.forEach(r=>{r.tax_jurisdiction_code='DISTRICT'});
 f.facts.PRODUCT_TAXABILITY.forEach(r=>{r.tax_jurisdiction_code='DISTRICT'});
 const input={...f.input,taxAddressId:'fixture-id',zip9:'891094310'};
 const address={taxAddressId:'fixture-id',houseNumber:3833,street:range.street,city:range.city,zip5:range.zip5,zip4:range.zip4};
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',input,false),/SST_GOVERNED_STREET_ADDRESS_REQUIRED/);
 const result=await quoteTaxV14Candidate(f.client,'fixture-build',input,false,address);
 assert.deepEqual(result.jurisdictionCodes,['DISTRICT']);
 assert.equal(result.estimatedLegalTaxBurdenCents,625);
 const missingZip={...address,zip4:undefined};
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',input,false,missingZip),/SST_STREET_RANGE_ZIP4_REQUIRED/);
 f.facts.TAX_JURISDICTION_ASSIGNMENT[1].value_document.predicate={sst_street_range:{...range,parity:null}};
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',input,false,address),/SST_STREET_RANGE_PARITY_UNREVIEWED/);
});

test('NC qualifying food selects exactly one county component and rejects unresolved food classes',async()=>{
 const f=fixture('SALES','INTRASTATE','QUALIFYING_FOOD');
 f.facts.SOURCING_RULE[0].state_code='NC';
 const county=rate('SALES','QUALIFYING_FOOD_INTRASTATE','0.02','NC_COUNTY');
 county.family='LOCAL_RATE';
 county.value_document.component_type='COUNTY';
 const transit=rate('SALES','GENERAL_INTRASTATE','0.005','NC_TRANSIT');
 transit.family='LOCAL_RATE';
 transit.value_document.component_type='TRANSIT';
 f.facts.LOCAL_RATE=[county,transit];
 const r=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false);
 assert.equal(r.estimatedLegalTaxBurdenCents,200);
 f.facts.PRODUCT_TAXABILITY[0].predicate_document={rate_group:'FOOD_DRUG'};
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false),/NC_FOOD_CLASSIFICATION_REQUIRED/);
 f.facts.PRODUCT_TAXABILITY[0].predicate_document={rate_group:'QUALIFYING_FOOD'};
 f.facts.LOCAL_RATE=[transit];
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false),/NC_QUALIFYING_FOOD_COUNTY_RATE_REQUIRED/);
});

function specialRateFixture(state: 'AL' | 'TN' | 'LA' | 'DC', kind: 'SALES' | 'USE', stateRate: string) {
 const f=fixture(kind);
 f.input.stateCode=state;
 f.facts.TAX_JURISDICTION_ASSIGNMENT=[fact('TAX_JURISDICTION_ASSIGNMENT',
  {assignment_method:'STATEWIDE',assignment_value:state,jurisdiction_code:state})];
 f.facts.STATE_RATE=[rate(kind,'GENERAL_INTRASTATE',stateRate,state+'_BASE')];
 for(const rows of Object.values(f.facts))for(const row of rows){
  row.state_code=state;
  row.tax_jurisdiction_code=state;
 }
 return f;
}

test('Tennessee applies 2.75% to the in-band amount per qualified unit on both tax paths',async()=>{
 const cases=[
  {price:159999,quantity:1,tax:11200},{price:160000,quantity:1,tax:11200},
  {price:200000,quantity:1,tax:15100},{price:320000,quantity:1,tax:26800},
  {price:320001,quantity:1,tax:26800},{price:200000,quantity:2,tax:30200},
 ];
 for(const kind of ['SALES','USE'] as const){
  const f=specialRateFixture('TN',kind,'0.07');
  f.facts.RATE_CAP_THRESHOLD_RULE=[{...fact('RATE_CAP_THRESHOLD_RULE',{
   scope:'TN_SINGLE_ARTICLE',cap_type:'THRESHOLD',currency:'USD',threshold_operator:'GT',
   threshold_amount:1600,cap_amount:3200,threshold_effect:{effect_type:'ADDITIVE_RATE',rate:0.0275},
  }),state_code:'TN',tax_jurisdiction_code:'TN'}];
  for(const {price,quantity,tax} of cases){
   Object.assign(f.input.lines[0],{unitPriceCents:price,quantity});
   const quote=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,
    {tennesseeSingleArticleByLineId:{line:true}});
   assert.equal(quote.estimatedLegalTaxBurdenCents,tax,kind+' '+price+' × '+quantity);
  }
  Object.assign(f.input.lines[0],{unitPriceCents:200000,quantity:1});
  await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input),/TN_GOVERNED_SINGLE_ARTICLE_REQUIRED/);
  const ordinary=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,
   {tennesseeSingleArticleByLineId:{line:false}});
  assert.equal(ordinary.estimatedLegalTaxBurdenCents,14000);
  f.input.lines[0]={...f.input.lines[0],...{bundleId:'fixture-bundle'}};
  f.facts.BUNDLED_TRANSACTION_RULE=[fact('BUNDLED_TRANSACTION_RULE',{treatment:'SEPARATELY_STATED_COMPONENTS'})];
  await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,
   {tennesseeSingleArticleByLineId:{line:true}}),/TN_SINGLE_ARTICLE_BUNDLE_REQUIRES_SEPARATE_LINES/);
 }
});

test('Alabama SSUT verifies enrollment and replaces both ordinary components once',async()=>{
 const f=specialRateFixture('AL','USE','0.04');
 f.input.sellerContext={taxElectionCode:'AL_SSUT',sellerId:'seller-1',approvedParticipant:true};
 f.facts.LOCAL_RATE=[{...rate('USE','GENERAL_INTRASTATE','0.025','COUNTY'),
  family:'LOCAL_RATE',state_code:'AL',tax_jurisdiction_code:'AL'}];
 f.facts.SELLER_TAX_ELECTION=[{...fact('SELLER_TAX_ELECTION',{
  election_code:'AL_SSUT',effect_type:'RATE_OVERRIDE',override_value:'STATE_AND_LOCAL',
  elected_rate:0.08,seller_identifier:'seller-1',eligibility:{approvedParticipant:true},requires_transaction_input:true,
 }),state_code:'AL',tax_jurisdiction_code:'AL'}];
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input),/AL_SSUT_GOVERNED_SELLER_REQUIRED/);
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,
  {alabamaSellerId:'seller-2'}),/AL_SSUT_ENROLLMENT_UNRESOLVED/);
 const result=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{alabamaSellerId:'seller-1'});
 assert.equal(result.estimatedLegalTaxBurdenCents,800);
 assert.equal(result.checkoutTaxEstimateCents,800);
 f.facts.SOURCING_RULE[0].predicate_document.rate_selection.legalTaxKind='SALES';
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,
  {alabamaSellerId:'seller-1'}),/AL_SSUT_GOVERNED_USE_CONTEXT_REQUIRED/);
});

test('Alabama manufacturing and farm classifications reduce only the state rate',async()=>{
 const f=specialRateFixture('AL','SALES','0.04');
 const county=rate('SALES','GENERAL_INTRASTATE','0.025','COUNTY');
 county.value_document.component_type='COUNTY';
 f.facts.LOCAL_RATE=[{...county,family:'LOCAL_RATE',state_code:'AL',tax_jurisdiction_code:'AL'}];
 f.facts.RATE_CAP_THRESHOLD_RULE=['MANUFACTURING','FARM_MACHINERY'].map(category=>({
  ...fact('RATE_CAP_THRESHOLD_RULE',{scope:'AL_'+category,cap_type:'RATE_CAP',currency:'USD',cap_rate:0.015}),
  fact_id:category,state_code:'AL',tax_jurisdiction_code:'AL',
 }));
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input),/AL_GOVERNED_RATE_CATEGORY_REQUIRED/);
 for(const category of ['STANDARD','MANUFACTURING','FARM_MACHINERY'] as const){
  const result=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,
   {alabamaRateCategoryByLineId:{line:category}});
  assert.equal(result.estimatedLegalTaxBurdenCents,category==='STANDARD'?650:400);
 }
});

test('Louisiana individual direct use selects the single 9% combined rate and leaves checkout uncollected',async()=>{
 const f=specialRateFixture('LA','USE','0.05');
 const general=f.facts.STATE_RATE[0];
 f.facts.STATE_RATE.push({...general,fact_id:'direct-consumer',value_document:{
  rate:0.09,legal_tax_kind:'USE',component_code:'LA_DIRECT_USE',component_type:'STATE',
  rate_semantics:'COMBINED',combined_scope:'STATE_PLUS_LOCAL',louisiana_use_tax_path:'INDIVIDUAL_DIRECT',
 }});
 f.facts.LOCAL_RATE=[{...general,fact_id:'ordinary-parish',family:'LOCAL_RATE',value_document:{
  rate:0.03,legal_tax_kind:'USE',component_code:'LA_PARISH',component_type:'COUNTY',rate_semantics:'COMPONENT',
 }}];
 f.input.sellerContext={louisianaUseTaxPath:'INDIVIDUAL_DIRECT'};
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input),/LA_GOVERNED_USE_PATH_REQUIRED/);
 const direct=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{louisianaUseTaxPath:'INDIVIDUAL_DIRECT'});
 assert.equal(direct.estimatedLegalTaxBurdenCents,900);
 assert.equal(direct.potentialUseTaxCents,900);
 assert.equal(direct.checkoutTaxEstimateCents,null);
 const ordinary=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{louisianaUseTaxPath:'ORDINARY'});
 assert.equal(ordinary.estimatedLegalTaxBurdenCents,800);
 assert.equal(ordinary.checkoutTaxEstimateCents,800);
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',{
  ...f.input,adjustments:[{kind:'PRIOR_TAX',componentType:'STATE',amountCents:100}],
 },false,undefined,{louisianaUseTaxPath:'INDIVIDUAL_DIRECT'}),/LA_DIRECT_USE_SCOPE_MISMATCH/);
});

test('DC separately accounts for the 988 charge and applies bundle elections to the verified sales price',async()=>{
 const f=specialRateFixture('DC','SALES','0.10');
 f.facts.STATE_RATE[0].value_document={
  rate:0.10,legal_tax_kind:'SALES',component_code:'DC_PREPAID',component_type:'STATE',
  rate_semantics:'COMBINED',combined_scope:'STATE_ONLY',dc_filing_rate_category:'PREPAID_CALLING_CARDS',
 };
 f.facts.PRODUCT_TAXABILITY[0].predicate_document={dc_filing_rate_category:'PREPAID_CALLING_CARDS'};
 f.facts.MANDATORY_TRANSACTION_FEE=[{...fact('MANDATORY_TRANSACTION_FEE',{
  fee_code:'DC_PREPAID_WIRELESS_988',calculation_method:'SPECIAL_RULE',rate:0.02,currency:'USD',
  taxable_itself:false,collection_responsibility:'SELLER',
 }),state_code:'DC',tax_jurisdiction_code:'DC'}];
 const sale={lineIds:['line'],salesPriceCents:10000};
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input),/DC_988_GOVERNED_SITUS_AND_SALE_REQUIRED/);
 const cases=[
  {basis:'SALE_PRICE' as const,cents:200},
  {basis:'DISCLOSED_SERVICE_PRICE' as const,servicePriceCents:2000,cents:40},
  {basis:'BOOKS_AND_RECORDS' as const,servicePriceCents:2500,cents:50},
  {basis:'MINIMAL_SERVICE_ELECTION' as const,nonItemizedWirelessDeviceBundle:true,serviceMinutes:11,
   denominationCents:500,cents:0},
 ];
 for(const {cents,...basis} of cases){
  const quote=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{
   dcPrepaidWireless988:{treatment:'APPLIES',sales:[{...sale,...basis}]},
  });
  assert.equal(quote.estimatedLegalTaxBurdenCents,1000);
  assert.equal(quote.mandatoryGovernmentFeesCents,cents);
  assert.equal(quote.totalGovernmentAcquisitionCostCents,1000+cents);
 }
 const outside=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{
  dcPrepaidWireless988:{treatment:'NOT_APPLICABLE'},
 });
 assert.equal(outside.mandatoryGovernmentFeesCents,0);
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{
  dcPrepaidWireless988:{treatment:'APPLIES',sales:[{...sale,basis:'MINIMAL_SERVICE_ELECTION',
   nonItemizedWirelessDeviceBundle:true,serviceMinutes:11,denominationCents:501}]},
 }),/DC_988_MINIMAL_SERVICE_ELECTION_INVALID/);
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{
  dcPrepaidWireless988:{treatment:'APPLIES',sales:[{...sale,basis:'SALE_PRICE'},{...sale,basis:'SALE_PRICE'}]},
 }),/DC_988_GOVERNED_SALE_INVALID/);
 f.facts.MANDATORY_TRANSACTION_FEE.push({
  ...f.facts.MANDATORY_TRANSACTION_FEE[0],fact_id:'e911-rule',
  value_document:{...f.facts.MANDATORY_TRANSACTION_FEE[0].value_document,fee_code:'DC_PREPAID_WIRELESS_E911'},
 });
 const fullPrice={treatment:'APPLIES' as const,sales:[{...sale,basis:'SALE_PRICE' as const}]};
 await assert.rejects(()=>quoteTaxV14Candidate(f.client,'fixture-build',f.input,false,undefined,{
  dcPrepaidWireless988:fullPrice,
 }),/DC_E911_GOVERNED_SITUS_AND_SALE_REQUIRED/);
 const both=await quoteTaxV14Candidate(f.client,'fixture-build',f.input,true,undefined,{
  dcPrepaidWireless988:fullPrice,dcPrepaidWirelessE911:fullPrice,
 });
 assert.equal(both.estimatedLegalTaxBurdenCents,1000);
 assert.equal(both.mandatoryGovernmentFeesCents,400);
 const evidence=JSON.parse(String(f.quoteEvidence[0][26]));
 assert.deepEqual(evidence.feeLedger.map((fee:{feeCode:string;amountCents:number})=>[fee.feeCode,fee.amountCents]),[
  ['DC_PREPAID_WIRELESS_988',200],['DC_PREPAID_WIRELESS_E911',200],
 ]);
});
