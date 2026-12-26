"""RepoCiv — connect the MCP server to the user's agentic CLIs.

One small adapter per CLI knows where that CLI keeps its MCP configuration and
in which shape. ``connect`` writes a single ``repociv`` entry that launches
``server/mcp_server.py`` with the bridge's own Python; ``disconnect`` removes
it. The same functions back the settings panel (``/api/agent-connect``) and
the console command (``npm run connect``).

Rules every write follows:

* The file is parsed first. If it cannot be parsed it is left untouched and
  the caller gets an error; we never overwrite a config we do not understand.
* An identical entry means no write at all (idempotent, no duplicate).
* Any existing file is copied to ``<file>.repociv-bak-<UTC stamp>`` before it
  changes, then replaced atomically (temp file + ``os.replace``).
* No token is written into a third-party config: ``mcp_server`` reads
  ``REPOCIV_TOKEN`` from RepoCiv's own ``.env`` like it always has.

Config shapes come from each CLI's official documentation (checked
2026-12-12): Claude Code ``~/.claude.json``; Codex ``~/.codex/config.toml``
(``[mcp_servers.<name>]``); Gemini CLI ``~/.gemini/settings.json``; opencode
``~/.config/opencode/opencode.json`` (``mcp`` with ``type: local`` and a
command array); Cursor ``~/.cursor/mcp.json``; GitHub Copilot CLI
``~/.copilot/mcp-config.json`` (``type: local`` plus ``tools``).

The structure (one adapter per client, install/uninstall/status, a settings
page that shows each connection's state) is inspired by BuilderIO's
agent-native (MIT); no code was taken from it.
"""
from __future__ import annotations

import ast
import json
import os
import re
import shutil
import sys
import tempfile
import tomllib
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ENTRY_NAME = "repociv"
REPO_ROOT = Path(__file__).resolve().parent.parent
MCP_SCRIPT = REPO_ROOT / "server" / "mcp_server.py"


class ConnectError(Exception):
    """A config could not be read or changed safely."""


@dataclass(frozen=True)
class Launch:
    python: str
    script: str
    env: dict[str, str]


@dataclass(frozen=True)
class Client:
    id: str
    label: str
    binaries: tuple[str, ...]
    config_path: Callable[[Path, dict[str, str]], Path]
    fmt: str  # "json" | "toml"
    section: str  # top-level key that holds the servers (json only)
    build: Callable[[Launch], dict[str, Any]]
    docs: str


def _xdg(home: Path, env: dict[str, str]) -> Path:
    return Path(env["XDG_CONFIG_HOME"]) if env.get("XDG_CONFIG_HOME") else home / ".config"


def _stdio(launch: Launch, **extra: Any) -> dict[str, Any]:
    return {**extra, "command": launch.python, "args": [launch.script], "env": dict(launch.env)}


CLIENTS: dict[str, Client] = {
    c.id: c
    for c in (
        Client(
            "claude-code", "Claude Code", ("claude",),
            lambda h, e: h / ".claude.json", "json", "mcpServers",
            lambda launch: _stdio(launch, type="stdio"),
            "https://docs.anthropic.com/en/docs/claude-code/mcp",
        ),
        Client(
            "codex", "Codex CLI", ("codex",),
            lambda h, e: Path(e["CODEX_HOME"]) / "config.toml" if e.get("CODEX_HOME")
            else h / ".codex" / "config.toml",
            "toml", "mcp_servers",
            lambda launch: {"command": launch.python, "args": [launch.script], "env": dict(launch.env)},
            "https://developers.openai.com/codex/mcp",
        ),
        Client(
            "gemini", "Gemini CLI", ("gemini",),
            lambda h, e: h / ".gemini" / "settings.json", "json", "mcpServers",
            lambda launch: _stdio(launch),
            "https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md",
        ),
        Client(
            "opencode", "opencode", ("opencode",),
            lambda h, e: _xdg(h, e) / "opencode" / "opencode.json", "json", "mcp",
            lambda launch: {
                "type": "local",
                "command": [launch.python, launch.script],
                "environment": dict(launch.env),
                "enabled": True,
            },
            "https://opencode.ai/docs/mcp-servers",
        ),
        Client(
            "cursor", "Cursor", ("cursor-agent", "cursor"),
            lambda h, e: h / ".cursor" / "mcp.json", "json", "mcpServers",
            lambda launch: _stdio(launch),
            "https://docs.cursor.com/context/mcp",
        ),
        Client(
            "copilot", "GitHub Copilot CLI", ("copilot",),
            lambda h, e: Path(e["COPILOT_HOME"]) / "mcp-config.json" if e.get("COPILOT_HOME")
            else h / ".copilot" / "mcp-config.json",
            "json", "mcpServers",
            lambda launch: _stdio(launch, type="local", tools=["*"]),
            "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
        ),
    )
}


