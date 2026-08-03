/**
 * 참조 데이터 근거 — 실제로 조회한 행에서 생성한다.
 *
 * 이전에는 `evidenceItems` 상수 6건이 "한국은행 ECOS · 미연동" 같은 문구를
 * 고정 표시했다. 화면의 숫자와 아무 관계가 없었다.
 *
 * 여기서는 이 거래를 판정하는 데 **실제로 쓰인 행**만 근거로 만든다.
 * 조회 결과가 없으면 근거도 없다 — 없는 근거를 만들지 않는다.
 */
import type { EvidenceEntry } from "@/lib/evidence/types";
import type { DealTwin } from "@/lib/models/deal-twin";
import { isoToKorean } from "@/lib/reference/country-names";
import {
  getCountryGrade,
  getCountryRiskIndex,
  getExpiredTariffRates,
  getSanctionsAsOf,
  getTariffRates,
} from "@/lib/reference/queries";

function qualityLabel(flag: string, asOf: string): string {
  return flag === "stale" ? `갱신주기 초과 (${asOf})` : `정상 (${asOf})`;
}

/** 이 거래의 판정에 실제로 사용된 참조 데이터 근거 */
export async function referenceEvidence(twin: DealTwin): Promise<EvidenceEntry[]> {
  const entries: EvidenceEntry[] = [];
  const iso =
    twin.identity.direction === "export"
      ? twin.identity.destinationCountry
      : twin.identity.originCountry;

  // --- 국가신용등급 --------------------------------------------------------
  if (iso) {
    const grade = await getCountryGrade(iso);
    if (grade) {
      entries.push({
        id: "KSURE-GRADE",
        kind: "api",
        source: "한국무역보험공사 국가신용등급",
        sourceId: grade.provenance.sourceId,
        title: `${grade.countryNameKo} ${grade.grade}등급 (위험점수 ${grade.gradeScore}/60)`,
        summary: "국가 위험 축의 기본점수",
        asOf: grade.provenance.asOf,
        quality: qualityLabel(grade.provenance.qualityFlag, grade.provenance.asOf),
        live: true,
        license: grade.provenance.license,
        finalAuthority: "K-SURE 인수심사",
        snippet:
          `OECD 국가위험도 분류 1~7 (1=최우량, 7=최고위험).\n` +
          `공공데이터포털 15129837 파일데이터 · 307개국 중 ISO 매핑 성공분 258개국 적재.\n` +
          `평가일은 국가마다 다르며 이 행은 ${grade.provenance.asOf} 기준이다.`,
        // 등급→점수 환산은 보여줘야 할 근거다. 다만 코드 문법이 아니라
        // 읽어서 검산할 수 있는 표 형태로 쓴다.
        formula:
          "등급별 위험점수 환산\n" +
          "  1등급 0 · 2등급 5 · 3등급 12 · 4등급 22\n" +
          "  5등급 32 · 6등급 45 · 7등급 60",
        inputs: { 등급: grade.grade, 위험점수: grade.gradeScore, ISO: grade.iso2 },
      });
    } else {
      // 없는 것도 근거다 — 왜 이 축이 보류됐는지 설명해야 한다
      entries.push({
        id: "KSURE-GRADE",
        kind: "api",
        source: "한국무역보험공사 국가신용등급",
        sourceId: "KSURE_COUNTRY_GRADE_FILE",
        title: `${isoToKorean(iso)}(${iso}) — 등급 없음`,
        summary: "국가 위험 축이 보류된 사유",
        asOf: "-",
        quality: "해당 국가 미수록",
        live: true,
        finalAuthority: "K-SURE 인수심사",
        snippet: "적재된 258개국에 이 국가가 없습니다. 임의 등급을 부여하지 않고 축을 보류합니다.",
      });
    }

    // --- 신용위험지수 ------------------------------------------------------
    const idx = await getCountryRiskIndex(iso);
    if (idx) {
      entries.push({
        id: "KSURE-RISK-INDEX",
        kind: "api",
        source: "한국무역보험공사 국가별 신용위험지수",
        sourceId: idx.provenance.sourceId,
        title: `${idx.countryNameKo} ${idx.riskIndex}% (${idx.baseYear}년)`,
        summary: "거래처 위험 축의 국가 단위 보정",
        asOf: idx.provenance.asOf,
        quality: qualityLabel(idx.provenance.qualityFlag, idx.provenance.asOf),
        live: true,
        license: idx.provenance.license,
        finalAuthority: "K-SURE 인수심사",
        snippet:
          "K-SURE 가 신용평가한 국외기업 중 신용불량(R급) 비율. 높을수록 대금 미회수 위험이 크다.\n" +
          "공공데이터포털 15131549 · 주요 교역국 26개국만 공개된다.",
        inputs: {
          "신용불량 비율(%)": idx.riskIndex,
          "평가 기업수": idx.evalCount ?? "미공개",
          "불량 기업수": idx.defaultCount ?? "미공개",
          기준연도: idx.baseYear,
        },
      });
    }
  }

  // --- 제재 명단 ----------------------------------------------------------
  const sanctions = await getSanctionsAsOf();
  if (sanctions) {
    entries.push({
      id: "OFAC-SCREEN",
      kind: "rule",
      source: "미국 재무부 OFAC SDN",
      sourceId: sanctions.sourceId,
      title: `제재 명단 대조 (기준일 ${sanctions.asOf})`,
      summary: "준법 축의 하드블록 판정 근거",
      asOf: sanctions.asOf,
      quality: qualityLabel(sanctions.qualityFlag, sanctions.asOf),
      live: true,
      license: sanctions.license,
      finalAuthority: "준법 담당 최종 확인",
      snippet:
        "SDN 19,175건(entity 9,835 · individual 7,472 · vessel 1,524 · aircraft 344)과 대조한다.\n" +
        "법인격 접미사(CO/LTD/INC…)를 제거한 이름으로 완전일치를 먼저 보고,\n" +
        "유사도 매칭은 하드블록을 만들지 않는다 — 동명이인 오탐이 신뢰를 가장 빨리 깎기 때문이다.",
    });
  }

  // --- 관세율 (수입 거래만) ------------------------------------------------
  // ⚠️ 이건 한국의 수입 관세율표다. 수출 거래에 붙이면 거짓이 된다.
  if (twin.identity.direction === "import" && twin.identity.hsCode) {
    const hs = twin.identity.hsCode;
    const [valid, expired] = await Promise.all([getTariffRates(hs), getExpiredTariffRates(hs)]);

    if (valid.length > 0) {
      const best = valid[0];
      entries.push({
        id: "CUSTOMS-TARIFF",
        kind: "api",
        source: "관세청 품목번호별 관세율표",
        sourceId: best.provenance.sourceId,
        title: `HS ${hs} 적용 가능 세율 ${valid.length}종 (최저 ${best.rate ?? "-"}% · ${best.rateType})`,
        summary: "수입 관세 비용 산정",
        asOf: best.provenance.asOf,
        quality: qualityLabel(best.provenance.qualityFlag, best.provenance.asOf),
        live: true,
        license: best.provenance.license,
        effectiveFrom: best.effectiveFrom,
        effectiveTo: best.effectiveTo ?? undefined,
        finalAuthority: "관세청 품목분류·세관 심사",
        snippet:
          expired.length > 0
            ? `유효일이 지난 세율 ${expired.length}종은 조회 시점에 제외했다: ` +
              expired.map((e) => `${e.rateType}(${e.effectiveTo} 만료)`).join(", ")
            : "만료된 세율은 없다.",
        inputs: Object.fromEntries(valid.slice(0, 8).map((r) => [r.rateType, `${r.rate ?? "-"}%`])),
      });
    }
  }

  return entries;
}
