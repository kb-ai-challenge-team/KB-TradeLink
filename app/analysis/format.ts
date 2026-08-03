/**
 * 화면 표시용 포맷 헬퍼.
 *
 * 뷰가 여러 파일로 쪼개져도 같은 값이 같은 색·같은 표기를 갖게 하려면
 * 이 세 함수가 단 한 곳에만 있어야 한다.
 */

/**
 * 위험 색 -> pill 클래스.
 * 보류(grey)는 절대 ok 로 칠하지 않는다 — 근거가 없는 것을 안전한 것으로 읽게 된다.
 */
export function pillTone(color: "red" | "orange" | "yellow" | "green" | "grey"): string {
  if (color === "red") return "danger";
  if (color === "orange" || color === "yellow") return "caution";
  if (color === "green") return "ok";
  return "neutral";
}

export function usd(value: number) {
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

/** 점수 하나에 색을 두 번 입히지 않는다 — 65 이상만 상태색을 얻는다 */
export function scoreTone(score: number | null) {
  return score !== null && score >= 65 ? "hot" : "";
}
