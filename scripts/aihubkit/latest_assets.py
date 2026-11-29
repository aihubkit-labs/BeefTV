"""Add stable download copies to an already validated branded release inventory."""
import re
import shutil
from urllib.parse import quote


def latest_assets(directory, tag, brands, targets):
    version = tag.removeprefix('aihubkit-')
    copies = {}
    for brand in brands:
        brand_id = brand['id']
        if not re.fullmatch('[a-z][a-z0-9-]{0,31}', brand_id):
            raise ValueError('Invalid stable brand ID')
        for target, installer in targets.items():
            for suffix in (installer, '.zip'):
                name = f"{brand['artifactName']}-latest-{target}{suffix}"
                source = directory / f"{brand['artifactName']}-{version}-{target}{suffix}"
                if name in copies or (directory / name).exists():
                    raise ValueError('Duplicate latest asset: ' + name)
                if source.is_symlink() or not source.is_file() or source.stat().st_size == 0:
                    raise ValueError('Missing or empty latest source: ' + source.name)
                copies[name] = source
    # Validate the entire inventory before creating any copies.
    for name, source in copies.items():
        shutil.copyfile(source, directory / name)
    return set(copies)


def latest_notes(brands, targets, repository):
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise ValueError('Latest download links require a GitHub owner/repository')
    rows = ['## 固定下载链接', '',
            '以下额外的 latest 文件与本次版本文件内容一致。官网可长期使用这些链接，后续正式发布成功后自动指向新版本。', '',
            '| 客户端 | 品牌 ID | 平台 | 最新安装包 | 最新便携包 |', '| --- | --- | --- | --- | --- |']
    base = f'https://github.com/{repository}/releases/latest/download/'
    for brand in brands:
        for target, suffix in targets.items():
            name = f"{brand['artifactName']}-latest-{target}"
            installer = name + suffix
            archive = name + '.zip'
            rows.append(
                f"| {brand['appName']} | {brand['id']} | {target} "
                f"| [安装包]({base}{quote(installer, safe='')})（`{installer}`） "
                f"| [ZIP]({base}{quote(archive, safe='')})（`{archive}`） |"
            )
    return '\n'.join(rows) + '\n'
