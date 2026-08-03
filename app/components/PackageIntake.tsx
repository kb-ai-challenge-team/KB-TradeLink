"use client";

import { unzipSync } from "fflate";
import { FileArchive, Loader2, ScanLine, UploadCloud, X } from "lucide-react";
import { useCallback, useRef, useState, type DragEvent } from "react";

import type { Discrepancy, DocType, TradeDocument } from "@/lib/models/deal-twin";

import { AgentProgress, useAgentRun } from "./AgentProgress";

/**
 * 서류 패키지 인입 — 등록 화면의 입구.
 *
 * zip 하나(또는 파일 몇 개)를 받아 이렇게 처리한다:
 *   압축 해제 → 파일별 판독 → 서버에서 분류·조건추출·누락점검·교차검증
 *
 * 판독은 브라우저가 한다:
 *  · 텍스트 레이어가 있는 PDF → pdf.js 가 단어+좌표를 뽑는다 (교차검증·하이라이트의 근거)
 *  · 스캔본·사진 → 페이지를 이미지로 렌더해 보낸다 (서버의 OCR 모델이 판독)
 *
 * 원본 파일은 이 단계에서 서버로 가지 않는다. 분석이 끝나고 거래가 만들어진 뒤에만,
 * 워크벤치에서 원문을 다시 보여주기 위해 S3 로 올린다.
 */

export interface PackageFile {
  documentId: string;
  file: File;
}

export interface PackageCheckResult {
  stage: string;
  stageLabel: string;
  missing: { docType: DocType; label: string; reason: string }[];
  optionalMissing: { docType: DocType; label: string; reason: string }[];
  present: DocType[];
  unclassified: string[];
  complete: boolean;
  crossCheckReady: boolean;
}

export interface IntakeFieldResult {
  value: string;
  raw: string;
  confidence: number;
  quote: string;
  note?: string;
}

export interface PackageIntakeResult {
  documents: TradeDocument[];
  discrepancies: Discrepancy[];
  intake: {
    fields: Record<string, IntakeFieldResult>;
    missing: string[];
    lowConfidence: string[];
    ready: boolean;
    warnings: string[];
    meta: { source: "text" | "ocr"; model: string; documentType: string };
  } | null;
  check: PackageCheckResult;
  ready: boolean;
  summary: {
    rulesRun: number;
    documentCount: number;
    fieldCount: number;
    ocrOnlyCount: number;
    bySeverity: Record<string, number>;
  };
}

/** OCR 로 보낼 최대 페이지 — 서버 DOC_OCR_MAX_PAGES 와 맞춘다 */
const MAX_OCR_PAGES = 4;
const OCR_TARGET_WIDTH = 1600;
const TEXT_LAYER_MIN_CHARS = 200;
const MAX_FILES = 12;

const DOC_EXT = /\.(pdf|png|jpe?g|webp)$/i;
const ACCEPT = ".zip,.pdf,.png,.jpg,.jpeg,.webp";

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

interface PdfWord {
  page: number;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** pdf.js 텍스트 조각을 단어 단위로 쪼개고 좌표를 계산한다 (DocumentGuard 와 같은 규칙) */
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

interface ReadFile {
  documentId: string;
  filename: string;
  pageCount: number;
  words: PdfWord[];
  images: { dataUrl: string }[];
}

/**
 * zip 을 풀어 서류 파일만 남긴다.
 *
 * macOS 가 넣는 `__MACOSX/`·`.DS_Store`, 디렉터리 항목, 서류가 아닌 확장자를 걸러낸다.
 * 이것을 안 거르면 "파일 8개 중 4개 분류 실패" 같은 결과가 나온다.
 */
function unpackZip(bytes: Uint8Array, zipName: string): File[] {
  const entries = unzipSync(bytes);
  const files: File[] = [];

  for (const [path, data] of Object.entries(entries)) {
    const name = path.split("/").pop() ?? path;
    if (path.startsWith("__MACOSX/") || name.startsWith(".") || data.length === 0) continue;
    if (!DOC_EXT.test(name)) continue;
    const ext = name.split(".").pop()!.toLowerCase();
    const type =
      ext === "pdf" ? "application/pdf" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
    files.push(new File([data as BlobPart], name, { type }));
  }

  if (files.length === 0) {
    throw new Error(`${zipName} 안에 PDF·이미지 서류가 없습니다.`);
  }
  return files.sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

async function readImageFile(file: File, documentId: string): Promise<ReadFile> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`${file.name} 을 읽지 못했습니다.`));
    reader.readAsDataURL(file);
  });
  return { documentId, filename: file.name, pageCount: 1, words: [], images: [{ dataUrl }] };
}

