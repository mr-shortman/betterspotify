import pytest

from betterspotify_analyzer.config import ConfigError, load_config

ENV = {"SERVER_URL": "https://music.example.com/", "ANALYZER_TOKEN": " bn_secret "}


def test_two_values_are_enough() -> None:
    config = load_config(ENV)
    assert (config.server_url, config.token) == ("https://music.example.com", "bn_secret")
    # The graphics card is only used when somebody asks for it.
    assert (config.device, config.descriptions) == ("cpu", False)


def test_the_graphics_card_also_writes_descriptions() -> None:
    assert load_config(ENV | {"DEVICE": "cuda"}).descriptions
    assert not load_config(ENV | {"DEVICE": "cuda", "DESCRIPTIONS": "off"}).descriptions


@pytest.mark.parametrize(
    "wrong",
    [
        {"SERVER_URL": "music.example.com"},
        {"ANALYZER_TOKEN": ""},
        {"DEVICE": "tpu"},
        {"THREADS": "0"},
        {"THREADS": "many"},
        {"DESCRIPTIONS": "maybe"},
        {"DESCRIPTIONS": "on"},
    ],
)
def test_wrong_settings(wrong: dict[str, str]) -> None:
    with pytest.raises(ConfigError):
        load_config(ENV | wrong)
