/**
 * Action Timeline — 추천을 "담당자·서류·기한이 있는 실행계획"으로 바꾸는 파생 엔진.
 *
 * 설계 규칙 2가지 (Evidence before fluency 를 타임라인까지 확장):
 *  1. **근거 날짜가 없으면 항목을 만들지 않는다.** 그럴듯한 기한을 지어내는 순간
 *     타임라인은 신뢰를 잃는다. 없는 날짜는 화면에서도 없다.
 *  2. **evidenceIds 가 빈 항목은 반환하지 않는다** (불변조건 I1). 모든 기한은
 *     Evidence Drawer 에서 출처를 열어볼 수 있어야 한다.
 *
 * 순수 함수다. `now` 를 주입받으므로 테스트가 결정적이다.
 */
import { daysBetween, normalizeDate } from "@/lib/documents/normalize";
import type { Discrepancy, FinanceCandidate, TimelineItem } from "@/lib/models/deal-twin";

/**
 * L/C 조건변경은 개설은행·통지은행을 거치므로 즉시 반영되지 않는다.
 * 선적일 직전 요청은 실무상 의미가 없어 권고 기한을 앞당긴다.
 * 설계 가정이며 `buildTimeline().assumptions` 로 화면에 노출된다.
 */
export const AMENDMENT_LEAD_DAYS = 14;

/** UCP 600 Art.14(c) 기본 제시기간. 환경변수로 덮어쓸 수 있다. */
export const DEFAULT_PRESENTATION_DAYS = 21;

export type TimelineStatus = "urgent" | "active" | "upcoming" | "passed";

/** 화면 표시용 파생값을 더한 타임라인 항목. 정본은 TimelineItem 이다. */
export interface TimelineEntry extends TimelineItem {
  detail: string;
  status: TimelineStatus;
  /** "09.18" */
  dateLabel: string;
  /** "오늘" | "내일" | "D-49" | "지남" */
  dDayLabel: string;
}

export interface TimelineCommercial {
  contractDate?: string | null;
  latestShipmentDate?: string | null;
  lcExpiryDate?: string | null;
  presentationPeriodDays?: number | null;
  expectedPaymentDate?: string | null;
  /** 이 날짜들이 어느 근거에서 왔는가 */
  evidenceIds?: string[];
}

export interface TimelineInput {
  commercial: TimelineCommercial;
  /** Document Guard 가 찾은 불일치. critical/high 만 기한이 된다. */
  discrepancies?: Discrepancy[];
  /** 적격 후보 중 `deadline` 이 있는 건만 기한이 된다. */
  candidates?: FinanceCandidate[];
  /** 순노출 표시용 — 결제 기한 설명에만 쓰인다 */
  netExposure?: { amount: number; currency: string } | null;
}

export interface TimelineResult {
  items: TimelineEntry[];
  /** 근거가 없어 만들지 않은 항목 — 숨기지 않고 알린다 */
  omitted: { category: TimelineItem["category"]; reason: string }[];
  assumptions: string[];
  generatedAt: string;
}

/** 입력 날짜를 ISO(YYYY-MM-DD)로. 파싱 실패는 null — 추측하지 않는다. */
function iso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  return normalizeDate(trimmed);
}

function shiftDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function todayIso(now: Date): string {
  // 기한은 한국 영업일 기준으로 읽힌다 — UTC 로 계산하면 하루가 밀린다
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

function dateLabel(date: string): string {
  return `${date.slice(5, 7)}.${date.slice(8, 10)}`;
}

function dDayLabel(days: number): string {
  if (days < 0) return "지남";
  if (days === 0) return "오늘";
  if (days === 1) return "내일";
  return `D-${days}`;
}

function statusOf(days: number, blocking: boolean): TimelineStatus {
  if (days < 0) return "passed";
  if (blocking || days <= 7) return "urgent";
  if (days <= 30) return "active";
  return "upcoming";
}

interface Draft {
  itemId: string;
  dueDate: string;
  category: TimelineItem["category"];
  title: string;
  detail: string;
  ownerChannel: string;
  actionLabel: string;
  blocking: boolean;
  evidenceIds: string[];
}

export function buildTimeline(input: TimelineInput, now: Date = new Date()): TimelineResult {
  const today = todayIso(now);
  const drafts: Draft[] = [];
  const omitted: TimelineResult["omitted"] = [];
  const assumptions: string[] = [];

  const dealEvidence = input.commercial.evidenceIds ?? [];
  const shipment = iso(input.commercial.latestShipmentDate);
  const expiry = iso(input.commercial.lcExpiryDate);
  const payment = iso(input.commercial.expectedPaymentDate);
  const presentationDays =
    input.commercial.presentationPeriodDays ?? DEFAULT_PRESENTATION_DAYS;

  const blockingDiscrepancies = (input.discrepancies ?? []).filter(
    (d) => d.severity === "critical" || d.severity === "high",
  );

  // ── 1. 최종 선적 기한 ────────────────────────────────────────────────────
  if (shipment) {
    drafts.push({
      itemId: "TL-SHIPMENT",
      dueDate: shipment,
      category: "shipment",
      title: "최종 선적 기한",
      detail:
        blockingDiscrepancies.length > 0
          ? "선적 전에 아래 문서 불일치를 먼저 정리해야 서류가 수리될 가능성이 높아집니다."
          : "이 날짜를 넘겨 선적하면 지정은행이 하자로 처리할 수 있습니다.",
      ownerChannel: "물류팀",
      actionLabel: "서류 점검 열기",
      blocking: blockingDiscrepancies.length > 0,
      evidenceIds: dealEvidence,
    });
  } else {
    omitted.push({ category: "shipment", reason: "최종 선적일이 확인되지 않았습니다." });
  }

  // ── 2. 문서 불일치 정리 기한 ─────────────────────────────────────────────
  //     선적일이 있어야 역산할 수 있다. 없으면 기한 없이 버린다.
  if (shipment && blockingDiscrepancies.length > 0) {
    assumptions.push(
      `문서 수정 권고 기한은 최종 선적일 ${AMENDMENT_LEAD_DAYS}일 전으로 역산한 설계 가정입니다.`,
    );
    for (const d of blockingDiscrepancies) {
      drafts.push({
        itemId: `TL-DOC-${d.discrepancyId}`,
        dueDate: shiftDays(shipment, -AMENDMENT_LEAD_DAYS),
        category: "document_amendment",
        title: d.title,
        detail: d.suggestedFix,
        ownerChannel: d.amendmentDraft ? "수출팀 · 개설은행 통지" : "수출팀",
        actionLabel: "원문 위치 보기",
        blocking: d.severity === "critical",
        evidenceIds: d.evidenceIds,
      });
    }
  }

  // ── 3. 서류 제시 기한 ────────────────────────────────────────────────────
  //     UCP 600 Art.14(c): 선적일 + 제시기간, 단 신용장 유효기일을 넘길 수 없다.
  if (shipment) {
    const byPeriod = shiftDays(shipment, presentationDays);
    const due = expiry && expiry < byPeriod ? expiry : byPeriod;
    drafts.push({
      itemId: "TL-PRESENTATION",
      dueDate: due,
      category: "presentation",
      title: "선적서류 제시 기한",
      detail:
        due === expiry
          ? `신용장 유효기일(${expiry})이 제시기간 ${presentationDays}일보다 먼저 도래합니다.`
          : `선적일 + ${presentationDays}일. 유효기일 이내여야 합니다.`,
      ownerChannel: "수출팀 · 매입은행",
      actionLabel: "필요서류 보기",
      blocking: false,
      evidenceIds: dealEvidence,
    });
  } else {
    omitted.push({
      category: "presentation",
      reason: "선적일이 없어 제시기한을 역산할 수 없습니다.",
    });
  }

  // ── 4. 신용장 유효기일 ───────────────────────────────────────────────────
  if (expiry) {
    drafts.push({
      itemId: "TL-LC-EXPIRY",
      dueDate: expiry,
      category: "lc_expiry",
      title: "신용장 유효기일",
      detail: "이 날짜까지 지정장소에 서류가 제시되어야 합니다.",
      ownerChannel: "수출팀",
      actionLabel: "신용장 보기",
      blocking: false,
      evidenceIds: dealEvidence,
    });
  } else {
    omitted.push({ category: "lc_expiry", reason: "신용장 유효기일이 확인되지 않았습니다." });
  }

  // ── 5. 상품 신청 기한 — candidate.deadline 이 있는 건만 ──────────────────
  for (const c of input.candidates ?? []) {
    const due = iso(c.deadline);
    if (!c.eligible || !due) continue;
    drafts.push({
      itemId: `TL-CAND-${c.candidateId}`,
      dueDate: due,
      category:
        c.category === "insurance"
          ? "insurance_application"
          : c.category === "guarantee"
            ? "guarantee_application"
            : "policy_deadline",
      title: `${c.productName} 신청 기한`,
      detail: c.requiredDocuments.length
        ? `필요서류: ${c.requiredDocuments.join(", ")}`
        : c.expectedEffect,
      ownerChannel: c.applicationChannel,
      actionLabel: "후보 상세 보기",
      blocking: false,
      evidenceIds: c.evidenceIds,
    });
  }

  // ── 6. 결제 예정일 ───────────────────────────────────────────────────────
  if (payment) {
    const exposure = input.netExposure;
    drafts.push({
      itemId: "TL-PAYMENT",
      dueDate: payment,
      category: "payment",
      title: "수출대금 결제 예정",
      detail: exposure
        ? `이 시점의 순노출은 ${exposure.currency} ${Math.round(exposure.amount).toLocaleString("en-US")} 입니다. 헤지 계약이 있다면 함께 정산됩니다.`
        : "입금 확인 후 헤지 계약이 있다면 함께 정산됩니다.",
      ownerChannel: "재무팀",
      actionLabel: "환헤지 랩 열기",
      blocking: false,
      evidenceIds: dealEvidence,
    });
  } else {
    omitted.push({ category: "payment", reason: "결제 예정일이 확인되지 않았습니다." });
  }

  // ── 마감 ─────────────────────────────────────────────────────────────────
  const items = drafts
    // 불변조건 I1 — 근거 없는 값은 화면에 렌더링하지 않는다
    .filter((d) => d.evidenceIds.length > 0)
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0))
    .map((d): TimelineEntry => {
      const daysRemaining = daysBetween(today, d.dueDate);
      return {
        itemId: d.itemId,
        dueDate: d.dueDate,
        daysRemaining,
        category: d.category,
        title: d.title,
        ownerChannel: d.ownerChannel,
        actionLabel: d.actionLabel,
        blocking: d.blocking,
        evidenceIds: d.evidenceIds,
        detail: d.detail,
        status: statusOf(daysRemaining, d.blocking),
        dateLabel: dateLabel(d.dueDate),
        dDayLabel: dDayLabel(daysRemaining),
      };
    });

  const dropped = drafts.length - items.length;
  if (dropped > 0) {
    omitted.push({
      category: "renewal",
      reason: `근거(evidenceIds)가 없어 표시하지 않은 항목 ${dropped}건`,
    });
  }

  assumptions.push(
    `제시기간은 ${presentationDays}일을 적용했습니다 (UCP 600 Art.14(c) 기본값).`,
    "기한은 달력일 기준입니다. 영업일·휴일은 반영하지 않았습니다.",
  );

  return { items, omitted, assumptions, generatedAt: now.toISOString() };
}

/** 담당 채널별 진행률 — 화면 우측 "담당자별 할 일" 패널용 */
export function ownerSummary(
  items: TimelineEntry[],
  completedIds: string[] = [],
): { owner: string; total: number; done: number }[] {
  const byOwner = new Map<string, { total: number; done: number }>();
  for (const item of items) {
    const entry = byOwner.get(item.ownerChannel) ?? { total: 0, done: 0 };
    entry.total += 1;
    if (completedIds.includes(item.itemId)) entry.done += 1;
    byOwner.set(item.ownerChannel, entry);
  }
  return [...byOwner.entries()]
    .map(([owner, v]) => ({ owner, ...v }))
    .sort((a, b) => b.total - a.total);
}

/** 실행 준비도 — 완료 항목 비율. 지어낸 74% 대신 실제 계산값을 쓴다. */
export function readiness(items: TimelineEntry[], completedIds: string[] = []): number {
  if (items.length === 0) return 0;
  const done = items.filter((i) => completedIds.includes(i.itemId)).length;
  return Math.round((done / items.length) * 100);
}
