from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.llm_usage import UserLlmSetting
from app.services.llm.client import OpenAiLlm
from app.services.llm.manager import resolve_llm_config


def build_user_llm(db: Session, user_id: int) -> OpenAiLlm:
    s = db.scalars(select(UserLlmSetting).where(UserLlmSetting.user_id == user_id)).first()
    if s is None:
        cfg = resolve_llm_config("deepseek", "deepseek-v4-flash", "", True)
        used_platform = True
    else:
        use_default = (
            bool(s.is_default)
            if s.provider == "custom"
            else bool(s.is_default or not s.api_key_encrypted)
        )
        cfg = resolve_llm_config(
            s.provider,
            s.model,
            s.api_key_encrypted or "",
            use_default,
            custom_base_url=s.custom_base_url or "",
            custom_model=s.custom_model or "",
        )
        used_platform = use_default

    if not cfg.get("api_key") and cfg.get("provider") != "custom":
        raise HTTPException(
            status_code=400,
            detail="请在「模型设置」中配置 API Key 或选择本地兼容模型，再重试",
        )
    return OpenAiLlm(
        provider=cfg["provider"],
        model=cfg["model"],
        base_url=cfg["base_url"],
        api_key=cfg["api_key"],
        input_price_per_m=cfg["input_price_per_m"],
        output_price_per_m=cfg["output_price_per_m"],
        used_platform_key=used_platform,
    )
