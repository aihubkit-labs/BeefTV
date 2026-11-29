#!/usr/bin/env python3
"""Verify draft uploads and reconcile GitHub's normalized download filenames."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import quote


def filename_marker(name):
    latest = name.rfind('-latest-')
    if latest >= 0:
        return name[latest:]
    versions = list(re.finditer(r'-v\d+\.\d+\.\d+-', name))
    return name[versions[-1].start():] if versions else ''


def reconcile(directory, assets, notes):
    local = sorted(p for p in directory.iterdir() if p.name != 'SHA256SUMS.txt')
    remote = [a for a in assets if a['name'] != 'SHA256SUMS.txt']
    if len(remote) != len(local):
        raise ValueError('Uploaded release asset count differs from the build inventory')
    by_content = defaultdict(list)
    names = set()
    for asset in remote:
        name = asset['name']
        if not name or any(c in name for c in '/\\\r\n') or name in ('.', '..') or asset['state'] != 'uploaded':
            raise ValueError('Invalid or incomplete release upload')
        if name in names:
            raise ValueError('Duplicate release filename: ' + name)
        names.add(name)
        by_content[(asset['digest'], asset['size'])].append(asset)
    mapping, checksums = {}, []
    # Reserve exact names first: versioned files and latest copies share bytes.
    local.sort(key=lambda path: path.name not in names)
    for path in local:
        with path.open('rb') as stream:
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        candidates = by_content[('sha256:' + digest, path.stat().st_size)]
        matching = next((a for a in candidates if a['name'] == path.name), None)
        if matching is None:
            marker = filename_marker(path.name)
            marked = [a for a in candidates if marker and filename_marker(a['name']) == marker]
            if len(marked) == 1:
                matching = marked[0]
            elif marker:
                raise ValueError('Uploaded asset filename marker was changed or is missing: ' + path.name)
            elif len(candidates) == 1:
                matching = candidates[0]
            else:
                raise ValueError('Cannot verify uploaded bytes for ' + path.name)
        candidates.remove(matching)
        mapping[path.name] = matching['name']
        checksums.append(f"{digest}  {matching['name']}\n")
    (directory / 'SHA256SUMS.txt').write_text(''.join(checksums), encoding='utf-8')
    # Replace download references only; the displayed application name stays intact.
    for original, uploaded in mapping.items():
        notes = notes.replace('`' + original + '`', '`' + uploaded + '`')
        notes = notes.replace(quote(original, safe=''), quote(uploaded, safe=''))
    return notes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', required=True)
    parser.add_argument('--assets-dir', type=Path, required=True)
    parser.add_argument('--notes', type=Path, required=True)
    args = parser.parse_args()
    release = json.loads(subprocess.check_output(['gh', 'release', 'view', args.tag, '--json', 'isDraft,assets'], encoding='utf-8'))
    if not release['isDraft']:
        raise ValueError('Only draft release uploads may be reconciled')
    notes = reconcile(args.assets_dir, release['assets'], args.notes.read_text(encoding='utf-8'))
    args.notes.write_text(notes, encoding='utf-8')


if __name__ == '__main__':
    main()
