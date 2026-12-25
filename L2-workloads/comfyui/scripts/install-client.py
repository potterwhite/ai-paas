#!/usr/bin/env python3
# Copyright (c) 2026 PotterWhite
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in
# all copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
#
"""Install the static AIGC client into ComfyUI's default frontend root.

The installer is deliberately run during the image build, before USER switches
to the unprivileged account. It fails loudly if upstream changes the frontend
package layout instead of producing an image with a broken /client/ page.
"""

from __future__ import annotations

import argparse
import importlib
import shutil
import sys
from pathlib import Path


def default_web_root() -> Path:
    package = importlib.import_module("comfyui_frontend_package")
    package_dir = Path(package.__file__).resolve().parent
    return package_dir / "static"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source",
        type=Path,
        default=Path("/opt/prepare/client"),
        help="directory containing index.html and client assets",
    )
    parser.add_argument(
        "--web-root",
        type=Path,
        default=None,
        help="ComfyUI frontend static root; auto-detected from the installed package",
    )
    parser.add_argument(
        "--dest-name",
        default="client",
        help="subdirectory below the frontend root (default: client)",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.dest_name or Path(args.dest_name).name != args.dest_name:
        print(f"invalid destination name: {args.dest_name!r}", file=sys.stderr)
        return 2

    source = args.source.resolve()
    web_root = (args.web_root or default_web_root()).resolve()
    destination = web_root / args.dest_name

    required = [
        source / "index.html",
        source / "styles.css",
        source / "js" / "app.js",
        source / "workflows" / "index.json",
        source / "workflows" / "h3-image-edit.definition.json",
        source / "workflows" / "h3-image-edit.prompt.json",
        source / "workflows" / "2_edit_参考图改图.ui.json",
    ]
    missing = [str(path) for path in required if not path.is_file()]
    if missing:
        print("client source is incomplete:", file=sys.stderr)
        for path in missing:
            print(f"  missing: {path}", file=sys.stderr)
        return 1

    if not (web_root / "index.html").is_file():
        print(
            f"ComfyUI frontend root has no index.html: {web_root}\n"
            "The upstream frontend package layout may have changed; update install-client.py.",
            file=sys.stderr,
        )
        return 1

    if source == destination or source.is_relative_to(destination):
        print("client source must not be inside the destination", file=sys.stderr)
        return 2

    if destination.is_symlink():
        print(f"refusing to replace symlink: {destination}", file=sys.stderr)
        return 1
    if destination.exists():
        shutil.rmtree(destination)

    shutil.copytree(source, destination)
    file_count = sum(1 for path in destination.rglob("*") if path.is_file())
    print(f"installed AIGC client to {destination} ({file_count} files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
