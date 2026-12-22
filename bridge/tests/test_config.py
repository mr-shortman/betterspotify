import pytest

from betterspotify_bridge.config import ConfigError, load_config

REQUIRED = {"SERVER_URL": "https://music.example.ts.net/", "BRIDGE_TOKEN": "bb_x"}


def test_defaults() -> None:
    config = load_config(REQUIRED)
    assert config.server_url == "https://music.example.ts.net"
    assert (config.http_port, config.local_output, config.lan_ip) == (8010, None, None)
    assert config.local_name


def test_all_values() -> None:
    config = load_config(
        REQUIRED
        | {"LOCAL_OUTPUT": "default", "LOCAL_NAME": "Stereo", "HTTP_PORT": "9000", "LAN_IP": "192.168.1.2"}
    )
    assert (config.local_output, config.local_name) == ("default", "Stereo")
    assert (config.http_port, config.lan_ip) == (9000, "192.168.1.2")


@pytest.mark.parametrize(
    "change",
    [
        {"SERVER_URL": ""},
        {"SERVER_URL": "music"},
        {"BRIDGE_TOKEN": " "},
        {"HTTP_PORT": "99999"},
        {"SNAPSERVER": "pi:x"},
        {"SNAPSERVER_BUFFER": "1s"},
    ],
)
def test_wrong_values(change: dict[str, str]) -> None:
    with pytest.raises(ConfigError):
        load_config(REQUIRED | change)


def test_snapserver() -> None:
    assert load_config(REQUIRED).snapserver is None
    assert load_config(REQUIRED | {"SNAPSERVER": "192.168.1.5"}).snapserver == ("192.168.1.5", 1705)
    assert load_config(REQUIRED | {"SNAPSERVER": "tcp://pi:1800"}).snapserver == ("pi", 1800)
    assert load_config(REQUIRED).snapserver_buffer_ms == 1000
    assert load_config(REQUIRED | {"SNAPSERVER_BUFFER": "150"}).snapserver_buffer_ms == 150
