# Gerçek session-board çekirdeğiyle (Store + Deriver + kancalar) örnek oturumlar üretir → ipucu-data.json.
# Önizleme (ipucu.html) bu JSON'u gösterir: ipucundaki gruplar elle yazılmış değil, gerçek türetmenin çıktısıdır.
# Kullanım: python3 gen-ipucu-data.py [eklenti kökü]  (varsayılan ~/.hermes/plugins/session-board)
import json
import time
import os
import sqlite3
import sys

ROOT = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else "~/.hermes/plugins/session-board")
sys.path.insert(0, ROOT)
from session_board_core import activity as act, hooks  # noqa: E402
from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import Store  # noqa: E402

os.environ["BEYIN_VAULT"] = "/Users/demo/Documents/cr7"
T0 = time.time() - 900  # 15 dk önce başlamış oturumlar


class Clock:
    t = T0

    def __call__(self):
        return self.t


clock = Clock()
store = Store(sqlite3.connect(":memory:", check_same_thread=False), now=clock)
d = Deriver(store)
H = hooks.make_hooks(lambda: d, resolve_session_key=lambda k: None)
n = 0


def tick(sec):
    clock.t += sec


def tool(sid, name, args, result=None, sec=0.2, status="ok", end=True):
    global n
    n += 1
    cid = f"c{n}"
    H["pre_tool_call"](session_id=sid, tool_name=name, args=args, tool_call_id=cid)
    if not end:
        return
    tick(sec)
    H["post_tool_call"](session_id=sid, tool_name=name, args=args, tool_call_id=cid, status=status,
                        result=result if result is not None else json.dumps({"output": "", "exit_code": 0}),
                        duration_ms=int(sec * 1000))


def think(sid, sec):
    H["pre_api_request"](session_id=sid)
    tick(sec)


def reply(sid, sec):
    H["on_stream_delta"](session_id=sid, kind="text", delta="Tamam")
    tick(sec)


def start(sid, labels=True):
    d.on_user_message(sid, model="claude-opus-5-5")
    if labels:
        store.set_labels(sid, {"delegation": "yz-yapar-ben-onaylarim", "risk": "orta", "verification": "test", "work_type": "kod"})


# ── 1: tipik kod oturumu, şu an düşünüyor ────────────────────────────────────────────────────
s = "p-kanban"
start(s)
think(s, 18)
tool(s, "skill_view", {"name": "session-board-ops"})
tool(s, "read_file", {"path": "/r/desktop/plugin.js"})
tool(s, "search_files", {"pattern": "tooltipLines"})
think(s, 9)
tool(s, "patch", {"path": "/r/desktop/plugin.js", "old_string": "a\nb\nc", "new_string": "a\nB\nc\nd\ne"})
tool(s, "write_file", {"path": "/r/tools/preview/incele.js", "content": "x\n" * 210})
tool(s, "patch", {"path": "/r/tests/desktop_smoke.test.mjs", "old_string": "x", "new_string": "x\ny\nz"})
tool(s, "terminal", {"command": "node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs"},
     json.dumps({"output": "ℹ pass 21\nℹ fail 0", "exit_code": 0}), sec=0.4)
tool(s, "terminal", {"command": "git status --short"})
tool(s, "terminal", {"command": "git commit -qm 'feat: x'"}, sec=0.3)
tool(s, "terminal", {"command": "cat > shot.mjs <<'EOF'\nawait b.close()\nTest ve; diğer\nEOF\nnode shot.mjs"}, sec=1.8)
tool(s, "vision_analyze", {"image_url": "/tmp/mock.png"}, sec=1.1)
tool(s, "todo_list", {"todos": []}, json.dumps({"todos": [
    {"id": "1", "content": "Testleri yaz", "status": "completed"},
    {"id": "2", "content": "Kodu yaz", "status": "in_progress"},
    {"id": "3", "content": "Önizleme", "status": "pending"},
    {"id": "4", "content": "İnceleme", "status": "pending"}]}))
tool(s, "write_file", {"path": "/Users/demo/Documents/cr7/Log/2026-11-15.md", "content": "a\nb\nc"})
tool(s, "session_set_substate", {"substate": "yaziliyor"})
reply(s, 6)
think(s, 4)  # süren düşünme: rozet pembe "düşünüyor · 1/4"

# ── 2: test kalıyor (kırmızı), bir düzenleme başarısız ──────────────────────────────────────
s = "p-odeme"
start(s)
tool(s, "read_file", {"path": "/r/payments.py"})
tool(s, "search_files", {"pattern": "refund"})
tool(s, "terminal", {"command": "pytest tests -q"}, json.dumps({"output": "21 passed in 3.8s", "exit_code": 0}), sec=3.8)
think(s, 11)
tool(s, "patch", {"path": "/r/payments.py", "old_string": "a\nb", "new_string": "a\nc\nd\ne"})
tool(s, "patch", {"path": "/r/views.py", "old_string": "zzz", "new_string": "y"},
     json.dumps({"success": False, "error": "old_string not found"}), status="error")
tool(s, "patch", {"path": "/r/views.py", "old_string": "q", "new_string": "q\nr"})
tool(s, "terminal", {"command": "pytest tests -q"}, end=False)  # şu an koşuyor
tick(4.1)
d.on_tool_end(s, "terminal", {"command": "pytest tests -q"},
              json.dumps({"output": "3 failed, 18 passed in 4.1s", "exit_code": 1}), status="ok",
              tool_call_id=f"c{n}", duration_ms=4100)
