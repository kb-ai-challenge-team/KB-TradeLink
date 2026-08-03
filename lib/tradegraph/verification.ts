/**
 * 검증 아티팩트 — "우리는 이것을 재봤고, 통과한 것만 켜져 있다"를 파일로 남긴다.
 *
 * 왜 파일인가. 측정은 Chronos 서비스와 DB 가 필요해서 요청 때마다 돌릴 수 없다.
 * 그렇다고 화면에 숫자를 하드코딩하면 코드가 바뀌어도 화면은 옛날 결과를 계속
 * 말하게 된다 — 이 프로젝트가 가장 경계하는 실패다.
 *
 * 그래서 측정 스크립트가 결과를 아티팩트로 떨어뜨리고, 그 아티팩트를 코드와 함께
 * 커밋한다. 무엇을 잰 것인지(codeRef)와 언제 잰 것인지(generatedAt)가 같이 남으므로
 * 화면은 항상 "언제 잰 값인지"를 밝히며 말할 수 있다.
 *
 * 없으면 없다고 한다. 비어 있는 표를 0 으로 채우지 않는다.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

export const VERIFICATION_DIR = path.join(
  process.cwd(),
  "data",
  "tradegraph",
  "verification",
);

export type VerificationKind = "goldset";

/**
 * 판정. 이 프로젝트의 규칙 그대로다 —
 * 우위를 주장하려면 신뢰구간이 0 을 포함하지 않아야 한다.
 */
export type ClaimVerdict =
  /** 측정이 주장을 뒷받침한다. 기능을 켤 근거가 된다. */
  | "supported"
  /** 측정이 주장을 반증했다. 껐거나 가중치 0 이다. */
  | "refuted"
  /** 재보았으나 표본·유의성이 부족하다. 주장하지 않는다. */
  | "undetermined";

export interface VerificationClaim {
  id: string;
  /** 무엇을 물었나 */
  question: string;
  verdict: ClaimVerdict;
  /** 측정 결과를 한 줄로 — 숫자를 포함한다 */
  detail: string;
  /** 그래서 코드에서 어떻게 반영했나. 판정과 실제 동작을 잇는 칸이다. */
  appliedAs: string;
}

export interface VerificationMetricRow {
  label: string;
  origins: number | null;
  pinball: number | null;
  crps: number | null;
  coverage: number | null;
  mae: number | null;
}

export interface VerificationComparisonRow {
  label: string;
  mean: number | null;
  lo: number | null;
  hi: number | null;
  /** null 이면 표본 부족으로 판단하지 않았다는 뜻 */
  significant: boolean | null;
  note?: string;
}

export interface VerificationArtifact {
  kind: VerificationKind;
  title: string;
  generatedAt: string;
  /** 무엇을 재는 실행이었나 — 표본·오리진·provider 등 */
  inputs: Array<{ label: string; value: string }>;
  metrics: VerificationMetricRow[];
  comparisons: VerificationComparisonRow[];
  claims: VerificationClaim[];
  /** 이 측정이 말할 수 없는 것. 반드시 화면에 같이 나간다. */
  limits: string[];
}

export interface VerificationReport {
  artifacts: VerificationArtifact[];
  /** 아티팩트가 하나도 없으면 false — 화면은 "측정한 적 없음"으로 표시해야 한다 */
  present: boolean;
}

function fileOf(kind: VerificationKind): string {
  return path.join(VERIFICATION_DIR, `${kind}.json`);
}

/** 측정 스크립트가 호출한다. */
export async function writeVerificationArtifact(
  artifact: VerificationArtifact,
): Promise<string> {
  await mkdir(VERIFICATION_DIR, { recursive: true });
  const target = fileOf(artifact.kind);
  await writeFile(target, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
  return target;
}

function isArtifact(value: unknown): value is VerificationArtifact {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<VerificationArtifact>;
  return (
    typeof candidate.kind === "string" &&
    typeof candidate.generatedAt === "string" &&
    Array.isArray(candidate.claims)
  );
}

/**
 * 화면·health 가 호출한다.
 *
 * 파일이 없거나 깨졌으면 그 종류를 조용히 빼고 나머지를 돌려준다. 측정 결과가
 * 없는 것과 측정 결과가 나쁜 것은 다르고, 여기서 빈 값을 지어내면 그 구분이 사라진다.
 */
export async function readVerificationReport(): Promise<VerificationReport> {
  const kinds: VerificationKind[] = ["goldset"];
  const artifacts: VerificationArtifact[] = [];
  for (const kind of kinds) {
    try {
      const raw = await readFile(fileOf(kind), "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (isArtifact(parsed)) artifacts.push(parsed);
    } catch {
      // 파일 없음 = 아직 재지 않음. 정상 상태다.
    }
  }
  artifacts.sort((a, b) => a.kind.localeCompare(b.kind));
  return { artifacts, present: artifacts.length > 0 };
}

/** 아티팩트 내용 해시 — 같은 측정인지 눈으로 대조할 때 쓴다. */
export function artifactDigest(artifact: VerificationArtifact): string {
  return createHash("sha256")
    .update(JSON.stringify({ ...artifact, generatedAt: "" }))
    .digest("hex")
    .slice(0, 12);
}
