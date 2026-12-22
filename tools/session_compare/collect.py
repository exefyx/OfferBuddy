"""Read two sessions inside the local backend container; emit metrics only."""

import json
import math
import sys

from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import InterviewSession, LLMUsage
from app.services.admin_trace_service import AdminTraceService


def duration(value):
    if type(value) in (int, float) and math.isfinite(value) and value >= 0:
        return value
    return None


def collect(db, sid):
    session = db.execute(select(
        InterviewSession.user_id, InterviewSession.status, InterviewSession.question_count
    ).where(InterviewSession.id == sid)).one_or_none()
    if session is None:
        raise SystemExit(f"会话 #{sid} 不存在")

    usage = db.execute(select(
        LLMUsage.model, func.count(), func.sum(LLMUsage.input_tokens),
        func.sum(LLMUsage.output_tokens), func.sum(LLMUsage.cost_yuan)
    ).where(LLMUsage.session_id == sid, LLMUsage.user_id == session.user_id)
        .group_by(LLMUsage.model).order_by(LLMUsage.model)).all()
    trace = AdminTraceService(db).trace(sid)
    create = trace["create_trace"] or {}
    events = []
    for row in trace["engine_trace"]:
        ms = duration(row.get("duration_ms"))
        if isinstance(row.get("node"), str) and ms is not None:
            events.append({"node": row["node"], "ms": ms, "outcome": row.get("outcome", "")})
    return {
        "id": sid, "status": session.status, "budget": session.question_count,
        "models": [r[0] for r in usage], "calls": sum(r[1] for r in usage),
        "input": sum(r[2] for r in usage), "output": sum(r[3] for r in usage),
        "cost": sum(r[4] for r in usage), "prepare": duration(create.get("total_s")),
        "events": events,
    }


if __name__ == "__main__":
    with SessionLocal() as db:
        print(json.dumps([collect(db, int(arg)) for arg in sys.argv[1:]], allow_nan=False))
