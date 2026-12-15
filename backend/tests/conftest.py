"""Unit tests for the Python backend. Personal files go to a scratch folder, never the real data/."""

import os
import tempfile

# Must be set before caseroom.config is imported anywhere.
os.environ.setdefault("CASEROOM_USER_DIR", tempfile.mkdtemp(prefix="caseroom-unit-"))
os.environ["CASEROOM_RELAY_URL"] = ""
os.environ["ANTHROPIC_API_KEY"] = ""
