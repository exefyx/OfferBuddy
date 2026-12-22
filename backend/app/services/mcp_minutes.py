"""钉钉闪记 / QwenNote MCP 客户端、OAuth 2.0 PKCE 授权与实战面试 AI 复盘服务。"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models.minutes import UserMinutesSetting
from app.services.llm.manager import decrypt_key, encrypt_key
from app.services.llm.user_client import build_user_llm

log = logging.getLogger("app.minutes_mcp")

DEFAULT_MCP_URL = "https://minutes.qwennote.cn/mcp"
MCP_PROTOCOL_VERSION = "2025-03-26"

# 内存态 PKCE 授权会话（10 分钟过期）
_OAUTH_PENDING: dict[str, dict[str, Any]] = {}
_OAUTH_TTL_SECONDS = 600


def normalize_mcp_url(raw: str | None) -> str:
    value = str(raw or "").strip() or DEFAULT_MCP_URL
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise HTTPException(status_code=400, detail="MCP 服务地址必须是合法的 http:// 或 https:// 链接")
    if parsed.username or parsed.password:
        raise HTTPException(status_code=400, detail="MCP 地址中请勿包含账号密码")
    return value.rstrip("/")


def _cleanup_oauth_pending() -> None:
    now = time.time()
    expired = [k for k, v in _OAUTH_PENDING.items() if now - v.get("created_at", 0) > _OAUTH_TTL_SECONDS]
    for k in expired:
        _OAUTH_PENDING.pop(k, None)


def discover_oauth_metadata(mcp_url: str) -> dict[str, Any]:
    """按 RFC 9728 + RFC 8414 自动发现 MCP Server 的 OAuth 授权元数据。"""
    parsed = urlsplit(mcp_url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    path = parsed.path or ""

    auth_server = origin
    resource_meta: dict[str, Any] = {}
    with httpx.Client(timeout=12, follow_redirects=True) as client:
        for candidate in (
            f"{origin}/.well-known/oauth-protected-resource{path}",
            f"{origin}/.well-known/oauth-protected-resource",
        ):
            try:
                r = client.get(candidate, headers={"Accept": "application/json"})
                if r.status_code == 200:
                    resource_meta = r.json()
                    servers = resource_meta.get("authorization_servers") or []
                    if servers:
                        auth_server = str(servers[0]).rstrip("/")
                    break
            except Exception:
                continue

        meta_url = f"{auth_server}/.well-known/oauth-authorization-server"
        try:
            r2 = client.get(meta_url, headers={"Accept": "application/json"})
            if r2.status_code != 200:
                raise HTTPException(
                    status_code=502,
                    detail=f"该 MCP 服务未返回标准 OAuth 元数据（HTTP {r2.status_code}），可改用手动 Bearer Token 配置",
                )
            auth_meta = r2.json()
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"连接 MCP OAuth 元数据失败：{exc}") from exc

    return {
        "resource_metadata": resource_meta,
        "authorization_server": auth_server,
        "authorization_endpoint": auth_meta.get("authorization_endpoint", ""),
        "token_endpoint": auth_meta.get("token_endpoint", ""),
        "registration_endpoint": auth_meta.get("registration_endpoint", ""),
        "scopes_supported": auth_meta.get("scopes_supported") or resource_meta.get("scopes_supported") or [],
    }


def _register_dynamic_client(registration_endpoint: str, redirect_uri: str) -> str:
    payload = {
        "client_name": "OfferBuddy AI Interview Coach",
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    }
    try:
        with httpx.Client(timeout=12) as client:
            r = client.post(
                registration_endpoint,
                json=payload,
                headers={"Content-Type": "application/json", "Accept": "application/json"},
            )
            if r.status_code not in (200, 201):
                raise HTTPException(
                    status_code=502,
                    detail=f"MCP 动态客户端注册失败（HTTP {r.status_code}）：{r.text[:200]}",
                )
            data = r.json()
            client_id = str(data.get("client_id") or "").strip()
            if not client_id:
                raise HTTPException(status_code=502, detail="MCP 动态注册未返回 client_id")
            return client_id
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"MCP 动态客户端注册异常：{exc}") from exc


def start_mcp_oauth(
    db: Session,
    user_id: int,
    mcp_url: str,
    redirect_uri: str,
) -> dict[str, Any]:
    """发起标准 OAuth 2.0 + PKCE (S256) 授权流程，返回跳转 URL。"""
    _cleanup_oauth_pending()
    clean_url = normalize_mcp_url(mcp_url)
    meta = discover_oauth_metadata(clean_url)
    auth_endpoint = str(meta.get("authorization_endpoint") or "").strip()
    token_endpoint = str(meta.get("token_endpoint") or "").strip()
    reg_endpoint = str(meta.get("registration_endpoint") or "").strip()
    if not auth_endpoint or not token_endpoint:
        raise HTTPException(status_code=502, detail="MCP OAuth 元数据缺少授权或令牌端点")

    row = get_or_create_minutes_setting(db, user_id)
    row.mcp_url = clean_url
    row.oauth_token_endpoint = token_endpoint

    client_id = (row.oauth_client_id or "").strip()
    if not client_id:
        if not reg_endpoint:
            raise HTTPException(status_code=400, detail="该 MCP 服务不支持动态注册，请改用手动 Bearer Token")
        client_id = _register_dynamic_client(reg_endpoint, redirect_uri)
        row.oauth_client_id = client_id
    db.commit()

    code_verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    code_challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    state = secrets.token_urlsafe(24)

    scopes = [s for s in (meta.get("scopes_supported") or []) if isinstance(s, str)]
    scope_str = " ".join(scopes) if scopes else "qwennote:read qwennote:write"

    _OAUTH_PENDING[state] = {
        "user_id": user_id,
        "mcp_url": clean_url,
        "redirect_uri": redirect_uri,
        "token_endpoint": token_endpoint,
        "client_id": client_id,
        "code_verifier": code_verifier,
        "created_at": time.time(),
    }

    query = urlencode({
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "scope": scope_str,
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "resource": clean_url,
    })
    return {
        "authorize_url": f"{auth_endpoint}?{query}",
        "scopes": scopes,
        "mcp_url": clean_url,
    }


def complete_mcp_oauth(db: Session, code: str, state: str) -> tuple[int, str]:
    """处理 OAuth 回调：用 code + PKCE verifier 换取 access_token / refresh_token 并加密保存。"""
    _cleanup_oauth_pending()
    pending = _OAUTH_PENDING.pop(state, None)
    if not pending:
        raise HTTPException(status_code=400, detail="授权会话已过期或无效，请重新发起授权")

    form = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": pending["redirect_uri"],
        "client_id": pending["client_id"],
        "code_verifier": pending["code_verifier"],
        "resource": pending["mcp_url"],
    }
    try:
        with httpx.Client(timeout=15) as client:
            r = client.post(
                pending["token_endpoint"],
                data=form,
                headers={"Accept": "application/json"},
            )
            if r.status_code != 200:
                raise HTTPException(
                    status_code=502,
                    detail=f"换取 MCP 访问令牌失败（HTTP {r.status_code}）：{r.text[:240]}",
                )
            token_data = r.json()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"换取 MCP 令牌网络异常：{exc}") from exc

    access_token = str(token_data.get("access_token") or "").strip()
    refresh_token = str(token_data.get("refresh_token") or "").strip()
    expires_in = token_data.get("expires_in")
    if not access_token:
        raise HTTPException(status_code=502, detail="OAuth 返回中缺少 access_token")

    row = get_or_create_minutes_setting(db, pending["user_id"])
    row.mcp_url = pending["mcp_url"]
    row.auth_mode = "oauth"
    row.access_token_encrypted = encrypt_key(access_token)
    if refresh_token:
        row.refresh_token_encrypted = encrypt_key(refresh_token)
    row.oauth_client_id = pending["client_id"]
    row.oauth_token_endpoint = pending["token_endpoint"]
    if expires_in:
        try:
            row.token_expires_at = datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))
        except (TypeError, ValueError):
            row.token_expires_at = None
    row.last_status = "connected"
    row.last_error = ""
    row.updated_at = datetime.now(timezone.utc)
    db.commit()

    # 尝试顺手拉取工具列表缓存
    try:
        info = mcp_initialize_and_list_tools(row.mcp_url, access_token, _parse_custom_headers(row.custom_headers_json))
        row.tools_cache_json = json.dumps(info.get("tools") or [], ensure_ascii=False)
        row.last_tested_at = datetime.now(timezone.utc)
        db.commit()
    except Exception as exc:
        log.warning("MCP post-oauth tools/list failed: %s", exc)

    return int(pending["user_id"]), row.mcp_url


def get_or_create_minutes_setting(db: Session, user_id: int) -> UserMinutesSetting:
    row = db.scalars(
        select(UserMinutesSetting).where(UserMinutesSetting.user_id == user_id)
    ).first()
    if row is None:
        row = UserMinutesSetting(
            user_id=user_id,
            mcp_url=getattr(settings, "minutes_mcp_url", DEFAULT_MCP_URL) or DEFAULT_MCP_URL,
        )
        db.add(row)
        db.flush()
    return row


def _parse_custom_headers(raw: str | None) -> dict[str, str]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return {str(k).strip(): str(v).strip() for k, v in parsed.items() if str(k).strip()}
    except Exception:
        pass
    return {}


def _resolve_valid_access_token(db: Session, row: UserMinutesSetting) -> str:
    token = decrypt_key(row.access_token_encrypted) if row.access_token_encrypted else ""
    if not token:
        return ""
    # 检查是否需要通过 refresh_token 自动续期
    if row.auth_mode == "oauth" and row.token_expires_at and row.refresh_token_encrypted and row.oauth_token_endpoint:
        exp = row.token_expires_at
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) + timedelta(seconds=60) >= exp:
            try:
                refresh_token = decrypt_key(row.refresh_token_encrypted)
                with httpx.Client(timeout=12) as client:
                    r = client.post(
                        row.oauth_token_endpoint,
                        data={
                            "grant_type": "refresh_token",
                            "refresh_token": refresh_token,
                            "client_id": row.oauth_client_id,
                            "resource": row.mcp_url,
                        },
                        headers={"Accept": "application/json"},
                    )
                if r.status_code == 200:
                    data = r.json()
                    new_access = str(data.get("access_token") or "").strip()
                    if new_access:
                        token = new_access
                        row.access_token_encrypted = encrypt_key(new_access)
                        if data.get("refresh_token"):
                            row.refresh_token_encrypted = encrypt_key(str(data["refresh_token"]))
                        if data.get("expires_in"):
                            row.token_expires_at = datetime.now(timezone.utc) + timedelta(seconds=int(data["expires_in"]))
                        row.updated_at = datetime.now(timezone.utc)
                        db.commit()
            except Exception as exc:
                log.warning("MCP token refresh failed: %s", exc)
    return token


def _parse_mcp_response(resp: httpx.Response) -> dict[str, Any]:
    ct = (resp.headers.get("content-type") or "").lower()
    if "text/event-stream" in ct:
        last_json: dict[str, Any] | None = None
        for line in resp.text.splitlines():
            line = line.strip()
            if line.startswith("data:"):
                chunk = line[5:].strip()
                if not chunk or chunk == "[DONE]":
                    continue
                try:
                    obj = json.loads(chunk)
                    if isinstance(obj, dict):
                        last_json = obj
                except json.JSONDecodeError:
                    continue
        if last_json is not None:
            return last_json
        raise HTTPException(status_code=502, detail="MCP SSE 响应中未解析到合法 JSON-RPC 消息")
    if not resp.text.strip():
        return {}
    try:
        data = resp.json()
        return data if isinstance(data, dict) else {"result": data}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"MCP 返回非 JSON 内容：{resp.text[:200]}") from exc


def _mcp_post(
    client: httpx.Client,
    mcp_url: str,
    token: str,
    payload: dict[str, Any],
    *,
    session_id: str | None = None,
    extra_headers: dict[str, str] | None = None,
) -> tuple[dict[str, Any], str | None]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    }
    if extra_headers:
        for k, v in extra_headers.items():
            if k.lower() not in {"host", "content-length"}:
                headers[k] = v
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if session_id:
        headers["Mcp-Session-Id"] = session_id

    resp = client.post(mcp_url, json=payload, headers=headers)
    if resp.status_code == 401:
        raise HTTPException(
            status_code=401,
            detail="钉钉闪记 MCP 需要有效授权（401 Unauthorized），请先点击「一键授权登录」或填写有效 Bearer Token",
        )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=502,
            detail=f"MCP 请求失败（HTTP {resp.status_code}）：{resp.text[:240]}",
        )
    new_session_id = resp.headers.get("mcp-session-id") or resp.headers.get("Mcp-Session-Id") or session_id
    parsed = _parse_mcp_response(resp)
    if isinstance(parsed.get("error"), dict):
        err = parsed["error"]
        raise HTTPException(
            status_code=502,
            detail=f"MCP 错误 ({err.get('code', '')}): {err.get('message', '未知错误')}",
        )
    return parsed, new_session_id


def mcp_initialize_and_list_tools(
    mcp_url: str,
    token: str,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    """执行完整 MCP Streamable HTTP 握手并拉取 tools/list。"""
    clean_url = normalize_mcp_url(mcp_url)
    with httpx.Client(timeout=20, follow_redirects=True) as client:
        init_res, sid = _mcp_post(
            client,
            clean_url,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "OfferBuddy", "version": "1.0.0"},
                },
            },
            extra_headers=extra_headers,
        )
        # 通知初始化完成（部分服务返回 202 空体）
        try:
            _mcp_post(
                client,
                clean_url,
                token,
                {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
                session_id=sid,
                extra_headers=extra_headers,
            )
        except Exception:
            pass

        tools_res, _ = _mcp_post(
            client,
            clean_url,
            token,
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            session_id=sid,
            extra_headers=extra_headers,
        )

    init_result = init_res.get("result") or {}
    tools_result = tools_res.get("result") or {}
    raw_tools = tools_result.get("tools") or []
    tools = [
        {
            "name": str(t.get("name") or ""),
            "description": str(t.get("description") or ""),
            "inputSchema": t.get("inputSchema") or {},
        }
        for t in raw_tools
        if isinstance(t, dict) and t.get("name")
    ]
    return {
        "protocol_version": init_result.get("protocolVersion") or MCP_PROTOCOL_VERSION,
        "server_info": init_result.get("serverInfo") or {},
        "tools": tools,
    }


def mcp_call_tool(
    db: Session,
    user_id: int,
    tool_name: str,
    arguments: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """调用已连接 MCP Server 的指定 Tool，返回标准化文本和原始结果。"""
    row = get_or_create_minutes_setting(db, user_id)
    token = _resolve_valid_access_token(db, row)
    if not token:
        raise HTTPException(status_code=401, detail="尚未授权连接钉钉闪记 MCP，请先在配置中完成授权或填写 Token")
    extra_headers = _parse_custom_headers(row.custom_headers_json)
    clean_url = normalize_mcp_url(row.mcp_url)

    with httpx.Client(timeout=35, follow_redirects=True) as client:
        _, sid = _mcp_post(
            client,
            clean_url,
            token,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "OfferBuddy", "version": "1.0.0"},
                },
            },
            extra_headers=extra_headers,
        )
        try:
            _mcp_post(
                client,
                clean_url,
                token,
                {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
                session_id=sid,
                extra_headers=extra_headers,
            )
        except Exception:
            pass

        call_res, _ = _mcp_post(
            client,
            clean_url,
            token,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": arguments or {}},
            },
            session_id=sid,
            extra_headers=extra_headers,
        )

    result = call_res.get("result") or {}
    content_blocks = result.get("content") or []
    texts: list[str] = []
    for block in content_blocks:
        if isinstance(block, dict):
            if block.get("type") == "text" and block.get("text"):
                texts.append(str(block["text"]))
            else:
                texts.append(json.dumps(block, ensure_ascii=False))
        elif isinstance(block, str):
            texts.append(block)
    return {
        "tool_name": tool_name,
        "text": "\n\n".join(texts).strip(),
        "is_error": bool(result.get("isError")),
        "raw": result,
    }


_ANALYSIS_SYSTEM_PROMPT = """你是 OfferBuddy 资深技术面试教练与实战复盘专家。
用户提供了一段真实技术面试的录音转写文本（或来自钉钉闪记 / QwenNote 的会议纪要与转写稿）。
请你站在大厂资深面试官 + 职业辅导教练的双重视角，对这场实战面试做深度、务实、可直接落地的结构化复盘分析。