def default_launch(env: dict[str, str] | None = None) -> Launch:
    env = dict(os.environ if env is None else env)
    port = env.get("BRIDGE_PORT", "5274")
    venv_python = REPO_ROOT / ".venv" / "bin" / "python"
    python = str(venv_python) if venv_python.exists() else sys.executable
    return Launch(python=python, script=str(MCP_SCRIPT), env={"BRIDGE_PORT": port})


def _client(client_id: str) -> Client:
    try:
        return CLIENTS[client_id]
    except KeyError:
        raise ConnectError(f"cliente desconocido: {client_id}") from None


# ─── JSON ────────────────────────────────────────────────────────────────────
def _read_json(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    text = path.read_text(encoding="utf-8")
    if not text.strip():
        return {}
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ConnectError(f"{path} no es JSON válido ({exc.msg}); no lo toco") from None
    if not isinstance(data, dict):
        raise ConnectError(f"{path} no contiene un objeto JSON; no lo toco")
    return data


def _json_entry(client: Client, data: dict[str, Any]) -> Any:
    section = data.get(client.section)
    return section.get(ENTRY_NAME) if isinstance(section, dict) else None


# ─── TOML (Codex) ────────────────────────────────────────────────────────────
_HEADER = re.compile(r"^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$")


def _read_toml(path: Path) -> tuple[str, dict[str, Any]]:
    if not path.exists():
        return "", {}
    text = path.read_text(encoding="utf-8")
    try:
        return text, tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:
        raise ConnectError(f"{path} no es TOML válido ({exc}); no lo toco") from None


def _toml_entry(data: dict[str, Any]) -> Any:
    servers = data.get("mcp_servers")
    return servers.get(ENTRY_NAME) if isinstance(servers, dict) else None


def _toml_without_entry(text: str) -> str:
    """Drop the ``[mcp_servers.repociv]`` table and its sub-tables."""
    own = re.compile(rf"^mcp_servers\.{ENTRY_NAME}(\..+)?$")
    out: list[str] = []
    skipping = False
    for line in text.splitlines(keepends=True):
        m = _HEADER.match(line)
        if m:
            skipping = bool(own.match(m.group(1).replace('"', "").replace(" ", "")))
        if not skipping:
            out.append(line)
    return "".join(out)


def _toml_block(entry: dict[str, Any]) -> str:
    lines = [f"[mcp_servers.{ENTRY_NAME}]"]
    lines.append(f"command = {json.dumps(entry['command'])}")
    lines.append(f"args = [{', '.join(json.dumps(a) for a in entry['args'])}]")
    if entry.get("env"):
        lines.append("")
        lines.append(f"[mcp_servers.{ENTRY_NAME}.env]")
        for k, v in entry["env"].items():
            lines.append(f"{k} = {json.dumps(v)}")
    return "\n".join(lines) + "\n"


# ─── Writing ─────────────────────────────────────────────────────────────────
def _write(path: Path, content: str) -> str | None:
    """Back up ``path`` if it exists, then replace it atomically.

    A symlinked config (dotfiles kept in a repo) is written at its target, so
    the link survives."""
    backup: str | None = None
    path = path.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = None
    if path.exists():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        bak = path.with_name(f"{path.name}.repociv-bak-{stamp}")
        shutil.copy2(path, bak)
        backup = str(bak)
        mode = path.stat().st_mode & 0o777
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return backup


# ─── Public API ──────────────────────────────────────────────────────────────
def status(
    client_id: str,
    home: Path | None = None,
    env: dict[str, str] | None = None,
    launch: Launch | None = None,
) -> dict[str, Any]:
    env = dict(os.environ if env is None else env)
    home = home or Path(env.get("HOME") or Path.home())
    launch = launch or default_launch(env)
    c = _client(client_id)
    path = c.config_path(home, env)
    binary = next((b for b in c.binaries if shutil.which(b, path=env.get("PATH"))), None)
    row: dict[str, Any] = {
        "id": c.id,
        "label": c.label,
        "configPath": str(path),
        "configExists": path.exists(),
        "binary": binary,
        "detected": bool(binary)
        or path.exists()
        or (path.parent != home and path.parent.exists()),
        "connected": False,
        "upToDate": False,
        "error": None,
        "docs": c.docs,
    }
    try:
        if c.fmt == "toml":
            current = _toml_entry(_read_toml(path)[1])
        else:
            current = _json_entry(c, _read_json(path))
    except ConnectError as exc:
        row["error"] = str(exc)
        return row
    row["connected"] = current is not None
    row["upToDate"] = current == c.build(launch)
    return row


def status_all(
    home: Path | None = None, env: dict[str, str] | None = None, launch: Launch | None = None
) -> list[dict[str, Any]]:
    return [status(cid, home, env, launch) for cid in CLIENTS]


def connect(
    client_id: str,
    home: Path | None = None,
    env: dict[str, str] | None = None,
    launch: Launch | None = None,
) -> dict[str, Any]:
    env = dict(os.environ if env is None else env)
    home = home or Path(env.get("HOME") or Path.home())
    launch = launch or default_launch(env)
    c = _client(client_id)
    path = c.config_path(home, env)
    entry = c.build(launch)
    if c.fmt == "toml":
        text, data = _read_toml(path)
        if _toml_entry(data) == entry:
            return {"ok": True, "changed": False, "backup": None, "configPath": str(path)}
        new = _toml_without_entry(text)
        if _toml_entry(tomllib.loads(new)) is not None:
            raise ConnectError(
                f"{path} define '{ENTRY_NAME}' de una forma que no sé editar; cámbialo a mano"
            )
        if new and not new.endswith("\n"):
            new += "\n"
        new = new + ("\n" if new.strip() else "") + _toml_block(entry)
        tomllib.loads(new)  # never write a file Codex could not read
        backup = _write(path, new)
    else:
        data = _read_json(path)
        if _json_entry(c, data) == entry:
            return {"ok": True, "changed": False, "backup": None, "configPath": str(path)}
        section = data.get(c.section)
        if section is None:
            section = data[c.section] = {}
        if not isinstance(section, dict):
            raise ConnectError(f"'{c.section}' en {path} no es un objeto; no lo toco")
        section[ENTRY_NAME] = entry
        backup = _write(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    return {"ok": True, "changed": True, "backup": backup, "configPath": str(path)}


def disconnect(
    client_id: str, home: Path | None = None, env: dict[str, str] | None = None
) -> dict[str, Any]:
    env = dict(os.environ if env is None else env)
    home = home or Path(env.get("HOME") or Path.home())
    c = _client(client_id)
    path = c.config_path(home, env)
    if c.fmt == "toml":
        text, data = _read_toml(path)
        if _toml_entry(data) is None:
            return {"ok": True, "changed": False, "backup": None, "configPath": str(path)}
        new = _toml_without_entry(text)
        if _toml_entry(tomllib.loads(new)) is not None:
            raise ConnectError(
                f"{path} define '{ENTRY_NAME}' de una forma que no sé editar; quítalo a mano"
            )
        backup = _write(path, new)
    else:
        data = _read_json(path)
        if _json_entry(c, data) is None:
            return {"ok": True, "changed": False, "backup": None, "configPath": str(path)}
        del data[c.section][ENTRY_NAME]
        backup = _write(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    return {"ok": True, "changed": True, "backup": backup, "configPath": str(path)}


# ─── What a connected CLI can do ─────────────────────────────────────────────
def mcp_tools(script: Path = MCP_SCRIPT) -> list[dict[str, Any]]:
    """Tools the MCP server exposes, read statically from its source.

    Parsing instead of importing keeps the bridge free of mcp_server's
    import-time side effects (it loads .env files)."""
    tree = ast.parse(script.read_text(encoding="utf-8"))
    tools: list[dict[str, Any]] = []
    for node in tree.body:
        if not isinstance(node, ast.FunctionDef):
            continue
        for dec in node.decorator_list:
            if not (isinstance(dec, ast.Call) and getattr(dec.func, "attr", "") == "tool"):
                continue
            desc = ""
            for kw in dec.keywords:
                if kw.arg == "description":
                    try:
                        desc = str(ast.literal_eval(kw.value))
                    except ValueError:
                        desc = ""
            tools.append({
                "name": node.name,
                "mutates": desc.startswith("[MUTATES]"),
                "description": desc.removeprefix("[MUTATES]").strip(),
            })
    return tools
