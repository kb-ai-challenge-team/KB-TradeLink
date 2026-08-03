/**
 * ivfflat probes 실측. `pnpm run ivfflat:probe`
 *
 * lists=10 · probes 기본값 1 이면 한 리스트만 훑는다. 플래너가 벡터 인덱스를 고르는 순간
 * vectorSearch 가 **에러 없이** 후보의 일부만 돌려준다. 리콜 층에서 가장 위험한 실패다.
 *
 * 순차 스캔 결과를 정답으로 두고, probes 를 올려가며 recall@k 가 1.0 이 되는 지점을 찾는다.
 *
 * `SET LOCAL` 은 트랜잭션 범위다. postgres-js 의 sql.begin() 으로 트랜잭션을 열고,
 * 그 안에서 SET LOCAL 과 검색 쿼리를 같은 커넥션 위에서 순서대로 실행한다 — 그래야
 * 세션 설정이 검색에 실제로 반영된다. 또한 SET 문은 바인드 파라미터를 받지 않으므로
 * (플레이스홀더를 쓰면 구문 오류가 난다) sql.unsafe() 로 문장을 분리 실행한다.
 * probes 값은 사용자 입력이 아니라 스크립트 내부 상수(1,2,3,5,10)라 리터럴 삽입이 안전하다.
 *
 * 읽기 전용: SELECT/EXPLAIN/SET LOCAL 만 실행한다. INSERT/UPDATE/DELETE 없음.
 */
import { closeDb, getSql } from "../lib/db/index";
import { env, openaiConfigured } from "../lib/env";
import { getOpenAI } from "../lib/llm/client";

const QUERIES = [
  "수출 선적 후 기한부 신용장 USD 거래 자금 공백 조달 유동성 환위험 헤지",
  "수출 선적 전 일람불 신용장 USD 거래 중소기업 정책자금",
  "수입 전신송금 KRW 거래 수입신용장 결제유예",
  "환율 변동 위험을 줄이는 파생상품",
  "구매기업 발주서 기반 생산자금 공급망금융",
];

const K = 10;
const PROBES_VALUES = [1, 2, 3, 5, 10];

type Sql = ReturnType<typeof getSql>;

async function embedQuery(query: string): Promise<number[]> {
  const response = await getOpenAI().embeddings.create({
    model: env.openai.embeddingModel,
    input: query,
  });
  return response.data[0].embedding;
}

function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** 순차 스캔을 강제해 얻는 정답 집합. ivfflat 인덱스를 전혀 타지 않는다. */
async function groundTruth(sql: Sql, vector: number[], k: number): Promise<string[]> {
  const vec = toVectorLiteral(vector);
  return sql.begin(async (tx) => {
    await tx.unsafe("SET LOCAL enable_indexscan = off");
    await tx.unsafe("SET LOCAL enable_bitmapscan = off");
    const rows = await tx<{ product_id: string }[]>`
      SELECT product_id
      FROM products
      WHERE effective_from <= CURRENT_DATE
        AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
      ORDER BY embedding <=> ${vec}::vector
      LIMIT ${k}`;
    return rows.map((r) => r.product_id);
  });
}

/** probes = N 을 건 상태에서 (플래너가 실제로 고르는 대로) 얻는 측정 결과 */
async function measured(sql: Sql, vector: number[], k: number, probes: number): Promise<string[]> {
  const vec = toVectorLiteral(vector);
  return sql.begin(async (tx) => {
    // SET 문은 바인드 파라미터를 받지 않는다 — probes 는 스크립트 내부 상수(1,2,3,5,10)라 안전하게 리터럴 삽입한다.
    await tx.unsafe(`SET LOCAL ivfflat.probes = ${probes}`);
    const rows = await tx<{ product_id: string }[]>`
      SELECT product_id
      FROM products
      WHERE effective_from <= CURRENT_DATE
        AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
      ORDER BY embedding <=> ${vec}::vector
      LIMIT ${k}`;
    return rows.map((r) => r.product_id);
  });
}

/** 집합 일치 recall — 26개 규모에서 동점·근접 벡터로 순위가 흔들리므로 순위가 아니라 집합으로 비교한다 */
function recallAtK(truth: string[], hit: string[]): number {
  if (truth.length === 0) return 1;
  const hitSet = new Set(hit);
  const matched = truth.filter((id) => hitSet.has(id)).length;
  return matched / truth.length;
}

