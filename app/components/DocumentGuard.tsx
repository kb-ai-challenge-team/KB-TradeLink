"use client";

import { AlertTriangle, Copy, Loader2, ShieldCheck, UploadCloud } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DOC_LABEL } from "@/lib/documents/package";
import { RULE_COUNT } from "@/lib/documents/rules";
import type { Discrepancy, TradeDocument } from "@/lib/models/deal-twin";
import { useRouter } from "next/navigation";

import { AgentProgress, useAgentRun } from "./AgentProgress";

/**
 * Document Guard — 데모의 킬러 씬.
 *
 * 브라우저에서 pdf.js 로 단어+좌표를 뽑아 서버에 보내고,
 * 서버는 규칙 12종으로 교차검증한 뒤 불일치와 원문 좌표를 돌려준다.
 * 불일치를 클릭하면 관련 문서 2건이 나란히 열리고 각각 하이라이트된다.
 *
 * 뷰어와 추출이 **같은 좌표계**를 쓰므로 하이라이트가 어긋날 수 없다.
 */

/**
 * "샘플 문서로 체험하기" 용 4종 — 시연 케이스 ①(베트남)의 서류다.
 * 케이스별 서류는 data/documents/<케이스>/ 에 있고 `pnpm run docs:generate` 가 만든다.
 * 여기서 케이스 1을 쓰는 이유는 불일치가 심어져 있어 체험할 거리가 있기 때문이다.
 */
const SAMPLE_DOCS = [
  { id: "01_export_contract", file: "/documents/case1-vietnam/01_export_contract.pdf", label: "수출계약서" },
  { id: "02_letter_of_credit", file: "/documents/case1-vietnam/02_letter_of_credit.pdf", label: "신용장 (MT700)" },
  { id: "03_commercial_invoice", file: "/documents/case1-vietnam/03_commercial_invoice.pdf", label: "상업송장" },
  { id: "04_bill_of_lading", file: "/documents/case1-vietnam/04_bill_of_lading.pdf", label: "선하증권" },
];

/**
 * 이슈는 심각도가 아니라 **유형**으로 묶는다.
 * 은행 심사자는 "무엇이 어긋났는가"를 유형별로 읽는다 (Traydstream / ClearTrade 패턴).
 */
function findingGroup(ruleId: string): "누락" | "기한" | "불일치" {
  if (ruleId.includes("MISSING")) return "누락";
  if (ruleId.includes("EXPIRY") || ruleId.includes("PRESENTATION")) return "기한";
  return "불일치";
}
const GROUP_ORDER = ["불일치", "누락", "기한"] as const;

