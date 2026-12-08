"""Download the pinned, public Argos English -> Chinese model; no API key."""
import hashlib
import json
import pathlib
import shutil
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
URL = "https://argos-net.com/v1/translate-en_zh-1_9.argosmodel"
SHA256 = "433e7c4f034d87fbe2353161e05f18646d7999452f801a4e1f0378522b9850ab"

def main():
    archive = ROOT / ".cache" / "translate-en_zh-1_9.argosmodel"
    archive.parent.mkdir(parents=True, exist_ok=True)
    if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
        request = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 LocalReader/0.1"})
        with urllib.request.urlopen(request, timeout=120) as response, archive.open("wb") as target:
            shutil.copyfileobj(response, target)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != SHA256:
        raise RuntimeError(f"Model checksum mismatch: {digest}")
    destination = ROOT / "models"
    destination.mkdir(exist_ok=True)
    with zipfile.ZipFile(archive) as package:
        for member in package.infolist():
            target = (destination / member.filename).resolve()
            if not target.is_relative_to(destination.resolve()):
                raise ValueError("Unsafe archive path")
        package.extractall(destination)
    (destination / "SOURCE.json").write_text(json.dumps({
        "name": "Argos English to Chinese", "version": "1.9", "url": URL,
        "sha256": digest, "runtime": "CTranslate2 + SentencePiece",
        "note": "Direct model inference with local sentence splitting; not the Argos Python application."
    }, indent=2), encoding="utf-8")
    print("Model downloaded and verified", digest)

if __name__ == "__main__":
    main()
