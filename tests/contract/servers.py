"""Environment for a Case Room server under test: the fake Claude plays the API, the relay and the update feed."""

from fake_claude import GOOD_KEY


def server_env(fake, key=GOOD_KEY):
    # An empty key still has to be set: it stops the app from finding a key anywhere else.
    return {"ANTHROPIC_BASE_URL": fake.url, "ANTHROPIC_API_KEY": key, "CASEROOM_UPDATE_FEED": f"{fake.url}/release", "CASEROOM_RELAY_URL": fake.url}
