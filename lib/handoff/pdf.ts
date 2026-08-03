/**
 * 인계팩 PDF 렌더러 — pdf-lib + 한글 폰트 임베드.
 *
 * pdf-lib 표준 폰트는 WinAnsi 만 인코딩한다. 인계팩은 전부 한글이므로
 * Pretendard TTF 를 fontkit 으로 임베드한다 (subset: true 로 출력 크기를 줄인다).
 * 폰트는 `assets/fonts/` 에 커밋되어 있다 — 네트워크를 끊고 하는 리허설에서도
 * PDF 생성이 실패하면 안 되기 때문이다.
 *
 * 레이아웃 규칙: 섹션은 페이지를 넘길 수 있지만 **표의 한 행은 쪼개지 않는다**.
 * 상담 자리에서 잘린 숫자만큼 나쁜 게 없다.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";

import type { HandoffPack } from "./pack";

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 42;
const CONTENT_WIDTH = A4.width - MARGIN * 2;
const FOOTER_HEIGHT = 46;

const INK = rgb(0.114, 0.125, 0.141); // --ink #1d2024
const INK_SOFT = rgb(0.29, 0.314, 0.345); // --ink-soft
const MUTED = rgb(0.447, 0.475, 0.51); // --muted
const LINE = rgb(0.898, 0.91, 0.925); // --line
const KB_YELLOW = rgb(1, 0.8, 0); // --kb-yellow
const RED = rgb(0.847, 0.306, 0.322);
const ORANGE = rgb(0.863, 0.506, 0.094);
const TEAL = rgb(0.082, 0.529, 0.498);

const SEVERITY_COLOR: Record<string, RGB> = {
  CRITICAL: RED,
  HIGH: RED,
  MEDIUM: ORANGE,
  LOW: MUTED,
};

let fontCache: { regular: Uint8Array; bold: Uint8Array } | null = null;

async function loadFonts() {
  if (fontCache) return fontCache;
  const dir = path.join(process.cwd(), "assets", "fonts");
  const [regular, bold] = await Promise.all([
    readFile(path.join(dir, "Pretendard-Regular.ttf")),
    readFile(path.join(dir, "Pretendard-Bold.ttf")),
  ]);
  fontCache = { regular, bold };
  return fontCache;
}

/**
 * 줄바꿈. 한글은 단어 경계가 공백이 아니므로 공백 기준으로만 자르면
 * 한 줄이 통째로 넘친다. 공백 우선, 넘치면 글자 단위로 쪼갠다.
 */
