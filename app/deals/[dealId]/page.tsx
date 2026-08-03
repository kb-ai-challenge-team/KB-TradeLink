import { permanentRedirect } from "next/navigation";

/**
 * 옛 워크스페이스 주소. 북마크·문서·테스트가 이 경로를 알고 있으므로 죽이지 않는다.
 * (design/13 §3.1)
 */
export default async function LegacyWorkspace({
  params,
}: {
  params: Promise<{ dealId: string }>;
}) {
  const { dealId } = await params;
  permanentRedirect(`/analysis/${dealId}`);
}
