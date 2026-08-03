import path from "node:path";
import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  // 상위 디렉터리의 lockfile 을 워크스페이스 루트로 오인하는 것을 막는다
  turbopack: { root: projectRoot },

  // EC2 배포용 — .next/standalone 만 올리면 되도록
  output: "standalone",

  serverExternalPackages: ["postgres"],

  // 인계 PDF 의 한글 폰트는 런타임에 파일로 읽는다.
  // standalone 번들에 포함되지 않으면 배포본에서만 PDF 생성이 실패한다.
  outputFileTracingIncludes: {
    "/api/deals/**": ["./assets/fonts/**"],
    // 베이스 그래프 레지스트리는 process.cwd() 기준으로 런타임에 읽는다 —
    // 정적 import 가 아니라서 추적기가 찾지 못한다. 빼먹으면 배포본에서만
    // 그래프 탭과 TradeGraph 런타임이 "파일 없음"으로 죽는다.
    "/graph": ["./data/tradegraph/**"],
    "/api/tradegraph/**": ["./data/tradegraph/**"],
  },
};

export default nextConfig;
