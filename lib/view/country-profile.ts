/**
 * 국가 스냅샷 카드가 쓰는 값.
 *
 * 이 카드에는 원래 GDP 6.8% · 물가 3.5% · 수출증가율 +8.2% 가 고정 출력돼 있었다.
 * 거래 국가가 인도네시아로 바뀌어도 그대로였고, 어떤 소스에서도 오지 않은 숫자였다.
 *
 * 여기서는 **적재된 것만** 반환한다. World Bank·무역통계는 아직 연동되지 않았으므로
 * 그 지표는 아예 존재하지 않는다. 없는 값을 만들지 않는 것이 이 서비스의 기본 규칙이다.
 */
import type { DealTwin } from "@/lib/models/deal-twin";
import { getCountryGrade, getCountryRiskIndex, getSanctionsAsOf } from "@/lib/reference/queries";

export interface CountryProfile {
  iso2: string;
  nameKo: string;
  /** OECD 국가위험도 1~7. 명단에 없으면 null */
  grade: number | null;
  gradeScore: number | null;
  /** 등급 평가일 — 국가마다 다르다 */
  asOf: string | null;
  stale: boolean;
  /** 해당국 바이어 신용불량 비율(%). 26개국만 존재 */
  riskIndex: number | null;
  riskIndexYear: string | null;
  /** 제재 명단 기준일 */
  sanctionsAsOf: string | null;
}

export async function loadCountryProfile(twin: DealTwin): Promise<CountryProfile | null> {
  const iso =
    twin.identity.direction === "export"
      ? twin.identity.destinationCountry
      : twin.identity.originCountry;
  if (!iso) return null;

  const [grade, riskIndex, sanctions] = await Promise.all([
    getCountryGrade(iso).catch(() => null),
    getCountryRiskIndex(iso).catch(() => null),
    getSanctionsAsOf().catch(() => null),
  ]);

  return {
    iso2: iso,
    nameKo: grade?.countryNameKo ?? riskIndex?.countryNameKo ?? iso,
    grade: grade?.grade ?? null,
    gradeScore: grade?.gradeScore ?? null,
    asOf: grade?.provenance.asOf ?? null,
    stale: grade?.provenance.qualityFlag === "stale",
    riskIndex: riskIndex?.riskIndex ?? null,
    riskIndexYear: riskIndex?.baseYear ?? null,
    sanctionsAsOf: sanctions?.asOf ?? null,
  };
}
