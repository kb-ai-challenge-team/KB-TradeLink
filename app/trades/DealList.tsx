"use client";

import {
  Check,
  ChevronRight,
  FileSearch,
  Loader2,
  Pencil,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useState, type FormEvent, type ReactNode } from "react";

import { AgentProgress, useAgentRun } from "../components/AgentProgress";
import { DOC_LABEL } from "@/lib/documents/package";
// 상태 라벨은 대시보드와 공유한다 — 같은 상태가 화면마다 다른 말로 보이면 안 된다
import { STATE_LABEL } from "@/lib/deal/state-labels";
import { amountLabel } from "@/lib/view/deal-view";

import {
  PackageIntake,
  type IntakeFieldResult,
  type PackageFile,
  type PackageIntakeResult,
} from "../components/PackageIntake";

interface DealRow {
  dealId: string;
  companyName: string;
  direction: string;
  state: string;
  updatedAt: string;
  country: string;
  /** 계약금액을 아직 넣지 않은 거래는 null */
  amount: number | null;
  currency: string;
  /** null 이면 아직 AI분석을 돌리지 않은 거래다 */
  analyzedAt: string | null;
}

/** 목록 필터 — 전체 / 수출 / 수입 */
type DirectionFilter = "all" | "export" | "import";

const DIRECTION_TABS: { id: DirectionFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "export", label: "수출" },
  { id: "import", label: "수입" },
];

function isDirectionFilter(value: string | null): value is DirectionFilter {
  return value === "all" || value === "export" || value === "import";
}

/** 폼 필드 이름 → 화면 라벨. 자동입력 결과를 사람 말로 보여줄 때 쓴다. */
const FIELD_LABEL: Record<string, string> = {
  companyName: "기업명",
  direction: "거래 유형",
  country: "거래 상대국",
  counterpartyName: "거래처명",
  currency: "통화",
  amount: "거래금액",
  paymentMethod: "결제 방식",
  shipDate: "예상 선적일",
  paymentDate: "예상 결제일",
  hsCode: "HS 코드",
};

/** 등록 요청 본문 — 서류에서 읽은 값과 사람이 넣은 값이 같은 경로를 타도록 한 군데로 모은다 */
interface DealFormValues {
  companyName: string;
  direction: string;
  country: string;
  counterpartyName: string;
  currency: string;
  amount: string;
  paymentMethod: string;
  shipDate: string;
  paymentDate: string;
  hsCode: string;
  offsetAmount: string;
  offsetDate: string;
}

const EMPTY_VALUES: DealFormValues = {
  companyName: "",
  direction: "",
  country: "",
  counterpartyName: "",
  currency: "",
  amount: "",
  paymentMethod: "",
  shipDate: "",
  paymentDate: "",
  hsCode: "",
  offsetAmount: "",
  offsetDate: "",
};

/**
 * 서류가 채우는 값 — "문서에서 읽어낸 조건" 블록에 뜬다.
 * 폼 위쪽에는 두지 않는다. 서류에 적혀 있는 값을 사람에게 다시 물으면,
 * 사람이 확인한 값인지 문서가 준 값인지 화면에서 구분되지 않는다.
 */
const DOC_FIELDS = [
  "companyName",
  "country",
  "counterpartyName",
  "currency",
  "amount",
  "paymentMethod",
  "shipDate",
  "hsCode",
] as const;

/** 이 중 하나라도 비면 POST /api/deals 가 거절한다 — 비어 있으면 사람이 채워야 한다 */
const REQUIRED_DOC_FIELDS = ["companyName", "country", "currency", "amount"] as const;

/**
 * 거래 목록 + 등록.
 *
 * 이 화면은 **등록까지만** 한다. 제출하면 서버가 DealTwin 을 만들고 서류를 붙여
 * 저장하고 끝난다 — 위험 7축·헤지·후보는 AI분석 탭에서 사람이 시작한다.
 * 등록과 분석을 한 버튼에 묶으면 조건만 넣으러 온 사람도 분석을 기다려야 하고,
 * 분석 진행 과정은 등록 폼 아래에서 스쳐 지나가 아무도 읽지 않는다.
 *
 * 입구는 하나다 — **서류 패키지**.
 *  · 업로드는 누락 검사와 조건 추출까지만 한다. 등록·분석은 사람이 버튼을 눌러야 시작한다.
 *  · 서류가 줄 수 없는 값(거래 유형·예상 결제일·자연헤지 상계)만 폼으로 받는다.
 *  · 서류에서 읽어낸 값은 근거 인용과 함께 보여주고, 그 자리에서 고칠 수 있다.
 *    고친 값은 더 이상 "계약서에서 채움"이라고 말하지 않는다 —
 *    사람이 넣은 값이 문서 근거를 가진 것처럼 보이면 그게 가장 나쁜 거짓말이다.
 */
