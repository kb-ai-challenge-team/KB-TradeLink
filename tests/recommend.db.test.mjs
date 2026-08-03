import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { getSql } from "../lib/db/index.ts";
import { getDeal, listDeals } from "../lib/deal/repository.ts";
import { loadRun, saveRun, twinVersion } from "../lib/recommend/store.ts";

const hasDb = Boolean(process.env.DATABASE_URL);

const TEST_PREFIX = "__TEST__";

async function deleteTestRuns() {
  const sql = getSql();
  await sql`DELETE FROM recommendation_runs WHERE twin_version LIKE ${TEST_PREFIX + "%"}`;
}

function makeResult(overrides = {}) {
  return {
    eligible: [],
    excluded: [],
    abstained: [],
    crossNotes: [],
    rankedBy: "none",
    halted: false,
    hardBlocks: [],
    query: "",
    computedAt: new Date().toISOString(),
    ...overrides,
  };
}

let dealId = null;

before(async () => {
  if (!hasDb) return;
  await deleteTestRuns();
  const deals = await listDeals(1);
  assert.ok(deals.length > 0, "테스트를 위해서는 적재된 거래가 최소 1건 필요하다");
  dealId = deals[0].dealId;
});

after(async () => {
  if (!hasDb) return;
  await deleteTestRuns();
  const sql = getSql();
  const [{ n }] = await sql`
    SELECT count(*)::int AS n FROM recommendation_runs WHERE twin_version LIKE ${TEST_PREFIX + "%"}`;
  assert.equal(n, 0, "정리 실패 — __TEST__ 추천 실행이 공유 DB 에 남았다");
});

test("저장 → 조회 왕복", { skip: !hasDb }, async () => {
  const version = `${TEST_PREFIX}roundtrip`;
  const result = makeResult({ query: "왕복 테스트", rankedBy: "lead" });

  await saveRun(dealId, version, result, { modelVersion: "gpt-5-mini", catalogVersion: "v1" });
  const loaded = await loadRun(dealId, version);

  assert.ok(loaded, "저장 직후 조회되어야 한다");
  assert.equal(loaded.query, "왕복 테스트");
  assert.equal(loaded.rankedBy, "lead");
});

test("없는 키를 조회하면 null", { skip: !hasDb }, async () => {
  const loaded = await loadRun(dealId, `${TEST_PREFIX}nonexistent`);
  assert.equal(loaded, null);
});

test("같은 키로 두 번 저장하면 덮어써진다", { skip: !hasDb }, async () => {
  const version = `${TEST_PREFIX}overwrite`;

  await saveRun(dealId, version, makeResult({ query: "첫 번째" }));
  await saveRun(dealId, version, makeResult({ query: "두 번째" }));

  const sql = getSql();
  const rows = await sql`
    SELECT count(*)::int AS n FROM recommendation_runs
    WHERE deal_id = ${dealId} AND twin_version = ${version}`;
  assert.equal(rows[0].n, 1, "덮어쓰기라면 행이 1개여야 한다(새 행이 아니다)");

  const loaded = await loadRun(dealId, version);
  assert.equal(loaded.query, "두 번째", "최신 저장분이 반환되어야 한다");
});

test("twinVersion 은 twin 이 바뀌면 달라진다", { skip: !hasDb }, async () => {
  const record = await getDeal(dealId);
  assert.ok(record, "거래를 읽을 수 있어야 한다");

  const v1 = twinVersion(record.twin);
  const v2 = twinVersion({ ...record.twin, __probe: "changed" });

  assert.notEqual(v1, v2, "twin 내용이 바뀌면 버전 해시도 달라져야 한다");
});

test("twinVersion 은 키 순서에 안정적이다", { skip: !hasDb }, async () => {
  const a = { z: 1, a: { y: 2, x: [1, 2, 3] } };
  const b = { a: { x: [1, 2, 3], y: 2 }, z: 1 };

  assert.equal(twinVersion(a), twinVersion(b), "키 순서만 다르면 같은 버전이어야 한다");
});