interface PdfWord {
  page: number;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface AnalyzeResult {
  documents: TradeDocument[];
  discrepancies: Discrepancy[];
  /** dealId 를 보냈을 때 서버가 twin 을 갱신한 결과 */
  deal?: {
    dealId: string;
    state: string;
    filled: { field: string; value: string; from: string }[];
    deferred: { field: string; confidence: number; from: string }[];
    conflictCount: number;
  } | null;
  summary: {
    rulesRun: number;
    fieldCount: number;
    extraction: string;
    bySeverity: Record<string, number>;
    needsConfirmation: { documentId: string; name: string; confidence: number }[];
  };
}

interface LoadedDoc {
  id: string;
  label: string;
  file: string;
  words: PdfWord[];
  pageCount: number;
  /** 페이지별 렌더 크기 (하이라이트 좌표 변환용) */
  viewports: { width: number; height: number }[];
}

type PdfJs = typeof import("pdfjs-dist");
let pdfjsPromise: Promise<PdfJs> | null = null;

async function getPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

/** pdf.js 텍스트 조각을 단어 단위로 쪼개고 좌표를 계산한다 */
function itemsToWords(
  items: { str: string; transform: number[]; width: number; height: number }[],
  page: number,
): PdfWord[] {
  const words: PdfWord[] = [];
  for (const item of items) {
    if (!item.str?.trim()) continue;
    const [, , , , x, y] = item.transform;
    const height = item.height || 9;
    const chunks = item.str.split(/\s+/).filter(Boolean);
    const total = item.str.length || 1;
    let cursor = 0;
    for (const chunk of chunks) {
      const start = item.str.indexOf(chunk, cursor);
      cursor = start + chunk.length;
      words.push({
        page,
        text: chunk,
        x0: x + (start / total) * item.width,
        y0: y,
        x1: x + (cursor / total) * item.width,
        y1: y + height,
      });
    }
  }
  return words;
}

/**
 * 등록 때 올린 패키지를 워크벤치에서 그대로 쓴다.
 *
 * 서류는 이미 분류·추출·교차검증까지 끝나 twin 에 저장돼 있다. 여기서 다시 분석하면
 * 같은 계산을 두 번 하고, 그 사이 화면에 다른 숫자가 뜬다. 그래서 **저장된 결과를 그리고**,
 * 원본 PDF 는 하이라이트를 볼 때 S3 에서 그때 받아온다.
 */
function storedToDocs(dealId: string, documents: TradeDocument[]): LoadedDoc[] {
  return documents.map((doc) => ({
    id: doc.documentId,
    label: doc.filename,
    file: `/api/deals/${encodeURIComponent(dealId)}/documents/${encodeURIComponent(doc.documentId)}/file`,
    words: [],
    pageCount: doc.pageCount,
    viewports: [],
  }));
}

export function DocumentGuard({
  dealId,
  documents = [],
  discrepancies = [],
  onConsult,
}: {
  dealId: string;
  /** twin 에 저장된 서류 — 등록 때 패키지로 들어온 것들 */
  documents?: TradeDocument[];
  /** twin 에 저장된 교차검증 결과 */
  discrepancies?: Discrepancy[];
  onConsult?: () => void;
}) {
  /** 저장된 패키지가 있으면 그것이 초기 상태다 — 다시 올리라고 하지 않는다 */
  const stored = useMemo(
    () =>
      documents.length > 0
        ? {
            docs: storedToDocs(dealId, documents),
            result: {
              documents,
              discrepancies,
              summary: {
                rulesRun: RULE_COUNT,
                fieldCount: documents.reduce((n, d) => n + d.fields.length, 0),
                extraction: "저장된 분석 결과",
                bySeverity: {
                  critical: discrepancies.filter((d) => d.severity === "critical").length,
                  high: discrepancies.filter((d) => d.severity === "high").length,
                  medium: discrepancies.filter((d) => d.severity === "medium").length,
                  low: discrepancies.filter((d) => d.severity === "low").length,
                },
                needsConfirmation: [],
              },
            } satisfies AnalyzeResult,
          }
        : null,
    [dealId, documents, discrepancies],
  );

  const [docs, setDocs] = useState<LoadedDoc[]>(stored?.docs ?? []);
  const [result, setResult] = useState<AnalyzeResult | null>(stored?.result ?? null);
  const [status, setStatus] = useState<"empty" | "loading" | "analyzing" | "done" | "error">(
    stored ? "done" : "empty",
  );
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(
    stored?.result.discrepancies[0]?.discrepancyId ?? null,
  );
  const [copied, setCopied] = useState(false);
  /** 이슈가 아니라 서류를 골라서 볼 때의 대상 (불일치 0건이어도 원본을 열 수 있어야 한다) */
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [docPage, setDocPage] = useState(1);
  const [extraDocs, setExtraDocs] = useState<{ id: string; label: string; file: string }[]>([]);
  const [readProgress, setReadProgress] = useState({ done: 0, total: 0 });
  const uploadRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  /** 샘플 문서로 체험할지 — 기본은 꺼짐. 사용자가 올린 문서가 기본 경로다 */
  const [useSamples, setUseSamples] = useState(false);
  /** 서버 파이프라인의 실제 단계 진행 (분류 → 추출 → 교차검증 → 재계산 → 저장) */
  const agent = useAgentRun();
  // start 는 useCallback([]) 로 고정돼 있다. agent 객체 자체를 의존성에 넣으면
  // 단계가 갱신될 때마다 run 이 새로 만들어져 분석이 무한히 재실행된다.
  const agentStart = agent.start;

  const run = useCallback(async (extra: { id: string; label: string; file: string }[] = [], withSamples = false) => {
    try {
      // pdf.js 는 동적 import 다 — 첫 await 이후에 상태를 바꾼다
      // (effect 안에서 동기 setState 를 하면 연쇄 렌더가 발생한다)
      const pdfjs = await getPdfJs();
      setError("");

      const sources = [
        // 저장된 패키지 원본도 함께 태운다 — 새 문서만 보내면 교차검증 상대가 사라진다
        ...(stored?.docs ?? []).map((d) => ({ id: d.id, label: d.label, file: d.file })),
        ...(withSamples ? SAMPLE_DOCS : []),
        ...extra,
      ];
      if (sources.length === 0) {
        // 문서가 없으면 분석하지 않는다. 이전 구현은 마운트 시 샘플 4종을 자동으로
        // 올려서, 사용자가 아무것도 하지 않아도 결과가 떠 있었다.
        setDocs([]);
        setResult(null);
        setStatus("empty");
        return;
      }

      setStatus("loading");
      setReadProgress({ done: 0, total: sources.length });

      const loaded: LoadedDoc[] = [];
      for (const sample of sources) {
        const bytes = await (await fetch(sample.file)).arrayBuffer();
        const pdf = await pdfjs.getDocument({ data: bytes }).promise;

        const words: PdfWord[] = [];
        const viewports: { width: number; height: number }[] = [];
        for (let p = 1; p <= pdf.numPages; p += 1) {
          const page = await pdf.getPage(p);
          const viewport = page.getViewport({ scale: 1 });
          viewports.push({ width: viewport.width, height: viewport.height });
          const content = await page.getTextContent();
          words.push(
            ...itemsToWords(
              content.items as { str: string; transform: number[]; width: number; height: number }[],
              p,
            ),
          );
        }
        loaded.push({ ...sample, words, pageCount: pdf.numPages, viewports });
        setReadProgress({ done: loaded.length, total: sources.length });
      }
      setDocs(loaded);

      setStatus("analyzing");
      // stream=1 — 분류·추출·교차검증·재계산이 진행되는 대로 화면에 그린다.
      // 이 구간이 1분을 넘기므로, 무엇을 하는 중인지 보이지 않으면 멈춘 것처럼 느껴진다.
      const analyzed = await agentStart<AnalyzeResult>("/api/documents/analyze?stream=1", {
        // dealId 를 보내야 서버가 추출 결과를 twin 에 병합·저장하고 재계산한다.
        // 없으면 점검만 되고 화면의 위험·후보·기한은 그대로다.
        dealId,
        documents: loaded.map((d) => ({
          documentId: d.id,
          filename: `${d.id}.pdf`,
          pageCount: d.pageCount,
          words: d.words,
        })),
      });

      setResult(analyzed);
      setSelected(analyzed.discrepancies[0]?.discrepancyId ?? null);
      setStatus("done");
      // 서버가 twin 을 갱신했다 — 화면 전체(위험·헤지·후보·기한)를 다시 읽어온다.
      // 클라이언트가 점검 결과를 들고 다니면 저장되지 않은 값이 인계 PDF 에 들어간다.
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "문서 분석 중 문제가 발생했습니다.");
      setStatus("error");
    }
  }, [dealId, router, agentStart, stored]);

