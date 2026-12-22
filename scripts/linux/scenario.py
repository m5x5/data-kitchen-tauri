"""scripts/linux/scenario.py <scenario.json> — what is different on Linux by design, applied to a prepared scenario.

- The login of a provider's page ends with the app (src-tauri/src/platform.rs): where a scenario expects the
  one of the run before, Linux must show "logged out", and the scenario logs in itself.
- Names in the interface (scripts/linux/words.ts), and Ctrl instead of the command key.
"""
import json, sys

path = sys.argv[1]
d = json.load(open(path))
steps, out, known = d["steps"], [], False
for s in steps:
    if s["do"] == "login":
        known = True
    if s["do"] == "reloadDuringRestore":
        continue  # there is nothing to restore
    if s["do"] == "expectLoggedIn" and s.get("webId") and not known:
        out.append({"do": "expectLoggedIn", "webId": None, "note": "Linux: the page's login ended with the app"})
        out.append({"do": "login"})
        known = True
    out.append(s)
d["steps"] = out
text = json.dumps(d, ensure_ascii=False)
for a, b in ((r"DkTestEditor\\.app", r"DkTestEditor\\.desktop"), ("deleted from this Mac", "deleted from this computer"), ("'⌘L'", "'Ctrl+L'"), ("metaKey: true", "ctrlKey: true"), ("metaKey:true", "ctrlKey:true")):
    text = text.replace(a, b)
open(path, "w").write(text)
