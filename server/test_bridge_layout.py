"""Layout guards for the split bridge and suvadu modules (docs/SERVER_ARCHITECTURE.md).

Every bridge_* and suvadu_* module must be importable first (no circular-import trap), and
server.bridge must keep re-exporting the moved names as the same objects, so
`from server.bridge import X` and patches on server.bridge keep working.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
MODULES = [
    "server.bridge_handler",
    "server.bridge_get_routes",
    "server.bridge_post_routes",
    "server.bridge_commands",
    "server.bridge_background",
    "server.bridge_startup",
    "server.bridge",
    "server.suvadu_parse",
    "server.suvadu_places",
    "server.suvadu_source",
    "server.suvadu_session_actions",
    "server.suvadu_tracker",
]


@pytest.mark.parametrize("module", MODULES)
def test_each_bridge_module_imports_first(module: str, tmp_path: Path) -> None:
    env = {"PATH": "/usr/bin:/bin", "HOME": str(tmp_path), "REPOCIV_CONFIG_DIR": str(tmp_path)}
    proc = subprocess.run(
        [sys.executable, "-W", "ignore", "-c", f"import {module}"],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert proc.returncode == 0, proc.stderr[-2000:]


def test_bridge_reexports_are_the_same_objects() -> None:
    from server import (
        bridge,
        bridge_background,
        bridge_commands,
        bridge_handler,
        bridge_startup,
    )

    assert bridge.BridgeHandler is bridge_handler.BridgeHandler
    assert bridge.main is bridge_startup.main
    assert bridge._handle_command is bridge_commands._handle_command
    assert bridge._dispatch_command is bridge_commands._dispatch_command
    assert bridge._scheduler_dispatch is bridge_commands._scheduler_dispatch
    assert bridge._recover_hung_commands is bridge_background._recover_hung_commands
    assert bridge.background_scanner is bridge_background.background_scanner


def test_suvadu_tracker_reexports_are_the_same_objects() -> None:
    from server import suvadu_places, suvadu_session_actions, suvadu_source, suvadu_tracker

    assert suvadu_tracker.city_for_cwd is suvadu_places.city_for_cwd
    assert suvadu_tracker.transcript_path is suvadu_places.transcript_path
    assert suvadu_tracker.SuvaduSource is suvadu_source.SuvaduSource
    assert issubclass(suvadu_tracker.ExternalAgentTracker, suvadu_session_actions.SessionActions)
