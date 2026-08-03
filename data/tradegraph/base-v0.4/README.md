# TradeGraph Live Base Graph v0.4.0

Ontology and Historical Knowledge Base  
Coverage: **2021-01-01 to 2026-07-31**  
Primary pair: **USD/KRW**

## What this release adds

v0.4 connects the BLS indicator releases that v0.3 loaded but never wired into the relation
registry, and closes the isolated-entity backlog (34 → 3). See `18_version_changelog.md`.

## Important correction

This release separates **historical domain events** from **system/model provenance**. Chronos-2 is retained as a forecasting-model entity and model-release provenance record, but it is excluded from macroeconomic history, risk propagation, Chronos covariates and user Signal Feed candidates.

## Recommended reading order

1. `01_scope_and_use_cases.md`
2. `02_ontology_spec.yaml`
3. `15_quality_report.md`
4. `17_known_gaps.md`
5. `19_system_provenance_registry.jsonl`

For Neo4j 5.x, run `12_neo4j_constraints.cypher`, then `13_neo4j_seed.cypher`. Run `20_validate_registries.py` before every load.

## Status

Curated, evidence-bound and internally consistency-checked base seed. It does not claim exhaustive event coverage, legal interpretation or proven Chronos-2 FX forecasting accuracy.
