/**
 * 스크리닝 판정 검증 4단.
 *
 * lib/risk/agents/validate.ts 와 같은 교훈을 상품 스크리닝에 적용한다 — 모델에게
 * 근거 ID 를 직접 쓰게 하면 안 된다. 팩의 key 를 인용하게 하고 서버가 유도한다.
 *
 *   1. 키 대조     — 사실 팩에 없던 productKey/citeKey 는 버린다
 *   2. 비대칭 강등 — 근거 없는 eligible 도, 근거 없는 excluded 도 똑같이 abstain 이다
 *   3. 유효일     — 모델 판정과 무관하게 서버가 만료·미개시 상품을 배제한다
 *   4. 표현 검사   — 금칙 표현은 치환하고 그 사실을 노트에 남긴다
 *
 * 2단이 핵심이다. 방향은 반대(적격 vs 배제)지만 둘 다 근거가 없다는 점에서 같으므로
 * 둘 다 보류로 강등한다. 근거 없는 적격은 자격 없는 상품을 추천하는 것이고,
 * 근거 없는 배제는 자격 있는 상품을 놓치는 것이다.
 */
import { sanitize } from "@/lib/llm/guard";
import type {
  ProductPackItem,
  ScreenedConstraint,
  ScreenedProduct,
  ScreeningPack,
  Verdict,
} from "./types";

interface RawConstraint {
  requirement?: string;
  dealValue?: string;
  met?: boolean;
  citeKey?: string;
}

interface RawVerdict {
  productKey?: string;
  verdict?: string;
  constraints?: RawConstraint[];
  abstainReason?: string | null;
  fitNotes?: string[];
}

interface RawScreening {
  verdicts?: RawVerdict[];
}

function isRawScreening(v: unknown): v is RawScreening {
  return typeof v === "object" && v !== null;
}

function clean(text: string, hitCount: { n: number }): string {
  const { text: safe, hits } = sanitize(text ?? "");
  hitCount.n += hits.length;
  return safe.trim();
}

function todayUtc(today: Date): string {
  return today.toISOString().slice(0, 10);
}

export function validateScreening(
  raw: unknown,
  pack: ScreeningPack,
  today: Date = new Date(),
): ScreenedProduct[] {
  if (!isRawScreening(raw) || !Array.isArray(raw.verdicts)) return [];

  const byKey = new Map<string, ProductPackItem>(pack.items.map((item) => [item.key, item]));
  const seen = new Set<string>();
  const results: ScreenedProduct[] = [];

  for (const v of raw.verdicts) {
    if (!v || typeof v !== "object") continue;

    // 1단 — productKey 대조. 팩에 없는 상품을 가리키는 판정은 통째로 버린다.
    const productKey = typeof v.productKey === "string" ? v.productKey : "";
    const item = byKey.get(productKey);
    if (!item) continue;

    // 중복 판정은 첫 것만 채택한다
    if (seen.has(productKey)) continue;
    seen.add(productKey);

    const hitCount = { n: 0 };
    const notes: string[] = [];

    let verdict: Verdict =
      v.verdict === "eligible" || v.verdict === "excluded" || v.verdict === "abstain"
        ? v.verdict
        : "abstain";

    let abstainReason =
      typeof v.abstainReason === "string" ? clean(v.abstainReason, hitCount) : null;
    const fitNotes = Array.isArray(v.fitNotes)
      ? v.fitNotes
          .filter((f): f is string => typeof f === "string")
          .map((f) => clean(f, hitCount))
          .filter(Boolean)
      : [];

    let constraints: ScreenedConstraint[] = [];

    if (verdict === "abstain") {
      // 모델이 스스로 보류했으면 제약을 보지 않는다
      constraints = [];
    } else {
      // 1단 — citeKey 대조. 팩에 없는 key 를 인용한 constraint 만 버린다.
      const rawConstraints = Array.isArray(v.constraints) ? v.constraints : [];
      let dropped = 0;
      for (const c of rawConstraints) {
        if (!c || typeof c !== "object") {
          dropped += 1;
          continue;
        }
        const citeKey = typeof c.citeKey === "string" ? c.citeKey : "";
        if (!byKey.has(citeKey)) {
          dropped += 1;
          continue;
        }
        constraints.push({
          requirement: clean(c.requirement ?? "", hitCount),
          dealValue: clean(c.dealValue ?? "", hitCount),
          met: c.met === true,
          citeKey,
        });
      }
      if (dropped > 0) {
        notes.push(`근거가 확인되지 않은 제약 ${dropped}건을 제외했습니다.`);
      }

      // 2단 — 비대칭 강등
      if (verdict === "eligible") {
        if (constraints.length === 0) {
          verdict = "abstain";
        } else if (constraints.some((c) => !c.met)) {
          verdict = "excluded";
        }
      } else if (verdict === "excluded") {
        if (!constraints.some((c) => !c.met)) {
          verdict = "abstain";
        }
      }
    }

    // 3단 — 유효일. 모델 판정을 덮어쓴다.
    const todayStr = todayUtc(today);
    const expired = item.effectiveTo !== null && item.effectiveTo < todayStr;
    const notStarted = item.effectiveFrom > todayStr;
    if (expired || notStarted) {
      verdict = "excluded";
      constraints = [
        {
          requirement: "상품 유효기간",
          dealValue: todayStr,
          met: false,
          citeKey: item.key,
        },
        ...constraints,
      ];
    }

    // abstain 이 아니면 abstainReason 은 의미가 없다
    if (verdict !== "abstain") {
      abstainReason = null;
    } else if (!abstainReason) {
      abstainReason = "판정 근거가 부족합니다.";
    }

    let exclusionReason: string | null = null;
    if (verdict === "excluded") {
      const failed = constraints.find((c) => !c.met);
      exclusionReason = failed ? `${failed.requirement} — 현재: ${failed.dealValue}` : null;
    }

    if (hitCount.n > 0) {
      notes.push(`단정 표현 ${hitCount.n}건을 규정 문구로 치환했습니다.`);
    }

    results.push({
      productId: item.productId,
      productName: item.productName,
      verdict,
      constraints,
      exclusionReason,
      abstainReason,
      fitNotes,
      notes,
    });
  }

  return results;
}
