/**
 * 거래 상태 → 화면 라벨.
 *
 * 목록·대시보드가 각자 사전을 들고 있으면 같은 상태가 화면마다 다른 말로 보인다
 * ("확인 필요" vs "VERIFY"). 상태 이름은 하나뿐이므로 사전도 하나만 둔다.
 */
export const STATE_LABEL: Record<string, string> = {
  INTAKE: "조건 입력됨",
  STRUCTURE: "서류 구조화",
  ANALYZE: "분석 완료",
  SYNTHESIZE: "후보 정리",
  VERIFY: "확인 필요",
  APPROVE: "승인 대기",
  MONITOR: "모니터링",
  HALTED: "중지 (하드블록)",
};

/** 사전에 없는 상태는 원문 그대로 — 빈칸으로 지우면 무슨 상태인지 알 수 없다. */
export function stateLabel(state: string): string {
  return STATE_LABEL[state] ?? state;
}
