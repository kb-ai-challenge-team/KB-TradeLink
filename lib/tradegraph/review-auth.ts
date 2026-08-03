import { createHash, timingSafeEqual } from "node:crypto";

import { tradeGraphConfig } from "@/lib/tradegraph/config";

export function isReviewAuthorized(
  request: Request,
  expected = tradeGraphConfig.reviewToken,
): boolean {
  if (!expected) return false;
  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!presented) return false;
  const actualBytes = Buffer.from(presented);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes);
}

/** 감사 로그에는 credential 원문 대신 교체 가능한 비식별 fingerprint만 남긴다. */
export function reviewerFingerprint(token: string): string {
  return `review-token:${createHash("sha256").update(token).digest("hex").slice(0, 12)}`;
}

export function presentedReviewToken(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}
