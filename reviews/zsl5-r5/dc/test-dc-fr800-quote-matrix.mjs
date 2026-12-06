import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [runtime, specialtyFile, standardFile, reviewFile] = process.argv.slice(2);
const {quoteTaxV14Candidate} = await import(pathToFileURL(resolve(runtime,
  'dist/apps/zsl-tax-intelligence/src/zsl5/tax-quote-v14.service.js')));
const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
const special = load(specialtyFile).releases[0].records;
const standard = load(standardFile).releases.find(r => r.state === 'DC').records;
const matrix = load(reviewFile).categories;
const at = '2026-12-01T12:00:00Z';
const jurisdiction = 'US:TAX:STATE:11';
const fact = (family, value_document, predicate_document = {}, id = family) => ({
  fact_id: id, family, state_code: 'DC', tax_jurisdiction_code: jurisdiction, priority: 100,
  tax_product_class: null, tax_product_subclass: null, purchase_channel: null, value_document, predicate_document,
});
const rateFacts = [...standard,...special].map(row => fact('STATE_RATE',row.payload,{},row.natural_key));
const facts = {
  TAX_REGIME:[fact('TAX_REGIME',{regime_code:'SALES_USE',general_sales_tax_applies:true})],
  ROUNDING_RULE:[fact('ROUNDING_RULE',{rounding_mode:'HALF_UP',precision:2,round_at_line:true})],
  SELLER_COLLECTION_RULE:[fact('SELLER_COLLECTION_RULE',{seller_class:'ANY',collection_requirement:'REQUIRED'})],
  STATE_RATE:rateFacts,
};
const client = {query:async (sql,args=[]) => {
  let rows;
  if (sql.includes('from zsl.zsl5_build_runs')) rows=[{build_run_id:'fixture-build'}];
  else if (sql.includes('from zsl.zsl5_national_publication_bindings_v14')) rows=[{publication_id:'fixture-publication'}];
  else if (sql.includes('from zsl.zsl5_tax_product_mappings_v14')) rows=[{
    mapping_id:'fixture-map',tax_product_class:'FIXTURE_PRODUCT',tax_product_subclass:null,
    mapping_document:{},mapping_sha256:'1'.repeat(64),
  }];
  else if (sql.includes("family='TAX_JURISDICTION_ASSIGNMENT'")) rows=[{value_document:{
    assignment_method:'STATEWIDE',assignment_value:'DC',jurisdiction_code:jurisdiction,
  }}];
  else if (sql.includes('family=$3')) rows=facts[args[2]]??[];
  else throw new Error('UNEXPECTED_FIXTURE_QUERY: '+sql);
  return {rows,rowCount:rows.length};
}};
const input={transactionDate:at,evaluationAsOf:at,purchaseChannel:'DELIVERY',stateCode:'DC',
  sellerContext:{},buyerTaxProfile:{},
  lines:[{lineId:'fixture-line',sku:'fixture-item',quantity:1,unitPriceCents:10000,tcdsCategoryCode:'ELECTRONICS'}]};
function setGoverned(category,kind) {
  facts.PRODUCT_TAXABILITY=[fact('PRODUCT_TAXABILITY',{taxable_fraction:'1'},
    category?{dc_filing_rate_category:category}:{})];
  facts.SOURCING_RULE=[fact('SOURCING_RULE',{purchase_channel:'DELIVERY',sourcing_basis:'DELIVERY_DESTINATION'},
    {rate_selection:{contractVersion:'zsl5-rate-selection-v1',direction:'INTRASTATE',legalTaxKind:kind}})];
}
for (const line of matrix) {
  setGoverned(line.taxCategory,line.legalTaxKind);
  const quote=await quoteTaxV14Candidate(client,'fixture-build',input,false);
  assert.equal(quote.estimatedLegalTaxBurdenCents,Math.round(10000*Number(line.rateFraction)),String(line.publisherFormLine));
}
assert.equal(matrix.length,18);
setGoverned(undefined,'SALES');
await assert.rejects(()=>quoteTaxV14Candidate(client,'fixture-build',input,false),/GOVERNED_DC_FILING_RATE_CATEGORY_REQUIRED/);
setGoverned('PARKING','SALES');
facts.STATE_RATE=rateFacts.filter(r=>r.value_document.dc_filing_rate_category!=='PARKING');
await assert.rejects(()=>quoteTaxV14Candidate(client,'fixture-build',input,false),/DC_FILING_RATE_CATEGORY_UNRESOLVED:PARKING/);
facts.STATE_RATE=[...rateFacts,rateFacts.find(r=>r.value_document.dc_filing_rate_category==='PARKING'
  &&r.value_document.legal_tax_kind==='SALES')];
await assert.rejects(()=>quoteTaxV14Candidate(client,'fixture-build',input,false),/DUPLICATE_APPLICABLE_RATE_COMPONENT/);
console.log(JSON.stringify({status:'DC_FR800_QUOTE_MATRIX_PASS',publisherCases:18,negativeCases:3,
  productSourcingAndAuthority:'TEST_ONLY_FIXTURES',databaseConnected:false,productionWrites:0}));
