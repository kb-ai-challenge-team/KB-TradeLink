/**
 * OFAC 제재명단 — **발행 정보만** 실시간으로 확인한다.
 *
 * 전체 SDN 목록은 5.6MB 이고 내려받는 데 13초가 걸린다(실측). 분석 요청마다 받을 수 없고,
 * 받아 봐야 19,181행을 그 자리에서 대조할 수도 없다. 그래서 이 모듈은 명단을 받지 않는다 —
 * **지금 적재된 사본이 최신 발행본인지**만 묻는다.
 *
 * XML 배포본은 맨 앞에 발행일과 수록 건수를 싣는다:
 *
 *   <publshInformation>
 *     <Publish_Date>07/30/2026</Publish_Date>
 *     <Record_Count>19181</Record_Count>
 *   </publshInformation>
 *
 * 스트림을 열어 이 블록까지만 읽고 끊는다 — 16KB, 0.8초면 끝난다(실측).
 * 대조는 `lib/reference/freshness.ts` 가 한다.
 *
 * ⚠️ 실패해도 절대 예외를 던지지 않는다. 제재 심사 자체는 적재분으로 계속 돌아야 하고,
 *    다만 "최신인지 확인하지 못했다"는 사실이 화면까지 전달돼야 한다.
 */
import { cached } from "@/lib/cache";
import { canCallExternal } from "@/lib/env";

/** OFAC 이 지금 배포 중인 SDN 판본 */
export interface OfacPublication {
  /** ISO 날짜 (배포본은 MM/DD/YYYY 로 준다) */
  publishDate: string;
  recordCount: number;
  fetchedAt: string;
}

const SDN_XML =
  "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML";

/** 헤더 블록을 지나칠 만큼만 읽는다. 이보다 커지면 형식이 바뀐 것이므로 포기한다. */
const MAX_HEADER_BYTES = 64 * 1024;
const TIMEOUT_MS = 8_000;

function toIsoDate(value: string): string | null {
  // 07/30/2026 → 2026-07-30
  const m = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/u);
  if (!m) return null;
  return `${m[3]}-${m[1]}-${m[2]}`;
}

async function loadPublication(): Promise<OfacPublication | null> {
  if (!canCallExternal()) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(SDN_XML, { cache: "no-store", signal: controller.signal });
    if (!response.ok || !response.body) return null;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let bytes = 0;

    try {
      while (bytes < MAX_HEADER_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        buffer += decoder.decode(value, { stream: true });
        // 발행 정보 블록이 닫히면 나머지 5.6MB 는 읽을 이유가 없다
        if (buffer.includes("</publshInformation>")) break;
      }
    } finally {
      // 남은 본문을 버린다. 취소하지 않으면 연결이 전체 전송을 계속한다.
      await reader.cancel().catch(() => {});
    }

    const rawDate = buffer.match(/<Publish_Date>([^<]+)<\/Publish_Date>/u)?.[1];
    const rawCount = buffer.match(/<Record_Count>([^<]+)<\/Record_Count>/u)?.[1];
    const publishDate = rawDate ? toIsoDate(rawDate) : null;
    const recordCount = Number(String(rawCount ?? "").replaceAll(",", "").trim());

    if (!publishDate || !Number.isFinite(recordCount) || recordCount <= 0) return null;

    return { publishDate, recordCount, fetchedAt: new Date().toISOString() };
  } catch {
    // 네트워크 실패·타임아웃·형식 변경 — 전부 "확인하지 못했다"로 접는다
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * 지금 배포 중인 SDN 판본.
 *
 * OFAC 는 영업일에 한 번 갱신한다. 10분 캐시면 같은 사용자가 여러 거래를 연속으로
 * 분석해도 왕복은 한 번이고, 그날의 갱신은 놓치지 않는다.
 */
export async function getOfacPublication(): Promise<OfacPublication | null> {
  return cached("ofac:publication", 10 * 60 * 1_000, loadPublication);
}