async function explainVectorSearch(sql: Sql, vector: number[]): Promise<string> {
  const vec = toVectorLiteral(vector);
  const rows = await sql<{ "QUERY PLAN": string }[]>`
    EXPLAIN
    SELECT product_id
    FROM products
    WHERE effective_from <= CURRENT_DATE
      AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
    ORDER BY embedding <=> ${vec}::vector
    LIMIT ${K}`;
  const plan = rows.map((r) => r["QUERY PLAN"]).join("\n");
  // EXPLAIN 은 정렬 키에 벡터 리터럴 원문(1536차원)을 그대로 박아 넣는다 — 사람이 읽을 plan 이 아니므로 축약한다.
  return plan.replace(/'\[[-\d.,e]+\]'::vector/g, "'[<1536-dim vector>]'::vector");
}

async function main() {
  if (!openaiConfigured()) {
    throw new Error("OPENAI_API_KEY 가 없습니다. .env 를 확인하세요 (임베딩 5회 호출 필요).");
  }

  const sql = getSql();

  console.log(`\n▸ 질의 ${QUERIES.length}개 임베딩 중 (OpenAI ${env.openai.embeddingModel})...`);
  const embeddings = await Promise.all(QUERIES.map((q) => embedQuery(q)));

  console.log("\n▸ EXPLAIN — vectorSearch 와 같은 쿼리, 기본 세션 설정 (probes 미지정)");
  const plan = await explainVectorSearch(sql, embeddings[0]);
  console.log(plan);
  const usesIvfflat = /ivfflat|idx_products_embedding/i.test(plan);
  const usesSeqScan = /Seq Scan/i.test(plan);
  console.log(
    `\n  → 플래너 선택: ${usesIvfflat ? "ivfflat 인덱스 스캔" : usesSeqScan ? "순차 스캔 (Seq Scan)" : "판정 불가 — 위 plan 을 직접 확인"}`,
  );

  console.log("\n▸ recall@%d — 정답: 순차 스캔 강제, 측정: SET LOCAL ivfflat.probes = N", K);

  const perProbeRecalls = new Map<number, number[]>();

  for (let i = 0; i < QUERIES.length; i++) {
    const vector = embeddings[i];
    const truth = await groundTruth(sql, vector, K);
    console.log(`\n  [${i + 1}] ${QUERIES[i]}`);
    console.log(`      정답(순차스캔) top-${K}: ${truth.join(", ")}`);

    for (const probes of PROBES_VALUES) {
      const hit = await measured(sql, vector, K, probes);
      const recall = recallAtK(truth, hit);
      if (!perProbeRecalls.has(probes)) perProbeRecalls.set(probes, []);
      perProbeRecalls.get(probes)!.push(recall);
      console.log(`      probes=${String(probes).padStart(2)}: recall@${K} = ${recall.toFixed(3)}`);
    }
  }

  console.log("\n▸ probes 별 평균 recall@%d (질의 %d개)", K, QUERIES.length);
  let minProbesForFullRecall: number | null = null;
  for (const probes of PROBES_VALUES) {
    const recalls = perProbeRecalls.get(probes)!;
    const avg = recalls.reduce((a, b) => a + b, 0) / recalls.length;
    const allFull = recalls.every((r) => r >= 1);
    console.log(`  probes=${String(probes).padStart(2)}: 평균 recall@${K} = ${avg.toFixed(3)}${allFull ? "  (전 질의 1.000)" : ""}`);
    if (allFull && minProbesForFullRecall === null) minProbesForFullRecall = probes;
  }

  console.log("");
  if (minProbesForFullRecall !== null) {
    console.log(`▸ recall@${K} = 1.000 이 되는 최소 probes: ${minProbesForFullRecall}`);
  } else {
    console.log(`▸ 시험한 probes 값(${PROBES_VALUES.join(",")}) 안에서 recall@${K} = 1.000 에 도달하지 못했다.`);
  }
  console.log("");
}

main()
  .catch((error) => {
    console.error("\n✗ ivfflat probe 측정 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
