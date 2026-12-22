"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";

import CustomSettingsModal, {
  countActiveCustom,
  type CustomSettings,
  type DedupScope,
} from "@/components/CustomSettingsModal";
import DefaultResumeModal from "@/components/DefaultResumeModal";
import { useToast } from "@/components/Toast";
import {
  Badge,
  IconArrowRight,
  IconCheck,
  IconCode,
  IconFile,
  IconMic,
  IconSliders,
  IconSparkles,
  IconTarget,
  IconUpload,
  IconUser,
  btnCls,
} from "@/components/ui";
import { ApiError, api, userStorageKey } from "@/lib/api";
import { DEMO_MODE, withBase } from "@/lib/demo";
import s from "./new.module.css";

type Resume = { id: number; filename: string; is_sample?: boolean };
type RoleOpt = { id: string; name: string };
type Category = { name: string; roles: RoleOpt[] };
type Company = { id: string; name: string };
type Catalog = { categories: Category[]; companies: Company[] };
type SpecializedType = "project" | "ba_gu" | "hr";

const DEFAULT_KEY = "fa_default_resume_id";

const MODES = [
  {
    value: "full" as const,
    label: "全流程混合面",
    desc: "项目拷打 + 八股 + 算法 + HR，按简历动态配比，最贴近真实面试",
    icon: <IconTarget className="h-5 w-5" />,
  },
  {
    value: "specialized" as const,
    label: "专项专场",
    desc: "聚焦单一考察环节深度突击，适合针对性补齐短板",
    icon: <IconMic className="h-5 w-5" />,
  },
];

const SPECIALIZED_MODULES: {
  value: SpecializedType;
  label: string;
  desc: string;
  icon: ReactNode;
}[] = [
  {
    value: "project",
    label: "项目拷打",
    desc: "围绕简历项目深挖架构、方案取舍与真实性",
    icon: <IconCode className="h-5 w-5" />,
  },
  {
    value: "ba_gu",
    label: "八股专场",
    desc: "围绕岗位与技术栈集中考察底层核心原理",
    icon: <IconMic className="h-5 w-5" />,
  },
  {
    value: "hr",
    label: "HR 行为面",
    desc: "考察沟通协作、抗压复盘与职业规划",
    icon: <IconUser className="h-5 w-5" />,
  },
];

const QUICK_COUNTS = [
  { value: 6, label: "6 轮 · 快速" },
  { value: 8, label: "8 轮 · 标准" },
  { value: 12, label: "12 轮 · 深度" },
];

const DEDUP_LABEL: Record<DedupScope, string> = {
  none: "允许重复",
  last5: "近 5 场去重",
  last10: "近 10 场去重",
  all: "永久去重",
};

function isSpecializedType(val: string | null): val is SpecializedType {
  return val === "project" || val === "ba_gu" || val === "hr";
}

