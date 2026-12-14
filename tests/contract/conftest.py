"""Contract tests: every feature of Case Room, checked from the outside over HTTP.

They pin down what the app does, not how it is built, so they stay valid through a rewrite of the
backend. No API key is used and nothing is spent: "Claude" is tests/contract/fake_claude.py.
"""

import pytest
from caseroom_evals.client import running_server
from fake_claude import GOOD_KEY, FakeClaude


@pytest.fixture(scope="session")
def _fake():
    fake = FakeClaude()
    yield fake
    fake.close()


@pytest.fixture
def claude(_fake):
    _fake.reset()
    return _fake


def server_env(fake, key=GOOD_KEY):
    # An empty key still has to be set: it stops the app from finding a key anywhere else.
    return {"ANTHROPIC_BASE_URL": fake.url, "ANTHROPIC_API_KEY": key, "CASEROOM_UPDATE_FEED": f"{fake.url}/release", "CASEROOM_RELAY_URL": fake.url}


@pytest.fixture(scope="session")
def _server(_fake, tmp_path_factory):
    with running_server(tmp_path_factory.mktemp("live"), server_env(_fake)) as client:
        yield client


@pytest.fixture
def app(_server, claude):
    """Case Room connected to the fake Claude."""
    return _server


@pytest.fixture(scope="session")
def demo_app(_fake, tmp_path_factory):
    """Case Room with no API key: demo mode."""
    with running_server(tmp_path_factory.mktemp("demo"), server_env(_fake, key="")) as client:
        yield client


@pytest.fixture
def private_app(claude, tmp_path):
    """A server of its own, for tests that change settings or the API key."""
    with running_server(tmp_path, server_env(claude)) as client:
        client.user_dir = tmp_path
        yield client


@pytest.fixture
def interview(app, claude):
    """Start an interview and return its session id."""

    def start(opening="[[STAGE:opening]]\n你好，我是面試官。\n[[STAGE:prompt]]\n題目如下。", **config):
        config = {"firmId": "bcg", "format": "candidate_led", "caseId": "coffee-chain-profitability", "language": "zh", "mode": "real"} | config
        sid = app.create(**config)["id"]
        claude.queue(opening)
        app.turn(sid, "start")
        return sid

    return start
