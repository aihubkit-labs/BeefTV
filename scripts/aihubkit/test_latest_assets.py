import hashlib
from pathlib import Path
import tempfile
import unittest

from latest_assets import latest_assets, latest_notes


class LatestAssetsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.brands = [{'id': 'first', 'artifactName': '客户 TV'},
                       {'id': 'second', 'artifactName': 'OtherTV'}]
        self.targets = {'windows-amd64': '-setup.exe', 'linux-amd64': '.deb',
                        'darwin-arm64': '.dmg', 'darwin-amd64': '.dmg'}
        self.originals = {}
        for brand in self.brands:
            for target, installer in self.targets.items():
                for suffix in (installer, '.zip'):
                    name = f"{brand['artifactName']}-v1.2.3-{target}{suffix}"
                    self.originals[name] = name.encode()
                    (self.root / name).write_bytes(self.originals[name])

    def test_copies_every_brand_and_target_without_changing_versioned_packages(self):
        names = latest_assets(self.root, 'aihubkit-v1.2.3', self.brands, self.targets)
        self.assertEqual(len(names), 16)
        for brand in self.brands:
            for target, installer in self.targets.items():
                for suffix in (installer, '.zip'):
                    name = f"aihubkit-{brand['id']}-latest-{target}{suffix}"
                    source = f"{brand['artifactName']}-v1.2.3-{target}{suffix}"
                    self.assertIn(name, names)
                    self.assertEqual(hashlib.sha256((self.root / name).read_bytes()).digest(),
                                     hashlib.sha256(self.originals[source]).digest())
        for name, content in self.originals.items():
            self.assertEqual((self.root / name).read_bytes(), content)

    def test_missing_brand_target_prevents_partial_latest_inventory(self):
        (self.root / 'OtherTV-v1.2.3-darwin-amd64.zip').unlink()
        with self.assertRaisesRegex(ValueError, 'Missing'):
            latest_assets(self.root, 'aihubkit-v1.2.3', self.brands, self.targets)
        self.assertFalse(list(self.root.glob('*latest*')))

    def test_brand_rename_and_new_version_keep_the_same_download_links(self):
        notes = latest_notes(self.brands, self.targets, 'example/desktop')
        renamed = [dict(brand, artifactName='New name') for brand in self.brands]
        self.assertEqual(notes, latest_notes(renamed, self.targets, 'example/desktop'))
        self.assertIn('https://github.com/example/desktop/releases/latest/download/aihubkit-first-latest-windows-amd64-setup.exe', notes)
        self.assertNotIn('v1.2.3', notes)


if __name__ == '__main__':
    unittest.main()
