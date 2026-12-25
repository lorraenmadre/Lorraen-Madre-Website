#!/usr/bin/env python3
"""Builds the single-file "Money cycle practice" page from the makeCENTS sources.

Inlines makecents/lib/cycle.js (engine), makecents/app/cycle-ui.js (screen) and
makecents/app/cycle-ui.css into one HTML file. The plan is saved in the artifact's
own database (owner-only), with this browser as a fallback.

Usage: python3 tools/build-cycle-practice.py OUT.html
"""
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent / "makecents"


def as_namespace(src: str) -> str:
    """Turn an ES module's top-level exports into a returned object, inside an IIFE."""
    names = re.findall(r"^export (?:async )?(?:function|const) ([A-Za-z_$][\w$]*)", src, re.M)
    body = re.sub(r"^export default [^\n]*\n?", "", src, flags=re.M)
    body = re.sub(r"^export (async )?(function|const) ", lambda m: (m.group(1) or "") + m.group(2) + " ", body, flags=re.M)
    assert "import " not in re.sub(r"//[^\n]*", "", body).split("\n", 1)[0], "module has imports"
    return "(() => {\n" + body + "\nreturn { " + ", ".join(names) + " };\n})()"


engine = as_namespace((root / "lib/cycle.js").read_text())
ui = as_namespace((root / "app/cycle-ui.js").read_text())
css = (root / "app/cycle-ui.css").read_text()
for part in (engine, ui, css):
    assert "</script" not in part.lower() and "</style" not in part.lower()

page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Money cycle practice</title>
<meta name="claude:search" content="A private practice version of the makeCENTS money cycle. You enter a family account, the bills for each of 12 Houses with a card per House, income and trading targets, and see where you are, money in versus burned each hour, the next 30 days and what happens when profits fall short. Dark screen with gold accents, like a personal finance dashboard or budgeting simulator.">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500&display=swap">
<style>
:root{{color-scheme:dark}}
*{{box-sizing:border-box;min-width:0}}
html,body{{margin:0;background:#04060c;color:#f4f6fb;font:16px/1.55 'Geist',system-ui,sans-serif;overflow-x:clip}}
.wrap{{max-width:1120px;margin:0 auto;padding:16px}}
header{{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;padding:6px 0 14px}}
.wm{{font-family:'Geist',sans-serif;letter-spacing:.22em;font-size:1rem;color:#f4f6fb}} .wm b{{color:#d2ab3a;font-weight:500}}
h1{{font-size:clamp(1.6rem,4vw,2.4rem);line-height:1.05;margin:0 0 4px;letter-spacing:-.02em}}
.lede{{color:#9aa6bf;margin:0 0 6px;max-width:68ch}}
.where{{color:#9aa6bf;font-family:'Geist Mono',ui-monospace,monospace;font-size:.75rem;margin:0 0 12px}}
.fail{{border:1px solid #e0574c;color:#e0574c;border-radius:10px;padding:12px}}
{css}
</style>
</head>
<body>
<div class="wrap">
  <header><span class="wm">make<b>CENTS</b></span><span class="where" id="where">Opening…</span></header>
  <h1>Your money cycle, in practice</h1>
  <p class="lede">One lump sum lands in the family account, every House pays its bills by its own card, trading profits pay the cards, and the extra moves up to keep multiplying. Put in your own numbers; they stay here when you come back.</p>
  <main id="cycle"><p class="where">Opening your money cycle…</p></main>
</div>
<script>
{{
const engine = {engine};
const UI = {ui};
const KEY = 'makecents-cycle-practice-v1';
const local = {{
  async load() {{ try {{ const r = localStorage.getItem(KEY); return r ? JSON.parse(r) : null; }} catch (e) {{ return null; }} }},
  async save(state) {{ try {{ localStorage.setItem(KEY, JSON.stringify(state)); }} catch (e) {{}} }},
}};
const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(undefined), ms))]);

async function pickStorage() {{
  const use = window.claude && window.claude.use;
  if (!use) return {{ storage: local, where: 'Saved in this browser only' }};
  const db = await withTimeout(use('db'), 12000);
  if (!db) return {{ storage: local, where: 'Saved in this browser only' }};
  const ref = db.doc('plans/main');
  let snap;
  try {{ snap = await withTimeout(ref.get(), 12000); }} catch (e) {{ snap = undefined; }}
  // If the saved plan could not be read, never write over it: fall back to this browser.
  if (!snap || (!snap.exists && snap.metadata && snap.metadata.fromCache)) return {{ storage: local, where: 'Saved in this browser only (your saved plan could not be reached)' }};
  const first = snap.exists ? (snap.data().state || null) : null;
  let loaded = false;
  return {{
    where: 'Saved privately to this page',
    storage: {{
      async load() {{ loaded = true; return first ? JSON.parse(JSON.stringify(first)) : await local.load(); }},
      async save(state) {{ if (!loaded) return; await ref.set({{ state, savedAt: new Date().toISOString() }}); local.save(state); }},
    }},
  }};
}}

(async () => {{
  const root = document.getElementById('cycle');
  try {{
    const {{ storage, where }} = await pickStorage();
    document.getElementById('where').textContent = where;
    await UI.mountCycle(root, {{ engine, storage, mode: 'artifact' }});
  }} catch (err) {{
    root.textContent = '';
    const box = document.createElement('div');
    box.className = 'fail';
    box.textContent = 'The money cycle could not open: ' + (err && err.message ? err.message : String(err));
    root.appendChild(box);
  }}
}})();
}}
</script>
</body>
</html>
"""
Path(sys.argv[1]).write_text(page)
print("wrote", sys.argv[1], len(page), "bytes")