export default function DealList({ deals }: { deals: DealRow[] }) {
  const router = useRouter();
  const params = useSearchParams();
  // 거래 전환 메뉴의 "새 거래 등록"에서 `/trades?new=1` 로 들어오면 폼을 펼친 채로 시작한다
  const [open, setOpen] = useState(deals.length === 0 || params.get("new") === "1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  /** 등록에 쓸 값 전체 — 서류에서 채운 값과 사람이 넣은 값이 여기서 만난다 */
  const [values, setValues] = useState<DealFormValues>(EMPTY_VALUES);
  /** 사람이 손으로 고친 필드. 고친 순간 문서 근거 표식을 뗀다. */
  const [edited, setEdited] = useState<Record<string, boolean>>({});
  /** 패키지 점검·자동입력 결과 (무엇이 들어왔고 무엇이 비었는지) */
  const [intake, setIntake] = useState<(PackageIntakeResult & { label: string }) | null>(null);
  /** 원본 파일 핸들 — 등록이 끝난 뒤 S3 보관에 쓴다 */
  const [packageFiles, setPackageFiles] = useState<PackageFile[]>([]);
  /** 삭제 확인을 기다리는 거래. 되돌릴 수 없는 동작이라 한 번 더 묻는다. */
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  /**
   * 지운 거래번호. router.refresh() 가 서버 목록을 다시 받아오기까지 몇 백 ms 가 걸리는데,
   * 그 사이 방금 지운 행이 남아 있으면 "삭제가 안 됐다"로 읽힌다.
   */
  const [removed, setRemoved] = useState<string[]>([]);
  const [removeError, setRemoveError] = useState("");
  /** 방금 등록한 거래 — 분석으로 자동으로 넘기지 않으므로 화면이 결과를 말해 줘야 한다 */
  const [registered, setRegistered] = useState<{ dealId: string; companyName: string } | null>(null);
  /** 목록 필터. URL 이 정본이라 새로고침·뒤로가기가 필터를 잃지 않는다 */
  const dirParam = params.get("dir");
  const direction: DirectionFilter = isDirectionFilter(dirParam) ? dirParam : "all";
  const run = useAgentRun();
  // start 는 useCallback([]) 로 고정돼 있다 (AgentProgress 참조).
  // run 객체를 의존성에 넣으면 단계가 갱신될 때마다 create 가 새로 만들어진다.
  const runStart = run.start;

  function set<K extends keyof DealFormValues>(name: K, value: string) {
    setValues((prev) => ({ ...prev, [name]: value }));
    setEdited((prev) => (prev[name] ? prev : { ...prev, [name]: true }));
  }

  /**
   * 이 필드의 문서 근거. 세 관문을 다 통과해야 "문서에서 왔다"고 말한다.
   *
   *  1. 사람이 손대지 않았을 것 — 고친 값은 사람의 값이다. 우연히 추출값과 같아져도 마찬가지다.
   *     (실제로 결제일을 도출값과 같은 날짜로 직접 입력하면 근거 표식이 되살아났다.)
   *  2. 화면의 값이 추출값과 글자 그대로 같을 것 — 값이 달라졌는데 인용만 남는 사고를 막는다.
   *  3. 근거 문구가 있을 것 — 라이브러리가 채운 기본값(direction 의 "수출")은 근거가 아니다.
   *
   * `strict` 는 사람이 확정해야 하는 값(거래 유형·예상 결제일)용이다. 저신뢰·도출값이면
   * 근거로 인정하지 않는다 — 그 값들은 애초에 미리 채우지도 않는다.
   */
  function provenance(name: keyof DealFormValues, strict = false): DocProvenance | null {
    if (edited[name]) return null;
    const field = intake?.intake?.fields[name];
    if (!field || field.value !== values[name]) return null;
    if (!field.raw.trim() && !field.quote.trim()) return null;
    const shaky = Boolean(intake?.intake?.lowConfidence.includes(name));
    if (strict && (!field.raw.trim() || shaky)) return null;
    return { ...field, shaky };
  }

  /**
   * 등록. 오직 이 경로 하나다.
   *
   * 패키지로 들어온 서류는 등록 요청에 함께 실어 보낸다 — 등록과 서류 반영이 한 번에
   * 끝나야 "서류 없는 거래로 한 번 저장하고 곧바로 덮어쓰는" 중간 상태가 안 생긴다.
   *
   * `analyze: false` — 위험 판정은 하지 않는다. 등록된 거래는 twin.risk 가 비어 있고,
   * 그 비어 있음이 곧 "아직 분석하지 않았다"는 사실이다.
   */
  const create = useCallback(
    async (input: DealFormValues, pkg: PackageIntakeResult, files: PackageFile[]) => {
      setBusy(true);
      setError("");
      setRegistered(null);

      try {
        // stream=1 — 등록 단계(조건 해석·등록·서류 반영·저장)를 그대로 보여준다
        const data = await runStart<{ dealId?: string }>("/api/deals?stream=1", {
          analyze: false,
          companyName: input.companyName.trim(),
          direction: input.direction,
          counterpartyCountry: input.country.trim(),
          counterpartyName: input.counterpartyName.trim() || undefined,
          currency: input.currency,
          amount: Number(input.amount),
          paymentMethod: input.paymentMethod || undefined,
          latestShipmentDate: input.shipDate || undefined,
          expectedPaymentDate: input.paymentDate || undefined,
          hsCode: input.hsCode.trim() || undefined,
          offsettingFlows: buildOffset(input),
          documents: pkg.documents,
          discrepancies: pkg.discrepancies,
        });

        if (!data.dealId) {
          setError("거래를 등록하지 못했습니다.");
          return;
        }

        // 원본 보관은 등록이 끝난 뒤다 (키가 거래번호를 포함한다).
        // 실패해도 분석은 돌아간다 — 원문 뷰어만 빠진다.
        if (files.length) await storeOriginals(data.dealId, files);

        /*
         * 분석 화면으로 넘기지 않는다. 폼을 접고 목록을 다시 받아 방금 등록한 거래가
         * 미분석 상태로 올라온 것을 그 자리에서 보여준다 — 여러 건을 이어서 등록하는
         * 흐름이 자연스러워진다.
         */
        setRegistered({ dealId: data.dealId, companyName: input.companyName.trim() });
        setOpen(false);
        // 폼을 통째로 비운다 — 다음 거래를 등록할 때 앞 거래의 값이 남아 있으면 안 된다
        setIntake(null);
        setPackageFiles([]);
        setEdited({});
        setValues(EMPTY_VALUES);
        setWarnings([]);
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "등록 중 오류가 발생했습니다.");
      } finally {
        setBusy(false);
      }
    },
    [router, runStart],
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // 서류 없이는 등록하지 않는다. 버튼도 막혀 있지만, 엔터 제출까지 여기서 한 번 더 막는다.
    if (busy || !intake || blockers.length > 0) return;
    void create(values, intake, packageFiles);
  }

  /**
   * 패키지 점검·조건 추출 완료.
   *
   * 여기서 등록·분석으로 넘어가지 않는다. 업로드가 곧바로 파이프라인을 돌리면
   * 사람은 무엇이 읽혔는지 보지도 못한 채 판정 결과를 받게 된다.
   * 읽어낸 값을 근거와 함께 펼쳐 두고, 확인은 등록 버튼에서 받는다.
   */
  const applyIntake = useCallback(
    (result: PackageIntakeResult, files: PackageFile[], label: string) => {
      setValues((prev) => {
        const next: DealFormValues = { ...prev };
        // 서류가 채우는 값은 새 패키지 기준으로 다시 쓴다 (이전 패키지 잔상이 남으면 안 된다)
        for (const name of DOC_FIELDS) next[name] = result.intake?.fields[name]?.value ?? "";

        /*
         * 거래 유형·예상 결제일은 서류가 확정해 주지 못하는 값이다.
         *  · direction 은 못 읽으면 라이브러리가 "수출"로 두고 확인 대상에 남긴다 — 추측이다.
         *  · paymentDate 는 명시 만기가 없으면 결제조건에서 도출한다 — 신뢰도 0.4 다.
         * 추측을 미리 채워 넣으면 사람이 확인한 값처럼 보인다. 그래서 문서에 근거 문구가
         * 있고 확인 대상도 아닌 경우에만 채우고, 그때는 인용과 함께 표시한다.
         */
        next.direction = quoted(result, "direction")?.value ?? "";
        next.paymentDate = quoted(result, "paymentDate")?.value ?? "";
        return next;
      });

      setEdited({});
      setIntake({ ...result, label });
      setPackageFiles(files);
      setOpen(true);
      setError("");
      setWarnings(result.intake?.warnings ?? []);
    },
    [],
  );

  /**
   * 거래 삭제.
   *
   * 서버가 원본 파일(S3)까지 지운 뒤 DB 행을 지우고, 서류·근거·감사 로그는 FK CASCADE 로 함께
   * 사라진다. 되돌릴 수 없으므로 이 함수는 확인 버튼에서만 불린다.
   */
  const remove = useCallback(
    async (dealId: string) => {
      setRemovingId(dealId);
      setRemoveError("");
      try {
        const res = await fetch(`/api/deals/${encodeURIComponent(dealId)}`, { method: "DELETE" });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? `삭제하지 못했습니다 (HTTP ${res.status})`);
        }
        setRemoved((prev) => [...prev, dealId]);
        setConfirmId(null);
        // 목록은 서버 컴포넌트가 준다 — 지운 뒤 다시 받아야 다음 새로고침에서도 일관된다
        router.refresh();
      } catch (e) {
        setRemoveError(e instanceof Error ? e.message : "삭제 중 오류가 발생했습니다.");
      } finally {
        setRemovingId(null);
      }
    },
    [router],
  );

  function askRemove(dealId: string) {
    setRemoveError("");
    setConfirmId(dealId);
  }

  function cancelRemove() {
    setRemoveError("");
    setConfirmId(null);
  }

  const liveDeals = deals.filter((deal) => !removed.includes(deal.dealId));
  const visibleDeals =
    direction === "all" ? liveDeals : liveDeals.filter((deal) => deal.direction === direction);

  /** 탭에 붙는 건수는 삭제 반영 후의 실제 목록에서 센다 */
  const directionCount = (id: DirectionFilter) =>
    id === "all" ? liveDeals.length : liveDeals.filter((deal) => deal.direction === id).length;

  function selectDirection(id: DirectionFilter) {
    // 전체는 기본값이라 쿼리에서 뺀다 — /trades 와 /trades?dir=all 이 같은 화면이어야 한다
    router.replace(id === "all" ? "/trades" : `/trades?dir=${id}`, { scroll: false });
  }

  /** 패키지를 통째로 물린다 — 다른 서류로 다시 올릴 때 */
  function clearIntake() {
    setIntake(null);
    setPackageFiles([]);
    setWarnings([]);
    setEdited({});
    // 사람이 넣은 값(거래 유형·결제일·상계)은 남긴다. 서류를 바꾼다고 그 값이 틀려지지 않는다.
    setValues((prev) => {
      const next = { ...prev };
      for (const name of DOC_FIELDS) next[name] = "";
      return next;
    });
  }

  /**
   * 등록을 막고 있는 것들. 버튼을 죽여 두기만 하면 사람은 왜 안 되는지 알 수 없다.
   * 그래서 버튼 옆에 이 목록을 그대로 쓴다.
   */
  const blockers: string[] = [];
  if (!intake) blockers.push("서류 패키지");
  if (!values.direction) blockers.push(FIELD_LABEL.direction);
  if (!values.paymentDate) blockers.push(FIELD_LABEL.paymentDate);
  if (intake) {
    for (const name of REQUIRED_DOC_FIELDS) {
      const value = values[name].trim();
      if (!value || (name === "amount" && !(Number(value) > 0))) blockers.push(FIELD_LABEL[name]);
    }
  }

  return (
    <div className="deals-page">
      <div className="deals-inner">
        <header className="deals-head">
          <div>
            <h1>수출입 거래</h1>
            <p>
              서류 패키지를 올리면 누락된 자료가 없는지 확인하고 거래 조건을 읽어냅니다. 읽어낸 값은
              근거 문장과 함께 열어 두며, 등록은 확인 뒤 직접 시작합니다. 이 화면은 거래를
              등록하는 곳입니다 — 위험 7축 판정·환헤지·금융 추천은 <strong>AI분석</strong> 탭에서
              시작하며, 여기서 올린 서류가 그대로 그 분석의 근거가 됩니다.
            </p>
          </div>
          <button className="btn-primary" onClick={() => setOpen((v) => !v)}>
            <Plus size={15} /> 새 거래 등록
          </button>
        </header>

        {/*
          등록 직후의 확인. 분석 화면으로 자동으로 넘기지 않으므로 "등록이 됐는지",
          "다음에 무엇을 하는지"를 화면이 직접 말해야 한다.
        */}
        {registered ? (
          <div className="registered-note">
            <span>
              <strong>
                <Check size={14} /> {registered.companyName} 등록 완료 · {registered.dealId}
              </strong>
              <span className="sub">
                아직 위험 판정 전입니다. AI분석 탭에서 이 거래를 골라 분석을 시작하세요.
              </span>
            </span>
            <span className="registered-actions">
              <Link className="btn-primary btn-sm" href={`/analysis?deal=${registered.dealId}`}>
                <Sparkles size={14} /> AI 분석하러 가기
              </Link>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setRegistered(null)}>
                닫기
              </button>
            </span>
          </div>
        ) : null}

        {open ? (
          <div className="card card-pad" style={{ marginBottom: 24 }}>
            <form onSubmit={submit}>
              {/*
                서류가 줄 수 없는 값만 여기서 받는다.
                 · 거래 유형 — 어느 쪽이 상대국이고 위험이 어느 방향으로 도는지를 정한다.
                 · 예상 결제일 — 서류에 없는 경우가 많고, 자금 공백 계산의 기준이다.
                 · 상계액 — 회사의 다른 현금흐름이라 어떤 무역서류에도 나오지 않는다.
              */}
              <div className="form-grid" style={{ marginTop: 0 }}>
                {/* missing 은 패키지가 있을 때만 켠다 — 올린 적도 없는데 "문서에서 찾지 못함"은 거짓말이다 */}
                <DocField
                  label="거래 유형"
                  field={provenance("direction", true)}
                  edited={Boolean(edited.direction)}
                  missing={Boolean(intake) && !values.direction}
                  hint="어느 쪽이 상대국이고 위험이 어느 방향으로 도는지를 정합니다"
                >
                  <select
                    name="direction"
                    required
                    value={values.direction}
                    onChange={(e) => set("direction", e.target.value)}
                  >
                    <option value="">선택하세요</option>
                    <option value="export">수출 (파는 거래)</option>
                    <option value="import">수입 (사는 거래)</option>
                  </select>
                </DocField>
                <DocField
                  label="예상 결제일"
                  field={provenance("paymentDate", true)}
                  edited={Boolean(edited.paymentDate)}
                  missing={Boolean(intake) && !values.paymentDate}
                  hint="자금 공백 계산의 기준입니다. 서류의 도출값은 신뢰도가 낮아 그대로 쓰지 않습니다"
                >
                  <input
                    name="paymentDate"
                    type="date"
                    required
                    value={values.paymentDate}
                    onChange={(e) => set("paymentDate", e.target.value)}
                  />
                </DocField>
                <label className="field">
                  <span>같은 통화 지급액 (선택)</span>
                  <input
                    name="offsetAmount"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="자연헤지 상계"
                    value={values.offsetAmount}
                    onChange={(e) => set("offsetAmount", e.target.value)}
                  />
                </label>
                <label className="field">
                  <span>그 지급 만기일 (선택)</span>
                  <input
                    name="offsetDate"
                    type="date"
                    value={values.offsetDate}
                    onChange={(e) => set("offsetDate", e.target.value)}
                  />
                </label>
              </div>
              <p className="foot-note" style={{ marginTop: 12 }}>
                이 네 가지는 무역서류에 적혀 있지 않거나 서류만으로는 확정할 수 없는 값이라 직접
                확인받습니다. 나머지 조건은 아래 서류에서 읽어냅니다.
              </p>

              <div className="intake-divider">
                <span>서류 패키지 업로드</span>
              </div>

              <PackageIntake onResult={applyIntake} disabled={busy} />

              {intake ? <IntakeSummary intake={intake} onClear={clearIntake} /> : null}

              {intake ? (
                <div className="doc-review">
                  <div className="doc-review-head">
                    <strong>
                      <FileSearch size={14} /> 문서에서 읽어낸 조건
                    </strong>
                    <p>
                      각 값의 근거 문장을 그대로 붙였습니다. 잘못 읽었으면 여기서 고치세요 — 고친
                      값은 문서 근거 표시가 사라집니다.
                    </p>
                  </div>

                  <div className="form-grid" style={{ marginTop: 14 }}>
                    <DocField
                      label="기업명"
                      field={provenance("companyName")}
                      edited={Boolean(edited.companyName)}
                      missing={!values.companyName.trim()}
                    >
                      <input
                        name="companyName"
                        required
                        value={values.companyName}
                        onChange={(e) => set("companyName", e.target.value)}
                        placeholder="예: 케이뷰티랩"
                      />
                    </DocField>
                    <DocField
                      label="거래 상대국"
                      field={provenance("country")}
                      edited={Boolean(edited.country)}
                      missing={!values.country.trim()}
                    >
                      {/* 자유 입력이다. 한국어·영문·ISO 코드를 모두 해석하며,
                          등급 데이터가 없는 국가는 해당 축이 보류된다 */}
                      <input
                        name="country"
                        required
                        value={values.country}
                        onChange={(e) => set("country", e.target.value)}
                        placeholder="예: 베트남 / Vietnam / VN"
                      />
                    </DocField>
                    <DocField
                      label="통화"
                      field={provenance("currency")}
                      edited={Boolean(edited.currency)}
                      missing={!values.currency.trim()}
                    >
                      {/* 계약서가 목록에 없는 통화(GBP 등)로 오면 select 가 조용히 USD 로
                          되돌아간다. 읽어온 통화는 항상 선택지에 넣어 그 사고를 막는다. */}
                      <select
                        name="currency"
                        required
                        value={values.currency}
                        onChange={(e) => set("currency", e.target.value)}
                      >
                        <option value="">선택하세요</option>
                        {currencyOptions(values.currency).map((code) => (
                          <option key={code}>{code}</option>
                        ))}
                      </select>
                    </DocField>
                    <DocField
                      label="거래금액"
                      field={provenance("amount")}
                      edited={Boolean(edited.amount)}
                      missing={!(Number(values.amount) > 0)}
                    >
                      <input
                        name="amount"
                        type="number"
                        min="1"
                        step="0.01"
                        required
                        value={values.amount}
                        onChange={(e) => set("amount", e.target.value)}
                      />
                    </DocField>
                    <DocField
                      label="거래처명 (선택)"
                      field={provenance("counterpartyName")}
                      edited={Boolean(edited.counterpartyName)}
                    >
                      <input
                        name="counterpartyName"
                        value={values.counterpartyName}
                        onChange={(e) => set("counterpartyName", e.target.value)}
                        placeholder="제재명단 대조에 사용됩니다"
                      />
                    </DocField>
                    <DocField
                      label="결제 방식 (선택)"
                      field={provenance("paymentMethod")}
                      edited={Boolean(edited.paymentMethod)}
                    >
                      <select
                        name="paymentMethod"
                        value={values.paymentMethod}
                        onChange={(e) => set("paymentMethod", e.target.value)}
                      >
                        <option value="">문서에서 읽지 못함</option>
                        <option value="LC_USANCE">Usance L/C (기한부)</option>
                        <option value="LC_SIGHT">At sight L/C (일람불)</option>
                        <option value="OA">Open Account (사후송금)</option>
                        <option value="DP">D/P (지급인도)</option>
                        <option value="DA">D/A (인수인도)</option>
                        <option value="TT_ADVANCE">사전송금 (T/T)</option>
                      </select>
                    </DocField>
                    <DocField
                      label="예상 선적일 (선택)"
                      field={provenance("shipDate")}
                      edited={Boolean(edited.shipDate)}
                    >
                      <input
                        name="shipDate"
                        type="date"
                        value={values.shipDate}
                        onChange={(e) => set("shipDate", e.target.value)}
                      />
                    </DocField>
                    <DocField
                      label="HS 코드 (선택)"
                      field={provenance("hsCode")}
                      edited={Boolean(edited.hsCode)}
                    >
                      <input
                        name="hsCode"
                        value={values.hsCode}
                        onChange={(e) => set("hsCode", e.target.value)}
                        placeholder="10자리 · 수입 거래의 관세율 조회"
                      />
                    </DocField>
                  </div>
                </div>
              ) : null}

              {error ? <p className="form-error">{error}</p> : null}
              {warnings.length > 0 ? <p className="form-warning">{warnings.join(" · ")}</p> : null}

              <div className="submit-row">
                {blockers.length > 0 ? (
                  <p className="submit-block" id="submit-block-reason">
                    <TriangleAlert size={13} /> 아직 없는 값: {blockers.join(" · ")}
                  </p>
                ) : null}
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={busy || blockers.length > 0}
                  aria-describedby={blockers.length > 0 ? "submit-block-reason" : undefined}
                >
                  {busy ? <Loader2 size={15} className="spin" /> : null}
                  {busy ? "등록 중…" : "거래 등록"}
                </button>
              </div>
              <p className="foot-note" style={{ marginTop: 12 }}>
                등록은 거래 조건과 서류를 저장하는 데까지입니다. 국가신용등급·신용위험지수·OFAC
                제재명단·환율 시계열 조회와 위험 7축 판정은 AI분석 탭에서 분석을 시작할 때
                실행됩니다.
              </p>
            </form>
          </div>
        ) : null}

        {/* 등록을 누르면 실제 등록 단계가 여기에 순서대로 채워진다 */}
        <div style={{ marginBottom: 24 }}>
          <AgentProgress
            run={run}
            title="거래를 등록하는 중"
            doneTitle="등록 완료"
            description="거래 조건을 정규화하고 서류를 붙여 저장합니다. 위험 판정은 AI분석 탭에서 시작합니다."
          />
        </div>

        {/* 전체 / 수출 / 수입 — 건수를 함께 쓴다. 탭을 눌러 봐야 몇 건인지 아는 건 목록이 아니다. */}
        <div className="dir-tabs" role="tablist" aria-label="거래 방향 필터">
          {DIRECTION_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={direction === tab.id}
              className={direction === tab.id ? "active" : ""}
              onClick={() => selectDirection(tab.id)}
              data-testid={`dir-tab-${tab.id}`}
            >
              <span>{tab.label}</span>
              <em className="count">{directionCount(tab.id)}</em>
            </button>
          ))}
        </div>

        <div className="card deal-rows">
          {visibleDeals.map((deal) =>
            confirmId === deal.dealId ? (
              /* 삭제 확인 — 같은 행 자리에서 묻는다. 모달을 띄우면 어느 행인지 시선을 놓친다. */
              <div key={deal.dealId} className="row row-confirm">
                <span>
                  <strong>이 거래를 삭제할까요?</strong>
                  <span className="sub">
                    {deal.companyName} · {deal.dealId} — 서류 원본과 분석 결과·감사 기록이 함께
                    삭제되며 되돌릴 수 없습니다.
                  </span>
                  {removeError ? <span className="row-del-error">{removeError}</span> : null}
                </span>
                <span className="row-confirm-actions">
                  <button
                    type="button"
                    className="btn-danger"
                    onClick={() => void remove(deal.dealId)}
                    disabled={removingId === deal.dealId}
                  >
                    {removingId === deal.dealId ? <Loader2 size={14} className="spin" /> : null}
                    {removingId === deal.dealId ? "삭제 중…" : "삭제"}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={cancelRemove}
                    disabled={removingId === deal.dealId}
                  >
                    취소
                  </button>
                </span>
              </div>
            ) : (
              <div key={deal.dealId} className="row">
                {/*
                  행 전체가 링크다 (::after 로 넓힌다) — 삭제 버튼만 그 위에 뜬다.
                  분석 전 거래는 워크벤치가 아니라 분석 시작 화면으로 보낸다. 판정이 없는
                  거래로 워크벤치를 열면 빈 카드만 늘어선다.
                */}
                <Link
                  href={
                    deal.analyzedAt === null
                      ? `/analysis?deal=${deal.dealId}`
                      : `/analysis/${deal.dealId}`
                  }
                  className="row-link"
                >
                  <strong>{deal.companyName}</strong>
                  <span className="sub">
                    {deal.country || "국가 미입력"} ·{" "}
                    {deal.direction === "export" ? "수출" : "수입"} · {deal.dealId}
                  </span>
                </Link>
                <span>
                  {deal.state === "HALTED" ? (
                    <span className="pill danger">
                      <ShieldAlert size={12} /> {STATE_LABEL[deal.state]}
                    </span>
                  ) : deal.analyzedAt === null ? (
                    /* 분석 전 거래는 상태 라벨 대신 이걸 쓴다 — "조건 입력됨"은
                       판정이 끝난 상태처럼 읽혀서 미분석과 구분되지 않는다 */
                    <span className="pill pending" title="AI분석 탭에서 분석을 시작하세요">
                      미분석
                    </span>
                  ) : (
                    <span className="pill neutral">{STATE_LABEL[deal.state] ?? deal.state}</span>
                  )}
                </span>
                <span className="amount">{amountLabel(deal.currency, deal.amount)}</span>
                <span className="updated">{deal.updatedAt.slice(0, 10)}</span>
                <ChevronRight className="go" size={16} />
                <button
                  type="button"
                  className="row-del"
                  onClick={() => askRemove(deal.dealId)}
                  aria-label={`${deal.companyName} (${deal.dealId}) 거래 삭제`}
                  title="이 거래 삭제"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ),
          )}

          {/*
            필터에 걸려 비었을 때와 아예 없을 때는 다른 사실이다.
            같은 문구를 쓰면 수입 거래만 없는 상황이 "등록된 거래가 없다"로 읽힌다.
          */}
          {visibleDeals.length === 0 && liveDeals.length > 0 ? (
            <div className="deals-empty">
              <strong>
                {direction === "export" ? "수출" : "수입"} 거래가 없습니다
              </strong>
              <p>등록된 거래 {liveDeals.length}건은 모두 다른 방향입니다.</p>
              <button className="btn-ghost" onClick={() => selectDirection("all")}>
                전체 보기
              </button>
            </div>
          ) : null}

          {liveDeals.length === 0 && !open ? (
            <div className="deals-empty">
              <strong>등록된 거래가 없습니다</strong>
              <p>계약서·신용장·송장·선하증권을 올리면 조건을 읽어 등록을 준비합니다.</p>
              <button className="btn-primary" onClick={() => setOpen(true)}>
                새 거래 등록
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** 화면에 근거로 붙일 수 있는 추출 결과 — 값이 그대로 남아 있을 때만 유효하다 */
interface DocProvenance extends IntakeFieldResult {
  shaky: boolean;
}

/** 문서에 근거 문구가 있고 확인 대상도 아닌 값만 돌려준다 (추측·도출값은 버린다) */
function quoted(result: PackageIntakeResult, name: string): IntakeFieldResult | null {
  const field = result.intake?.fields[name];
  if (!field || !field.raw.trim()) return null;
  if (result.intake?.lowConfidence.includes(name)) return null;
  return field;
}

/**
 * 값 하나 + 그 값이 어디서 왔는지.
 *
 * 세 가지 상태를 서로 다르게 그린다:
 *  · 문서에서 읽은 값 — 인용문과 신뢰도를 붙인다
 *  · 사람이 고친 값   — "직접 입력". 문서 표식을 뗀다
 *  · 문서에 없는 필수값 — "문서에서 찾지 못함". 조용히 빈칸으로 두지 않는다
 */
function DocField({
  label,
  field,
  edited,
  missing,
  hint,
  children,
}: {
  label: string;
  field: DocProvenance | null;
  edited: boolean;
  missing?: boolean;
  /** 문서 근거가 없을 때 대신 보여줄 안내 — 왜 사람이 넣어야 하는지 */
  hint?: string;
  children: ReactNode;
}) {
  const shaky = Boolean(field?.shaky);
  const blank = Boolean(missing) && !field;
  const cls = field
    ? ` field-filled${shaky ? " field-shaky" : ""}`
    : blank
      ? " field-blank"
      : edited
        ? " field-manual"
        : "";

  return (
    <label className={`field${cls}`}>
      <span>
        {label}
        {field ? (
          <em className={`fill-tag${shaky ? " shaky" : ""}`} title={field.quote || undefined}>
            {shaky ? <TriangleAlert size={10} /> : <Sparkles size={10} />}
            문서 {Math.round(field.confidence * 100)}%
          </em>
        ) : blank ? (
          <em className="fill-tag blank">
            <TriangleAlert size={10} /> 문서에서 찾지 못함
          </em>
        ) : edited ? (
          <em className="fill-tag manual">
            <Pencil size={10} /> 직접 입력
          </em>
        ) : null}
      </span>
      {children}
      {field?.note ? <small className="fill-note">{field.note}</small> : null}
      {field?.quote ? <small className="fill-quote">“{field.quote}”</small> : null}
      {!field && hint ? <small className={blank ? "fill-note" : "field-hint"}>{hint}</small> : null}
    </label>
  );
}

/**
 * 패키지 점검 결과.
 *
 * 이 화면이 답해야 하는 질문은 하나다 — **지금 이 패키지로 분석이 되는가.**
 * 그래서 "무엇이 들어왔는가"보다 "무엇이 없는가"를 먼저, 그리고 왜 필요한지까지 쓴다.
 */
function IntakeSummary({
  intake,
  onClear,
}: {
  intake: PackageIntakeResult & { label: string };
  onClear: () => void;
}) {
  const check = intake.check;
  const fieldCount = Object.keys(intake.intake?.fields ?? {}).length;
  const severity = intake.summary.bySeverity;
  const findings = (severity.critical ?? 0) + (severity.high ?? 0) + (severity.medium ?? 0);

  return (
    <div className={`intake-summary${check.complete ? " ok" : " check"}`}>
      <div>
        <strong>
          {check.complete
            ? intake.ready
              ? "필수 서류가 모두 있습니다 — 아래에서 읽어낸 조건을 확인하세요"
              : "서류는 다 있지만 읽어낸 조건에 확인이 필요합니다"
            : "필수 서류가 빠졌습니다"}
        </strong>
        <p>
          {intake.label} · {check.stageLabel} · 서류 {intake.summary.documentCount}종 · 필드{" "}
          {intake.summary.fieldCount}개
          {intake.summary.ocrOnlyCount > 0 ? ` · 스캔본 ${intake.summary.ocrOnlyCount}건` : ""}
          {fieldCount > 0 ? ` · 등록 조건 ${fieldCount}개` : ""}
        </p>

        <ul className="pkg-docs">
          {check.present.map((t) => (
            <li key={t} className="ok">
              <Check size={11} /> {DOC_LABEL[t] ?? t}
            </li>
          ))}
          {check.missing.map((m) => (
            <li key={m.docType} className="miss" title={m.reason}>
              <X size={11} /> {m.label} 없음
            </li>
          ))}
          {check.optionalMissing.map((m) => (
            <li key={m.docType} className="opt" title={m.reason}>
              {m.label} (선택)
            </li>
          ))}
        </ul>

        {check.missing.length > 0 ? (
          <p className="intake-missing">
            {check.missing.map((m) => `${m.label} — ${m.reason}`).join(" / ")}
          </p>
        ) : null}
        {check.unclassified.length > 0 ? (
          <p className="intake-missing">
            분류하지 못한 파일: {check.unclassified.join(" · ")} (무시하고 진행합니다)
          </p>
        ) : null}
        {!check.crossCheckReady ? (
          <p className="pkg-note">
            신용장·상업송장·선하증권이 모두 모이면 교차검증 {intake.summary.rulesRun}종이 전부
            실행됩니다. 지금은 가능한 규칙만 돌았습니다{findings > 0 ? ` (불일치 ${findings}건)` : ""}.
          </p>
        ) : (
          <p className="pkg-note">
            교차검증 {intake.summary.rulesRun}종 실행 · 불일치 {findings}건
            {severity.critical ? ` (Critical ${severity.critical}건)` : ""}
          </p>
        )}
        {intake.intake?.missing.length ? (
          <p className="intake-missing">
            서류에서 찾지 못한 필수 조건:{" "}
            {intake.intake.missing.map((f) => FIELD_LABEL[f] ?? f).join(" · ")} — 아래에서 직접
            채우세요
          </p>
        ) : null}
        {intake.intake?.lowConfidence.length ? (
          <p className="intake-missing">
            확인 필요: {intake.intake.lowConfidence.map((f) => FIELD_LABEL[f] ?? f).join(" · ")}
          </p>
        ) : null}
      </div>
      <button type="button" className="btn-ghost" onClick={onClear}>
        패키지 지우고 다시 올리기
      </button>
    </div>
  );
}

/**
 * 원본 보관 — 등록이 끝난 뒤에만 부른다.
 *
 * 실패해도 흐름을 끊지 않는다. 원본이 없으면 워크벤치에서 원문 뷰어만 빠지고
 * 추출 필드·불일치 판정은 그대로 열람된다.
 */
async function storeOriginals(dealId: string, files: PackageFile[]): Promise<void> {
  const form = new FormData();
  for (const { documentId, file } of files) form.append(documentId, file, file.name);
  try {
    await fetch(`/api/deals/${encodeURIComponent(dealId)}/documents`, {
      method: "POST",
      body: form,
    });
  } catch {
    // 무시 — 보관은 부가기능이다
  }
}

const BASE_CURRENCIES = ["USD", "EUR", "JPY", "CNY", "KRW"];

function currencyOptions(selected: string): string[] {
  const code = selected?.trim().toUpperCase();
  return code && !BASE_CURRENCIES.includes(code) ? [code, ...BASE_CURRENCIES] : BASE_CURRENCIES;
}

/** 같은 통화의 반대방향 흐름 — 자연헤지 상계 대상. 둘 다 있어야 유효하다. */
function buildOffset(values: DealFormValues): { amount: number; dueDate: string }[] | undefined {
  const amount = Number(values.offsetAmount);
  if (!Number.isFinite(amount) || amount <= 0 || !values.offsetDate) return undefined;
  return [{ amount, dueDate: values.offsetDate }];
}
