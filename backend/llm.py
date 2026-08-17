"""
LLM provider abstraction — swap models by changing TWO env vars:

    LLM_PROVIDER=groq
    GROQ_API_KEY=gsk_...

    LLM_PROVIDER=openai
    OPENAI_API_KEY=sk-...

    LLM_PROVIDER=ollama          (fully local, no key needed)

Everything else in the codebase just calls get_chat_model() and never
cares whether it's talking to Groq (demo day), OpenAI, or Ollama (local dev).

Every provider also exposes a *fallback* model through
get_fallback_chat_model(): a smaller/cheaper model of the same family that the
pipeline attaches with `.with_fallbacks(...)`, so a single overloaded or
un-pulled model never takes the whole assistant down.
"""
from functools import lru_cache

from config import settings

# Providers that need an API key to work at all.
_KEYED_PROVIDERS = {"groq": "GROQ_API_KEY", "openai": "OPENAI_API_KEY"}


class MissingAPIKeyError(RuntimeError):
    """Raised when the selected provider has no API key configured."""


def _require_key(provider: str, key: str) -> None:
    if not key:
        env_name = _KEYED_PROVIDERS.get(provider, "API_KEY")
        raise MissingAPIKeyError(
            f"LLM_PROVIDER={provider} but {env_name} is empty. "
            f"Set {env_name} in backend/.env (copy backend/.env.example), "
            "or set LLM_PROVIDER=ollama to run fully local."
        )


def _groq_model(model: str, temperature: float, max_tokens: int):
    from langchain_groq import ChatGroq

    return ChatGroq(
        model=model,
        api_key=settings.groq_api_key,
        temperature=temperature,
        max_tokens=max_tokens,
        timeout=30,
        max_retries=2,
    )


@lru_cache(maxsize=8)
def get_chat_model(temperature: float = 0.2, max_tokens: int = 300):
    """Primary chat model for the configured provider."""
    provider = settings.llm_provider

    if provider == "groq":
        _require_key("groq", settings.groq_api_key)
        return _groq_model(settings.groq_model, temperature, max_tokens)

    if provider == "openai":
        _require_key("openai", settings.openai_api_key)
        from langchain_openai import ChatOpenAI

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
    """Secondary model used when the primary model is unavailable/overloaded."""
    provider = settings.llm_provider

    if provider == "groq":
        if not settings.groq_api_key:
            return None
        if settings.groq_fallback_model == settings.groq_model:
            return None
        return _groq_model(settings.groq_fallback_model, temperature, max_tokens)

    if provider == "openai":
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
    provider = settings.llm_provider

    if provider == "groq":
        return {
            "provider": "groq",
            "model": settings.groq_model,
            "fallback": settings.groq_fallback_model,
            "key_configured": bool(settings.groq_api_key),
        }
    if provider == "openai":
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