function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of String(text ?? "").split("\n")) {
    let line = "";
    for (const token of paragraph.split(/(\s+)/)) {
      if (!token) continue;
      const candidate = line + token;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = "";
      // 토큰 하나가 줄보다 길면 글자 단위로 쪼갠다 (한글 문장·긴 URL)
      for (const ch of token) {
        if (font.widthOfTextAtSize(line + ch, size) > maxWidth && line) {
          lines.push(line);
          line = "";
        }
        if (!(ch === " " && line === "")) line += ch;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines.length ? lines : [""];
}

class Renderer {
  private page!: PDFPage;
  private y = 0;
  readonly pages: PDFPage[] = [];

  constructor(
    private readonly pdf: PDFDocument,
    private readonly regular: PDFFont,
    private readonly bold: PDFFont,
  ) {
    this.newPage();
  }

  private newPage() {
    this.page = this.pdf.addPage([A4.width, A4.height]);
    this.pages.push(this.page);
    this.y = A4.height - MARGIN;
  }

  /** 이 높이만큼 그릴 자리가 없으면 페이지를 넘긴다 */
  private reserve(height: number) {
    if (this.y - height < MARGIN + FOOTER_HEIGHT) this.newPage();
  }

  gap(h: number) {
    this.y -= h;
  }

  text(
    value: string,
    opts: {
      size?: number;
      bold?: boolean;
      color?: RGB;
      x?: number;
      width?: number;
      lineHeight?: number;
    } = {},
  ) {
    const size = opts.size ?? 8.6;
    const font = opts.bold ? this.bold : this.regular;
    const x = opts.x ?? MARGIN;
    const width = opts.width ?? MARGIN + CONTENT_WIDTH - x;
    const lh = opts.lineHeight ?? size * 1.45;

    for (const line of wrap(value, font, size, width)) {
      this.reserve(lh);
      this.page.drawText(line, {
        x,
        y: this.y - size,
        size,
        font,
        color: opts.color ?? INK,
      });
      this.y -= lh;
    }
  }

  heading(title: string, note?: string) {
    // 제목만 페이지 끝에 남고 내용이 다음 장으로 넘어가면 읽는 사람이 흐름을 잃는다.
    // 제목 + 최소 두 줄이 함께 들어갈 자리를 미리 확보한다.
    this.reserve(62);
    this.gap(8);
    // 좌측 KB 옐로 마커
    this.page.drawRectangle({
      x: MARGIN,
      y: this.y - 10.5,
      width: 3,
      height: 10.5,
      color: KB_YELLOW,
    });
    this.page.drawText(title, {
      x: MARGIN + 8,
      y: this.y - 10,
      size: 10.5,
      font: this.bold,
      color: INK,
    });
    if (note) {
      this.page.drawText(note, {
        x: MARGIN + 8 + this.bold.widthOfTextAtSize(title, 10.5) + 8,
        y: this.y - 9.5,
        size: 7.4,
        font: this.regular,
        color: MUTED,
      });
    }
    this.y -= 16;
    this.rule();
    this.gap(5);
  }

  rule(color: RGB = LINE) {
    this.reserve(1);
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: MARGIN + CONTENT_WIDTH, y: this.y },
      thickness: 0.6,
      color,
    });
  }

  /** 라벨-값 한 행. 행 전체가 한 페이지에 들어가도록 미리 자리를 잡는다. */
  row(label: string, value: string, labelWidth = 96) {
    const size = 8.4;
    const valueWidth = CONTENT_WIDTH - labelWidth - 10;
    const lines = wrap(value, this.regular, size, valueWidth);
    const height = lines.length * size * 1.42;
    this.reserve(height + 2);

    const top = this.y;
    this.page.drawText(label, {
      x: MARGIN,
      y: top - size,
      size,
      font: this.bold,
      color: INK_SOFT,
    });
    let cursor = top;
    for (const line of lines) {
      this.page.drawText(line, {
        x: MARGIN + labelWidth + 10,
        y: cursor - size,
        size,
        font: this.regular,
        color: INK,
      });
      cursor -= size * 1.42;
    }
    this.y = cursor - 1.5;
  }

  /** 배지 + 제목 + 본문 블록 (문서 이슈·기한) */
  block(badge: string, badgeColor: RGB, title: string, body: string[]) {
    const titleSize = 8.8;
    const bodySize = 8.1;
    const badgeWidth = Math.max(this.bold.widthOfTextAtSize(badge, 6.6) + 10, 40);
    const textX = MARGIN + badgeWidth + 8;
    const textWidth = MARGIN + CONTENT_WIDTH - textX;

    const bodyLines = body.flatMap((b) => wrap(b, this.regular, bodySize, textWidth));
    const height = titleSize * 1.5 + bodyLines.length * bodySize * 1.42 + 6;
    this.reserve(height);

    const top = this.y;
    this.page.drawRectangle({
      x: MARGIN,
      y: top - 11,
      width: badgeWidth,
      height: 11,
      color: badgeColor,
    });
    this.page.drawText(badge, {
      x: MARGIN + 5,
      y: top - 8.4,
      size: 6.6,
      font: this.bold,
      color: rgb(1, 1, 1),
    });
    this.page.drawText(title, {
      x: textX,
      y: top - titleSize,
      size: titleSize,
      font: this.bold,
      color: INK,
    });

    let cursor = top - titleSize * 1.5;
    for (const line of bodyLines) {
      this.page.drawText(line, {
        x: textX,
        y: cursor - bodySize,
        size: bodySize,
        font: this.regular,
        color: INK_SOFT,
      });
      cursor -= bodySize * 1.42;
    }
    this.y = cursor - 6;
  }

  /** 모든 페이지 하단 고정 — 고지 문구는 어느 장을 뜯어가도 붙어 있어야 한다 */
  stampFooters(pack: HandoffPack) {
    const total = this.pages.length;
    this.pages.forEach((page, index) => {
      page.drawLine({
        start: { x: MARGIN, y: MARGIN + 26 },
        end: { x: MARGIN + CONTENT_WIDTH, y: MARGIN + 26 },
        thickness: 0.6,
        color: LINE,
      });
      for (const [i, line] of wrap(pack.disclaimer, this.regular, 6.8, CONTENT_WIDTH - 60).entries()) {
        page.drawText(line, {
          x: MARGIN,
          y: MARGIN + 16 - i * 9,
          size: 6.8,
          font: this.regular,
          color: MUTED,
        });
      }
      const label = `${index + 1} / ${total}`;
      page.drawText(label, {
        x: MARGIN + CONTENT_WIDTH - this.regular.widthOfTextAtSize(label, 7),
        y: MARGIN + 16,
        size: 7,
        font: this.regular,
        color: MUTED,
      });
    });
  }

  header(pack: HandoffPack) {
    this.page.drawRectangle({
      x: 0,
      y: A4.height - 6,
      width: A4.width,
      height: 6,
      color: KB_YELLOW,
    });
    this.gap(6);
    this.text(pack.title, { size: 15, bold: true });
    this.gap(1);
    this.text(
      `${pack.companyName} · ${pack.dealId} · 생성 ${pack.generatedAtKst}`,
      { size: 8, color: MUTED },
    );
    this.gap(4);
  }
}

