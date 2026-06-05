#!/usr/bin/env python3
"""serve.py — static server for the boggle solver with sane dev caching.

Plain `python3 -m http.server` sends no Cache-Control header, so a browser
tab that's already open keeps running stale app JS after the files change on
disk. During development that silently masks real fixes (e.g. an edit to
ocr.js never takes effect until a manual hard-refresh).

This server sends `Cache-Control: no-store` for the app's own files
(html/js/css at the root) so ANY reload always pulls fresh code, while letting
the heavy, immutable vendor assets (Tesseract WASM + traineddata under
vendor/) stay cacheable so reloads stay fast.

Usage:  python3 serve.py [PORT] [DIRECTORY]
"""
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        path = self.path.split('?', 1)[0]
        # Cache the big immutable vendor assets; never cache app code.
        if not path.startswith('/vendor/'):
            self.send_header('Cache-Control', 'no-store, must-revalidate')
            self.send_header('Pragma', 'no-cache')
            self.send_header('Expires', '0')
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 9876
    directory = sys.argv[2] if len(sys.argv) > 2 else '.'
    handler = partial(NoCacheHandler, directory=directory)
    with ThreadingHTTPServer(('127.0.0.1', port), handler) as httpd:
        print(f"Serving {directory} on http://127.0.0.1:{port}/ "
              f"(no-store for app files, vendor/ cacheable)")
        httpd.serve_forever()


if __name__ == '__main__':
    main()
