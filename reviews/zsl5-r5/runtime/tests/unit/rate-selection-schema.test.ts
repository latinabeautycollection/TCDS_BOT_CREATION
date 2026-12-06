import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {Ajv2020} from 'ajv/dist/2020.js';
const ajv=new Ajv2020({strict:false,allErrors:true});
ajv.addFormat('date-time',{type:'string',validate:v=>Number.isFinite(Date.parse(v))});
ajv.addFormat('date',{type:'string',validate:v=>/^\d{4}-\d{2}-\d{2}$/.test(v)});
const schema=(name:string)=>JSON.parse(readFileSync('apps/zsl-tax-intelligence/schemas/'+name+'.schema.json','utf8'));
const envelope=(type:string,payload:unknown)=>({record_type:type,state_code:'MA',natural_key:'synthetic:1',source_key:'synthetic',
 source_release_id:'synthetic',source_artifact_sha256:'a'.repeat(64),authority_rank:99,retrieved_at:'2026-11-02T12:00:00Z',
 parser_version:'synthetic',normalization_version:'synthetic',payload});
test('updated rate schema accepts explicit context and legal kind; rejects unknown kind and missing context fields',()=>{
 const validate=ajv.compile(schema('state-rate'));
 const payload={jurisdiction_code:'MA',component_code:'MA_BASE',component_type:'STATE',rate:0.0625,rate_semantics:'COMPONENT',
  legal_tax_kind:'SALES',rate_context:'GENERAL_INTRASTATE',interval_basis:'GOVERNED_INSTANT_HALF_OPEN',source_timezone:'America/New_York',source_date_blocks:[]};
 assert.equal(validate(envelope('STATE_RATE',payload)),true);
 assert.equal(validate(envelope('STATE_RATE',{...payload,legal_tax_kind:'OTHER'})),false);
 const missing:Record<string,unknown>={...payload};delete missing.source_timezone;
 assert.equal(validate(envelope('STATE_RATE',missing)),false);
});
test('sourcing schema validates complete selection contract and forbids guessed direction',()=>{
 const validate=ajv.compile(schema('sourcing'));
 const payload={purchase_channel:'DELIVERY',sourcing_basis:'DELIVERY_DESTINATION',priority:100,
  predicate:{rate_selection:{contractVersion:'zsl5-rate-selection-v1',direction:'INTERSTATE',legalTaxKind:'USE'}}};
 assert.equal(validate(envelope('SOURCING_RULE',payload)),true);
 const altered=structuredClone(payload);altered.predicate.rate_selection.direction='SALES';
 assert.equal(validate(envelope('SOURCING_RULE',altered)),false);
});
test('product-taxability schema rejects an unknown rate group',()=>{
 const validate=ajv.compile(schema('taxability'));
 const payload={tax_product_class:'ELECTRONICS',purchase_channels:['DELIVERY'],taxable_fraction:1,predicate:{rate_group:'GENERAL'}};
 assert.equal(validate(envelope('PRODUCT_TAXABILITY',payload)),true);
 assert.equal(validate(envelope('PRODUCT_TAXABILITY',{...payload,predicate:{rate_group:'ANY'}})),false);
});

test('the runtime and acquisition schemas accept the Tennessee additive threshold record',()=>{
 const payload={
  scope:'TN_SINGLE_ARTICLE',cap_type:'THRESHOLD',currency:'USD',
  threshold_amount:1600,threshold_operator:'GT',cap_amount:3200,
  threshold_effect:{effect_type:'ADDITIVE_RATE',rate:0.0275},
 };
 const input=envelope('RATE_CAP_THRESHOLD_RULE',payload);
 for(const schemaDocument of [schema('rate-cap-threshold-rule'),JSON.parse(readFileSync(
   'tools/zsl-tax-source-acquisition/schemas/rate-cap-threshold-rule.schema.json','utf8'))]){
  const validator=new Ajv2020({strict:false});
  validator.addFormat('date-time',{type:'string',validate:v=>Number.isFinite(Date.parse(v))});
  const validate=validator.compile(schemaDocument);
  assert.equal(validate({...input,state_code:'TN'}),true);
  assert.equal(validate({...input,state_code:'TN',payload:{...payload,
   threshold_effect:{effect_type:'ADDITIVE_RATE',rate:0.4}}}),false);
 }
});
