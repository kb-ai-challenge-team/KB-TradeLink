/**
 * 판정 해설 — 규칙이 만든 숫자를 사람 말로 옮긴다.
 *
 * ## 이 계층이 하지 않는 것
 *
 * **판정하지 않는다.** 위험 점수·하드블록·헤지 시나리오·금융 후보는 전부 결정론적
 * 엔진이 이미 만들었고(lib/risk, lib/hedge, lib/rules), 이 모듈은 그 결과만 읽는다.
 * LLM 이 점수를 만들면 근거를 댈 수 없고 같은 입력에 같은 답이 나오지 않는다 —
 * 이 저장소가 시드를 고정하고 근거 없는 값을 렌더링하지 않는 이유와 정면으로 충돌한다.
 *
 * 그래서 역할을 자른다:
 *   · 숫자와 판정 — 규칙 엔진
 *   · 그 숫자가 이 거래에 무슨 뜻인지 — 여기
 *
 * ## 지어내지 못하게 하는 장치
 *
 * 1. **입력을 좁힌다.** 모델에게 twin 전체를 주지 않는다. 이미 계산된 값만 골라
 *    납작한 사실 목록으로 만들어 준다 (`buildFacts`). 모델이 볼 수 없는 것은
 *    인용할 수도 없다.
 * 2. **숫자 재생성 금지.** 프롬프트가 새 수치 계산을 금지하고, 결과에 나온 숫자는
 *    사실 목록에 있던 것과 대조한다 (`verifyNumbers`). 없는 숫자가 나오면 버린다.
 * 3. **근거 연결 강제.** 각 문단은 자기가 근거로 삼은 사실의 키를 들고 나온다.
 *    빈 근거는 렌더링하지 않는다 (불변조건 I1 과 같은 규칙).
 * 4. **실패는 침묵이 아니다.** 키가 없거나 호출이 실패하면 `unavailable` 로 남기고,
 *    화면은 "해설을 생성하지 못했다"고 말한다. 해설이 없다고 분석이 실패한 것은 아니다.
 */
import { effortFor, getOpenAI } from "@/lib/llm/client";
import { env, openaiConfigured } from "@/lib/env";
import type { AnalysisRationale, DealTwin, RationaleSection } from "@/lib/models/deal-twin";

/** 모델에게 주는 사실 하나 — 키·라벨·값. 값은 이미 계산이 끝난 것이다. */
interface Fact {
  key: string;
  label: string;
  value: string;
  /** 이 사실에 딸린 근거 ID (있으면 해설이 그대로 물려받는다) */
  evidenceIds?: string[];
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sections"],
  properties: {
    sections: {
      type: "array",
      minItems: 2,
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["heading", "body", "factKeys"],
        properties: {
          heading: { type: "string", description: "8자 이내의 짧은 제목" },
          body: {
            type: "string",
            description: "2~3문장. 사실 목록에 있는 값만 인용한다. 새 수치를 만들지 않는다.",
          },
          factKeys: {
            type: "array",
            minItems: 1,
            items: { type: "string" },
            description: "이 문단이 근거로 삼은 사실의 key. 목록에 없는 key 는 쓰지 않는다.",
          },
        },
      },
    },
  },
} as const;

/**
 * 지시문은 거래마다 다르다 — 하드블록 항목은 **실제로 차단된 거래에만** 넣는다.
 *
 * ★ 여기서 실제로 터진 버그
 *   하드블록 지시문("상품 추천이 잠겼다는 사실과 누구에게 올려야 하는지를 함께 쓴다")을
 *   조건 없이 항상 넣었더니, 차단이 없는 거래에서도 모델이 그 템플릿을 채웠다.
 *   적격 2건인 거래의 첫 문단이 "상품 추천은 잠겨 있습니다 · 수출입 상품 추천팀에
 *   상향 승인" 이 되었다 — 근거로 든 사실은 "적격 2건" 이었고, 조직명은 이 저장소
 *   어디에도 없다. 실측 5건 중 3건에서 재현됐다(수출 2 · 수입 1).
 *
 *   지시문을 빼는 것으로 원인을 없앤다. "하드블록이 없으니 쓰지 마라"고 덧붙이지
 *   않는 이유는 buildFacts 의 push() 와 같다 — 없는 것을 언급하는 순간 모델이
 *   그것을 쓸 후보로 삼는다. 볼 수 없는 것은 인용할 수도 없게 만드는 편이 안전하다.
 *   남는 위험은 아래 claimsHardBlock 가드가 받는다.
 */
