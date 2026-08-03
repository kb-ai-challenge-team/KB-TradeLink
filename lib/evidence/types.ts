/**
 * Evidence Drawer 가 렌더링하는 단위.
 *
 * design/02-data-model.md 의 Evidence 를 UI 서빙용으로 평탄화한 형태.
 * 서버·클라이언트가 공유하므로 직렬화 가능한 값만 담는다.
 */
export type EvidenceKind = "api" | "computation" | "corpus" | "document" | "rule";

export interface EvidenceEntry {
  id: string;
  kind: EvidenceKind;
  /** 사람이 읽는 출처명 */
  source: string;
  /** 기계용 식별자 — Provenance.sourceId */
  sourceId: string;
  title: string;
  /** 이 근거가 무엇에 쓰였는가 */
  summary: string;
  /** 표시용 기준시점 */
  asOf: string;
  /** 신선도·품질 라벨 */
  quality: string;
  /** 실데이터 여부. false 면 시연 데이터임을 UI 가 명시한다 */
  live: boolean;

  license?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  /** 최종 확인 주체 — 이 서비스가 결론을 내리지 않음을 명시 */
  finalAuthority?: string;

  /** kind=corpus|document — 원문 발췌 */
  snippet?: string;
  clauseRef?: string;
  page?: number;

  /** kind=computation — 수식과 입력값을 그대로 보여준다 */
  formula?: string;
  inputs?: Record<string, string | number>;
}
