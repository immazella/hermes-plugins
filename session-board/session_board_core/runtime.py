"""In-process singleton: one Store + Deriver per profile. The only module bound to Hermes (lazy imports)."""

from __future__ import annotations

import logging
import threading
from typing import Optional

from .deriver import Deriver
from .store import Store

PLUGIN_ID = "session-board"
EVENT = "card.changed"
log = logging.getLogger("session-board")

_lock = threading.Lock()
_instances: dict[str, tuple[Store, Deriver]] = {}
_test_conn = None


def _home_key() -> str:
    try:
        from hermes_constants import get_hermes_home
        return str(get_hermes_home())
    except Exception:  # noqa: BLE001
        return "default"


def broadcast(session_id: str) -> None:
    try:
        from hermes_cli.plugin_events import broadcast_plugin_event
        broadcast_plugin_event(PLUGIN_ID, EVENT, {"session_id": session_id})
    except Exception:  # noqa: BLE001 — no-op when no desktop is connected
        log.debug("broadcast skipped", exc_info=True)


def use_connection_for_tests(conn) -> None:
    global _test_conn
    with _lock:
        _test_conn = conn
        _instances.clear()


def _instance() -> tuple[Store, Deriver]:
    key = "test" if _test_conn is not None else _home_key()
    with _lock:
        if key not in _instances:
            if _test_conn is not None:
                store = Store(_test_conn)
            else:
                from plugins.plugin_storage import plugin_db
                store = Store(plugin_db(PLUGIN_ID), on_change=broadcast)
            _instances[key] = (store, Deriver(store))
        return _instances[key]


def get_store() -> Store:
    return _instance()[0]


def get_deriver() -> Deriver:
    return _instance()[1]


def reset() -> Optional[None]:
    with _lock:
        _instances.clear()
