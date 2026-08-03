# Version Changelog

## 0.1.0 — 2026-07-31

- Frozen coverage window at 2021-01-01 through 2026-07-31, Asia/Seoul.
- Added canonical class hierarchy, conditional relation semantics and bitemporal fields.
- Added official-source catalog and evidence-bound historical seed events.
- Added Federal Reserve and Bank of Korea policy-rate observations.
- Added RCEP, Russia sanctions, U.S. export controls, IRA, CBAM, Red Sea disruptions, Section 301 and reciprocal-tariff events.
- Added Korea-U.S. 2025 trade arrangement events and 2026 origin-verification support program.
- Added Chronos-2 and KG2TS feature registry with past-only/known-future guardrails.
- Added Signal Feed templates, SHACL shapes and Neo4j constraints/seed script.
- Added registry-level quality validation and documented known gaps.


## 0.2.0 — 2026-07-31

- Removed Chronos-2 from the historical domain-event registry and moved the release to system provenance.
- Removed direct Chronos-2 → FXRisk and DealTwin ← Chronos-2 derivation errors.
- Added CovariateFrame, ForecastDistribution and deal-specific RiskAssessment artifacts with correct pipeline directions.
- Reclassified report publishers with `REPORTED_BY`/`PUBLISHED_BY`.
- Moved origin-risk mitigation from the support-program announcement event to the program entity.
- Replaced over-strong `SUPERSEDES` assertions with `UPDATES` or `ELABORATES` where appropriate.
- Replaced unsupported legal applicability of the announced Korea-U.S. arrangement with `CONCERNS`.
- Corrected U.S. Eastern time-zone offsets for Federal Reserve day-precision records.
- Added endpoint contracts, SHACL system-provenance constraints and an executable registry validator.

## 0.3.0

- Added 196 `IndicatorRelease` events from the BLS Public Data API v1 (CPI-U, unemployment rate, total nonfarm payrolls), 2021-01 onward.
- Values are taken verbatim from the API. No interpolation, no estimated surprises.
- BLS API v1 does not expose release timestamps. `eventTime` is the reference period end; `releasedAt` uses a conservative upper bound that is always on or after the actual release, so no event is dated before it could have been known. See `properties.timeSemantics`.
- v0.2 is left untouched so earlier measurements stay reproducible.

## 0.4.0

Connectivity release. v0.3 added 196 BLS events but no relations, so every one of them
sat in the graph as an unconnected node and the relation registry was byte-identical to
v0.2. v0.4 wires them in and closes the isolated-entity backlog. No numeric value was
changed or invented; every new relation cites an evidence record that already existed.

- Promoted the 196 BLS `IndicatorRelease` facts to first-class observations
  (`OBS-BLS-{seriesId}-{period}`), matching the existing Federal Reserve and Bank of Korea
  pattern of `Event -REPORTS-> Observation`. Values, units, periods and `releasedAt` are
  copied verbatim from the v0.3 events; `vintage` is `as_published` and the conservative
  release-time semantics are carried onto each observation.
- Added `REPORTED_BY` from each BLS release to `ENT-ACT-BLS`. The publisher is recorded as
  reporter, never as the causal actor of the underlying price or employment change.
- Started using `HAS_OBSERVATION`, which had been defined since v0.1 but never asserted.
  All 232 observations are now attached to their indicator, which also ends the
  isolation of `ENT-IND-FEDFUNDS` and `ENT-IND-BOKRATE`.
- Added `PUBLISHED_BY` from indicators and market variables to their publishing authority.
- Added `USES_CURRENCY` from exchange rates and the dollar index to their base, quote and
  basket-component currencies.
- Added `CONCERNS` from the Russia sanctions, BIS export-control and China tariff events to the
  jurisdictions in scope. Legal applicability is still not asserted.
- Added RCEP `APPLIES_TO` Japan and Viet Nam, alongside the existing Korea assertion.
- Added `ISSUED_BY` from the two K-SURE products to K-SURE, and widened the `ISSUED_BY`
  endpoint contract to admit `FinancialProduct`/`HedgeInstrument` subjects and `Insurer` objects.
- Added conditional settlement-method, market-regime and country-risk relations. All of them are
  `probable` with explicit `conditionalOn` properties; none is marked `confirmed`.
- Added `CONTRIBUTES_TO` from each rate hike to the hawkish regime and each cut to the dovish
  regime, `probable` and conditional. Holds contribute to neither.
- Backfilled `SUPPORTED_BY` rows for the 196 BLS events, which v0.3 left with inline
  `evidenceIds` but no provenance relation, and added them for every new node and relation.
- Regenerated `13_neo4j_seed.cypher` from the registries. v0.3 shipped the v0.2 seed unchanged,
  so the seed did not contain the BLS events at all.
- Regenerated `16_graph_statistics.json`, which v0.3 had left at v0.2 values.
- Isolated entities: 34 → 3. The ones that remain are documented in `17_known_gaps.md`.
- v0.2 and v0.3 are left untouched so earlier measurements stay reproducible.
