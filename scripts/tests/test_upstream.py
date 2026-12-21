"""Hermetic tests for the maintenance helper; no app, network or live data."""
import argparse
from contextlib import redirect_stdout, redirect_stderr
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("upstream", Path(__file__).parents[1] / "upstream.py")
upstream = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(upstream)


class MaintenanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "fork"
        self.root.mkdir()
        upstream.git(self.root, "init", "--initial-branch=main", "--template=")
        (self.root / "identity.json").write_text("fork\n")
        self.base = self.commit("initial")
        self.ledger = {
            "upstream": {"url": str(self.root), "branch": "main"},
            "last_review": {"commit": self.base},
            "integrations": [{"date": "2026-12-17", "status": "validated-working-tree",
                              "fork_commit": None, "fork_base": self.base,
                              "upstream_baseline": self.base}],
            "excluded_commits": [], "deferred_changes": [], "pending_operations": [],
            "preserved_paths": ["identity.json", "workflows/"],
            "forbidden_paths": ["assets/payload.cmd"],
            "sensitive_paths": {"startup": ["assets/*"]},
        }
        self.cache = Path(self.temp.name) / "cache.git"

    def commit(self, message):
        upstream.git(self.root, "add", ".")
        upstream.git(self.root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                     "-c", "commit.gpgsign=false", "commit", "-m", message)
        return upstream.oid(self.root, "HEAD")

    def fetch(self):
        upstream.bare_cache(self.cache, self.ledger, True)

    def report(self):
        return upstream.inventory(self.cache, self.ledger, "refs/heads/review-tip", False, self.root)

    def test_fetch_inventory_never_changes_fork_or_runs_added_code(self):
        marker = self.root / "executed"
        (self.root / "install.sh").write_text(f"touch '{marker}'\n")
        head = self.commit("add install script")
        refs = upstream.git(self.root, "show-ref").stdout
        before = json.dumps(self.ledger, sort_keys=True)
        self.fetch()
        report = self.report()
        self.assertIn(head, report)
        self.assertIn("install.sh", report)
        self.assertIn("cached; freshness not verified", report)
        self.assertFalse(marker.exists())
        self.assertEqual(upstream.git(self.root, "show-ref").stdout, refs)
        self.assertEqual(upstream.git(self.root, "status", "--porcelain").stdout, "")
        self.assertEqual(json.dumps(self.ledger, sort_keys=True), before)

    def test_reverted_payload_is_flagged_and_subject_is_escaped(self):
        (self.root / "assets").mkdir()
        payload = self.root / "assets/payload.cmd"
        payload.write_text("untrusted")
        bad = self.commit("loader | <script> `code`")
        payload.unlink()
        self.commit("remove loader")
        self.ledger["excluded_commits"] = [{"commit": bad, "reason": "compromised"}]
        self.fetch()
        report = self.report()
        self.assertIn("FORBIDDEN PAYLOAD PATH", report)
        self.assertIn("EXCLUDED: compromised", report)
        self.assertIn("startup", report)
        self.assertIn("loader &#124; &lt;script&gt; &#96;code&#96;", report)
        self.assertEqual(upstream.git(self.root, "diff", "--name-only", self.base, "HEAD").stdout, "")

    def test_unchanged_snapshot_keeps_deferred_decisions_visible(self):
        self.ledger["deferred_changes"] = [{"commit": self.base, "reason": "awaiting compatibility review"}]
        self.fetch()
        report = self.report()
        self.assertIn("No new commits", report)
        self.assertIn("awaiting compatibility review", report)

    def test_rewritten_history_stops_instead_of_resetting_checkpoint(self):
        self.fetch()
        upstream.git(self.root, "checkout", "--orphan", "replacement")
        self.commit("unrelated history")
        upstream.git(self.root, "branch", "-M", "main")
        # Keep the old checkpoint available to distinguish a rewrite from a missing object.
        upstream.git(self.root, "branch", "old-checkpoint", self.base)
        self.fetch()
        with self.assertRaisesRegex(ValueError, "Reconcile history"):
            self.report()

    def test_cache_requires_separate_bare_repository(self):
        with self.assertRaisesRegex(ValueError, "separate bare"):
            upstream.bare_cache(self.root, self.ledger, True)
        with self.assertRaisesRegex(ValueError, "--fetch"):
            upstream.bare_cache(self.cache, self.ledger, False)

    def test_audit_detects_staged_and_untracked_protected_files(self):
        self.assertEqual(upstream.audit(self.root, self.ledger, self.base), [])
        (self.root / "identity.json").write_text("upstream\n")
        upstream.git(self.root, "add", "identity.json")
        (self.root / "workflows").mkdir()
        (self.root / "workflows/publish.yml").write_text("publish\n")
        issues = "\n".join(upstream.audit(self.root, self.ledger, self.base))
        self.assertIn("identity.json", issues)
        self.assertIn("workflows/publish.yml", issues)

    def test_audit_detects_excluded_ancestry_and_payload(self):
        self.ledger["excluded_commits"] = [{"commit": self.base, "reason": "fixture"}]
        (self.root / "assets").mkdir()
        (self.root / "assets/payload.cmd").write_text("payload")
        issues = "\n".join(upstream.audit(self.root, self.ledger, self.base))
        self.assertIn("Excluded upstream commit in fork ancestry", issues)
        self.assertIn("Forbidden payload path present", issues)

    def test_dry_run_does_not_invoke_tests(self):
        args = argparse.Namespace(base=None, profile="full", python=sys.executable, run=False)
        with patch.object(upstream, "ROOT", self.root), patch.object(upstream, "audit", return_value=[]), \
                patch.object(upstream.subprocess, "run", side_effect=AssertionError("must not execute")), \
                redirect_stdout(io.StringIO()):
            self.assertEqual(upstream.checks(args, self.ledger), 0)

    def test_runner_stops_at_failure_and_records_it(self):
        first = [sys.executable, "-c", "raise SystemExit(7)"]
        later = [sys.executable, "-c", "raise AssertionError('must not execute')"]
        args = argparse.Namespace(base=None, profile="core", python=sys.executable, run=True)
        with patch.object(upstream, "ROOT", self.root), \
                patch.object(upstream, "check_commands", return_value=[(self.root, first), (self.root, later)]), \
                redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(upstream.checks(args, self.ledger), 1)
        files = list((self.root / ".upstream-review/checks").glob("*/results.json"))
        self.assertEqual(len(files), 1)
        checks = json.loads(files[0].read_text())["checks"]
        self.assertEqual(len(checks), 1)
        self.assertEqual(checks[0]["exit_code"], 7)

    def test_reader_plan_uses_only_isolated_harness_then_production_build(self):
        commands = upstream.check_commands("reader", sys.executable, self.root)
        for _, command in commands[:-1]:
            self.assertIn("--home", command)
            self.assertIn("home-isolated", command)
            self.assertIn("--build", command)
        self.assertEqual(commands[-1][1], ["npm", "run", "build"])


if __name__ == "__main__":
    unittest.main()
