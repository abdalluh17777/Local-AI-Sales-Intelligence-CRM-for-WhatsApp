"""Campaign preflight: the style memory's first-message limit (450 characters) is a yellow reason."""

from __future__ import annotations

from types import SimpleNamespace

from app.campaigns import preflight
from app.campaigns.render import FIRST_MESSAGE_MAX_CHARS, MAX_LENGTH_WARN


def _policy():
    return SimpleNamespace(no_links_first=True)


def test_first_message_limit_is_450():
    assert FIRST_MESSAGE_MAX_CHARS == 450


def test_first_message_over_limit_is_yellow_with_length():
    reasons = preflight.text_reasons("ا" * 451, _policy())
    too_long = [r for r in reasons if r["code"] == "too_long"]
    assert too_long and too_long[0]["detail"] == {"length": 451, "limit": 450}
    assert preflight.color_of(reasons) == "yellow"


def test_first_message_at_limit_passes():
    assert preflight.text_reasons("ا" * 450, _policy()) == []


def test_non_first_message_keeps_the_general_limit():
    assert preflight.text_reasons("ا" * 600, _policy(), first_message=False) == []
    long_text = "ا" * (MAX_LENGTH_WARN + 1)
    reasons = preflight.text_reasons(long_text, _policy(), first_message=False)
    assert [r["code"] for r in reasons] == ["too_long"]
