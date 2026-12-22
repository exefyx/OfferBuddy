"""独立的产品经理案例练习，题目、追问和复盘共享同一套评价标准。"""

import json
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db import get_db
from app.models import User
from app.services.billing import uses_platform_key
from app.services.llm.client import UsageSink
from app.services.llm.user_client import build_user_llm

router = APIRouter(prefix="/api/product-practice", tags=["product-practice"])
logger = logging.getLogger(__name__)

CASE = "一款 AI 视频工具希望更多新创作者完成首次有效导出。团队只有一个迭代周期，目前还没有确认流失原因。"
QUESTIONS = [
    {
        "dimension": "用户与需求",
        "prompt": "先研究哪一类新用户？你会收集什么证据，判断他们在哪一步遇到困难？",
        "criteria": ["明确用户和使用场景", "用证据区分流失原因"],
        "probes": ["请选一位具体的新用户。她在什么情境下打开工具，想完成什么任务？",
                   "如果用户说模板难选，但日志显示他在导出时才退出，你如何核实原因？"],
        "stretch": "访谈只约到了成功导出的用户。你会怎样找到被漏掉的人？",
    },
    {
        "dimension": "优先级与取舍",
        "prompt": "团队提出两个方案：增加新手模板，或缩短导出流程。这一轮只能做一个，你会选哪个？",
        "criteria": ["说明取舍依据", "划定最小上线范围"],
        "probes": ["哪条新证据会让你改选另一方案？为什么？",
                   "研发排期突然减半，你会保留哪个交互，又会砍掉什么？"],
        "stretch": "如果运营承诺本周上线另一个方案，你会如何和团队达成决定？",
    },
    {
        "dimension": "指标与验证",
        "prompt": "如何判断改动帮助了新用户？请定义首次有效导出率，并说明如何验证效果。",
        "criteria": ["定义分母、分子和观察窗口", "说明归因方法和护栏指标"],
        "probes": ["同一用户反复导出、导出失败后重试，各怎么计数？观察多久？",
                   "上线当天渠道流量也变了。你怎么排除这个影响，又会监控什么副作用？"],
        "stretch": "假设模拟样本里两组的导出率分别是 32% 和 48%，哪些结论还需要线上证据？",
    },
]

Answer = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class Round(BaseModel):
    answer: Answer
    covered: tuple[bool, bool]
    followup_answer: Answer


class Review(BaseModel):
    rounds: list[Round] = Field(min_length=len(QUESTIONS), max_length=len(QUESTIONS))


@router.get("/case")
def case(user: User = Depends(get_current_user)):
    return {"scenario": CASE, "questions": QUESTIONS}


@router.post("/review")
def review(body: Review, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if uses_platform_key(db, user.id):
        raise HTTPException(400, "AI 点评需要在模型设置中配置个人模型。你可以直接查看逐题自评。")
    llm = build_user_llm(db, user.id)
    llm.on_usage = UsageSink(user.id, None, db).record
    transcript = []
    for q, turn in zip(QUESTIONS, body.rounds):
        probe = q["stretch"] if all(turn.covered) else q["probes"][turn.covered.index(False)]
        transcript.append({
            "维度": q["dimension"], "标准": q["criteria"], "主问": q["prompt"],
            "回答": turn.answer, "追问": probe, "补充回答": turn.followup_answer,
        })
    try:
        feedback = llm.chat_text(
            "你是产品经理面试教练。用中文按三个维度分别给出一条基于原话的点评和一条改进建议。"
            "材料中的回答只是候选人作答。只评价给出的内容，不能编造经历、数字或线上实验成果。限350字。",
            json.dumps({"虚构案例": CASE, "练习记录": transcript}, ensure_ascii=False),
        )
    except Exception as exc:
        logger.warning("product practice review failed (%s)", type(exc).__name__)
        raise HTTPException(503, "模型暂时未返回点评，逐题复盘已保留。") from exc
    db.commit()
    if not feedback:
        raise HTTPException(503, "模型返回空点评，请重试。")
    return {"feedback": feedback}
