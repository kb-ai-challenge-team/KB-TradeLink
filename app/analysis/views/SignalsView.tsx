"use client";

import { SignalFeed } from "../../components/SignalFeed";
import type { ViewContext } from "../types";

/**
 * 시장 신호 — 이 거래에 걸린 것만.
 *
 * 전역 `시장신호` 탭은 전 거래 다이제스트(제목·날짜·링크)를 답한다. 여기는
 * "그래서 이 거래에 무슨 뜻인가"를 6구획 카드로 답한다 — 사실·해석·위험 구간·
 * 조기경보·내 거래 영향·권고 행동. 두 화면은 서로를 대체하지 않는다.
 *
 * 이 서브탭에 사는 이유는 EvidenceProvider 다. 카드의 `<Cite>` 는 그 아래에서만
 * 근거 드로어를 열 수 있고, 거래가 정해지지 않은 화면에서는 "이 거래 영향"을
 * 쓸 수조차 없다.
 *
 * 운영자 패널(승인 큐·검증 현황)은 여기 없다. 그래프 탭이 갖고 있다 —
 * 둘 다 이 거래가 아니라 시스템 전역에 대한 것이다.
 */
export function SignalsView({ twin }: ViewContext) {
  /*
    페이지 제목을 따로 두지 않는다. 서브탭이 이미 "시장 신호"라고 말하고 있고,
    SignalFeed 가 같은 제목과 또 다른 설명 문단을 한 번 더 그렸다 — 같은 말
    두 번에 230px 을 쓰면서 정작 신호 목록을 화면 밖으로 밀어냈다.
    "예측하지 않는다"는 문장은 지우지 않고 피드 설명으로 옮겼다.
  */
  return <SignalFeed dealId={twin.identity.dealId} />;
}