/** 텍스트 레이어를 먼저 보고, 없을 때만 페이지를 이미지로 렌더한다 */
async function readPdfFile(file: File, documentId: string): Promise<ReadFile> {
  const pdfjs = await getPdfJs();
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;

  const words: PdfWord[] = [];
  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    words.push(
      ...itemsToWords(
        content.items as { str: string; transform: number[]; width: number; height: number }[],
        p,
      ),
    );
  }

  const chars = words.reduce((n, w) => n + w.text.length, 0);
  if (chars >= TEXT_LAYER_MIN_CHARS) {
    return { documentId, filename: file.name, pageCount: pdf.numPages, words, images: [] };
  }

  const limit = Math.min(pdf.numPages, MAX_OCR_PAGES);
  const images: { dataUrl: string }[] = [];
  for (let p = 1; p <= limit; p += 1) {
    const page = await pdf.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(OCR_TARGET_WIDTH / base.width, 3) });

    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("브라우저에서 페이지를 렌더하지 못했습니다.");

    await page.render({ canvas, canvasContext: context, viewport }).promise;
    images.push({ dataUrl: canvas.toDataURL("image/jpeg", 0.8) });
  }

  return { documentId, filename: file.name, pageCount: pdf.numPages, words: [], images };
}

export function PackageIntake({
  onResult,
  disabled,
}: {
  onResult: (result: PackageIntakeResult, files: PackageFile[], label: string) => void;
  disabled?: boolean;
}) {
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"idle" | "reading" | "analyzing">("idle");
  const [note, setNote] = useState("");
  const [label, setLabel] = useState("");
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const run = useAgentRun();
  // start·reset 은 useCallback([]) 로 고정돼 있다 (AgentProgress 참조)
  const runStart = run.start;
  const runReset = run.reset;

  const handleFiles = useCallback(
    async (picked: File[]) => {
      if (picked.length === 0) return;
      setError("");
      runReset();

      const zip = picked.find((f) => /\.zip$/i.test(f.name));
      setLabel(zip ? zip.name : picked.map((f) => f.name).join(", "));
      setPhase("reading");
      setNote("압축을 푸는 중");

      try {
        const files = zip
          ? unpackZip(new Uint8Array(await zip.arrayBuffer()), zip.name)
          : picked.filter((f) => DOC_EXT.test(f.name));

        if (files.length === 0) throw new Error("PDF 또는 이미지 서류를 넣어 주세요.");
        if (files.length > MAX_FILES) {
          throw new Error(`한 패키지에 최대 ${MAX_FILES}개까지 넣을 수 있습니다 (지금 ${files.length}개).`);
        }

        const read: ReadFile[] = [];
        const handles: PackageFile[] = [];
        for (const [index, file] of files.entries()) {
          setNote(`${index + 1}/${files.length} · ${file.name}`);
          const documentId = `doc_${index + 1}_${file.name.replace(/\W+/g, "_").slice(0, 40)}`;
          read.push(
            file.type === "application/pdf" || /\.pdf$/i.test(file.name)
              ? await readPdfFile(file, documentId)
              : await readImageFile(file, documentId),
          );
          handles.push({ documentId, file });
        }

        setPhase("analyzing");
        const result = await runStart<PackageIntakeResult>("/api/intake/package?stream=1", {
          files: read,
        });
        onResult(result, handles, zip ? zip.name : `${files.length}개 파일`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "패키지를 읽지 못했습니다.");
      } finally {
        setPhase("idle");
        setNote("");
        if (inputRef.current) inputRef.current.value = "";
      }
    },
    [onResult, runReset, runStart],
  );

  const busy = phase !== "idle";

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy || disabled) return;
    void handleFiles([...(event.dataTransfer.files ?? [])]);
  }

  /**
   * 영역 전체가 업로드 버튼이다.
   * 안내문 옆의 작은 버튼만 눌리면, 파일을 올리려는 사람이 그 버튼을 조준해야 한다 —
   * 드롭 영역만큼 큰 표적을 두고 그 안의 몇 십 픽셀만 유효하게 만들 이유가 없다.
   */
  function openPicker() {
    if (busy || disabled) return;
    inputRef.current?.click();
  }

  return (
    <div className="contract-intake">
      <div
        className={`dropzone contract-drop${dragging ? " is-dragging" : ""}`}
        role="button"
        tabIndex={busy || disabled ? -1 : 0}
        aria-disabled={busy || disabled}
        aria-label="서류 패키지 선택 — zip·PDF·사진을 올리거나 여기에 끌어다 놓으세요"
        onClick={openPicker}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          openPicker();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {busy ? (
          <>
            <Loader2 size={22} className="spin" />
            <strong>{phase === "reading" ? "패키지를 읽는 중" : "서류를 분석하는 중"}</strong>
            <p>
              {label}
              {note ? ` · ${note}` : ""}
            </p>
          </>
        ) : (
          <>
            <UploadCloud size={22} />
            <strong>서류 패키지(zip)를 올리면 누락 검사와 조건 추출을 합니다</strong>
            {/* 한 줄에 몰아넣지 않는다 — 문장 단위로 끊어야 훑어읽을 수 있다 */}
            <p className="contract-drop-lead">
              계약서·신용장(MT700)·상업송장·선하증권을 하나의 zip 으로.
              <br />
              개별 PDF·사진도 됩니다.
            </p>
            <p className="contract-drop-detail">
              거래 단계를 판정해 그 단계의 필수 서류가 다 있는지 확인하고, 서류에 적힌 조건을 근거
              문장과 함께 읽어냅니다.
              <br />
              등록·분석은 올리는 것만으로 시작되지 않습니다 — 읽어낸 값을 확인한 뒤 아래
              &lsquo;등록하고 분석 시작&rsquo;을 눌러야 진행됩니다.
            </p>
            <div className="contract-drop-actions">
              {/*
                영역 전체가 클릭 대상이라 여기서는 버튼을 쓰지 않는다.
                버튼을 두면 클릭이 두 번 전달되거나(중첩), stopPropagation 으로 막아야 한다.
                남기는 것은 "여기를 누르면 된다"는 표시다.
              */}
              <span className="btn-ghost as-affordance">
                <FileArchive size={14} /> 패키지 선택
              </span>
              <span className="contract-drop-hint">
                <ScanLine size={12} /> 스캔본은 OCR 모델이 판독합니다
              </span>
            </div>
            <p className="contract-drop-hint drop-anywhere">
              영역 어디를 눌러도 됩니다 · 끌어다 놓아도 됩니다
            </p>
          </>
        )}

        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => void handleFiles([...(e.target.files ?? [])])}
        />
      </div>

      {/*
        기업문서 취급 고지는 업로드 지점에 붙인다.
        설정 탭이나 챗 하단에만 있으면, 정작 파일을 건네는 사람이 그것을 읽지 않는다.
      */}
      <p className="foot-note upload-disclosure">
        기업문서는 학습에 사용하지 않으며, 승인된 저장소와 마스킹 정책이 적용됩니다.
      </p>

      {error ? (
        <p className="form-error contract-intake-error">
          <X size={13} /> {error}
        </p>
      ) : null}

      {run.steps.length > 0 ? (
        <div style={{ marginTop: 14 }}>
          <AgentProgress
            run={run}
            title="서류 패키지를 점검하는 중"
            doneTitle="서류 점검 완료"
            description="판독 → 분류 → 조건 추출 → 누락 점검 → 필드 추출 → 교차검증까지만 합니다. 위험 분석은 등록 버튼에서 시작합니다."
          />
        </div>
      ) : null}
    </div>
  );
}
