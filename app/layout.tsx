import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { TopNav } from "./components/TopNav";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("host") ?? "localhost:3000";
  const protocol =
    requestHeaders.get("x-forwarded-proto") ??
    (host.startsWith("localhost") ? "http" : "https");
  const origin = `${protocol}://${host}`;

  return {
    title: "KB TradeLink | 수출입 금융 리스크·실행 지원",
    description:
      "환율·국가·문서·무역금융을 거래 단위로 분석하고 실행 준비까지 연결하는 KB 수출입 금융 지원 에이전트",
    icons: {
      icon: "/favicon.png",
      shortcut: "/favicon.png",
    },
    openGraph: {
      title: "KB TradeLink",
      description: "수출입 금융 리스크를 한눈에 보고 실행 준비까지 연결하는 거래 워크스페이스",
      type: "website",
      locale: "ko_KR",
      images: [
        {
          url: `${origin}/og.png`,
          width: 1200,
          height: 630,
          alt: "KB TradeLink 수출입 금융 리스크·실행 지원 서비스",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "KB TradeLink",
      description: "거래 중심 수출입 금융 리스크·실행 지원 워크스페이스",
      images: [`${origin}/og.png`],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <head>
        {/* 본문 서체. 한글 자모까지 tabular-nums 를 지원하는 Pretendard 를 쓴다. */}
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
      </head>
      <body>
        <div className="app-shell">
          <a className="skip-link" href="#main-content">
            본문 바로가기
          </a>
          <TopNav />
          <main id="main-content">{children}</main>
          {/* 고지문은 화면마다 반복하지 않고 여기 한 곳에만 둔다 */}
          <footer className="app-footer">
            공모전용 설계안 — 실제 상품 적격성·가격·승인·거래는 KB국민은행 및 관계기관의 최종 확인
            대상입니다.
          </footer>
        </div>
      </body>
    </html>
  );
}