function instructionsFor(hasHardBlock: boolean): string {
  const priority = hasHardBlock
    ? [
        "1. hardblock — 거래가 중지된 사유. **첫 문단이 반드시 이것**이다.",
        "   상품 추천이 잠겼다는 사실과 누구에게 올려야 하는지를 함께 쓴다.",
        "2. freshness — 판정에 쓴 참조 데이터가 최신이 아니라는 사실.",
        "   이 경우 '통과'가 아니라 '그 판본 기준으로 통과'라고 쓴다.",
        "3. 그 다음에 위험 축·서류·금융 후보를 다룬다.",
      ]
    : [
        "1. freshness — 판정에 쓴 참조 데이터가 최신이 아니라는 사실.",
        "   이 경우 '통과'가 아니라 '그 판본 기준으로 통과'라고 쓴다.",
        "2. 그 다음에 위험 축·서류·금융 후보를 다룬다.",
      ];

  return [
    "너는 수출입 금융 담당자에게 이미 끝난 분석 결과를 설명한다.",
    "",
    "지켜야 할 것:",
    "· 주어진 사실 목록에 있는 값만 쓴다. 목록에 없는 수치·등급·상품명·조직명을 만들지 않는다.",
    "· 새로 계산하지 않는다. 합계·비율·환산을 스스로 구하지 않는다.",
    "· 판정을 뒤집지 않는다. 점수가 '낮음'이면 낮다고 설명한다. 다른 결론을 제시하지 않는다.",
    "· 보류(판정 보류)는 '안전'이 아니라 '아직 모른다'로 설명한다. 이 둘을 섞지 않는다.",
    "· 확정적 조언·수익 보장·투자 권유를 하지 않는다. 무엇을 확인해야 하는지까지만 쓴다.",
    "· 각 문단은 근거로 삼은 사실의 key 를 factKeys 에 담는다.",
    "",
    "우선순위 (사실 목록에 있으면 반드시 이 순서로 앞에 둔다):",
    ...priority,
    "",
    "쓰는 방식: 담당자가 3초 안에 '그래서 뭘 봐야 하는가'를 알 수 있게. 문단마다 2~3문장.",
    "숫자를 나열하지 말고, 그 숫자가 이 거래에서 무슨 뜻인지 쓴다.",
  ].join("\n");
}

/**
 * 이 문단이 "거래가 막혔다"고 말하고 있는가.
 *
 * 차단이 없는 거래에서 이런 문단이 나오면 버린다. 숫자 검증(verifyNumbers)으로는
 * 절대 잡히지 않는다 — 실제 사례의 본문에는 숫자가 한 개도 없었다.
 *
 * 표현이 아니라 **구절**로 본다. "상향"·"중지" 같은 낱말만 보면
 * "신뢰도 하향", "판정 보류" 같은 정상 서술이 오탐으로 걸린다.
 */
const HARD_BLOCK_CLAIM =
  /하드\s*블록|hard\s*block|거래\s*중지|중지되|차단되|차단됩|잠겨|잠겼|잠금|상향\s*승인|에스컬레이/i;

function claimsHardBlock(heading: string, body: string): boolean {
  return HARD_BLOCK_CLAIM.test(`${heading} ${body}`);
}

/** 값이 없는 사실은 넣지 않는다 — 빈 값을 준 뒤 "언급하지 마라"고 하는 것보다 안전하다 */
function push(facts: Fact[], fact: Fact | null) {
  if (fact && fact.value.trim()) facts.push(fact);
}

/**
 * 모델이 볼 수 있는 전부.
 *
 * twin 을 통째로 주지 않는 이유는 두 가지다. 원문 서류·좌표·내부 ID 가 프롬프트로
 * 새는 것을 막고, 모델이 인용할 수 있는 값의 범위를 여기서 확정하기 위해서다.
 */
