"""Use the official Electron release and npm package's checksum when npm's downloader stalls."""
import hashlib
import json
import pathlib
import shutil
import urllib.request
import zipfile

root = pathlib.Path(__file__).resolve().parents[1]
package = root / "node_modules" / "electron"
version = json.loads((package / "package.json").read_text(encoding="utf-8"))["version"]
filename = f"electron-v{version}-win32-x64.zip"
expected = json.loads((package / "checksums.json").read_text(encoding="utf-8"))[filename]
archive = root / ".cache" / filename
if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
    url = f"https://github.com/electron/electron/releases/download/v{version}/{filename}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 LocalReader/0.1"})
    with urllib.request.urlopen(req, timeout=180) as source, archive.open("wb") as target:
        shutil.copyfileobj(source, target)
if hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
    raise ValueError("Electron release checksum mismatch")
with zipfile.ZipFile(archive) as bundle:
    bundle.extractall(package / "dist")
(package / "path.txt").write_text("electron.exe", encoding="utf-8")
print(f"Electron {version} installed from official release; checksum verified")
