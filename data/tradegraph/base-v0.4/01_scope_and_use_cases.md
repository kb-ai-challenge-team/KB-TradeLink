# TradeGraph Live Base Graph — Scope and Use Cases

## Coverage

- Period: **2021-01-01 through 2026-07-31**, Asia/Seoul
- Primary FX pair: **USD/KRW**
- Primary users: Korean SMEs, sole proprietors, exporters and importers without dedicated trade-risk teams
- Version: **0.1.0 curated base seed**

## Problem definition

Trade and macro information is distributed across central banks, customs, sanctions, trade-policy, shipping and insurance sources. The operational bottleneck is not the absence of information but the difficulty of determining **which change applies to a specific deal, how it changes the risk distribution, what evidence supports the conclusion and what action should be considered next**.

## Base-graph use cases

1. Reconstruct monetary-policy, tariff, sanctions and logistics events without using future revisions as if they were known earlier.
2. Build conditional evidence paths such as `MacroEvent → PolicyPressure → MarketConfirmation → FXRisk`, without asserting unsupported deterministic causality.
3. Identify rules and events relevant to export/import direction, country, currency, HS group, payment term and document status.
4. Materialize ontology-guided covariates for Chronos-2 through `KG2TS Context Compiler`.
5. Feed TradeLink `DealTwin` with validated event/risk changes and generate Signal Feed candidates.
6. Preserve abstention when evidence, entity resolution or market signals conflict.

## Inclusion criteria

An event is included when it has at least one direct official source and material relevance to one or more of: USD/KRW, Korean trade, customs/origin, sanctions/compliance, shipping/supply chains, trade insurance or Chronos-2 contextual forecasting.

## Exclusions

- Unverified social-media claims and generic news without official corroboration
- Full-text copies of copyrighted sources
- Exhaustive monthly macro observations or licensed consensus/market-price history
- Events after 2026-07-31
- Automatic product approval, legal opinions, FX direction guarantees or hedge execution

## Completion interpretation

This package is a **production-oriented schema and curated historical seed**, not a claim that every trade-relevant event in the world has been captured. Missing licensed data and exhaustive vintages are recorded in `17_known_gaps.md`.


## Layer boundary

Historical domain events are restricted to real-world macroeconomic, market, trade, regulatory, geopolitical and supply-chain developments. Forecast-model releases and system changes are recorded separately as system provenance and cannot directly generate trade risk or user-facing signals.
