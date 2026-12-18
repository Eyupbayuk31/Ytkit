from __future__ import annotations

from savekit_service.i18n import MESSAGES, format_localized_error, resolve_service_locale


def test_service_i18n_tr_and_en_parity_and_formatting() -> None:
    assert set(MESSAGES["tr"].keys()) == set(MESSAGES["en"].keys())
    assert resolve_service_locale("en") == "en"
    assert resolve_service_locale("auto") == "tr"

    tr_err = format_localized_error("rate_limited", lang="tr", seconds=45)
    assert tr_err["code"] == "rate_limited"
    assert tr_err["params"] == {"seconds": 45}
    assert "45" in tr_err["message"]

    en_err = format_localized_error("auth_required", lang="en", domain="instagram.com")
    assert "instagram.com" in en_err["message"]
    assert "cookies" in en_err["message"].lower()