  useEffect(() => {
    // 저장된 패키지를 그리는 중이고 사용자가 아무것도 추가하지 않았으면 재분석하지 않는다.
    // (같은 계산을 두 번 하고 그 사이 화면 숫자가 흔들린다)
    if (stored && extraDocs.length === 0 && !useSamples) return;
    // 문서를 읽어오는 것은 외부 시스템(pdf.js·분석 API) 동기화다.
    // run() 내부의 setState 는 전부 await 이후에 일어나지만 린트가 추적하지 못한다.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void run(extraDocs, useSamples);
  }, [run, extraDocs, useSamples, stored]);

  /** 임의 문서도 같은 파이프라인을 탄다 — 규칙이 하드코딩이 아님을 보여준다 */
  function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    if (files.length === 0) return;
    setExtraDocs((current) => [
      ...current,
      ...files.map((f, i) => ({
        id: `upload_${current.length + i}_${f.name.replace(/\W+/g, "_")}`,
        label: f.name,
        file: URL.createObjectURL(f),
      })),
    ]);
    event.target.value = "";
  }

  const active = useMemo(
    () => result?.discrepancies.find((d) => d.discrepancyId === selected) ?? null,
    [result, selected],
  );

  const docById = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);

  /** 이슈 없이 서류 자체를 열어보는 경로 — 불일치가 0건이어도 원본을 확인할 수 있어야 한다 */
  const openDoc = useMemo(
    () => (openDocId ? docById.get(openDocId) ?? null : null),
    [openDocId, docById],
  );
  const openDocMeta = useMemo(
    () => result?.documents.find((d) => d.documentId === openDocId) ?? null,
    [result, openDocId],
  );

  function showFinding(discrepancyId: string) {
    setSelected(discrepancyId);
    setOpenDocId(null);
  }

  function showDocument(documentId: string) {
    setOpenDocId(documentId);
    setSelected(null);
    setDocPage(1);
  }

  /** 하이라이트 옆에 쓸 실제 추출 신뢰도 — 없으면 표시하지 않는다 */
  function confidenceOf(documentId: string, fieldName: string): number | null {
    const field = result?.documents
      .find((d) => d.documentId === documentId)
      ?.fields.find((f) => f.name === fieldName);
    return field ? field.confidence : null;
  }

  if (status === "error") {
    return (
      <div className="doc-guard-empty">
        <AlertTriangle size={22} />
        <p>{error}</p>
        <button className="btn-secondary" onClick={() => void run(extraDocs, useSamples)}>
          다시 시도
        </button>
      </div>
    );
  }

  if (status === "empty") {
    return (
      <div className="doc-guard-empty">
        <UploadCloud size={22} />
        <p>
          계약서·신용장·인보이스·선하증권 PDF 를 올리면 분류 → 필드 추출 → 교차검증 12종이
          실행되고, 결과가 이 거래의 위험·기한에 반영됩니다.
        </p>
        <div className="chip-row" style={{ justifyContent: "center", gap: 8 }}>
          <button className="btn-primary" onClick={() => uploadRef.current?.click()}>
            <UploadCloud size={16} /> 문서 올리기
          </button>
          <button className="btn-secondary" onClick={() => setUseSamples(true)}>
            샘플 문서로 체험하기
          </button>
        </div>
        <input
          ref={uploadRef}
          className="visually-hidden"
          type="file"
          accept="application/pdf"
          multiple
          onChange={handleUpload}
          aria-label="무역서류 PDF 추가"
        />
        {/*
          기업문서 취급 고지는 업로드 지점에 붙인다 — 파일을 건네기 직전에 읽혀야
          의미가 있다. 설정 탭의 서술만으로는 이 자리에 닿지 않는다.
        */}
        <p className="foot-note upload-disclosure">
          기업문서는 학습에 사용하지 않으며, 승인된 저장소와 마스킹 정책이 적용됩니다.
        </p>
      </div>
    );
  }

  if (status === "loading" || status === "analyzing" || !result) {
    return (
      <div className="doc-guard-running">
        {/* 1단계는 브라우저에서 일어난다 — 서버 SSE 가 시작되기 전 구간이라 따로 그린다 */}
        <section className="card agent-run local-read">
          <div className="agent-run-head">
            <div>
              <strong>문서에서 텍스트와 좌표를 읽는 중</strong>
              <p>
                원본 PDF 는 서버로 보내지 않습니다. 브라우저에서 단어와 좌표만 추출합니다.
              </p>
            </div>
            <span className="agent-run-timer">
              {readProgress.done}/{readProgress.total || "—"}
              <small>문서</small>
            </span>
          </div>
          <div className="agent-run-bar">
            <i
              style={{
                width: `${readProgress.total ? (readProgress.done / readProgress.total) * 100 : 0}%`,
              }}
            />
          </div>
        </section>

        <AgentProgress
          run={agent}
          title="서류 분석 에이전트 실행 중"
          description="분류 → 필드 추출 → 교차검증 12종 → 거래 반영 → 재계산 순으로 진행합니다."
        />

        {agent.steps.length === 0 ? (
          <p className="foot-note" style={{ textAlign: "center" }}>
            <Loader2 size={14} className="spin" /> 분석 준비 중…
          </p>
        ) : null}
      </div>
    );
  }

  const s = result.summary;
  const labelOf = (id: string) => docById.get(id)?.label ?? id;
  const grouped = GROUP_ORDER.map((group) => ({
    group,
    items: result.discrepancies.filter((d) => findingGroup(d.ruleId) === group),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="doc-guard">
      <div className="card dg-summary">
        <span className="dg-sev critical">
          <i className="dot danger" /> Critical {s.bySeverity.critical ?? 0}
        </span>
        <span className="dg-sev high">
          <i className="dot caution" /> High {s.bySeverity.high ?? 0}
        </span>
        <span className="dg-sev medium">
          <i className="dot" /> Medium {s.bySeverity.medium ?? 0}
        </span>
        <span className="dg-meta">
          규칙 {s.rulesRun}종 · 문서 {docs.length}개 · 필드 {s.fieldCount}개
        </span>
        <button className="btn-secondary btn-sm" onClick={() => uploadRef.current?.click()}>
          <UploadCloud size={13} /> 문서 추가
        </button>
        <input
          ref={uploadRef}
          className="visually-hidden"
          type="file"
          accept="application/pdf"
          multiple
          onChange={handleUpload}
          aria-label="무역서류 PDF 추가"
        />
      </div>

      {/* "문서 추가" 도 업로드 지점이다 — 여기서도 같은 고지를 보여준다 */}
      <p className="foot-note upload-disclosure">
        기업문서는 학습에 사용하지 않으며, 승인된 저장소와 마스킹 정책이 적용됩니다.
      </p>

      <div className="dg-body">
        {/* 1열 — 유형별 이슈 목록. 규칙 ID 는 노출하지 않는다. */}
        <div className="card finding-col">
          {grouped.map((g) => (
            <section key={g.group}>
              <p className="group-label">
                {g.group} ({g.items.length})
              </p>
              {g.items.map((d) => (
                <button
                  key={d.discrepancyId}
                  className={`finding ${d.severity} ${d.discrepancyId === selected ? "active" : ""}`}
                  onClick={() => showFinding(d.discrepancyId)}
                >
                  <strong>{d.title}</strong>
                  <small>{[...new Set(d.docRefs.map((r) => labelOf(r.documentId)))].join(" ↔ ")}</small>
                </button>
              ))}
            </section>
          ))}
          {result.discrepancies.length === 0 ? (
            <p className="group-label" style={{ padding: 16 }}>
              <ShieldCheck size={15} /> 탐지된 불일치가 없습니다.
            </p>
          ) : null}

          {/*
            점검한 서류를 항상 보여준다.
            불일치가 0건이면 이 목록이 없을 때 화면에 아무것도 남지 않는다 —
            서류를 붙였는데 "붙인 게 맞나"를 화면으로 확인할 방법이 없어진다.
          */}
          {result.documents.length > 0 ? (
            <section>
              <p className="group-label">점검한 서류 ({result.documents.length})</p>
              {result.documents.map((d) => (
                <button
                  key={d.documentId}
                  className={`finding ${d.documentId === openDocId ? "active" : ""}`}
                  onClick={() => showDocument(d.documentId)}
                  disabled={!docById.has(d.documentId)}
                >
                  <strong>{DOC_LABEL[d.docType] ?? d.docType}</strong>
                  <small>
                    {d.filename} · 필드 {d.fields.length}개
                  </small>
                </button>
              ))}
            </section>
          ) : null}

          <span className="all-rules">검사한 규칙 {s.rulesRun}종 전체 보기</span>
        </div>

        {/* 2열 — 판정 근거. 원문을 나란히 고정한다. */}
        <div className="card evidence-pane">
          {active ? (
            <>
              <p className="verdict">{active.detail}</p>

              <div className="doc-pair">
                {active.docRefs.map((ref, i) => {
                  const doc = docById.get(ref.documentId);
                  return doc ? (
                    <PdfPane
                      key={`${ref.documentId}-${i}`}
                      doc={doc}
                      highlight={ref}
                      fieldLabel={ref.fieldName}
                      confidence={confidenceOf(ref.documentId, ref.fieldName)}
                    />
                  ) : null;
                })}
              </div>

              {active.regulationRefs.length ? (
                <p className="regulation-row">
                  {active.regulationRefs.map((r) => (
                    <span className="link-dotted" key={r}>
                      {r}
                    </span>
                  ))}
                </p>
              ) : null}
            </>
          ) : openDoc ? (
            <>
              <p className="verdict">
                {openDocMeta ? `${DOC_LABEL[openDocMeta.docType] ?? openDocMeta.docType} · ` : ""}
                필드 {openDocMeta?.fields.length ?? 0}개를 추출해 규칙 {s.rulesRun}종에 넣었습니다.
                이 서류에서 나온 불일치는 없습니다.
              </p>
              <div className="doc-pair single">
                <PdfPane doc={openDoc} page={docPage} />
              </div>
              {openDoc.pageCount > 1 ? (
                <p className="regulation-row">
                  <button
                    className="btn-ghost btn-sm"
                    disabled={docPage <= 1}
                    onClick={() => setDocPage((p) => Math.max(1, p - 1))}
                  >
                    이전 쪽
                  </button>
                  <span className="dg-meta">
                    {docPage} / {openDoc.pageCount}
                  </span>
                  <button
                    className="btn-ghost btn-sm"
                    disabled={docPage >= openDoc.pageCount}
                    onClick={() => setDocPage((p) => Math.min(openDoc.pageCount, p + 1))}
                  >
                    다음 쪽
                  </button>
                </p>
              ) : null}
            </>
          ) : (
            <p className="verdict">
              왼쪽에서 항목을 선택하면 원문 위치를 함께 보여줍니다. 서류를 고르면 원본을 그대로 엽니다.
            </p>
          )}
        </div>

        {/* 3열 — 행동 */}
        <aside className="action-rail">
          <article className="card card-pad">
            <h3>수정 제안</h3>
            <p>{active?.suggestedFix ?? "선택된 이슈가 없습니다."}</p>
          </article>
          {active?.amendmentDraft ? (
            <article className="card card-pad amendment">
              <div className="amendment-head">
                <h3>조건변경 요청 초안</h3>
                <button
                  className="btn-ghost btn-sm"
                  onClick={() => {
                    void navigator.clipboard.writeText(active.amendmentDraft ?? "");
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1800);
                  }}
                >
                  <Copy size={12} /> {copied ? "복사됨" : "복사"}
                </button>
              </div>
              <pre>{active.amendmentDraft}</pre>
              <button
                className="btn-primary btn-full"
                style={{ marginTop: 12 }}
                onClick={() => onConsult?.()}
              >
                전문가에게 검토 요청
              </button>
            </article>
          ) : null}
        </aside>
      </div>

      <p className="foot-note">
        사전점검 결과이며 개설은행의 최종 서류심사를 대체하지 않습니다. Critical 판정은 전부
        결정적 규칙이 근거이며, 생성형 모델이 심각도를 올리지 않습니다.
      </p>
    </div>
  );
}

