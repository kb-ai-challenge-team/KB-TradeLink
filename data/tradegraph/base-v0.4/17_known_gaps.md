# Known Gaps and Required Follow-up

1. **Licensed market consensus is absent.** Surprise features require timestamped pre-release consensus from an approved provider.
2. **Full real-time vintages are not bundled.** ALFRED/BLS/BEA release vintages must be ingested before leakage-safe model training.
3. **High-frequency market data is not bundled.** DXY, Treasury yields, NDF, VIX, USD/CNH and intraday USD/KRW require licensed or approved feeds.
4. **Historical inventory is curated, not exhaustive.** The graph captures material anchor events, not every monthly release, customs notice, sanctions update or shipping incident.
5. **Current sanctions screening must use live official lists.** Historical events in this graph cannot determine present-day compliance.
6. **HS-code and product-level coverage is skeletal.** Full tariff schedules, product-specific origin rules, CBAM CN codes and export-control classifications require dedicated normalized datasets.
7. **TradeLink internal products are illustrative.** KB pricing, limits, suitability, KYC and approval rules are not present.
8. **Chronos-2 is not validated on USD/KRW in this package.** The feature registry defines an evaluation-ready interface; it does not claim forecast improvement.
9. **Event-to-FX relations are conditional.** No deterministic claim such as employment strength directly causing rate hikes or USD appreciation is encoded.
10. **Natural-language source snapshots are not archived.** Production provenance should store hashes, retrieval timestamps and legally permitted source snapshots.
11. **Entity resolution is limited.** Corporate affiliates, beneficial ownership, bank accounts and multilingual counterparty aliases require a separate reviewed pipeline.
12. **Business-day calendars and settlement conventions are not materialized.** Deal-level timeline logic must integrate holiday and cut-off calendars.


## v0.2 semantic boundary

- System/model provenance has been separated, but a production implementation should use a dedicated model registry for deployment hashes, runtime dependencies, calibration versions and approvals.
- Conditional event-to-risk relations remain hypotheses for validation, not calibrated causal effects.
- Announcement dates do not automatically establish legal effectiveness; effective dates require separate regulatory evidence.


## v0.4 remaining isolated entities

Three entities still have no domain relationship. They are left unconnected on purpose: each
would require a relation we cannot currently evidence, and an unevidenced edge is worse than a
visible gap.

- **`ENT-IND-KRCPI`** — Korea consumer price inflation is published by Statistics Korea, which
  has no entry in the source catalog and therefore no entity to publish from. Connecting it
  requires adding `SRC-KOSTAT` and ingesting the series, not asserting a publisher we have not
  sourced.
- **`ENT-RISK-FRAUDRISK`** — trade fraud is in the risk vocabulary but no evidenced event,
  product or document rule in this package speaks to it. A fraud typology needs its own
  reviewed dataset (forged bills of lading, double financing, shell counterparties) before any
  relation can be asserted.
- **`ENT-ACT-AMAZONSCI`** — correctly isolated in the domain layer. Its relationships live in
  `19_system_provenance_registry.jsonl`, which is deliberately excluded from domain history,
  risk propagation, the signal feed and Chronos covariates.
