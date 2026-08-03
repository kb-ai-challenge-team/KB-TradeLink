import type { SourceArtifact } from "@/lib/tradegraph/types";

type ExternalSourceType = Exclude<SourceArtifact["sourceType"], "internal_demo">;

const OFFICIAL_DOMAINS = [
  "bls.gov",
  "federalreserve.gov",
  "treasury.gov",
  "ustr.gov",
  "trade.gov",
  "imf.org",
  "worldbank.org",
  "oecd.org",
  "un.org",
  "ecb.europa.eu",
  "bok.or.kr",
  "korea.kr",
  "customs.go.kr",
  "motie.go.kr",
];

const APPROVED_MARKET_DOMAINS = [
  "bok.or.kr",
  "ecos.bok.or.kr",
  "koreaexim.go.kr",
  "data.go.kr",
];
const APPROVED_NEWS_DOMAINS = [
  "reuters.com",
  "apnews.com",
  "bloomberg.com",
  "ft.com",
  "wsj.com",
  "cnbc.com",
  "yonhapnews.co.kr",
  "yna.co.kr",
];

function matchesDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function resolveExternalSourcePolicy(input: {
  sourceUrl: string;
  sourceType: ExternalSourceType;
  requestedReliability?: number;
}): { sourceUrl: string; sourceReliability: number } {
  const url = new URL(input.sourceUrl);
  if (url.protocol !== "https:") {
    throw new Error("외부 Source Artifact는 HTTPS URL이어야 합니다.");
  }
  if (url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("Source URL의 credential 또는 비표준 포트는 허용되지 않습니다.");
  }
  const hostname = url.hostname.toLowerCase();
  if (
    input.sourceType === "official" &&
    !OFFICIAL_DOMAINS.some((domain) => matchesDomain(hostname, domain))
  ) {
    throw new Error(
      `등록되지 않은 official source domain입니다: ${hostname}. news로 제출하거나 source registry 검토가 필요합니다.`,
    );
  }
  if (
    input.sourceType === "approved_market" &&
    !APPROVED_MARKET_DOMAINS.some((domain) => matchesDomain(hostname, domain))
  ) {
    throw new Error(`승인되지 않은 market source domain입니다: ${hostname}`);
  }
  if (
    input.sourceType === "news" &&
    !APPROVED_NEWS_DOMAINS.some((domain) => matchesDomain(hostname, domain))
  ) {
    throw new Error(`등록되지 않은 news source domain입니다: ${hostname}`);
  }

  const ceiling =
    input.sourceType === "official" ? 0.98
    : input.sourceType === "approved_market" ? 0.95
    : 0.7;
  const defaultReliability =
    input.sourceType === "official" ? 0.9
    : input.sourceType === "approved_market" ? 0.88
    : 0.6;
  const requested = input.requestedReliability;
  return {
    sourceUrl: url.toString(),
    sourceReliability:
      typeof requested === "number" && Number.isFinite(requested)
        ? Math.max(0, Math.min(ceiling, requested))
        : defaultReliability,
  };
}