function buildFacts(twin: DealTwin): Fact[] {
  const facts: Fact[] = [];
  const money = (amount: number | null | undefined, currency: string) =>
    amount === null || amount === undefined ? "" : `${currency} ${amount.toLocaleString("en-US")}`;

  push(facts, {
    key: "deal",
    label: "거래",
    value:
      `${twin.identity.companyName} · ` +
      `${twin.identity.direction === "export" ? "수출" : "수입"} · ` +
      `${twin.identity.direction === "export" ? twin.identity.destinationCountry : twin.identity.originCountry} · ` +
      money(twin.commercial.contractAmount.amount, twin.commercial.contractAmount.currency),
  });
  push(facts, {
    key: "payment",
    label: "결제 조건",
    value: [twin.commercial.paymentMethod, twin.commercial.expectedPaymentDate]
      .filter(Boolean)
      .join(" · "),
  });

  const risk = twin.risk;
  if (risk) {
    push(facts, {
      key: "risk_overall",
      label: "종합 위험",
      value:
        risk.overallScore === null
          ? "판정 보류 (근거 부족)"
          : `${risk.overallScore}점 / 100 (${risk.overallLevel}) · 7축 중 ${risk.assessedAxes}축 판정 · ${risk.abstainedAxes}축 보류`,
    });

    for (const axis of risk.axes) {
      push(facts, {
        key: `axis_${axis.axis}`,
        label: `${axis.axis} 축`,
        value: axis.abstained
          ? `판정 보류 — ${axis.abstainReason ?? "근거 데이터 없음"}`
          : `${axis.score}점 (${axis.level})` +
            (axis.topFactors.length
              ? ` · 주요 요인: ${axis.topFactors.slice(0, 2).map((f) => f.name).join(", ")}`
              : ""),
        evidenceIds: axis.topFactors.flatMap((f) => f.evidenceIds ?? []),
      });
    }

    for (const block of risk.hardBlocks) {
      push(facts, {
        key: `hardblock_${block.blockId}`,
        label: "하드 블록",
        value: `${block.message} (에스컬레이션: ${block.escalateTo})`,
        evidenceIds: block.evidenceIds,
      });
    }
  }

  const hedge = twin.hedge;
  if (hedge?.scenarios?.length) {
    /*
     * 헤지는 "얼마를 번다"가 아니라 "최악 구간이 얼마나 좁아지는가"로 비교한다.
     * 그래서 CVaR 를 함께 준다 — 이 값 없이 헤지비율만 주면 모델이 수익 개선처럼 쓴다.
     */
    push(facts, {
      key: "hedge",
      label: "환헤지 시나리오 (CVaR = 최악 5% 구간 평균 부족액, 낮을수록 방어적)",
      value: hedge.scenarios
        .map(
          (s) =>
            `${s.label}(헤지 ${Math.round(s.hedgeRatio * 100)}%): ` +
            `CVaR ${Math.round(s.cvar05).toLocaleString("en-US")}원 · ` +
            `비용 ${Math.round(s.totalCostKrw).toLocaleString("en-US")}원`,
        )
        .join(" / "),
      evidenceIds: hedge.scenarios.flatMap((s) => s.evidenceIds ?? []),
    });
    /*
     * 엔진은 시나리오를 **추천하지 않는다** (HedgeAnalysis 에 권고 필드가 없다).
     * 환율 방향을 단정하지 않기 때문이다. 대신 계산이 선 가정을 준다 —
     * 이걸 빼면 모델이 빈자리를 "기준안을 권합니다"로 메운다.
     */
    push(facts, {
      key: "hedge_assumptions",
      label: "헤지 계산의 가정 (엔진은 특정 안을 권고하지 않는다)",
      value: (hedge.assumptions ?? []).slice(0, 3).join(" / "),
    });
  }

  const eligible = (twin.candidates ?? []).filter((c) => c.eligible);
  const excluded = (twin.candidates ?? []).filter((c) => !c.eligible);
  push(facts, {
    key: "candidates",
    label: "금융 후보",
    value: eligible.length
      ? `적격 ${eligible.length}건 (${eligible.slice(0, 3).map((c) => c.productName).join(", ")}) · 배제 ${excluded.length}건`
      : `적격 0건 · 배제 ${excluded.length}건`,
  });
  const topExcluded = excluded.filter((c) => c.exclusionReason).slice(0, 2);
  push(facts, {
    key: "candidates_excluded",
    label: "배제 사유",
    value: topExcluded.map((c) => `${c.productName}: ${c.exclusionReason}`).join(" / "),
  });

  const discrepancies = twin.discrepancies ?? [];
  push(facts, {
    key: "documents",
    label: "서류 점검",
    value: (twin.documents ?? []).length
      ? `서류 ${twin.documents.length}종 · 불일치 ${discrepancies.length}건` +
        (discrepancies.length
          ? ` (${discrepancies.slice(0, 2).map((d) => `${d.severity}: ${d.title}`).join(" / ")})`
          : "")
      : "",
  });

  /*
   * 참조 데이터가 뒤처졌다는 사실은 해설에 반드시 들어가야 한다.
   * 판정 자체보다 중요할 수 있다 — 한 판본 이전 제재명단으로 통과한 심사는
   * "통과"가 아니라 "그 명단 기준으로 통과"다.
   */
  const behind = (twin.referenceFreshness?.entries ?? []).filter((e) => e.status === "behind");
  push(facts, {
    key: "freshness",
    label: "참조 데이터 최신성",
    value: behind.length
      ? behind.map((e) => `${e.label}: 사본 ${e.loadedAsOf} / 상류 최신 ${e.liveAsOf}`).join(" / ")
      : "",
  });

  return facts;
}

