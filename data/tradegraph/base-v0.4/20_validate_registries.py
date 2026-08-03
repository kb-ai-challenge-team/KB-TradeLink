#!/usr/bin/env python3
from __future__ import annotations
import csv, json, sys
from collections import Counter
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent
START = datetime.fromisoformat('2021-01-01T00:00:00+09:00')
END = datetime.fromisoformat('2026-07-31T23:59:59+09:00')

def jl(name):
    return [json.loads(x) for x in (ROOT/name).read_text(encoding='utf-8').splitlines() if x.strip()]

def fail(msg, errors): errors.append(msg)

entities=jl('04_entity_registry.jsonl'); events=jl('05_event_registry.jsonl'); observations=jl('06_observation_registry.jsonl')
relations=jl('07_relation_registry.jsonl'); evidence=jl('08_evidence_registry.jsonl'); system=jl('19_system_provenance_registry.jsonl')
errors=[]; warnings=[]
sets={
 'Entity': {x['entityId'] for x in entities}, 'Event': {x['eventId'] for x in events},
 'Observation': {x['observationId'] for x in observations}, 'Evidence': {x['evidenceId'] for x in evidence},
 'System': {x['systemEventId'] for x in system},
}
all_ids=set().union(*sets.values())
if sum(map(len,sets.values())) != len(all_ids): fail('Duplicate node IDs across registries', errors)
rel_ids=[x['relationId'] for x in relations]
if len(rel_ids)!=len(set(rel_ids)): fail('Duplicate relation IDs', errors)
for r in relations:
    if r['fromEntityId'] not in all_ids and r['fromEntityId'] not in set(rel_ids): fail(f"Missing relation source {r['relationId']}",errors)
    if r['toEntityId'] not in all_ids: fail(f"Missing relation target {r['relationId']}",errors)
    if not r.get('evidenceIds'): fail(f"No evidence on {r['relationId']}",errors)
for collection,key in [(entities,'entityId'),(events,'eventId'),(observations,'observationId')]:
    for x in collection:
        if not x.get('evidenceIds'): fail(f"No evidence on {x[key]}",errors)
for e in events:
    if e['eventType'] in {'TechnologyRelease','ModelRelease','ModelDeployment'}: fail(f"System event in history: {e['eventId']}",errors)
    for field in ('eventTime','releasedAt'):
        if e.get(field):
            dt=datetime.fromisoformat(e[field].replace('Z','+00:00')).astimezone(START.tzinfo)
            if not START<=dt<=END: fail(f"Out-of-scope event time {e['eventId']} {field}",errors)
for s in system:
    for flag in ('eligibleForHistoricalDomainTimeline','eligibleForRiskPropagation','eligibleForSignalFeed','eligibleForChronosCovariate'):
        if s.get(flag) is not False: fail(f"System event flag must be false: {s['systemEventId']} {flag}",errors)
entity_type={x['entityId']:x['entityType'] for x in entities}
for r in relations:
    if r['relationType']=='GENERATES':
        if entity_type.get(r['fromEntityId'])!='TimeSeriesFoundationModel' or entity_type.get(r['toEntityId'])!='ForecastDistribution':
            fail(f"Invalid GENERATES endpoints: {r['relationId']}",errors)
    if r['relationType'] in {'AFFECTS','INDICATES','CONTRIBUTES_TO','CONFIRMS','MAY_INCREASE','MAY_DECREASE'} and r['reviewStatus']=='confirmed':
        fail(f"Conditional relation marked confirmed: {r['relationId']}",errors)
for old in ('EVT-CHRONOS2-2025-10-20','REL-KG2TS-GENERATES-CHRONOS','REL-CHRONOS-AFFECTS-FXRISK','REL-DEALTWIN-CONSUMES-FX'):
    for p in ROOT.iterdir():
        if p.is_file() and p.name != '20_validate_registries.py' and old in p.read_text(encoding='utf-8',errors='ignore'):
            fail(f"Stale logical-error identifier {old} in {p.name}",errors)
try:
    from rdflib import Graph
    Graph().parse(ROOT/'11_constraints.shacl.ttl',format='turtle')
except Exception as exc: fail(f"SHACL Turtle parse failed: {exc}",errors)
print(json.dumps({'criticalErrors':errors,'warnings':warnings,'counts':{'entities':len(entities),'events':len(events),'observations':len(observations),'relations':len(relations),'evidence':len(evidence),'systemProvenanceEvents':len(system)}},ensure_ascii=False,indent=2))
sys.exit(1 if errors else 0)
