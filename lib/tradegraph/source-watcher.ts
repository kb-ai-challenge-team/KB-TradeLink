import { createHash, randomUUID } from "node:crypto";

import { canCallExternal } from "@/lib/env";
import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { resolveExternalSourcePolicy } from "@/lib/tradegraph/source-policy";
import type { SourceArtifact } from "@/lib/tradegraph/types";

const hostLastRequest = new Map<string, number>();

export interface OfficialSourceRequest {
  url: string;
  publisher: string;
  publishedAt: string;
  sourceType?: Exclude<SourceArtifact["sourceType"], "internal_demo">;
  sourceReliability?: number;
  evidenceId?: string;
  minIntervalMs?: number;
  retries?: number;
  timeoutMs?: number;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function respectHostRateLimit(host: string, intervalMs: number): Promise<void> {
  const last = hostLastRequest.get(host) ?? 0;
  const remaining = last + intervalMs - Date.now();
  if (remaining > 0) await delay(remaining);
  hostLastRequest.set(host, Date.now());
}

/**
 * 공식 HTML/RSS/API 원문 수집용 adapter.
 * demo/test에서는 외부 네트워크를 호출하지 않으며 fixture ingest API를 사용한다.
 */
export async function fetchOfficialArtifact(
  input: OfficialSourceRequest,
): Promise<SourceArtifact> {
  if (tradeGraphConfig.mode === "demo" || tradeGraphConfig.mode === "test") {
    throw new Error("demo/test mode에서는 Source Watcher 외부 호출을 차단합니다.");
  }
  if (!canCallExternal()) {
    throw new Error(
      "DATA_MODE=fixture 또는 DEMO_SAFE_MODE에서는 Source Watcher 외부 호출을 차단합니다.",
    );
  }
  const sourcePolicy = resolveExternalSourcePolicy({
    sourceUrl: input.url,
    sourceType: input.sourceType ?? "official",
    requestedReliability: input.sourceReliability,
  });
  const url = new URL(sourcePolicy.sourceUrl);
  const retries = Math.max(0, Math.min(5, input.retries ?? 2));
  const timeoutMs = Math.max(1_000, Math.min(60_000, input.timeoutMs ?? 12_000));
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      let currentUrl = url;
      let response: Response | null = null;
      for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
        await respectHostRateLimit(currentUrl.host, input.minIntervalMs ?? 350);
        response = await fetch(currentUrl, {
          cache: "no-store",
          redirect: "manual",
          headers: { accept: "application/json, application/xml, text/xml, text/html;q=0.9" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        if (redirectCount === 5) {
          throw new Error("Source redirect가 5회 제한을 초과했습니다.");
        }
        const location = response.headers.get("location");
        if (!location) throw new Error("Source redirect에 Location header가 없습니다.");
        const nextUrl = new URL(location, currentUrl);
        // 요청을 보내기 전에 매 hop을 registry/HTTPS/port 정책으로 검사한다.
        const redirected = resolveExternalSourcePolicy({
          sourceUrl: nextUrl.toString(),
          sourceType: input.sourceType ?? "official",
          requestedReliability: sourcePolicy.sourceReliability,
        });
        currentUrl = new URL(redirected.sourceUrl);
      }
      if (!response) throw new Error("Source 응답을 받지 못했습니다.");
      if (response.status === 429 || response.status >= 500) {
        throw new Error(`재시도 가능한 source 응답: HTTP ${response.status}`);
      }
      if (!response.ok) throw new Error(`Source 응답 실패: HTTP ${response.status}`);
      const mediaType = response.headers
        .get("content-type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
      const allowedMediaTypes = new Set([
        "application/atom+xml",
        "application/json",
        "application/ld+json",
        "application/rss+xml",
        "application/xhtml+xml",
        "application/xml",
        "text/csv",
        "text/html",
        "text/plain",
        "text/xml",
      ]);
      if (mediaType && !allowedMediaTypes.has(mediaType)) {
        throw new Error(`지원하지 않는 Source Content-Type입니다: ${mediaType}`);
      }
      const declaredBytes = Number(response.headers.get("content-length") ?? 0);
      if (Number.isFinite(declaredBytes) && declaredBytes > 5_000_000) {
        throw new Error("Source 원문이 5MB 제한을 초과합니다.");
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > 5_000_000) {
        throw new Error("Source 원문이 5MB 제한을 초과합니다.");
      }
      const content = new TextDecoder().decode(bytes);
      const contentHash = createHash("sha256").update(content).digest("hex");
      const artifactId = `ART-LIVE-${randomUUID()}`;
      const lastModified = response.headers.get("last-modified");
      const headerPublishedAt =
        lastModified && Number.isFinite(Date.parse(lastModified))
          ? new Date(lastModified).toISOString()
          : null;
      return {
        artifactId,
        sourceUrl: currentUrl.toString(),
        publisher: `${currentUrl.hostname} (source registry)`,
        sourceType: input.sourceType ?? "official",
        publishedAt: headerPublishedAt ?? input.publishedAt,
        collectedAt: new Date().toISOString(),
        content,
        contentHash,
        sourceReliability: sourcePolicy.sourceReliability,
        evidenceId: input.evidenceId ?? `EVD-${artifactId}`,
      };
    } catch (error) {
      lastError = error;
      if (attempt < retries) await delay(250 * 2 ** attempt);
    }
  }
  throw new Error(
    `Source Watcher 수집 실패: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}