严格只返回一个合法 JSON 对象，字段必须完整且符合如下结构：
{
  "overall_score": 0到100的整数,
  "grade": "S" | "A" | "B" | "C" | "D",
  "summary": "2-4句话的整体复盘总结，点出核心表现与最大提分杠杆",
  "interviewer_style": "简述本场面试官的考察风格与重点关注方向",
  "dimensions": [
    {"name": "技术深度", "score": 0到100整数, "comment": "简要点评"},
    {"name": "项目表达", "score": 0到100整数, "comment": "简要点评"},
    {"name": "逻辑结构", "score": 0到100整数, "comment": "简要点评"},
    {"name": "追问应对", "score": 0到100整数, "comment": "简要点评"},
    {"name": "岗位匹配", "score": 0到100整数, "comment": "简要点评"}
  ],
  "qa_items": [
    {
      "index": 1,
      "question": "还原面试官提出的核心问题（若转写口语化则提炼清晰）",
      "topic": "所属考察模块（如：项目架构/Redis/并发/算法/系统设计/HR行为面）",
      "candidate_answer_summary": "概括候选人实际回答了哪些要点",
      "score": 0到100整数,
      "strengths": ["回答中做得好的点"],
      "issues": ["暴露出的漏洞、模糊点或漏答的关键细节"],
      "better_answer": "给出可直接背诵/套用的高分重构回答示范（结构化、有量化指标或底层原理）"
    }
  ],
  "highlights": ["本场表现突出的亮点（2-4条）"],
  "gaps": ["急需补齐的核心短板与风险点（2-4条）"],
  "followup_risks": ["下轮面试极可能继续深挖的3个连环追问"],
  "next_actions": [
    {"title": "行动项标题", "detail": "具体怎么补齐/怎么练", "focus_topic": "关键词"}
  ]
}
注意：
1. 若转写稿较短或只有片段，也务必忠实基于已有内容提取真实问答，不要凭空捏造候选人没说过的话，并在 summary 中提示可补充更完整转写。
2. 所有评分客观有区分度，点评犀利但具有建设性。
3. 严禁输出 Markdown 代码块标记或额外说明文字，直接输出纯 JSON。"""


def analyze_interview_transcript(
    db: Session,
    user_id: int,
    *,
    transcript: str,
    title: str = "",
    company: str = "",
    target_role: str = "",
    interview_round: str = "",
) -> dict[str, Any]:
    text = (transcript or "").strip()
    if len(text) < 20:
        raise HTTPException(status_code=400, detail="转写文本内容过短（至少需要 20 个字），请先转写音频或补充对话内容")

    llm = build_user_llm(db, user_id)
    meta_lines = []
    if title:
        meta_lines.append(f"面试标题：{title}")
    if company:
        meta_lines.append(f"目标公司：{company}")
    if target_role:
        meta_lines.append(f"应聘岗位：{target_role}")
    if interview_round:
        meta_lines.append(f"面试轮次：{interview_round}")
    meta_block = "\n".join(meta_lines) if meta_lines else "（未填写元信息）"

    # 防止超长转写超上下文，截断到 24000 字符
    clipped = text[:24000]
    user_prompt = (
        f"【面试背景】\n{meta_block}\n\n"
        f"【实战面试录音转写 / 闪记内容】\n{clipped}\n\n"
        "请输出严格符合 JSON 结构的实战面试深度复盘报告。"
    )
    result = llm.chat_json(_ANALYSIS_SYSTEM_PROMPT, user_prompt)
    if not isinstance(result, dict):
        raise HTTPException(status_code=502, detail="AI 复盘返回格式异常，请重试")
    return result
