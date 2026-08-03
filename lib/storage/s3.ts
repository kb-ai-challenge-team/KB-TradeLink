/**
 * 서류 원본 보관 — S3.
 *
 * 이 서비스는 원래 원본 PDF 를 서버에 두지 않았다(단어+좌표만 받았다).
 * 그 원칙을 바꾼 이유는 하나다: **워크벤치에서 근거를 다시 보여주기 위해서다.**
 * 필드의 bbox 는 twin 에 남지만 그 위에 그릴 PDF 가 없으면 하이라이트가 성립하지 않고,
 * 등록 때 올린 패키지를 워크벤치에서 다시 올려야 하는 화면이 된다.
 *
 * 대신 노출면을 좁힌다:
 *  · 키는 거래별로 격리한다 (`<prefix>/<dealId>/<documentId>.<ext>`)
 *  · 공개 URL 을 만들지 않는다. 열람은 서버가 읽어서 흘린다 (presigned URL 도 브라우저에 넘기지 않는다).
 *  · 거래를 지우면 그 거래의 오브젝트도 함께 지운다 — 접근 경로 없는 서류를 남기지 않는다.
 *  · 버킷이 설정되지 않으면 **업로드를 건너뛴다**. 기능이 없을 뿐 앱은 그대로 동작한다.
 */
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { env, s3Configured } from "@/lib/env";

let _client: S3Client | null = null;

function getClient(): S3Client {
  if (!_client) {
    _client = new S3Client({
      region: env.s3.region,
      // 정적 키가 없으면 SDK 기본 체인(인스턴스 역할·SSO·프로필)에 맡긴다
      ...(env.s3.accessKeyId && env.s3.secretAccessKey
        ? {
            credentials: {
              accessKeyId: env.s3.accessKeyId,
              secretAccessKey: env.s3.secretAccessKey,
              ...(env.s3.sessionToken ? { sessionToken: env.s3.sessionToken } : {}),
            },
          }
        : {}),
      // MinIO·R2 는 path-style 이어야 한다
      ...(env.s3.endpoint ? { endpoint: env.s3.endpoint, forcePathStyle: true } : {}),
    });
  }
  return _client;
}

export function storageKeyFor(dealId: string, documentId: string, filename: string): string {
  const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "pdf";
  const safeExt = /^[a-z0-9]{1,5}$/.test(ext) ? ext : "bin";
  return `${env.s3.prefix}/${dealId}/${documentId}.${safeExt}`;
}

/**
 * 원본 1건 업로드. 실패해도 예외를 던지지 않는다 — 원본 보관은 부가기능이고,
 * 여기서 던지면 이미 끝난 분석 결과까지 사라진다. 실패는 null 로 알린다.
 */
export async function putDocument(
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<string | null> {
  if (!s3Configured()) return null;
  try {
    await getClient().send(
      new PutObjectCommand({
        Bucket: env.s3.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        // 원본은 서비스 밖으로 나갈 이유가 없다
        ServerSideEncryption: "AES256",
      }),
    );
    return key;
  } catch (error) {
    console.warn(`[s3] 업로드 실패: ${key} — ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

/**
 * 거래에 딸린 원본을 전부 지운다.
 *
 * 거래를 지우면 DB 행은 cascade 로 사라지는데 S3 오브젝트만 남으면,
 * 화면 어디에서도 접근할 수 없는 무역서류가 버킷에 계속 쌓인다.
 * 보관 범위를 "거래 단위"로 말하려면 삭제도 거래 단위여야 한다.
 */
export async function deleteDealDocuments(dealId: string): Promise<number> {
  if (!s3Configured()) return 0;
  const prefix = `${env.s3.prefix}/${dealId}/`;
  try {
    const listed = await getClient().send(
      new ListObjectsV2Command({ Bucket: env.s3.bucket, Prefix: prefix }),
    );
    const keys = (listed.Contents ?? []).map((o) => o.Key).filter((k): k is string => Boolean(k));
    if (keys.length === 0) return 0;

    await getClient().send(
      new DeleteObjectsCommand({
        Bucket: env.s3.bucket,
        Delete: { Objects: keys.map((Key) => ({ Key })) },
      }),
    );
    return keys.length;
  } catch (error) {
    // 삭제 실패로 거래 삭제를 막지 않는다. 남은 오브젝트는 로그로 드러낸다.
    console.warn(
      `[s3] 원본 삭제 실패: ${prefix} — ${error instanceof Error ? error.message : error}`,
    );
    return 0;
  }
}

/** 열람용 단기 URL. 키가 없거나 실패하면 null — 호출자는 "원본 없음"으로 처리한다. */
export async function signedUrlFor(key: string): Promise<string | null> {
  if (!s3Configured()) return null;
  try {
    return await getSignedUrl(
      getClient(),
      new GetObjectCommand({ Bucket: env.s3.bucket, Key: key }),
      { expiresIn: env.s3.signedUrlTtlSeconds },
    );
  } catch (error) {
    console.warn(`[s3] URL 발급 실패: ${key} — ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

/**
 * 원본 바이트를 서버가 직접 읽어 온다.
 *
 * presigned URL 로 302 리다이렉트하는 방법이 더 싸지만, 그러면 **브라우저가 S3 를 직접**
 * 부르게 되어 버킷에 CORS 설정이 없으면 뷰어가 조용히 빈 화면이 된다 (실측으로 확인).
 * 여기로 흘리면 같은 오리진이라 CORS 가 필요 없고, S3 URL 이 브라우저에 남지도 않는다.
 */
export async function getDocumentBytes(
  key: string,
): Promise<{ body: ReadableStream; contentType: string } | null> {
  if (!s3Configured()) return null;
  try {
    const result = await getClient().send(
      new GetObjectCommand({ Bucket: env.s3.bucket, Key: key }),
    );
    if (!result.Body) return null;
    return {
      body: result.Body.transformToWebStream(),
      contentType: result.ContentType || "application/octet-stream",
    };
  } catch (error) {
    console.warn(`[s3] 원본 읽기 실패: ${key} — ${error instanceof Error ? error.message : error}`);
    return null;
  }
}