store.update(s, activity={**store.get(s)["activity"], "active": True})  # sonuç rozetinde kırmızı görünsün

# ── 3: araştırma + alt ajanlar ───────────────────────────────────────────────────────────────
s = "p-arastirma"
start(s)
store.set_labels(s, {"work_type": "arastirma", "verification": "kaynak"})
think(s, 7)
tool(s, "web_search", {"query": "e-ticaret pazar payı 2026"}, sec=1.4)
tool(s, "web_extract", {"urls": ["https://www.statista.com/x"]}, sec=2.0)
tool(s, "delegate_task", {"tasks": [{"goal": "a"}, {"goal": "b"}, {"goal": "c"}]}, end=False)
store.subagent_started("k1", parent_id=s, goal="Rakip fiyatları topla")
store.subagent_started("k2", parent_id=s, goal="Yorumları özetle")
store.subagent_started("k3", parent_id=s, goal="Pazar payı tablosu")
tick(120)
store.subagent_stopped("k1", parent_id=s, status="completed", summary="12 rakip", duration_ms=120000, tool_count=9)

# ── 4: çok grup + onay bekliyor ──────────────────────────────────────────────────────────────
s = "p-goc"
start(s)
store.set_labels(s, {"risk": "yuksek", "verification": "uzman"})
for p in ("models.py", "0042_migration.py", "settings.toml"):
    tool(s, "read_file", {"path": f"/r/{p}"})
tool(s, "terminal", {"command": "ls -la migrations"})
tool(s, "patch", {"path": "/r/migrate.py", "old_string": "a\n" * 18, "new_string": "b\n" * 30})
tool(s, "write_file", {"path": "/r/README.md", "content": "x\n" * 12})
tool(s, "terminal", {"command": "pip install psycopg"}, sec=6)
tool(s, "terminal", {"command": "docker build -t app ."}, json.dumps({"output": "error", "exit_code": 1}), sec=38)
tool(s, "terminal", {"command": "docker build -t app ."}, sec=41)
tool(s, "terminal", {"command": "psql -c 'select 1'"}, json.dumps({"output": "", "exit_code": 2}), sec=0.8)
tool(s, "terminal", {"command": "pytest -q tests/test_migrate.py"}, json.dumps({"output": "12 passed", "exit_code": 0}), sec=2)
tool(s, "terminal", {"command": "git diff --stat"})
tool(s, "terminal", {"command": "git commit -am 'göç'"})
tool(s, "web_search", {"query": "postgres lock timeout"}, sec=1.2)
tool(s, "terminal", {"command": "cd ~/Documents/cr7 && python3 beyin.py sync"})
think(s, 5)
tool(s, "clarify", {"questions": []}, end=False)
d.on_human_input(s, "approval", "r1")

# ── 5: henüz işlem yok ───────────────────────────────────────────────────────────────────────
start("p-bos")

# ── /board benzeri çıktı ─────────────────────────────────────────────────────────────────────
from session_board_core import rules  # noqa: E402

ROWS = [("p-kanban", "Kanban incele rozetleri"), ("p-odeme", "Ödeme API düzeltmesi"),
        ("p-arastirma", "Pazar araştırması"), ("p-goc", "Prod veritabanı göçü"), ("p-bos", "Haftalık rapor fikri")]
now = clock.t
SNIPPETS = ["I'm checking whether the SDK Tip component supports hovering into it.",
            "Streaming reasoning deltas is turned off, so the thinking text isn't available that way.",
            "Working out how the state.db session ids line up with the board cards.",
            "The failing test points at the refund rounding; checking payments.py first.",
            "Deciding whether to retry the docker build or read the error log."]
def logs(sid):
    rows = store.activity_log(sid, 50)
    k = 0
    for r in rows:
        if r["kind"] == "think":
            r["target"] = SNIPPETS[k % len(SNIPPETS)]
            k += 1
    return rows
cards = {}
for sid, _ in ROWS:
    c = store.get(sid)
    cards[sid] = {**c, "groups": act.summarize(logs(sid)), "classified": rules.is_classified(c),
                  "stale": False, "time_in_state": max(0.0, now - float(c.get("substate_changed_at") or now)),
                  "turn": {"file_count": len(store.turn(sid)["files"]), "tool_count": store.turn(sid)["tool_count"],
                           "last_test": store.turn(sid)["last_test"], "started_at": store.turn(sid)["started_at"],
                           "ended_at": store.turn(sid)["ended_at"]}}
out = {"now": now, "rows": [{"id": i, "title": t} for i, t in ROWS], "cards": cards,
       "subagents": store.subagents_for([r[0] for r in ROWS])}
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ipucu-data.json")
with open(path, "w") as f:
    json.dump(out, f, ensure_ascii=False, indent=1, default=str)
for sid, _ in ROWS:
    g = cards[sid]["groups"]
    print(sid, cards[sid]["substate"], (cards[sid]["activity"] or {}).get("verb"), "|", g["total"], "işlem",
          [f"{x['group']} {x['count']}" for x in g["groups"]], "gizli", g["hidden"], "test", g["tests"][:1])