function SelectionBadge({
  selected,
  unselectedLabel = "未选择",
  selectedLabel = "已选择",
}: {
  selected: boolean;
  unselectedLabel?: string;
  selectedLabel?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
        selected
          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
          : "border-red-200 bg-red-50 text-red-600"
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${selected ? "bg-emerald-500" : "bg-red-500"}`}
      />
      {selected ? selectedLabel : unselectedLabel}
    </span>
  );
}

function chipCls(active: boolean): string {
  return `cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-medium transition-all ${
    active
      ? "border-blue-600 bg-blue-600 text-white shadow-xs"
      : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700"
  }`;
}

function NewInterviewForm() {
  const planAbort = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      planAbort.current?.abort();
    };
  }, []);

  const router = useRouter();
  const search = useSearchParams();
  const toast = useToast();

  // Step 1: 简历状态
  const [resumes, setResumes] = useState<Resume[]>([]);
  const [resumeId, setResumeId] = useState<number | null>(null);
  const [resumePicked, setResumePicked] = useState(false);
  const [resumesLoaded, setResumesLoaded] = useState(false);
  const [resumeListError, setResumeListError] = useState("");
  const [sampleOpen, setSampleOpen] = useState(false);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleError, setSampleError] = useState("");
  const [sampleConfirmed, setSampleConfirmed] = useState(false);

  // Step 2: 岗位方向、目标企业与 JD（默认均未选择：null = 未选择，"" = 主动选了不限，非空 = 具体选项）
  const [categoryChoice, setCategoryChoice] = useState<string | null>(null);
  const [targetRole, setTargetRole] = useState("");
  const [companyChoice, setCompanyChoice] = useState<string | null>(null);
  const [jobDescription, setJobDescription] = useState("");
  const [showAllCompanies, setShowAllCompanies] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [roleSuggestions, setRoleSuggestions] = useState<RoleOpt[]>([]);

  // Step 3: 面试形态、专项模块与题量（默认未选，专项与全流程严格互斥）
  const [mode, setMode] = useState<"full" | "specialized" | null>(null);
  const [specializedType, setSpecializedType] = useState<SpecializedType | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [custom, setCustom] = useState<CustomSettings>({
    adaptive: true,
    count: 8,
    practiceFocus: "",
    skipCoding: false,
    dedupScope: "all",
    reviewMode: false,
  });

  // 其他页面状态
  const [fromLabel, setFromLabel] = useState("");
  const [prefilled, setPrefilled] = useState(false);
  const [creating, setCreating] = useState(false);
  const [planProgress, setPlanProgress] = useState(0);
  const [planLabel, setPlanLabel] = useState("准备规划");
  const [platformQuota, setPlatformQuota] = useState<number | null>(null);

  // URL 参数预填（如从成长档案定向跳转过来）
  useEffect(() => {
    const qMode = search.get("mode");
    const qType = search.get("type");
    const qFocus = search.get("focus") || "";
    const qFrom = search.get("from") || "";
    let didPrefill = false;

    if (isSpecializedType(qType)) {
      setMode("specialized");
      setSpecializedType(qType);
      didPrefill = true;
    } else if (qType === "full" || qMode === "full") {
      setMode("full");
      didPrefill = true;
    } else if (qMode === "specialized") {
      setMode("specialized");
      setSpecializedType(null);
      didPrefill = true;
    }

    if (qFocus) {
      setCustom((prev) => ({ ...prev, practiceFocus: qFocus.slice(0, 500) }));
      didPrefill = true;
    }
    if (qFrom) setFromLabel(qFrom);
    if (didPrefill) setPrefilled(true);
  }, [search]);

  function loadCatalog() {
    setCatalogError("");
    api<Catalog>("/api/meta/job-catalog")
      .then((c) => {
        if (!mounted.current) return;
        setCatalog(c);
        if (!c.categories?.length) setCatalogError("岗位分类为空，请检查后端配置");
      })
      .catch((e) => {
        if (!mounted.current) return;
        setCatalog(null);
        setCatalogError(e instanceof Error ? e.message : "岗位分类加载失败，请重试");
      });
  }

  function loadResumes() {
    setResumesLoaded(false);
    setResumeListError("");
    api<Resume[]>("/api/resume")
      .then((list) => {
        if (!mounted.current) return;
        setResumes(list);
        const uploaded = list.filter((r) => !r.is_sample);
        if (uploaded.length > 0) {
          let preferredId: string | null = null;
          try {
            preferredId = localStorage.getItem(userStorageKey(DEFAULT_KEY));
          } catch {
            /* storage is optional */
          }
          const preferred = uploaded.find((r) => String(r.id) === preferredId) ?? uploaded[0];
          setResumeId(preferred.id);
          setResumePicked(true);
        } else {
          // 仅存在示例简历或暂无简历时，不自动弹窗也不默认勾选，等用户主动选择
          setResumeId(null);
          setResumePicked(false);
        }
        setResumesLoaded(true);
      })
      .catch((err) => {
        if (!mounted.current) return;
        if (err instanceof ApiError && err.status === 401) window.location.assign("/login");
        else setResumeListError(err instanceof Error ? err.message : "简历列表加载失败，请刷新重试");
      });
  }

  useEffect(() => {
    loadCatalog();
    api<{ platform_quota: number }>("/api/auth/me")
      .then((me) => {
        if (mounted.current) setPlatformQuota(me.platform_quota);
      })
      .catch(() => {});
    loadResumes();
  }, []);

  useEffect(() => {
    if (!resumeId) {
      setRoleSuggestions([]);
      return;
    }
    api<{ suggestions: RoleOpt[] }>(`/api/meta/infer-role?resume_id=${resumeId}`)
      .then((res) => {
        if (mounted.current) setRoleSuggestions(res.suggestions ?? []);
      })
      .catch(() => {
        if (mounted.current) setRoleSuggestions([]);
      });
  }, [resumeId]);

  // 若用户在目录加载前点了 AI 推荐岗位，目录到位后自动补齐对应岗位方向
  useEffect(() => {
    if (!catalog || !targetRole || categoryChoice !== null) return;
    const cat = catalog.categories.find((c) => c.roles.some((r) => r.name === targetRole));
    if (cat) setCategoryChoice(cat.name);
  }, [catalog, targetRole, categoryChoice]);

  function pickSuggestedRole(opt: RoleOpt) {
    setTargetRole(opt.name);
    if (!catalog) return;
    const cat = catalog.categories.find((c) => c.roles.some((r) => r.id === opt.id || r.name === opt.name));
    if (cat) setCategoryChoice(cat.name);
  }

  function onCategorySelect(name: string) {
    setCategoryChoice(name);
    if (!name) {
      setTargetRole("");
      return;
    }
    const roles = catalog?.categories.find((c) => c.name === name)?.roles ?? [];
    if (roles.length === 1) setTargetRole(roles[0].name);
    else if (!roles.some((r) => r.name === targetRole)) setTargetRole("");
  }

  async function waitForPlanReady(sessionId: number, signal: AbortSignal) {
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const p = await api<{
        status: string;
        progress: number;
        label: string;
        step: string;
        detail?: string;
      }>(`/api/interview/session/${sessionId}/create-progress`, { signal });
      setPlanProgress(p.progress);
      setPlanLabel(p.label || "规划中");
      if (p.status === "ready") return;
      if (p.status === "failed") {
        throw new Error(p.detail?.trim() || "题单规划失败，请重试");
      }
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(new DOMException("已离开页面", "AbortError"));
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, 1200);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
    }
    throw new Error("规划耗时较长仍未完成，请稍后在「面试记录」查看是否已生成，或重试");
  }

  async function confirmSample() {
    if (sampleBusy) return;
    setSampleBusy(true);
    setSampleError("");
    try {
      const sample = await api<Resume>("/api/resume/sample/use", { method: "POST" });
      if (!mounted.current) return;
      setResumes((previous) => [...previous.filter((r) => r.id !== sample.id), sample]);
      setResumeId(sample.id);
      setResumePicked(true);
      setSampleConfirmed(true);
      setSampleOpen(false);
    } catch (err) {
      if (mounted.current) setSampleError(err instanceof Error ? err.message : "示例简历准备失败，请重试");
    } finally {
      if (mounted.current) setSampleBusy(false);
    }
  }

  function scrollToStep(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // 派生状态
  const selectedResume = resumes.find((r) => r.id === resumeId);
  const resumeName = selectedResume?.filename;
  const uploadedResumes = resumes.filter((r) => !r.is_sample);

  const step1Done = Boolean(resumePicked && resumeId && (!selectedResume?.is_sample || sampleConfirmed));
  const showEmptyResumeGuide = resumesLoaded && !resumeListError && uploadedResumes.length === 0 && !step1Done;

  const roleChosen = categoryChoice !== null || targetRole.trim().length > 0;
  const companyChosen = companyChoice !== null;
  const step2Done = roleChosen && companyChosen;
  const hasStep2Any = roleChosen || companyChosen || jobDescription.trim().length > 0;

  const step3Done = mode === "full" || (mode === "specialized" && specializedType !== null);
  const allRequiredReady = step1Done && step3Done;

  const rolesInCategory =
    categoryChoice ? catalog?.categories.find((c) => c.name === categoryChoice)?.roles ?? [] : [];

  const companies = catalog?.companies ?? [];
  const baseCompanies = showAllCompanies ? companies : companies.slice(0, 10);
  const selectedHiddenCompany =
    !showAllCompanies && companyChoice
      ? companies.slice(10).find((c) => c.name === companyChoice)
      : undefined;
  const visibleCompanies = selectedHiddenCompany
    ? [...baseCompanies, selectedHiddenCompany]
    : baseCompanies;

  const modeLabel = mode ? MODES.find((m) => m.value === mode)?.label ?? "" : "";
  const specializedLabel = specializedType
    ? SPECIALIZED_MODULES.find((t) => t.value === specializedType)?.label ?? ""
    : "";

  // 与后端 planning.py 实际轮次范围保持一致
  const adaptiveRangeLabel =
    mode === "specialized"
      ? specializedType === "hr"
        ? "5～8 轮"
        : "6～10 轮"
      : "6～12 轮";

  const customActive = countActiveCustom(custom, mode);

  const roleSummary = targetRole.trim()
    ? targetRole.trim()
    : categoryChoice === ""
      ? "不限方向"
      : categoryChoice
        ? categoryChoice
        : "";
  const companySummary = companyChoice === "" ? "不限企业" : companyChoice ?? "";

  async function start() {
    if (creating || sampleBusy || !resumesLoaded || resumeListError) return;

    if (!step1Done || !resumeId) {
      toast.err("请先在第 1 步选择个人简历，或选用内置示例简历");
      scrollToStep("step-1");
      return;
    }
    if (!mode) {
      toast.err("请先在第 3 步选择面试形态（全流程混合面或专项专场）");
      scrollToStep("step-3");
      return;
    }
    if (mode === "specialized" && !specializedType) {
      toast.err("请在第 3 步选择一个专项考察模块（项目拷打 / 八股专场 / HR 行为面）");
      scrollToStep("step-3");
      return;
    }

    const effectiveInterviewType = mode === "full" ? "full" : specializedType!;
    const effectiveTargetRole = targetRole.trim() || (categoryChoice ? categoryChoice.trim() : "");
    const effectiveTargetCompany = companyChoice ? companyChoice.trim() : "";

    setCreating(true);
    planAbort.current?.abort();
    const controller = new AbortController();
    planAbort.current = controller;
    setPlanProgress(3);
    setPlanLabel("准备规划");
    try {
      const session = await api<{
        session_id: number;
        status?: string;
        settings_applied?: {
          skip_coding?: boolean;
          has_coding?: boolean;
          dedup_scope?: string;
          avoid_topic_count?: number;
          review_mode?: boolean;
          adaptive_rounds?: boolean;
          used_platform_key?: boolean;
          platform_quota_remaining?: number;
        };
      }>("/api/interview/session", {
        method: "POST",
        body: JSON.stringify({
          resume_id: resumeId,
          interview_mode: mode,
          interview_type: effectiveInterviewType,
          question_count: custom.count,
          adaptive_rounds: custom.adaptive,
          target_role: effectiveTargetRole,
          target_company: effectiveTargetCompany,
          job_description: jobDescription.trim(),
          practice_focus: custom.practiceFocus.trim(),
          skip_coding: mode === "full" ? custom.skipCoding : false,
          dedup_scope: custom.dedupScope,
          review_mode: custom.reviewMode,
        }),
      });
      const applied = session.settings_applied;
      if (applied) {
        const bits: string[] = [];
        if (applied.skip_coding) {
          bits.push(applied.has_coding ? "去算法未生效" : "已跳过算法");
        }
        if (applied.dedup_scope && applied.dedup_scope !== "none") {
          bits.push(`去重已加载 ${applied.avoid_topic_count ?? 0} 条历史题`);
        }
        if (applied.adaptive_rounds) bits.push("AI 自适应题量");
        if (applied.review_mode) bits.push("复习模式");
        if (applied.used_platform_key && typeof applied.platform_quota_remaining === "number") {
          bits.push(`试用剩余 ${applied.platform_quota_remaining} 场`);
          setPlatformQuota(applied.platform_quota_remaining);
        }
        if (bits.length) toast.ok(`本场设置：${bits.join(" · ")}`);
      }
      if (!mounted.current) return;
      await waitForPlanReady(session.session_id, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      window.location.assign(withBase(`/interview/${session.session_id}`));
    } catch (e) {
      if (!mounted.current || controller.signal.aborted) return;
      toast.err(e instanceof Error ? e.message : "创建失败，请重试");
      setCreating(false);
    }
  }

  const quotaBars = Math.max(3, platformQuota ?? 3);

  const launchButtonLabel = creating
    ? "AI 正在定制专属题单，请稍候（约 1～3 分钟）…"
    : !step1Done
      ? "请先完成第 1 步：选择面试简历"
      : !mode
        ? "请先完成第 3 步：选择面试形态"
        : mode === "specialized" && !specializedType
          ? "请先在第 3 步选择专项考察模块"
          : custom.practiceFocus.trim() || custom.reviewMode
            ? "开启本场定向模拟面试"
            : "立即开启 AI 模拟面试";

  const advancedSummaryChips: string[] = [];
  if (custom.practiceFocus.trim()) {
    const trimmed = custom.practiceFocus.trim();
    advancedSummaryChips.push(`焦点：${trimmed.length > 18 ? `${trimmed.slice(0, 18)}…` : trimmed}`);
  }
  if (mode === "full" && custom.skipCoding) advancedSummaryChips.push("跳过手撕算法");
  if (custom.reviewMode) advancedSummaryChips.push("错题复习模式");
  if (custom.dedupScope !== "all") advancedSummaryChips.push(DEDUP_LABEL[custom.dedupScope]);

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col gap-5 px-5 py-6 md:px-8">
      {/* 顶部清爽页头 + 紧凑额度提示 + 极简步骤进度条 */}
      <header className={`p-5 md:px-6 md:py-5 ${s.headerCard}`}>
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="min-w-0">
            <h1 className="text-xl font-extrabold tracking-tight text-slate-900 md:text-2xl">
              开始一场模拟面试
            </h1>
            <p className="mt-1 text-xs leading-5 text-slate-500 md:text-sm">
              依次确认简历、岗位定向与面试形式，AI 面试官将为你定制专属题单与深挖追问。
            </p>
            {!DEMO_MODE && <Link href="/product-practice" className="mt-3 inline-block font-semibold text-blue-700 hover:underline">进入产品经理专场 →</Link>}
          </div>

          {platformQuota != null ? (
            <div className="flex shrink-0 items-center gap-4 rounded-2xl border border-blue-100 bg-white/90 px-4 py-2.5 shadow-xs">
              <div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-xs font-medium text-slate-500">平台试用</span>
                  <span
                    className={`text-base font-bold tabular-nums ${
                      platformQuota > 0 ? "text-blue-700" : "text-slate-700"
                    }`}
                  >
                    {platformQuota} 场
                  </span>
                </div>
                <div className="mt-1 flex w-28 gap-1" aria-hidden="true">
                  {Array.from({ length: Math.min(quotaBars, 6) }).map((_, i) => (
                    <span
                      key={i}
                      className={`h-1.5 flex-1 rounded-full ${
                        i < platformQuota ? "bg-blue-600" : "bg-slate-200"
                      }`}
                    />
                  ))}
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {platformQuota > 0 ? "配置个人 Key 可无限畅练" : "已配个人 Key 则不受限"}
                </div>
              </div>
              <Link
                href="/settings"
                className={btnCls(platformQuota > 0 ? "secondary" : "primary", "sm", "shrink-0")}
              >
                配置 Key
              </Link>
            </div>
          ) : null}
        </div>

        {/* 极简横向步骤导航条（单行紧凑，不抢占首屏高度） */}
        <nav
          aria-label="配置步骤导航"
          className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3.5 text-xs"
        >
          {[
            { id: "step-1", num: "01", label: "选择简历", done: step1Done, required: true },
            { id: "step-2", num: "02", label: "岗位与企业", done: step2Done, required: false },
            { id: "step-3", num: "03", label: "面试形式", done: step3Done, required: true },
            { id: "step-4", num: "04", label: "确认开练", done: allRequiredReady, required: false },
          ].map((item, idx) => (
            <div key={item.id} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => scrollToStep(item.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition ${
                  item.done
                    ? "border-emerald-200 bg-emerald-50/80 text-emerald-700 hover:bg-emerald-50"
                    : "border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700"
                }`}
              >
                <span
                  className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${
                    item.done ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-600"
                  }`}
                >
                  {item.done ? <IconCheck className="h-2.5 w-2.5" /> : item.num}
                </span>
                <span>{item.label}</span>
              </button>
              {idx < 3 ? <span className="text-slate-300">/</span> : null}
            </div>
          ))}
        </nav>
      </header>

      {prefilled ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200/80 bg-blue-50/70 px-4 py-2.5 text-xs text-blue-900">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="sky">已自动预填</Badge>
            {fromLabel ? <span className="font-semibold">{fromLabel}</span> : null}
            {custom.practiceFocus.trim() ? (
              <span className="text-blue-700">焦点：{custom.practiceFocus.trim()}</span>
            ) : (
              <span className="text-blue-700">已根据入口为你预选对应面试配置，可随时修改。</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPrefilled(false)}
            className="cursor-pointer rounded-lg px-2 py-0.5 text-xs font-medium text-blue-700 hover:bg-blue-100/70"
          >
            知道了
          </button>
        </div>
      ) : null}

      {/* STEP 1 · 选择面试简历 */}
      <section id="step-1" className={`scroll-mt-6 p-5 md:p-6 ${s.sectionCard}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className={`${s.stepNum} ${step1Done ? s.stepNumDone : ""}`}>
              {step1Done ? <IconCheck className="h-4 w-4" /> : "01"}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">选择面试简历</h2>
                <SelectionBadge selected={step1Done} unselectedLabel="必选 · 未选择" selectedLabel="已选择" />
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                AI 面试官将基于所选简历的项目经历与技术栈生成针对性追问
              </p>
            </div>
          </div>

          {!showEmptyResumeGuide ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSampleOpen(true)}
                className={btnCls("secondary", "sm")}
              >
                <IconFile className="h-3.5 w-3.5 text-blue-600" />
                预览示例简历
              </button>
              <Link href="/resume/upload" className={btnCls("secondary", "sm")}>
                <IconUpload className="h-3.5 w-3.5 text-blue-600" />
                上传个人简历
              </Link>
            </div>
          ) : null}
        </div>

        <div className="mt-4">
          {resumeListError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800"
            >
              <span>{resumeListError}</span>
              <button type="button" onClick={loadResumes} className={btnCls("secondary", "sm")}>
                重新加载
              </button>
            </div>
          ) : !resumesLoaded ? (
            <p role="status" className="py-4 text-sm text-slate-500">
              正在加载简历列表…
            </p>
          ) : showEmptyResumeGuide ? (
            <div className="rounded-2xl border border-dashed border-blue-200 bg-blue-50/35 p-5">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900">
                    尚未选择面试简历
                  </div>
                  <p className="mt-1 text-xs leading-5 text-slate-500">
                    建议上传自己的 PDF 简历获得最贴合的提问，也可以先预览并启用内置示例简历（Java 后端）快速体验。
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <button
                    type="button"
                    className={btnCls("primary", "sm")}
                    onClick={() => setSampleOpen(true)}
                  >
                    预览并选用示例简历
                  </button>
                  <button
                    type="button"
                    className={btnCls("secondary", "sm")}
                    onClick={() => router.push("/resume/upload")}
                  >
                    <IconUpload className="h-3.5 w-3.5 text-blue-600" />
                    上传我的简历
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {resumes.map((r) => {
                const active = resumePicked && r.id === resumeId && (!r.is_sample || sampleConfirmed);
                return (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (r.is_sample && !sampleConfirmed) {
                        setSampleOpen(true);
                        return;
                      }
                      setResumeId(r.id);
                      setResumePicked(true);
                    }}
                    className={`relative flex cursor-pointer items-center gap-3 rounded-xl border p-3.5 text-left transition-all ${
                      active
                        ? "border-blue-600 bg-blue-50/70 ring-1 ring-blue-600/20"
                        : "border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/70"
                    }`}
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition ${
                        active ? "bg-blue-600 text-white" : "bg-blue-50 text-blue-600"
                      }`}
                    >
                      <IconFile className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0 flex-1 pr-5">
                      <div className="truncate text-sm font-semibold text-slate-900">{r.filename}</div>
                      <div className="mt-1">
                        <Badge tone={r.is_sample ? "amber" : "sky"}>
                          {r.is_sample ? "虚拟示例" : "个人简历"}
                        </Badge>
                      </div>
                    </div>
                    {active ? (
                      <span className="absolute right-3 top-3 flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-white">
                        <IconCheck className="h-3 w-3" />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}

          {step1Done && selectedResume?.is_sample ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-900">
              <span>当前已启用虚拟示例简历，本场提问将围绕示例项目展开。</span>
              <button
                type="button"
                className="cursor-pointer font-semibold text-amber-800 underline underline-offset-2 hover:text-amber-950"
                onClick={() => setSampleOpen(true)}
              >
                查看示例内容
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {/* STEP 2 · 岗位方向、目标企业与 JD（默认全未勾选，明确展示 未选择/已选择） */}
      <section id="step-2" className={`scroll-mt-6 p-5 md:p-6 ${s.sectionCard}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className={`${s.stepNum} ${step2Done ? s.stepNumDone : ""}`}>
              {step2Done ? <IconCheck className="h-4 w-4" /> : "02"}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">岗位方向、目标企业与 JD</h2>
                <Badge tone={step2Done ? "emerald" : "zinc"}>
                  {step2Done ? "已完成" : "选填 · 推荐选择"}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                主动选择岗位方向与目标企业（也可点选「不限」），补充 JD 可进一步提升题库命中率
              </p>
            </div>
          </div>

          {hasStep2Any ? (
            <button
              type="button"
              onClick={() => {
                setCategoryChoice(null);
                setTargetRole("");
                setCompanyChoice(null);
                setJobDescription("");
              }}
              className="cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
            >
              重置本步
            </button>
          ) : null}
        </div>

        <div className="mt-5 space-y-5">
          {catalogError ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
              <span>{catalogError}</span>
              <button type="button" className={btnCls("secondary", "sm")} onClick={loadCatalog}>
                重试加载
              </button>
            </div>
          ) : null}

          {roleSuggestions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/50 px-3.5 py-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700">
                <IconSparkles className="h-3.5 w-3.5" />
                简历智能推荐：
              </span>
              {roleSuggestions.map((item) => {
                const picked = targetRole === item.name;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={picked}
                    onClick={() => pickSuggestedRole(item)}
                    className={chipCls(picked)}
                  >
                    {picked ? "✓ " : ""}
                    {item.name}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* 岗位方向 */}
          <div>
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-800">岗位方向</span>
              <SelectionBadge selected={roleChosen} />
              {roleSummary ? (
                <span className="text-xs text-slate-500">当前：{roleSummary}</span>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={categoryChoice === ""}
                onClick={() => onCategorySelect("")}
                className={chipCls(categoryChoice === "")}
              >
                {categoryChoice === "" ? "✓ " : ""}
                不限方向
              </button>
              {(catalog?.categories ?? []).map((c) => {
                const active = categoryChoice === c.name;
                return (
                  <button
                    key={c.name}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onCategorySelect(c.name)}
                    className={chipCls(active)}
                  >
                    {active ? "✓ " : ""}
                    {c.name}
                  </button>
                );
              })}
            </div>

            {categoryChoice && rolesInCategory.length > 0 ? (
              <div className="mt-3 rounded-xl border border-slate-200/85 bg-slate-50/75 p-3">
                <div className="mb-2 text-[11px] font-medium text-slate-500">
                  细化「{categoryChoice}」具体岗位（可选）：
                </div>
                <div className="flex flex-wrap gap-2">
                  {rolesInCategory.map((r) => {
                    const active = targetRole === r.name;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setTargetRole(active ? "" : r.name)}
                        className={chipCls(active)}
                      >
                        {active ? "✓ " : ""}
                        {r.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* 目标企业 */}
          <div>
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-800">目标企业</span>
                <SelectionBadge selected={companyChosen} />
                {companySummary ? (
                  <span className="text-xs text-slate-500">当前：{companySummary}</span>
                ) : (
                  <span className="text-[11px] text-slate-400">优先命中该厂高频真题</span>
                )}
              </div>
              {companies.length > 10 ? (
                <button
                  type="button"
                  onClick={() => setShowAllCompanies((v) => !v)}
                  className="cursor-pointer rounded-lg px-2 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-50"
                >
                  {showAllCompanies ? "收起企业列表" : `展开全部 ${companies.length} 家`}
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={companyChoice === ""}
                onClick={() => setCompanyChoice("")}
                className={chipCls(companyChoice === "")}
              >
                {companyChoice === "" ? "✓ " : ""}
                不限企业
              </button>
              {visibleCompanies.map((c) => {
                const active = companyChoice === c.name;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCompanyChoice(c.name)}
                    className={chipCls(active)}
                  >
                    {active ? "✓ " : ""}
                    {c.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 目标岗位 JD */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="jd-input" className="text-xs font-semibold text-slate-800">
                目标岗位 JD <span className="font-normal text-slate-400">（选填，用于关键词召回加权）</span>
              </label>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {jobDescription.length} / 4000
                </span>
                {jobDescription.trim() ? (
                  <button
                    type="button"
                    onClick={() => setJobDescription("")}
                    className="cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  >
                    清空
                  </button>
                ) : null}
              </div>
            </div>
            <textarea
              id="jd-input"
              value={jobDescription}
              onChange={(e) => setJobDescription(e.target.value.slice(0, 4000))}
              rows={3}
              placeholder="粘贴目标岗位的职责与任职要求（JD），AI 将提取核心技术关键词并提高相关真题权重…"
              className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm leading-6 text-slate-800 placeholder-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
        </div>
      </section>

      {/* STEP 3 · 面试形式与题量（全流程与专项严格互斥；手动题量原地内联展开） */}
      <section id="step-3" className={`scroll-mt-6 p-5 md:p-6 ${s.sectionCard}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className={`${s.stepNum} ${step3Done ? s.stepNumDone : ""}`}>
              {step3Done ? <IconCheck className="h-4 w-4" /> : "03"}
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">面试形式与题量</h2>
                <SelectionBadge selected={step3Done} unselectedLabel="必选 · 未选择" selectedLabel="已选择" />
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                选择「全流程混合面」或「专项专场」，并在下方按需调整题量或进阶策略
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700"
          >
            <IconSliders className="h-3.5 w-3.5 text-blue-600" />
            进阶设置
            {customActive > 0 ? (
              <span className="rounded-full bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                {customActive}
              </span>
            ) : null}
          </button>
        </div>

        <div className="mt-5 space-y-5">
          {/* 3.1 面试形态（2 选 1） */}
          <div>
            <div className="mb-2.5 flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-800">面试形态</span>
              <SelectionBadge selected={mode !== null} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {MODES.map((m) => {
                const selected = mode === m.value;
                return (
                  <button
                    key={m.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setMode(m.value)}
                    className={`relative cursor-pointer rounded-xl border p-4 text-left transition-all ${
                      selected
                        ? "border-blue-600 bg-blue-50/70 ring-1 ring-blue-600/20"
                        : "border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/60"
                    }`}
                  >
                    {selected ? (
                      <span className="absolute right-3.5 top-3.5 flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-white">
                        <IconCheck className="h-3 w-3" />
                      </span>
                    ) : null}
                    <div className="flex items-start gap-3">
                      <div
                        className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition ${
                          selected ? "bg-blue-600 text-white" : "bg-blue-50 text-blue-600"
                        }`}
                      >
                        {m.icon}
                      </div>
                      <div className="min-w-0 pr-5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">{m.label}</span>
                          {m.value === "full" && selected && custom.skipCoding ? (
                            <Badge tone="sky">已跳过算法</Badge>
                          ) : null}
                        </div>
                        <div className="mt-1 text-xs leading-5 text-slate-500">{m.desc}</div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3.2 仅在选中「专项专场」时展开 3 个互斥专项模块，彻底不包含「全流程」 */}
          {mode === "specialized" ? (
            <div className="animate-fade-in rounded-xl border border-slate-200/85 bg-slate-50/65 p-4">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-800">专项考察模块</span>
                <SelectionBadge selected={specializedType !== null} />
                <span className="text-[11px] text-slate-500">请点选一个要集中突破的环节</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {SPECIALIZED_MODULES.map((t) => {
                  const selected = specializedType === t.value;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setSpecializedType(t.value)}
                      className={`relative cursor-pointer rounded-xl border p-3.5 text-left transition-all ${
                        selected
                          ? "border-blue-600 bg-white ring-1 ring-blue-600/25 shadow-xs"
                          : "border-slate-200 bg-white/90 hover:border-blue-300"
                      }`}
                    >
                      {selected ? (
                        <span className="absolute right-3 top-3 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-blue-600 text-white">
                          <IconCheck className="h-2.5 w-2.5" />
                        </span>
                      ) : null}
                      <div className={selected ? "text-blue-600" : "text-slate-500"}>{t.icon}</div>
                      <div className="mt-2 text-sm font-bold text-slate-900">{t.label}</div>
                      <div className="mt-0.5 text-xs leading-4 text-slate-500">{t.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* 3.3 题量控制（AI 自适应开关 + 关闭时原地内联调节，不再强跳弹窗） */}
          <div className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">AI 智能自适应题量</span>
                  <Badge tone={custom.adaptive ? "sky" : "zinc"}>
                    {custom.adaptive ? `自适应 · ${adaptiveRangeLabel}` : `手动 · ${custom.count} 轮`}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {custom.adaptive
                    ? "根据简历项目数量与技术复杂度自动定题，并动态调整追问深度。"
                    : "已切换为手动固定总轮次（含追问，主问题约占 60%～70%）。"}
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={custom.adaptive}
                aria-label="切换 AI 智能自适应题量"
                onClick={() => setCustom((prev) => ({ ...prev, adaptive: !prev.adaptive }))}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors ${
                  custom.adaptive ? "bg-blue-600" : "bg-slate-300"
                }`}
              >
                <span
                  className={`h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                    custom.adaptive ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            {!custom.adaptive ? (
              <div className="mt-3.5 border-t border-slate-200/80 pt-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_COUNTS.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        aria-pressed={custom.count === preset.value}
                        onClick={() => setCustom((prev) => ({ ...prev, count: preset.value }))}
                        className={chipCls(custom.count === preset.value)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <span className="text-xs font-semibold text-blue-700 tabular-nums">
                    上限 {custom.count} 轮
                  </span>
                </div>
                <div className="mt-3 flex items-center gap-3">
                  <span className="text-[11px] text-slate-400 tabular-nums">4 轮</span>
                  <input
                    type="range"
                    aria-label="手动总轮次上限"
                    min={4}
                    max={20}
                    value={custom.count}
                    onChange={(e) => setCustom((prev) => ({ ...prev, count: Number(e.target.value) }))}
                    className="flex-1 accent-blue-600"
                  />
                  <span className="text-[11px] text-slate-400 tabular-nums">20 轮</span>
                </div>
              </div>
            ) : null}
          </div>

          {/* 进阶设置已生效项回显 */}
          {advancedSummaryChips.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="font-medium text-slate-500">已启用的进阶设置：</span>
              {advancedSummaryChips.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="cursor-pointer rounded-full border border-blue-200 bg-blue-50/70 px-2.5 py-0.5 text-[11px] font-medium text-blue-700 transition hover:bg-blue-100/70"
                >
                  {chip}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </section>

      {/* STEP 4 · 简洁配置摘要与启动区 */}
      <section id="step-4" className={`scroll-mt-6 p-5 md:p-6 ${s.launchCard}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className={`${s.stepNum} ${allRequiredReady ? s.stepNumDone : ""}`}>04</span>
            <div>
              <h2 className="text-base font-bold text-slate-900">确认配置并开始</h2>
              <p className="text-xs text-slate-500">
                {allRequiredReady
                  ? "必选项已全部就绪，核对下方摘要后即可进入面试室。"
                  : "请先完成标红的必选项，即可开始本场模拟面试。"}
              </p>
            </div>
          </div>
          <SelectionBadge
            selected={allRequiredReady}
            unselectedLabel="必选项未完成"
            selectedLabel="已就绪"
          />
        </div>

        {/* 单行紧凑摘要条（点击可快速跳回对应步骤） */}
        <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => scrollToStep("step-1")}
            className={`cursor-pointer rounded-xl border px-3.5 py-2.5 text-left transition hover:border-blue-300 ${
              step1Done ? "border-slate-200/90 bg-white" : "border-red-200 bg-red-50/50"
            }`}
          >
            <div className="text-[11px] font-medium text-slate-400">面试简历</div>
            <div
              className={`mt-0.5 truncate text-xs font-semibold ${
                step1Done ? "text-slate-900" : "text-red-600"
              }`}
            >
              {step1Done && resumeName ? resumeName : "未选择（点击去选）"}
            </div>
          </button>

          <button
            type="button"
            onClick={() => scrollToStep("step-2")}
            className="cursor-pointer rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 text-left transition hover:border-blue-300"
          >
            <div className="text-[11px] font-medium text-slate-400">岗位与企业</div>
            <div className="mt-0.5 truncate text-xs font-semibold text-slate-900">
              {[roleSummary, companySummary, jobDescription.trim() ? "已附 JD" : ""]
                .filter(Boolean)
                .join(" · ") || "未定向（按简历综合）"}
            </div>
          </button>

          <button
            type="button"
            onClick={() => scrollToStep("step-3")}
            className={`cursor-pointer rounded-xl border px-3.5 py-2.5 text-left transition hover:border-blue-300 ${
              step3Done ? "border-slate-200/90 bg-white" : "border-red-200 bg-red-50/50"
            }`}
          >
            <div className="text-[11px] font-medium text-slate-400">面试形式</div>
            <div
              className={`mt-0.5 truncate text-xs font-semibold ${
                step3Done ? "text-slate-900" : "text-red-600"
              }`}
            >
              {step3Done
                ? mode === "full"
                  ? modeLabel
                  : `${modeLabel} · ${specializedLabel}`
                : mode === "specialized"
                  ? "未选专项模块（点击去选）"
                  : "未选择（点击去选）"}
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="cursor-pointer rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 text-left transition hover:border-blue-300"
          >
            <div className="text-[11px] font-medium text-slate-400">题量与去重</div>
            <div className="mt-0.5 truncate text-xs font-semibold text-slate-900">
              {custom.adaptive ? `AI 自适应（${adaptiveRangeLabel}）` : `手动 ${custom.count} 轮`}
              {" · "}
              {DEDUP_LABEL[custom.dedupScope]}
            </div>
          </button>
        </div>

        <div className="mt-5 flex flex-col items-center gap-2.5">
          <button
            type="button"
            onClick={() => void start()}
            disabled={creating || sampleBusy || !resumesLoaded || !!resumeListError}
            className={`${s.launchBtn} ${allRequiredReady ? s.launchBtnReady : s.launchBtnPending}`}
          >
            {allRequiredReady ? <IconSparkles className="h-4.5 w-4.5" /> : null}
            <span>{launchButtonLabel}</span>
            {!creating ? <IconArrowRight className="h-4.5 w-4.5" /> : null}
          </button>
          <p className="text-center text-[11px] text-slate-400">
            进入后将依次进行「自我介绍 → 分阶段深挖追问 → 逐题点评与能力报告」，支持中途随时暂停或退出。
          </p>
        </div>
      </section>

      <DefaultResumeModal
        open={sampleOpen}
        busy={sampleBusy}
        error={sampleError}
        startAfterConfirm={false}
        onConfirm={() => void confirmSample()}
        onUpload={() => {
          setSampleOpen(false);
          router.push("/resume/upload");
        }}
        onClose={() => setSampleOpen(false)}
      />

      <CustomSettingsModal
        open={settingsOpen}
        value={custom}
        mode={mode}
        onChange={setCustom}
        onClose={() => setSettingsOpen(false)}
      />

      {creating ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="正在定制本场面试"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 px-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md rounded-2xl border border-blue-100 bg-white p-6 shadow-2xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
              <IconSparkles className="h-3.5 w-3.5" />
              正在规划题单
            </div>
            <h3 className="mt-3 text-base font-bold text-slate-900">正在为你定制本场面试</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              正在检索图谱真题、生成项目追问链并组装专属题单，通常需要 1～3 分钟，请勿关闭页面。
            </p>
            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-600">
                <span>{planLabel}</span>
                <span className="tabular-nums text-blue-700">{planProgress}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-500"
                  style={{ width: `${Math.max(3, planProgress)}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function NewInterviewPage() {
  return (
    <Suspense>
      <NewInterviewForm />
    </Suspense>
  );
}
