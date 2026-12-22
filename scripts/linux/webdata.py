"""scripts/linux/webdata.py <web data folder> — nothing encrypts the web view's storage on Linux, so no login may
be in it. Reads every IndexedDB file and all other storage; prints names and counts, never values."""
import pathlib, re, sqlite3, sys

root = pathlib.Path(sys.argv[1])
files = sorted(f for f in root.rglob("*") if f.is_file())
bad = []
# Forms of a key or token, not the bare words: those are also in the code WebKit caches.
secret = re.compile(rb'refresh_token"?\s*[:=]\s*"?[\w.-]{12}|"d"\s*:\s*"[\w-]{40}|eyJ[\w-]{10,}\.eyJ[\w-]{10,}')
for f in files:
    if f.name.endswith("-shm") or not f.exists():
        continue  # an index SQLite makes and removes by itself
    data = f.read_bytes()
    if secret.search(data) or secret.search(data.replace(b"\0", b"")):
        bad.append(f"{f.name}: looks like a token or key")
    if data[:15] == b"SQLite format 3" and "indexeddb" in str(f).lower():
        db = sqlite3.connect(f)
        db.create_collation("IDBKEY", lambda a, b: (a > b) - (a < b))
        name = [v if isinstance(v, str) else bytes(v).decode("utf-16-le", "replace") for (v,) in db.execute("SELECT value FROM IDBDatabaseInfo WHERE key = 'DatabaseName'")]
        rows = db.execute("SELECT count(*) FROM Records").fetchone()[0]
        stores = [n for (n,) in db.execute("SELECT name FROM ObjectStoreInfo")]
        db.close()
        print(f"   IndexedDB {name}, stores {stores}: {rows} records")
        if rows and any("soidc" in n for n in name):
            bad.append(f"IndexedDB {name}: {rows} records")
ok = files and not bad
print(f"== no page login on disk: {'ok' if ok else 'FAIL ' + '; '.join(bad)} ({len(files)} files of web storage)")
sys.exit(0 if ok else 1)
