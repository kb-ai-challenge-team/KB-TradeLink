/**
 * Neo4j 미러 — **채택하지 않음**. 이 모듈은 비활성 스텁이다.
 *
 * 원본 PR 은 검증된 mutation 을 `MERGE (n:TradeGraphRuntime {id})` 로 단일 라벨에
 * `payloadJson` 문자열째 밀어넣었다. 관계 탐색도 유사경로 조회도 불가능해
 * 그래프로 기능하지 않았고, 실제 그래프 질의는 전부 인메모리 JS 가 처리했다.
 *
 * 엔티티 108 · 관계 824 규모는 Postgres 재귀 CTE 로 충분하고, 저장소를 둘로 나누면
 * Evidence 계보가 쪼개져 근거 드로어의 단일 경로가 깨진다. t3.large 한 대에
 * 앱·Chronos 와 함께 올리기에도 부담이다.
 *
 * 호출부(agent-harness · review)의 mirror 분기는 `config.neo4j.uri` 가 비어 있으면
 * 실행되지 않는다. 분기를 도려내는 대신 여기서 비활성으로 고정해 원본 제어흐름을
 * 그대로 둔다 — 나중에 그래프 DB 를 다시 검토하더라도 접합점이 남아 있다.
 */

export async function mirrorValidatedMutation(
  _mutation?: unknown,
): Promise<"disabled"> {
  return "disabled";
}

export async function checkNeo4j(): Promise<{
  configured: boolean;
  ready: boolean;
  error?: string;
}> {
  return { configured: false, ready: false };
}
