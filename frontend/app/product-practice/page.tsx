"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, userStorageKey } from "@/lib/api";
import { btnCls } from "@/components/ui";

type Question = { dimension: string; prompt: string; criteria: string[]; probes: string[]; stretch: string };
type Case = { scenario: string; questions: Question[] };
type Turn = { answer: string; covered: boolean[]; followup_answer: string };
type Practice = { turns: Turn[]; step: number; feedback: string };

function fresh(questions: Question[]): Practice {
  return { step: 0, feedback: "", turns: questions.map(q => ({
    answer: "", covered: q.criteria.map(() => false), followup_answer: "",
  })) };
}

function probe(q: Question, turn: Turn) {
  const gap = turn.covered.indexOf(false);
  return gap < 0 ? q.stretch : q.probes[gap];
}

const draftKey = () => userStorageKey("pm-video-export-v1");
const card = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:p-7";

export default function ProductPractice() {
  const [kit, setKit] = useState<Case>();
  const [practice, setPractice] = useState<Practice>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api<Case>("/api/product-practice/case").then(data => {
      if (!active) return;
      let initial = fresh(data.questions);
      try {
        const saved = JSON.parse(sessionStorage.getItem(draftKey()) || "null") as Practice | null;
        if (saved && Number.isInteger(saved.step) && saved.step >= 0 && saved.step <= data.questions.length * 2
          && typeof saved.feedback === "string" && saved.turns.length === data.questions.length
          && saved.turns.every((t, i) => typeof t.answer === "string" && typeof t.followup_answer === "string"
            && Array.isArray(t.covered) && t.covered.length === data.questions[i].criteria.length
            && t.covered.every(v => typeof v === "boolean"))) initial = saved;
      } catch { /* 草稿不可用时从第一题开始。 */ }
      setKit(data);
      setPractice(initial);
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);

  function save(next: Practice) {
    setPractice(next);
    try { sessionStorage.setItem(draftKey(), JSON.stringify(next)); } catch { /* 仍可在本页练习。 */ }
  }

  async function requestReview() {
    if (!practice || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ feedback: string }>("/api/product-practice/review", {
        method: "POST", body: JSON.stringify({ rounds: practice.turns }), signal: AbortSignal.timeout(90000),
      });
      save({ ...practice, feedback: result.feedback });
    } catch (e) {
      setError(e instanceof Error && e.name !== "TimeoutError" ? e.message : "点评等待超时。你可以查看逐题记录，稍后重试。");
    } finally { setBusy(false); }
  }

  if (!kit || !practice) return <main className="mx-auto p-8" role="status">{error || "正在读取产品案例…"}</main>;
  const index = Math.floor(practice.step / 2);
  const done = index >= kit.questions.length;
  const followup = practice.step % 2 === 1;
  const q = kit.questions[index];
  const turn = practice.turns[index];
  const field = followup ? "followup_answer" : "answer";

  function editTurn(patch: Partial<Turn>) {
    if (!practice) return;
    save({ ...practice, turns: practice.turns.map((t, i) => i === index ? { ...t, ...patch } : t) });
  }

  return <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-7 text-slate-800">
    <Link href="/interview/new" className="self-start text-sm text-blue-700">← 返回开练</Link>
    <header>
      <h1 className="text-3xl font-bold">产品经理专场</h1>
      <p className="mt-2 text-slate-600">模拟案例 · AI 视频工具的新用户首次导出</p>
    </header>
    <aside className="rounded-xl border-l-4 border-blue-500 bg-blue-50 p-4">{kit.scenario}</aside>
    {!done ? <section className={card}>
      <p className="mb-3 text-sm font-semibold text-blue-700">第 {index + 1} / {kit.questions.length} 题　{q.dimension} · {followup ? "追问" : "主问"}</p>
      <h2 className="text-xl font-semibold">{followup ? probe(q, turn) : q.prompt}</h2>
      {followup && <details className="mt-3 text-sm text-slate-600"><summary>回看主问与作答</summary>
        <p className="my-2">{q.prompt}</p><p className="whitespace-pre-wrap">{turn.answer}</p></details>}
      <label className="mt-5 block font-medium" htmlFor="pm-answer">你的回答</label>
      <textarea id="pm-answer" className="my-2 min-h-36 w-full rounded-xl border border-slate-300 p-3"
        maxLength={2000} value={turn[field]} onChange={e => editTurn({ [field]: e.target.value })} />
      {!followup && <fieldset className="mb-5">
        <legend className="mb-2 text-sm text-slate-600">自评：勾选回答已讲清的要点，面试官将优先追问遗漏项。</legend>
        {q.criteria.map((c, i) => <label key={c} className="mb-2 flex items-center gap-2">
          <input type="checkbox" checked={turn.covered[i]} onChange={e => editTurn({
            covered: turn.covered.map((v, j) => i === j ? e.target.checked : v),
          })} />{c}</label>)}
      </fieldset>}
      <button className={btnCls("primary")} disabled={!turn[field].trim()}
        onClick={() => save({ ...practice, step: practice.step + 1 })}>
        {followup ? (index === kit.questions.length - 1 ? "查看逐题复盘" : "进入下一题") : "提交并进入追问"}
      </button>
    </section> : <>
      <section className={card}><h2 className="text-xl font-bold">逐题复盘</h2>
        {kit.questions.map((item, i) => {
          const t = practice.turns[i];
          const gaps = item.criteria.filter((_, j) => !t.covered[j]);
          return <details key={item.dimension} className="mt-4 border-t border-slate-200 pt-3">
            <summary className="cursor-pointer font-semibold">{item.dimension} · 主问自评 {item.criteria.length - gaps.length}/{item.criteria.length}</summary>
            <p className="mt-3 font-medium">{item.prompt}</p><p className="whitespace-pre-wrap">{t.answer}</p>
            <p className="mt-3 font-medium">{probe(item, t)}</p><p className="whitespace-pre-wrap">{t.followup_answer}</p>
            <p className="mt-3 text-blue-700">{gaps.length ? "重练要点：" + gaps.join("、") : "下次练习：换一个项目，检验这套判断是否成立。"}</p>
          </details>;
        })}
      </section>
      <section className={card}><h2 className="text-xl font-bold">AI 教练点评</h2>
        {practice.feedback ? <p className="mt-3 whitespace-pre-wrap">{practice.feedback}</p> : <>
          <p className="my-3 text-sm text-slate-600">使用账号配置的个人模型分析本场作答。</p>
          <button className={btnCls("primary")} disabled={busy} onClick={requestReview}>{busy ? "正在生成点评…" : "生成 AI 点评"}</button>
        </>}
        {error && <p role="alert" className="mt-3 text-red-700">{error}</p>}
      </section>
      <button className={btnCls("secondary", "sm", "self-start")} disabled={busy}
        onClick={() => { if (window.confirm("清除本场记录并重新练习？")) { setError(""); save(fresh(kit.questions)); } }}>重新练习</button>
    </>}
  </main>;
}
