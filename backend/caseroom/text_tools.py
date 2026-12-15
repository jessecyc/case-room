"""Small text helpers shared by the graph and the group room."""

from __future__ import annotations

from .markers import split_markers


def strip_markers(text: str) -> str:
    return split_markers(text)["text"]
