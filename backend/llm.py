"""
LLM provider abstraction — swap models by changing env vars only:

    GROQ_API_KEY=gsk_...          → free Groq cloud AI (nothing else needed)
    LLM_PROVIDER=openai  OPENAI_API_KEY=sk-...
    LLM_PROVIDER=ollama                            (fully local)

Groq speaks the OpenAI wire protocol, so it is reached through
langchain_openai.ChatOpenAI with base_url pointed at Groq — one client
library, no extra dependency.

Everything else in the codebase just calls get_chat_model() and never cares
which provider is behind it.
"""
from functools import lru_cache

from config import settings

GROQ_BASE_URL = "https://api.groq.com/openai/v1"
GROQ_FALLBACK_MODEL = "llama-3.1-8b-instant"


class MissingAPIKeyError(RuntimeError):
    """Raised when the selected provider has no API key configured."""


def _groq_chat(model: str, temperature: float, max_tokens: int):
    """Groq through the OpenAI-compatible client."""
    from langchain_openai import ChatOpenAI

    if not settings.groq_api_key:
        raise MissingAPIKeyError(
            "LLM_PROVIDER=groq but GROQ_API_KEY is empty. Get a free key at "
            "https://console.groq.com/keys and put it in backend/.env, or set "
            "LLM_PROVIDER=ollama to run fully local."
        )

    return ChatOpenAI(
        model=model,
        api_key=settings.groq_api_key,
        base_url=GROQ_BASE_URL,
        temperature=temperature,
        max_tokens=max_tokens,
        timeout=30,
        max_retries=2,
    )


@lru_cache(maxsize=8)
def get_chat_model(temperature: float = 0.2, max_tokens: int = 300):
    """Primary chat model for the configured provider."""
    if settings.llm_provider == "groq":
        return _groq_chat(settings.groq_model, temperature, max_tokens)

    if settings.llm_provider == "openai":
        from langchain_openai import ChatOpenAI

        if not settings.openai_api_key:
            raise MissingAPIKeyError(
                "LLM_PROVIDER=openai but OPENAI_API_KEY is empty. Set it in "
                "backend/.env, or set GROQ_API_KEY to use the free Groq tier."
            )

        return ChatOpenAI(
            model=settings.openai_model,
            api_key=settings.openai_api_key,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=30,
        )

    from langchain_ollama import ChatOllama

    return ChatOllama(
        model=settings.ollama_model,
        base_url=settings.ollama_host,
        temperature=temperature,
        num_predict=max_tokens,
    )


@lru_cache(maxsize=8)
def get_fallback_chat_model(temperature: float = 0.2, max_tokens: int = 300):
    """Secondary model used when the primary one is unavailable/overloaded."""
    if settings.llm_provider == "groq":
        if not settings.groq_api_key or settings.groq_model == GROQ_FALLBACK_MODEL:
            return None
        return _groq_chat(GROQ_FALLBACK_MODEL, temperature, max_tokens)

    if settings.llm_provider == "openai":
        return None  # OpenAI has no local fallback

    from langchain_ollama import ChatOllama

    return ChatOllama(
        model=settings.ollama_fallback_model,
        base_url=settings.ollama_host,
        temperature=temperature,
        num_predict=max_tokens,
    )


def llm_info() -> dict:
    """Provider summary for /health — never leaks the API key itself."""
    if settings.llm_provider == "groq":
        return {
            "provider": "groq",
            "model": settings.groq_model,
            "fallback": GROQ_FALLBACK_MODEL,
            "base_url": GROQ_BASE_URL,
            "key_configured": bool(settings.groq_api_key),
        }
    if settings.llm_provider == "openai":
        return {
            "provider": "openai",
            "model": settings.openai_model,
            "key_configured": bool(settings.openai_api_key),
        }
    return {
        "provider": "ollama",
        "model": settings.ollama_model,
        "fallback": settings.ollama_fallback_model,
        "host": settings.ollama_host,
    }
