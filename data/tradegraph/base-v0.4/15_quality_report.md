# Quality Validation Report — v0.4.0

## Result

- Critical registry/schema errors: **0**
- Entities: **108**
- Historical domain events: **253**
- System provenance events: **1**
- Observations: **232**
- Relations: **2,634** — **943** between graph nodes, **1,691** provenance (`SUPPORTED_BY`)
- Evidence records: **237**
- Evidence coverage: **100%** for entities, events, observations and relations
- Isolated entities: **3** of 108 (2.8%), down from 34 (31.5%) in v0.3
- Highest node degree: **200** (`ENT-ACT-BLS`)
- SHACL Turtle syntax: **PASS**
- Semantic endpoint audit: **PASS**

## What v0.4 fixed

1. v0.3 added 196 BLS events but shipped a relation registry byte-identical to v0.2, so all
   196 were unconnected nodes. They now carry reporter, observation and indicator relations.
2. `HAS_OBSERVATION` was defined from v0.1 but never asserted, leaving every policy-rate
   indicator isolated from its own observations.
3. The 196 BLS events had `evidenceIds` but no `SUPPORTED_BY` rows, so they were the only
   nodes in the graph without a provenance relation.
4. `13_neo4j_seed.cypher` and `16_graph_statistics.json` in v0.3 were stale v0.2 copies.

## Boundaries held while fixing it

- No value was interpolated, estimated or invented. Every added relation cites an evidence
  record that already existed in the registry.
- Conditional relation types (`CONTRIBUTES_TO`, `MAY_INCREASE`, `MAY_DECREASE`, `AFFECTS`,
  `INDICATES`, `CONFIRMS`) remain `probable` with explicit conditions. None was promoted to
  `confirmed`.
- A publisher is still never treated as the causal actor of what it reports.
- Rate holds were not counted toward either policy regime.

## Remaining warning

3 entities have no non-provenance domain relationship: `ENT-ACT-AMAZONSCI`, `ENT-IND-KRCPI`, `ENT-RISK-FRAUDRISK`.
Each is explained in `17_known_gaps.md`; none is connected by a relation we cannot evidence.

## Scope statement

This validates internal logic and registry consistency. It does not establish causal FX effects,
legal applicability, licensed consensus data coverage or Chronos-2 forecasting performance.
