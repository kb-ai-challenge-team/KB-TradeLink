# Data Dictionary

## Registry files

| File | Primary key | Purpose |
|---|---|---|
| `04_entity_registry.jsonl` | `entityId` | Canonical actors, jurisdictions, currencies, indicators, risks, regulations, products and model components |
| `05_event_registry.jsonl` | `eventId` | Confirmed historical events and conditional interpretations |
| `06_observation_registry.jsonl` | `observationId` | Numeric observations and vintages |
| `07_relation_registry.jsonl` | `relationId` | Evidence-bound directed relation assertions |
| `08_evidence_registry.jsonl` | `evidenceId` | Provenance records and source locators |
| `09_feature_registry.csv` | `featureId` | Chronos-2/KG2TS target and covariate metadata |
| `10_signal_templates.jsonl` | `signalId` | UI Signal Feed templates and deal filters |
| `19_system_provenance_registry.jsonl` | `systemEventId` | Model-release, deployment and evaluation provenance excluded from domain history |

## Common fields

- `sourceIds`: source-catalog identifiers.
- `evidenceIds`: evidence records supporting the object.
- `confidence`: epistemic confidence in the mapping/claim, not a calibrated probability of market direction.
- `reviewStatus`: `confirmed`, `probable`, `possible`, `conflicting`, `abstained`, `deprecated` or `superseded`.
- `recordedAt`: graph transaction time.
- `eventTime`, `releasedAt`, `observedAt`, `validFrom`, `validTo`: real-world and knowledge-time fields.

## Fact / interpretation boundary

`facts` contain directly sourced statements or values. `interpretations` contain conditional, non-deterministic implications. The latter must not be surfaced to users as confirmed facts.

## Relation semantics

- `CAUSES` is intentionally absent from the seed graph.
- `CONTRIBUTES_TO`, `MAY_INCREASE`, `AFFECTS` and `CONFIRMS` are conditional and require context.
- `MITIGATES` means a control can reduce risk if eligibility, pricing, timing and execution conditions are satisfied.
- `ELIGIBLE_FOR` means the subject may be evaluated; it is not final approval.

## Chronos-2 fields

- `pastOnly=true`: feature may only use values known at or before prediction time.
- `knownInFuture=true`: only predetermined schedules/dates, never future macro actuals.
- `availabilityLag`: minimum real-time delay before a feature is available.
- `revisionPolicy`: how later revisions are stored and replayed.


## System provenance boundary

- `ModelRelease` is not a `MacroEvent` or `MarketEvent`.
- A forecasting model `GENERATES` a `ForecastDistribution`, never `FXRisk`.
- `RiskAssessment` is derived from both the forecast distribution and DealTwin exposure/constraints.
- `REPORTED_BY` means the organization reported the event; it does not assert the organization caused or issued it.
- `INDICATES` connects a market observation to a risk state without asserting causality.
