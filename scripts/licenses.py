#!/usr/bin/env python3
"""scripts/licenses.py <output file> <sparq checkout> [linked package that is not in the build…] — the licence texts of everything inside the app.

npm packages from `pnpm licenses` and the linked folders, Rust crates from the lock files (all that could be linked, so rather too
many than too few), and the data files taken over from other projects. Reports packages without a licence file."""
import collections, glob, json, os, re, subprocess, sys, tomllib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out, sparq, left_out = sys.argv[1], sys.argv[2], sys.argv[3:]
texts, missing = collections.defaultdict(list), []

def texts_in(folder):
    found = [f for f in sorted(os.listdir(folder)) if re.match(r"(licen[cs]e|copying|notice|unlicense|copyright)", f, re.I) and os.path.isfile(os.path.join(folder, f))] if os.path.isdir(folder) else []
    return [open(os.path.join(folder, f), errors="replace").read().strip() for f in found]

def add(name, licence, folder):
    ts = texts_in(folder)
    for t in ts: texts[t].append(f"{name} ({licence})")
    if not ts: missing.append(f"{name} ({licence})")

npm = json.loads(subprocess.run(["pnpm", "licenses", "list", "--prod", "--json"], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
for licence, packages in npm.items():
    for p in packages:
        for path, version in zip(p["paths"], p["versions"]): add(f"npm {p['name']} {version}", licence, path)

for name, spec in json.load(open(f"{ROOT}/package.json"))["dependencies"].items():  # pnpm leaves linked folders out
    if spec.startswith("link:") and name not in left_out:
        folder = os.path.join(ROOT, spec[5:])
        add(f"npm {name}", json.load(open(f"{folder}/package.json")).get("license", "no licence stated"), folder)

def crates(lock, start, base):
    packages = collections.defaultdict(list)
    for p in tomllib.load(open(lock, "rb"))["package"]: packages[p["name"]].append(p)
    todo, seen = [start], set()
    while todo:
        name, _, version = todo.pop().partition(" ")
        for p in packages[name]:
            key = (name, p["version"])
            if (version and p["version"] != version.split(" ")[0]) or key in seen: continue
            seen.add(key); todo += p.get("dependencies", [])
            if "source" not in p:
                if name != start: add(f"crate {name} {p['version']}", "part of the pod server", next((os.path.dirname(f) for f in glob.glob(f"{base}/**/{name}/Cargo.toml", recursive=True) if texts_in(os.path.dirname(f))), base))
                continue
            folder = next(iter(glob.glob(os.path.expanduser(f"~/.cargo/registry/src/*/{name}-{p['version']}"))), "")
            manifest = os.path.join(folder, "Cargo.toml")
            if not folder: continue  # for another platform: never downloaded, so not in this app
            licence = tomllib.load(open(manifest, "rb"))["package"].get("license", "see text")
            add(f"crate {name} {p['version']}", licence, folder)

crates(f"{ROOT}/src-tauri/Cargo.lock", "data-kitchen", f"{ROOT}/src-tauri")
add("sparq-lws-core, the pod server", "MIT OR Apache-2.0", sparq)
crates(f"{sparq}/Cargo.lock", "sparq-lws-core", sparq)
for f in sorted(glob.glob(f"{ROOT}/src/**/LICENSE", recursive=True)): texts[open(f).read().strip()].append(os.path.relpath(os.path.dirname(f), ROOT))

with open(out, "w") as o:
    o.write("Data Kitchen\n\n" + open(f"{ROOT}/LICENSE").read().strip() + "\n\n\nThird-party software and data in this app\n")
    for t, names in sorted(texts.items(), key=lambda x: sorted(x[1])[0]):
        o.write("\n" + "=" * 100 + "\n" + "\n".join(sorted(set(names))) + "\n" + "-" * 100 + "\n" + t + "\n")
    if missing: o.write("\n" + "=" * 100 + "\nPackages that name their licence but include no text:\n" + "\n".join(sorted(set(missing))) + "\n")
print(f"licences: {sum(len(set(n)) for n in texts.values())} entries, {len(texts)} texts, {len(set(missing))} without a text")
