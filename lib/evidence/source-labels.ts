/**
 * 출처 식별자 -> 사람이 읽는 라벨.
 *
 * 서버(근거 레지스트리)와 클라이언트(차트 출처 표기)가 **같은 사전**을 봐야 한다.
 * 화면에서 따로 매핑하면 새 소스가 붙을 때마다 'BOK_ECOS' 같은 원문이 샌다.
 *
 * 이 파일은 의도적으로 의존성이 없다 — registry.ts 는 DB 를 잡으므로
 * "use client" 컴포넌트가 그걸 import 하면 postgres 가 브라우저 번들로 딸려온다.
 */
const SOURCE_LABELS: Record<string, string> = {
  BOK_ECOS: "한국은행 ECOS",
  KEXIM_OPENAPI: "한국수출입은행 현재환율",
  // 공급사명은 화면·챗에 노출하지 않는다 — 출처의 '성격'만 밝힌다.
  TOSS_OPENAPI: "증권사 실시간 시세",
  FIXTURE: "시연 데이터",
  // 지식 코퍼스 — 챗 근거 카드가 이 사전을 거치지 않으면
  // 'ICC_UCP600' 같은 적재용 코드가 그대로 출처명으로 뜬다.
  ICC_UCP600: "ICC UCP 600 (신용장통일규칙)",
  KB_PUBLIC_GUIDE: "KB 공개 안내자료",
  KSURE_PUBLIC_GUIDE: "한국무역보험공사 공개 안내자료",
  GOV_NOTICE: "정부 고시·공고",
  PUBLIC_GUIDE: "공개 안내자료",
};

/** 공표 기관이 고시한 값인가 — 영업일 기준이라 '지연'이 정상이다 */
const OFFICIAL_SOURCES = new Set(["BOK_ECOS", "KEXIM_OPENAPI"]);

/** 실제 API 에서 온 값인가 (시연 데이터가 아닌가) */
const LIVE_SOURCES = new Set([...OFFICIAL_SOURCES, "TOSS_OPENAPI"]);

/**
 * 한 계열이 여러 소스에서 왔으면 'A+B' 로 온다 (USD 일별은 토스 백필 위에 ECOS 가
 * 빈 날짜를 메운다). 조각마다 사전을 태워야 한다 — 통째로 조회하면 사전에 없어서
 * 원문이 그대로 새고, 거기엔 감춰야 할 공급사명이 들어 있다.
 */
export function sourceLabel(sourceId: string): string {
  if (!sourceId.includes("+")) return SOURCE_LABELS[sourceId] ?? sourceId;
  return sourceId
    .split("+")
    .map((part) => SOURCE_LABELS[part] ?? part)
    .join(" · ");
}

/** 복합 출처는 **모든** 조각이 공표 기관일 때만 공식으로 본다 */
export function isOfficialSource(sourceId: string): boolean {
  return sourceId.split("+").every((part) => OFFICIAL_SOURCES.has(part));
}

/**
 * 근거 카드의 '실시간' 배지. 조각 하나라도 실제 API 면 참이다 —
 * 공식 고시 + 증권사 시세가 섞인 계열을 시연 데이터로 강등하지 않기 위해서다.
 */
export function isLiveSource(sourceId: string): boolean {
  return sourceId.split("+").some((part) => LIVE_SOURCES.has(part));
}

/**
 * ISO 시각 -> KST 표기.
 *
 * 여기 있는 이유는 라벨과 같다 — 화면(클라이언트)과 근거(서버)가 같은 함수를 써야
 * 한쪽만 UTC 로 표시되는 일이 없다. `toLocaleString` 은 런타임마다 결과가 달라져
 * 하이드레이션이 깨지므로 직접 계산한다.
 */
export function toKst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const kst = new Date(d.getTime() + 9 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${kst.getUTCFullYear()}-${p(kst.getUTCMonth() + 1)}-${p(kst.getUTCDate())} ` +
    `${p(kst.getUTCHours())}:${p(kst.getUTCMinutes())} KST`
  );
}