/**
 * 사실 목록에 없는 값을 지어냈는지 본다.
 *
 * 문단에 등장하는 값을 뽑아 사실 목록과 대조하고, 하나라도 없으면 그 문단을 버린다 —
 * 고쳐 쓰지 않는다. 어디서 왔는지 모르는 숫자를 다듬어 남기는 것이 가장 나쁜 결과다.
 *
 * 두 종류를 본다:
 *
 *  1. **날짜(YYYY-MM-DD)를 통째로** — 날짜는 숫자 규칙만으로는 못 잡는다.
 *     `2026-12-19` 에서 세 자리 이상인 부분은 연도뿐이라, 월·일이 틀려도
 *     "2026" 만 맞으면 통과해 버린다. 결제 만기가 한 달 밀린 해설이
 *     검증을 통과하는 것은 검증이 없는 것보다 나쁘다.
 *  2. **자릿수 3 이상의 수 (소수 포함)** — 금액·점수·건수.
 *     소수점을 경계로 끊으면 안 된다: `71.4` 를 `71` 과 `4` 로 쪼개면 둘 다
 *     두 자리 이하라 검사를 통째로 빠져나간다. 지어낸 위험 점수가 정확히
 *     이 모양이라 실제로 통과했다.
 *     두 자리 이하를 보지 않는 이유는 "7축", "2~3문장" 같은 서술이 오탐을 만들기 때문이다.
 */
function verifyNumbers(body: string, facts: Fact[]): boolean {
  const haystack = facts.map((f) => f.value).join(" ").replaceAll(",", "");
  const flat = body.replaceAll(",", "");

  // 날짜를 먼저 확인하고, 확인이 끝난 날짜는 숫자 검사에서 빼 중복 대조를 피한다
  const dates = flat.match(/\d{4}-\d{2}-\d{2}/gu) ?? [];
  if (!dates.every((d) => haystack.includes(d))) return false;

  const rest = dates.reduce((acc, d) => acc.replaceAll(d, " "), flat);
  // 소수를 한 덩어리로 잡는다. 문장 끝 마침표가 붙지 않도록 소수부는 숫자가 있을 때만 문다.
  const used = (rest.match(/\d+(?:\.\d+)?/gu) ?? []).filter(
    (token) => token.replace(/\D/gu, "").length >= 3,
  );
  return used.every((n) => haystack.includes(n));
}

/**
 * 테스트 전용 노출.
 *
 * 이 함수는 지어낸 값을 걸러내는 마지막 관문이라 단위 테스트가 필요하다.
 * 실제 호출부는 `buildRationale` 하나뿐이므로 밖으로 열지 않고 이 별칭만 준다.
 */
export const __verifyNumbersForTest = verifyNumbers;

/** 테스트 전용 노출 — 위와 같은 이유다. 이 가드가 통과시키면 화면이 거짓말을 한다. */
export const __claimsHardBlockForTest = claimsHardBlock;

