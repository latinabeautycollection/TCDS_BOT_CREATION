# ZSL5 R5 staging review

This review branch contains the ZSL5 V14 runtime candidate, its source-acquisition and coverage tooling, and a reproducible DC filing-rate replay. Everything is under `reviews/zsl5-r5` for review. The candidate migrations live under `runtime/database`. This branch applies no migrations and changes no application entrypoints or deployment configuration.

R5 is the national evidence baseline. This directory carries the candidate runtime used to test the existing rates against that baseline and the narrow DC replay inputs. The fixture inputs retain the publisher-derived rates and selector fields. They contain no database export or credentials.

## Reproduce locally

From `reviews/zsl5-r5/runtime` with Node.js 22 or newer:

```bash
npm ci
npm run build
npm test
node ../dc/test-dc-fr800-quote-matrix.mjs "$PWD" ../dc/specialty-rates.json ../dc/standard-rates.json ../dc/fr800-filing-matrix.json
```

Expected results are 53 regression tests, 18 publisher filing-rate cases, and three rejection cases. The replay uses fixture product, sourcing, and authority inputs. It needs no database.

## Verified staging evidence

- The isolated runtime on the acquisition server passed the replay against the exact 18 exported DC records. The older runtime snapshot stopped with `MIXED_COMBINED_COMPONENT_RATE_AMBIGUITY`. The passing candidate narrows rates by the governed filing category before checking their composition.
- The acquisition database contains the 18 authoritative DC rates and the separate E911 and 988 fee rules. The December check found zero authoritative DC product-taxability or sourcing records and zero V14 builds.
- The national baseline recorded 54 of 1,071 family coverage gates, zero of 51 local-authority gates, and zero of 51 address-resolution gates. The staged export matched 59 existing December rate records across 16 jurisdictions. These checks wrote no attestations.

## What reviewers can help locate

- The approved product-taxability and sourcing mappings, their source evidence, and any bulk compiler or loader manifest with its covered jurisdictions.
- The shared application entrypoint that supplies verified product, order, and location facts to the quote engine.
- One governed DC staging case covering the filing category, sales-versus-use sourcing, and the separate E911 and 988 applicability decisions.

Start with the [quote engine](runtime/apps/zsl-tax-intelligence/src/zsl5/tax-quote-v14.service.ts), [DC selector](runtime/apps/zsl-tax-intelligence/src/zsl5/dc-filing-rate-category.ts), [product taxonomy](runtime/docs/CATEGORY_TAXONOMY_V3.md), and [national loader](runtime/apps/zsl-tax-intelligence/src/zsl5/national-loader.ts).
