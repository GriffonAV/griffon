#!/usr/bin/env python3
"""Build a Griffon plugin ZIP from a native library, manifest, and optional UI."""

import argparse
import os
from pathlib import Path
import re
import tempfile
import tomllib
import zipfile


def frontend_files(root: Path):
    """Yield regular files from the build without following symlinks."""
    if not root.is_dir() or root.is_symlink() or not (root / "index.html").is_file():
        raise ValueError(f"{root} must be a built frontend directory containing index.html")

    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root)
        if path.is_symlink() or any(part.startswith(".") or "\\" in part for part in relative.parts):
            raise ValueError(f"Unsupported frontend path: {relative}")
        if path.is_file():
            yield path, relative
        elif not path.is_dir():
            raise ValueError(f"Unsupported frontend file: {relative}")


def bundle(library: Path, manifest: Path, frontend: Path | None, output: Path):
    """Write the ZIP beside its destination and publish it when complete."""
    if library.suffix != ".so" or manifest.suffix != ".toml" or library.stem != manifest.stem:
        raise ValueError("The .so and .toml must share the same filename stem")
    if output.suffix != ".zip":
        raise ValueError("The output must have a .zip extension")
    with manifest.open("rb") as source:
        plugin = tomllib.load(source).get("plugin")
    if not isinstance(plugin, dict):
        raise ValueError("The manifest must contain a [plugin] table")
    custom_ui = plugin.get("custom_ui") is True
    if custom_ui != (frontend is not None):
        raise ValueError("Provide --frontend when the manifest enables [plugin].custom_ui")
    if frontend is not None:
        if not re.fullmatch(r"libgriffon_[A-Za-z0-9_-]+", manifest.stem):
            raise ValueError("A custom UI requires a libgriffon_<name> filename stem")
        if output.resolve().is_relative_to(frontend.resolve()):
            raise ValueError("Place the output ZIP outside the frontend build")

    with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as temporary:
        temporary_path = Path(temporary.name)
    try:
        with zipfile.ZipFile(temporary_path, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.write(library, library.name)
            archive.write(manifest, manifest.name)
            if frontend is not None:
                prefix = f"{manifest.stem}_custom_ui"
                for path, relative in frontend_files(frontend):
                    archive.write(path, f"{prefix}/{relative.as_posix()}")
        os.replace(temporary_path, output)
    finally:
        temporary_path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", type=Path, required=True, help="Compiled plugin .so")
    parser.add_argument("--manifest", type=Path, required=True, help="Plugin .toml")
    parser.add_argument("--frontend", type=Path, help="Built frontend directory containing index.html")
    parser.add_argument("--output", type=Path, required=True, help="Destination .zip")
    args = parser.parse_args()
    try:
        bundle(args.library, args.manifest, args.frontend, args.output)
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