/**
 * 지정 페이지를 캔버스로 렌더하고 bbox 를 오버레이한다.
 * highlight 가 없으면 원본만 그린다 — 이슈 없이 서류를 열어보는 경로에 쓴다.
 */
function PdfPane({
  doc,
  page = 1,
  highlight,
  fieldLabel,
  confidence,
}: {
  doc: LoadedDoc;
  page?: number;
  highlight?: { page: number; bbox: [number, number, number, number]; value: string };
  fieldLabel?: string;
  /** 추출 신뢰도 — 값이 없으면 표시하지 않는다 (지어내지 않는다) */
  confidence?: number | null;
}) {
  const pageNumber = highlight?.page ?? page;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /**
   * 렌더 배율과 원본 페이지 크기 — 하이라이트 좌표 변환의 기준이다.
   *
   * 예전에는 이 값을 미리 읽어둔 `doc.viewports` 에서 가져왔다. 그래서 문서를
   * **전부 미리 로드해야만** 하이라이트가 그려졌다. 등록 때 올린 패키지를 워크벤치에서
   * 다시 쓰려면 그 전제가 걸림돌이 된다 — 원본은 S3 에 있고 필요할 때 받아오면 된다.
   * 이제 렌더한 그 페이지에서 직접 읽는다.
   */
  const [rendered, setRendered] = useState<{ scale: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const pdfjs = await getPdfJs();
        if (!cancelled) setFailed(false);
        const response = await fetch(doc.file);
        if (!response.ok) throw new Error("원본을 불러오지 못했습니다.");
        const pdf = await pdfjs.getDocument({ data: await response.arrayBuffer() }).promise;
        const target = await pdf.getPage(Math.min(pageNumber, pdf.numPages));

        const base = target.getViewport({ scale: 1 });
        const scale = Math.min(420 / base.width, 1.6);
        const viewport = target.getViewport({ scale });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const context = canvas.getContext("2d");
        if (!context) return;

        canvas.width = viewport.width;
        canvas.height = viewport.height;
        setRendered({ scale, height: base.height });

        await target.render({ canvas, canvasContext: context, viewport }).promise;
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [doc.file, pageNumber]);

  const [x0, y0, x1, y1] = highlight?.bbox ?? [0, 0, 0, 0];
  const hasBox = Boolean(highlight) && x1 > x0 && y1 > y0;

  // PDF 좌표계는 좌하단 원점 → 화면 좌표로 뒤집는다
  const box =
    rendered && hasBox
      ? {
          left: x0 * rendered.scale - 2,
          top: (rendered.height - y1) * rendered.scale - 2,
          width: (x1 - x0) * rendered.scale + 4,
          height: (y1 - y0) * rendered.scale + 4,
        }
      : null;

  return (
    <figure className="pdf-pane">
      <figcaption>
        <strong>{doc.label}</strong>
        <span>{fieldLabel ? `${fieldLabel} · p.${pageNumber}` : `p.${pageNumber}`}</span>
      </figcaption>
      <div className="pdf-canvas-wrap">
        <canvas ref={canvasRef} />
        {failed ? (
          <p className="pdf-missing">
            원본이 보관되지 않아 원문을 표시할 수 없습니다. 추출된 값과 판정 근거는 아래에
            그대로 있습니다.
          </p>
        ) : null}
        {box && highlight ? (
          <mark
            className="pdf-highlight"
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            title={highlight.value}
          />
        ) : null}
      </div>
      {highlight ? (
        <p className="pdf-value">
          {highlight.value}
          {/* 신뢰도는 추출기가 매긴 값이다. 없으면 비워 둔다 — 채워 넣으면 근거가 아니라 장식이 된다. */}
          {typeof confidence === "number" ? <em>추출 신뢰도 {confidence.toFixed(2)}</em> : null}
        </p>
      ) : null}
    </figure>
  );
}
