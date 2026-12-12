"""Bridge background work: periodic process/LexO scanner, crash recovery of hung commands, startup heartbeats. Shared state is read through server/bridge at call time."""

from __future__ import annotations

import time

from server.process_scanner import detect_lexo, retire_detected_lexo, scan_active_processes


def _lexo_scan() -> None:
    """ps-based LexO detection, unless the Hermes session source already shows
    the lexo-alpha profile (then its LEXO-* units would be duplicates)."""
    from server import suvadu_tracker as _ext  # noqa: PLC0415

    if _ext.covers_hermes_profile("lexo-alpha"):
        retire_detected_lexo()
    else:
        detect_lexo()


def background_scanner() -> None:
    time.sleep(3)
    scan_active_processes()
    _b._lexo_scan()
    while True:
        time.sleep(60)
        scan_active_processes()
        time.sleep(30)
        _b._lexo_scan()


# ─── Startup recovery ────────────────────────────────────────────────────────
def _recover_hung_commands() -> int:
    """Mark commands stuck in 'running' state as failed on bridge restart."""
    events = _b._es.read_events(since=0, limit=10_000)
    started: set[str] = set()
    terminal: set[str] = set()
    for ev in events:
        etype = ev.get("type", "")
        cid = _b._es.command_id(ev)
        if not cid:
            continue
        if etype == "CommandStarted":
            started.add(cid)
        elif etype in ("CommandCompleted", "CommandFailed", "CommandRejected"):
            terminal.add(cid)
    hung = started - terminal
    for cid in hung:
        _b._es.record_failed(
            cid, "recovered: bridge restarted mientras el comando estaba en ejecución"
        )
    return len(hung)


def _seed_initial_heartbeats() -> None:
    """Soft heartbeat for known agents at bridge boot — avoids eternal never_seen."""
    from server import agent_runner as _ar  # noqa: PLC0415

    seen: set[str] = {"MAIN"}
    seen.update(_ar.AGENT_CONFIGS.keys())
    sessions_dir = _b.CONFIG_DIR / "sessions"
    if sessions_dir.is_dir():
        for entry in sessions_dir.iterdir():
            if entry.is_dir():
                seen.add(entry.name.upper())
    for agent_id in sorted(seen):
        _b._sched.heartbeat(agent_id)


# Imported last on purpose: server.bridge imports this module while it loads,
# and every bridge name is looked up through `_b` at call time (so tests that
# patch bridge.* and state rebound by init_bridge_state keep working).
from server import bridge as _b  # noqa: E402
