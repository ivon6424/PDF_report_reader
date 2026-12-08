"""Reuse exact original-page PNGs only with verified source and render identity."""
import hashlib
import io
import json
import os
import pathlib
import uuid
import time
from PIL import Image
import pypdfium2 as pdfium


class PageImages:
    def __init__(self, source, output, scale=2):
        self.output = pathlib.Path(output)
        (self.output / 'assets').mkdir(parents=True, exist_ok=True)
        self.source_hash = hashlib.sha256(pathlib.Path(source).read_bytes()).hexdigest()
        self.scale = scale
        self.identity = dict(version=1, sourceHash=self.source_hash, scale=scale,
                             pdfium=str(pdfium.PDFIUM_INFO), binding=str(pdfium.PYPDFIUM_INFO))
        self.file = self.output / 'page-images-v1.json'
        self.entries = {}
        try:
            saved = json.loads(self.file.read_text('utf-8'))
            if saved.get('identity') == self.identity and isinstance(saved.get('pages'), dict):
                self.entries = saved['pages']
        except (OSError, ValueError, TypeError):
            pass

    def path(self, number):
        return self.output / 'assets' / f'page-{number:04d}.png'

    def read(self, number):
        entry = self.entries.get(str(number))
        if not isinstance(entry, dict):
            return None
        try:
            data = self.path(number).read_bytes()
            if hashlib.sha256(data).hexdigest() != entry.get('sha256'):
                return None
            with Image.open(io.BytesIO(data)) as image:
                if image.format != 'PNG' or list(image.size) != entry.get('size'):
                    return None
                image.load()
                return image.copy()
        except (OSError, ValueError, SyntaxError):
            return None

    def valid(self, number):
        image = self.read(number)
        if image is None:
            return False
        image.close()
        return True

    def get(self, renderer, number):
        image = self.read(number)
        if image is not None:
            return image
        page = renderer[number - 1]
        try:
            bitmap = page.render(scale=self.scale)
            try:
                image = bitmap.to_pil().copy()
            finally:
                bitmap.close()
        finally:
            page.close()
        buffer = io.BytesIO()
        image.save(buffer, format='PNG')
        data = buffer.getvalue()
        self._write(self.path(number), data)
        self.entries[str(number)] = dict(sha256=hashlib.sha256(data).hexdigest(), size=list(image.size))
        self._write(self.file, json.dumps(dict(identity=self.identity, pages=self.entries)).encode('utf-8'))
        return image

    @staticmethod
    def _write(file, data):
        temporary = file.with_name(file.name + '.' + uuid.uuid4().hex + '.tmp')
        try:
            temporary.write_bytes(data)
            for attempt in range(6):
                try:
                    os.replace(temporary, file)
                    break
                except PermissionError:
                    if attempt == 5:
                        raise
                    time.sleep(.04 * 2 ** attempt)
        finally:
            temporary.unlink(missing_ok=True)