export async function buildRationale(twin: DealTwin): Promise<AnalysisRationale> {
  const generatedAt = new Date().toISOString();

  if (!openaiConfigured()) {
    return {
      sections: [],
      model: env.openai.model,
      generatedAt,
      unavailable: "OPENAI_API_KEY 가 없어 해설을 생성하지 않았습니다. 판정 결과는 그대로입니다.",
    };
  }

  const facts = buildFacts(twin);
  // 위험 판정조차 없으면 해설할 것이 없다. 거래 조건만 가지고 서술하면 그건 창작이다.
  if (!twin.risk) {
    return {
      sections: [],
      model: env.openai.model,
      generatedAt,
      unavailable: "위험 판정이 없어 해설할 근거가 없습니다.",
    };
  }

  // 차단 여부는 지시문과 검증 양쪽이 쓴다 — 한 곳에서 정한다
  const hasHardBlock = twin.risk.hardBlocks.length > 0;

  try {
    const response = await getOpenAI().responses.create({
      model: env.openai.model,
      instructions: instructionsFor(hasHardBlock),
      input: [
        {
          role: "user",
          content:
            "다음은 이미 계산이 끝난 분석 결과다. 이 목록에 있는 값만 써서 설명하라.\n\n" +
            facts.map((f) => `[${f.key}] ${f.label}: ${f.value}`).join("\n"),
        },
      ],
      text: {
        format: { type: "json_schema", name: "rationale", schema: SCHEMA, strict: true },
      },
      reasoning: { effort: effortFor("rationale") },
      store: env.openai.store,
    });

    const parsed = JSON.parse(response.output_text) as {
      sections?: { heading: string; body: string; factKeys: string[] }[];
    };

    const byKey = new Map(facts.map((f) => [f.key, f]));
    const sections: RationaleSection[] = [];
    let dropped = 0;

    for (const section of parsed.sections ?? []) {
      // 존재하지 않는 사실을 근거로 든 문단은 근거가 없는 것과 같다
      const keys = (section.factKeys ?? []).filter((k) => byKey.has(k));
      if (keys.length === 0 || !section.body?.trim()) {
        dropped += 1;
        continue;
      }
      if (!verifyNumbers(section.body, facts)) {
        dropped += 1;
        continue;
      }
      /*
       * 차단되지 않은 거래를 차단됐다고 말하는 문단은 버린다.
       *
       * 아래 hasHardBlock 가드의 반대 방향이다. 그쪽은 "막힌 거래인데 안 다뤘다"를
       * 잡고, 여기는 "안 막혔는데 막혔다고 한다"를 잡는다. 둘 다 틀린 요약이지만
       * 이쪽이 더 위험하다 — 담당자가 진행 가능한 거래를 포기한다. 실제로 적격 2건인
       * 거래가 "상품 추천은 잠겨 있습니다"로 요약됐다.
       *
       * 문단만 버리고 나머지는 남긴다. 하드블록 미언급(아래)은 요약 전체가 거짓이
       * 되므로 통째로 버리지만, 이 경우 나머지 문단은 그대로 옳다.
       */
      if (!hasHardBlock && claimsHardBlock(section.heading ?? "", section.body)) {
        dropped += 1;
        continue;
      }
      sections.push({
        heading: section.heading?.trim() || "해설",
        body: section.body.trim(),
        factKeys: keys,
        // 근거 ID 는 사실에서 그대로 물려받는다 — 해설이 새 근거를 만들지 않는다
        evidenceIds: [...new Set(keys.flatMap((k) => byKey.get(k)?.evidenceIds ?? []))],
      });
    }

    /*
     * 중지된 거래인데 차단 사유를 한 문단도 다루지 않았으면 통째로 버린다.
     *
     * 프롬프트로 첫 문단을 강제해도 모델이 지키지 않는 경우가 실제로 나왔다
     * (하드블록 거래에 환율·국가 위험만 설명하고 차단은 언급하지 않았다).
     * 그런 해설은 부분적으로 맞는 게 아니라 **틀린 요약**이다 — 읽은 사람은
     * 이 거래가 진행 가능하다고 이해한다. 하드블록 자체는 위쪽 카드와 리스크
     * 진단에 그대로 남으므로, 여기서 버려도 정보가 사라지지 않는다.
     */
    const coversHardBlock = sections.some((s) =>
      s.factKeys.some((k) => k.startsWith("hardblock_")),
    );
    if (hasHardBlock && !coversHardBlock) {
      return {
        sections: [],
        model: env.openai.model,
        generatedAt,
        droppedSections: dropped + sections.length,
        unavailable:
          "생성된 해설이 거래 중지 사유를 다루지 않아 표시하지 않았습니다. " +
          "중지된 거래의 요약에서 차단 사유가 빠지면 진행 가능한 거래로 읽힙니다 — " +
          "하드 블록 내용은 리스크 진단에서 확인하세요.",
      };
    }

    return {
      sections,
      model: env.openai.model,
      generatedAt,
      droppedSections: dropped,
      unavailable:
        sections.length === 0
          ? "생성된 해설이 근거 검증을 통과하지 못했습니다. 판정 결과는 그대로입니다."
          : null,
    };
  } catch (error) {
    return {
      sections: [],
      model: env.openai.model,
      generatedAt,
      unavailable: `해설 생성에 실패했습니다: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}
