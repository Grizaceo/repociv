"""Regression: Gemfile dependency extraction was broken.

The `_MANIFEST_PARSERS["Gemfile"]` entry was a 4-tuple — an errant `re.MULTILINE`
element — while both consumers unpack `pattern, _, _ = parser_info` (3 values), so
any repo containing a Gemfile raised `ValueError: too many values to unpack`
*before* the Gemfile branch ran. The flag also belonged inside `re.compile` so the
`^` anchor matches every `gem` line, not just a file that starts with one.

Surfaced by the mypy dict-item errors on the heterogeneous tuple shapes.
"""

from __future__ import annotations

from pathlib import Path

from server import graph_signals

GEMFILE = """source 'https://rubygems.org'
gem 'rails'
gem "puma", "~> 5.0"
gem 'nokogiri'
"""


def test_gemfile_deps_extracted_not_crash(tmp_path: Path) -> None:
    gemfile = tmp_path / "Gemfile"
    gemfile.write_text(GEMFILE, encoding="utf-8")

    deps = graph_signals._extract_package_deps(gemfile)  # must not raise ValueError

    assert set(deps) == {"rails", "puma", "nokogiri"}


def test_manifest_parsers_are_all_three_tuples() -> None:
    """Every _MANIFEST_PARSERS value must be a (pattern, group, kind) 3-tuple —
    the shape the consumers unpack."""
    for name, entry in graph_signals._MANIFEST_PARSERS.items():
        assert len(entry) == 3, f"{name} parser tuple has {len(entry)} elements, expected 3"
