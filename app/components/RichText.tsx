/**
 * 챗 답변 전용 경량 마크다운 렌더러.
 *
 * 외부 라이브러리를 쓰지 않는다. 답변에 필요한 문법만 좁게 지원하고
 * 나머지는 평문으로 흘려보낸다. dangerouslySetInnerHTML 을 쓰지 않으므로
 * 모델 출력이 그대로 DOM 이 될 위험이 없다.
 *
 * 지원 문법
 *   - 문단 (빈 줄로 분리, 문단 안 줄바꿈 유지)
 *   - 불릿(-, *, •) / 번호(1.) 목록
 *   - 표 (| a | b | + 구분선)
 *   - 소제목 (##, ###)
 *   - 인라인 **강조**, `코드`
 *
 * 스트리밍 중에는 표가 절반만 도착할 수 있다. 그 경우에도 지금까지 받은
 * 행만으로 표를 만들고, 구분선이 아직 없으면 첫 행을 헤더로 보지 않는다.
 */
import type { ReactNode } from "react";

const TABLE_ROW = /^\s*\|.*\|?\s*$/;
const TABLE_DIVIDER = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const ORDERED = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*(#{2,4})\s+(.*)$/;

/** **강조** 와 `코드` 만 인라인으로 처리한다 */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      out.push(<strong key={`${key}-b${i}`}>{m[1]}</strong>);
    } else {
      out.push(<code key={`${key}-c${i}`}>{m[2]}</code>);
    }
    last = m.index + m[0].length;
    i += 1;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

export function RichText({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];

  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 표
    if (TABLE_ROW.test(line) && line.includes("|")) {
      const rows: string[] = [];
      let hasDivider = false;
      while (i < lines.length && TABLE_ROW.test(lines[i]) && lines[i].includes("|")) {
        if (TABLE_DIVIDER.test(lines[i])) {
          hasDivider = true;
        } else {
          rows.push(lines[i]);
        }
        i += 1;
      }
      if (rows.length) {
        const [head, ...body] = rows;
        const k = key++;
        blocks.push(
          <div className="rt-table-wrap" key={`t${k}`}>
            <table className="rt-table">
              {hasDivider ? (
                <thead>
                  <tr>
                    {splitRow(head).map((cell, c) => (
                      <th key={c}>{inline(cell, `t${k}h${c}`)}</th>
                    ))}
                  </tr>
                </thead>
              ) : null}
              <tbody>
                {(hasDivider ? body : rows).map((row, r) => (
                  <tr key={r}>
                    {splitRow(row).map((cell, c) => (
                      <td key={c}>{inline(cell, `t${k}r${r}c${c}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
      }
      continue;
    }

    // 소제목
    const heading = HEADING.exec(line);
    if (heading) {
      const k = key++;
      blocks.push(
        <p className="rt-heading" key={`h${k}`}>
          {inline(heading[2], `h${k}`)}
        </p>,
      );
      i += 1;
      continue;
    }

    // 목록 (불릿/번호가 섞이면 먼저 나온 종류로 묶는다)
    if (BULLET.test(line) || ORDERED.test(line)) {
      const ordered = !BULLET.test(line);
      const items: string[] = [];
      while (i < lines.length && (BULLET.test(lines[i]) || ORDERED.test(lines[i]))) {
        const b = BULLET.exec(lines[i]);
        const o = ORDERED.exec(lines[i]);
        items.push(b ? b[1] : o ? o[2] : lines[i]);
        i += 1;
      }
      const k = key++;
      const children = items.map((item, n) => <li key={n}>{inline(item, `l${k}i${n}`)}</li>);
      blocks.push(
        ordered ? (
          <ol className="rt-list" key={`l${k}`}>
            {children}
          </ol>
        ) : (
          <ul className="rt-list" key={`l${k}`}>
            {children}
          </ul>
        ),
      );
      continue;
    }

    // 문단 — 빈 줄이나 다른 블록이 나올 때까지 모은다
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !TABLE_ROW.test(lines[i]) &&
      !BULLET.test(lines[i]) &&
      !ORDERED.test(lines[i]) &&
      !HEADING.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    const k = key++;
    blocks.push(
      <p key={`p${k}`}>{inline(para.join("\n"), `p${k}`)}</p>,
    );
  }

  return <>{blocks}</>;
}
