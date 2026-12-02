import importlib.util
from pathlib import Path
import tempfile
import unittest

from extensions import ExtensionContext, ExtensionManager, _parse_manifest


class PromptShortcutsExtensionTests(unittest.TestCase):
    def test_hook_and_summary_route(self):
        ext_dir = Path(__file__).resolve().parent.parent
        manifest = _parse_manifest(ext_dir)
        with tempfile.TemporaryDirectory() as tmp:
            mgr = ExtensionManager(Path(tmp))
            settings = {"shortcuts": ["Check status"], "show_home_widget": True}
            ctx = ExtensionContext(mgr, manifest, settings)
            spec = importlib.util.spec_from_file_location("ps_backend_test", ext_dir / "backend.py")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            mod.register(ctx)
            self.assertEqual(len(ctx.board_hooks), 1)
            ctx.board_hooks[0]({"state": "done", "title": "Verified build"})
            summary = ctx.routes[("GET", "/summary")]({}, {})
            self.assertEqual(summary["completed"], 1)
            self.assertEqual(summary["tracked_events"], 1)
            self.assertEqual(summary["last_title"], "Verified build")
            self.assertEqual(summary["shortcuts"], ["Check status"])


if __name__ == "__main__":
    unittest.main()
