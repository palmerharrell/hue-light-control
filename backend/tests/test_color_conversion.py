import pytest

from app.hue_client import _hex_to_xy, _xy_to_rgb_hex


# Colors with at least one channel at ff: _xy_to_rgb_hex always renders at
# full brightness, so only these can come back unchanged.
@pytest.mark.parametrize(
    "color",
    ["#ff0000", "#00ff00", "#0000ff", "#8000ff", "#2060ff", "#ff8000", "#ff8080", "#ffc0cb", "#ffffff"],
)
def test_color_survives_round_trip(color):
    assert _xy_to_rgb_hex(*_hex_to_xy(color)) == color


def test_dark_color_comes_back_at_full_brightness():
    # Same hue as #ff0000 — brightness is reported separately.
    assert _xy_to_rgb_hex(*_hex_to_xy("#800000")) == "#ff0000"


@pytest.mark.parametrize("xy", [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (0.7, 0.3), (0.17, 0.7), (0.15, 0.05)])
def test_extreme_xy_gives_a_valid_color(xy):
    color = _xy_to_rgb_hex(*xy)
    assert len(color) == 7
    assert 0 <= int(color[1:], 16) <= 0xFFFFFF
