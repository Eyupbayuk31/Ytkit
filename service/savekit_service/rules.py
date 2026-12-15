"""Rule engine for automatic folder/template/preset/tag routing before download (F19.3)."""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass

from .config import DownloadRule

logger = logging.getLogger("savekit.rules")

MAX_REGEX_LEN = 200
# Reject obvious catastrophic-backtracking patterns like (a+)+ or (.*)*
_DANGEROUS_REGEX_RE = re.compile(r"\([^)]*[+*][^)]*\)[+*?{]")


def safe_regex_search(pattern: str, text: str) -> bool:
    """Safely test a user regex against text with length and nested-quantifier guards."""
    if not pattern or len(pattern) > MAX_REGEX_LEN:
        return False
    if _DANGEROUS_REGEX_RE.search(pattern):
        logger.warning("Rejected potentially unsafe rule regex: %s", pattern)
        return False
    try:
        return bool(re.search(pattern, text or "", re.IGNORECASE))
    except re.error:
        return False


@dataclass
class RuleEvaluationContext:
    platform: str
    media_type: str | None = None
    uploader: str | None = None
    duration: float | None = None
    title: str | None = None
    source: str = "api"


@dataclass
class RuleMatch:
    rule_id: str
    rule_name: str
    folder: str | None
    template: str | None
    preset: str | None
    post_process: list[str]
    tags: list[str]


def matches_rule(rule: DownloadRule, ctx: RuleEvaluationContext) -> bool:
    if not rule.enabled:
        return False
    cond = rule.condition

    if cond.platform and cond.platform.lower() != (ctx.platform or "").lower():
        return False
    if cond.mediaType and cond.mediaType.lower() != (ctx.media_type or "").lower():
        return False
    if cond.source and cond.source.lower() != (ctx.source or "").lower():
        return False
    if cond.uploader:
        if not ctx.uploader or cond.uploader.lower() not in ctx.uploader.lower():
            return False
    if cond.durationGt is not None:
        if ctx.duration is None or ctx.duration <= cond.durationGt:
            return False
    if cond.durationLt is not None:
        if ctx.duration is None or ctx.duration >= cond.durationLt:
            return False
    if cond.titleMatches:
        if not safe_regex_search(cond.titleMatches, ctx.title or ""):
            return False

    return True


def evaluate_rules(rules: list[DownloadRule], ctx: RuleEvaluationContext) -> RuleMatch | None:
    """Evaluate ordered rules and return the first matching rule's actions."""
    for idx, rule in enumerate(rules):
        if matches_rule(rule, ctx):
            return RuleMatch(
                rule_id=rule.id or f"rule_{idx + 1}",
                rule_name=rule.name or rule.id or f"Kural #{idx + 1}",
                folder=rule.action.folder,
                template=rule.action.template,
                preset=rule.action.preset,
                post_process=list(rule.action.postProcess),
                tags=list(rule.action.tags),
            )
    return None