export async function renderHandoffPdf(pack: HandoffPack): Promise<Uint8Array> {
  const { regular, bold } = await loadFonts();

  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${pack.title} — ${pack.dealId}`);
  pdf.setSubject(pack.disclaimer);
  pdf.setProducer("KB TradeLink");
  pdf.setCreator("KB TradeLink");

  /**
   * subset: false 여야 한다.
   *
   * pdf-lib 의 서브셋 생성기는 Pretendard 처럼 글리프가 많은 한글 TTF 에서
   * 대부분의 한글 글리프를 빠뜨린 채 폰트를 임베드한다. 그 결과 PDF 는 열리고
   * 텍스트 추출(ToUnicode)도 정상인데 **화면에는 글자가 거의 그려지지 않는다.**
   * (실측: 표지 제목 "KB TradeLink · 상담 인계 패키지" 중 "지"만 렌더)
   *
   * 전체 임베드로 바꾸면 파일이 약 2.5MB 커지지만 모든 글자가 정확히 나온다.
   * 인계 패키지는 사람이 읽는 문서다 — 크기보다 정확한 렌더가 우선이다.
   */
  const regularFont = await pdf.embedFont(regular, { subset: false });
  const boldFont = await pdf.embedFont(bold, { subset: false });

  const r = new Renderer(pdf, regularFont, boldFont);
  r.header(pack);

  // ── 1. 거래 요약 ─────────────────────────────────────────────────────────
  r.heading("거래 요약");
  for (const f of pack.deal) r.row(f.label, f.value);

  // ── 2. 위험 상위요인 ─────────────────────────────────────────────────────
  r.heading("위험 상위요인", "규칙 평가 결과 · 승인 가능성 아님");
  for (const f of pack.risk.top) r.row(f.label, f.value, 120);
  r.gap(2);
  r.text(pack.risk.note, { size: 7.4, color: MUTED });

  // ── 3. 선택 헤지안 ───────────────────────────────────────────────────────
  if (pack.hedge) {
    r.heading("선택 헤지안");
    for (const f of pack.hedge.rows) r.row(f.label, f.value, 110);
    if (pack.hedge.assumptions.length) {
      r.gap(3);
      r.text("가정", { size: 7.6, bold: true, color: INK_SOFT });
      for (const a of pack.hedge.assumptions) {
        r.text(`· ${a}`, { size: 7.2, color: MUTED });
      }
    }
  } else {
    r.heading("선택 헤지안");
    r.text(
      pack.hedgeUnavailableReason ?? "헤지 시뮬레이션 결과가 없어 표시하지 않습니다.",
      { size: 8.2, color: INK_SOFT },
    );
  }

  // ── 4. 금융 후보 / 배제 ──────────────────────────────────────────────────
  r.heading("금융 후보", "입력 조건 기준 상위 후보");
  if (pack.candidates.length === 0) {
    r.text("현재 조건에서 적격 후보가 없습니다.", { size: 8.2, color: INK_SOFT });
  }
  for (const c of pack.candidates) {
    r.block("후보", TEAL, `${c.name} · ${c.provider}`, [
      c.note,
      c.requiredDocuments.length ? `필요서류: ${c.requiredDocuments.join(", ")}` : "",
    ].filter(Boolean));
  }

  if (pack.excluded.length) {
    r.heading("배제된 대안과 사유", "규칙 ID 로 확인 가능");
    for (const e of pack.excluded) {
      r.row(e.name, `${e.reason} [${e.gateId}]`, 150);
    }
  }

  // ── 5. 문서 이슈 ─────────────────────────────────────────────────────────
  r.heading("문서 점검 이슈");
  if (pack.issues.length === 0) {
    r.text("교차검증 규칙에서 확인된 불일치가 없습니다.", { size: 8.2, color: INK_SOFT });
  }
  for (const issue of pack.issues) {
    r.block(issue.severity, SEVERITY_COLOR[issue.severity] ?? MUTED, issue.title, [
      issue.detail,
      `조치: ${issue.fix}`,
      issue.refs.length ? `근거: ${issue.refs.join(", ")}` : "",
    ].filter(Boolean));
  }

  // ── 6. 기한 ──────────────────────────────────────────────────────────────
  r.heading("실행 기한", "달력일 기준");
  for (const item of pack.timeline) {
    r.row(
      `${item.dueDate} (${item.dDayLabel})`,
      `${item.blocking ? "[선행] " : ""}${item.title} — ${item.ownerChannel}\n${item.detail}`,
      112,
    );
  }
  if (pack.timelineAssumptions.length) {
    r.gap(2);
    for (const a of pack.timelineAssumptions) {
      r.text(`· ${a}`, { size: 7.2, color: MUTED });
    }
  }

  // ── 7. 상담 전 준비서류 ──────────────────────────────────────────────────
  if (pack.preparation.length) {
    r.heading("상담 전 준비서류");
    r.text(pack.preparation.map((d) => `· ${d}`).join("\n"), { size: 8.2, color: INK_SOFT });
  }

  r.stampFooters(pack);
  return pdf.save();
}
