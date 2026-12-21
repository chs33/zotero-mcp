#!/usr/bin/env python3
"""Inventory upstream without checkout/execution; run explicit local check profiles."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
from fnmatch import fnmatchcase
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
LEDGER = ROOT / "maintenance/upstream-ledger.json"


def git(repo: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-c", f"core.hooksPath={os.devnull}", "-c", "diff.external=",
         "-c", "core.fsmonitor=false", "-C", str(repo), *args],
        check=check, capture_output=True, text=True,
    )


def oid(repo: Path, ref: str) -> str:
    return git(repo, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}").stdout.strip()


def bare_cache(path: Path, ledger: dict, fetch: bool) -> None:
    if not path.exists():
        if not fetch:
            raise ValueError("No upstream cache. Use report --fetch first.")
        path.mkdir(parents=True)
        git(path, "init", "--bare", "--template=")
    if git(path, "rev-parse", "--is-bare-repository").stdout.strip() != "true":
        raise ValueError("The upstream cache must be a separate bare repository.")
    if fetch:
        source = ledger["upstream"]
        branch = source["branch"]
        git(path, "check-ref-format", "refs/heads/" + branch)
        # Fetch objects only. Never copy tags, run checkout hooks, or execute code.
        git(path, "-c", "gc.auto=0", "-c", "maintenance.auto=false", "fetch",
            "--no-tags", "--no-recurse-submodules", "--", source["url"],
            f"+refs/heads/{branch}:refs/heads/review-tip")


def paths_from(output: str) -> list[str]:
    return sorted(set(filter(None, output.split("\0"))))


def markdown(value: str) -> str:
    # Subjects/paths are untrusted text, not report structure or shell snippets.
    return (value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("|", "&#124;").replace("`", "&#96;").replace("\r", " ")
            .replace("\n", " "))


def inventory(cache: Path, ledger: dict, tip: str, fetched: bool, root: Path = ROOT) -> str:
    try:
        start = oid(cache, ledger["last_review"]["commit"])
    except subprocess.CalledProcessError as error:
        raise ValueError("Review checkpoint is missing from the cache. Fetch full history and reconcile provenance; do not reset the ledger automatically.") from error
    end = oid(cache, tip)
    ancestry = git(cache, "merge-base", "--is-ancestor", start, end, check=False)
    if ancestry.returncode == 1:
        raise ValueError("Upstream no longer descends from the review checkpoint. Reconcile history manually.")
    ancestry.check_returncode()
    commits = git(cache, "rev-list", "--reverse", f"{start}..{end}").stdout.splitlines()
    excluded = {item["commit"]: item["reason"] for item in ledger["excluded_commits"]}
    lines = ["# Upstream review inventory", "",
             f"Source: {markdown(ledger['upstream']['url'])}",
             f"Checkpoint: `{start}`", f"Tip: `{end}`",
             f"Snapshot: {'fetched now' if fetched else 'cached; freshness not verified'}",
             f"Commits to assess: {len(commits)}", "",
             "This is an inventory, not a source review or approval to integrate.",
             "The ledger has not been advanced. Review each patch before executing its code.", ""]
    dirty = git(root, "status", "--porcelain").stdout
    if dirty:
        lines += ["Fork working tree has uncommitted changes. Preserve them when choosing the integration base.", ""]
    lines += ["## Recorded integrations", ""]
    for entry in ledger["integrations"]:
        lines.append(f"- {markdown(entry['date'])}: {markdown(entry['status'])}; "
                     f"fork commit: {entry.get('fork_commit') or 'not recorded / uncommitted'}; "
                     f"source baseline `{entry['upstream_baseline']}`.")
    lines += ["", "## New commits", "", "| Commit | Subject | Sensitive areas |", "| --- | --- | --- |"]
    all_paths: set[str] = set()
    for commit in commits:
        subject = git(cache, "show", "-s", "--format=%s", commit).stdout.strip()
        # -m includes merge resolutions; per-commit paths retain reverted changes.
        paths = paths_from(git(cache, "diff-tree", "--root", "--no-commit-id", "--name-only",
                               "-z", "-r", "-m", commit).stdout)
        all_paths.update(paths)
        flags = [label for label, patterns in ledger["sensitive_paths"].items()
                 if any(fnmatchcase(path, pattern) for path in paths for pattern in patterns)]
        if commit in excluded:
            flags.insert(0, "EXCLUDED: " + excluded[commit])
        if set(paths) & set(ledger["forbidden_paths"]):
            flags.insert(0, "FORBIDDEN PAYLOAD PATH")
        lines.append(f"| `{commit}` | {markdown(subject)} | {markdown('; '.join(flags) or 'Source review required')} |")
    if not commits:
        lines += ["", "No new commits in this snapshot. Revisit deferred decisions below."]
    lines += ["", "## Paths touched across commits (including later reversions)", ""]
    lines += [f"- `{markdown(path)}`" for path in sorted(all_paths)] or ["None."]
    for key, title in [("deferred_changes", "Deferred changes"), ("pending_operations", "Pending operations"),
                       ("excluded_commits", "Persistent exclusions")]:
        lines += ["", "## " + title, ""]
        lines += ["- " + markdown(json.dumps(item, ensure_ascii=False)) for item in ledger[key]] or ["None."]
    lines += ["", "Next: inspect the source patches, then write incorporate/defer/skip decisions with",
              "benefits, fork conflicts, required checks and migration implications. Consult",
              "docs/fork-preservation.md and docs/upstream-workflow.md.", ""]
    return "\n".join(lines)


def under(path: str, rule: str) -> bool:
    return path.startswith(rule) if rule.endswith("/") else path == rule


def audit(root: Path, ledger: dict, base: str) -> list[str]:
    base = oid(root, base)
    problems = []
    diff = git(root, "diff", "--no-ext-diff", "--no-textconv", "--check", base, check=False)
    if diff.returncode:
        problems.append("Diff check failed:\n" + diff.stdout + diff.stderr)
    tracked = paths_from(git(root, "diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", base).stdout)
    untracked = paths_from(git(root, "ls-files", "--others", "--exclude-standard", "-z").stdout)
    protected = sorted(path for path in set(tracked + untracked)
                       if any(under(path, rule) for rule in ledger["preserved_paths"]))
    if protected:
        problems.append("Protected release paths changed against the fork base: " + ", ".join(protected))
    for path in ledger["forbidden_paths"]:
        if os.path.lexists(root / path):
            problems.append("Forbidden payload path present: " + path)
    # Do not require upstream objects to exist locally. Compare recorded full SHAs
    # against fork ancestry without fetching excluded history into this checkout.
    ancestors = set(git(root, "rev-list", "HEAD").stdout.splitlines())
    for entry in ledger["excluded_commits"]:
        if entry["commit"] in ancestors:
            problems.append("Excluded upstream commit in fork ancestry: " + entry["commit"])
    return problems


def check_commands(profile: str, python: str, root: Path = ROOT) -> list[tuple[Path, list[str]]]:
    plugin = root / "plugin"
    core = [(root, [python, "-m", "unittest", "discover", "-s", "scripts/tests", "-v"]),
            (plugin, ["npm", "run", "typecheck"]),
            (plugin, ["node", "--test", "--test-concurrency=4", "test/**/*.test.ts"]),
            (plugin, ["npm", "run", "build"])]
    backend = [(root, [python, "-m", "pytest", "-q", "--tb=short"])]
    browser = [(plugin, ["node", "scripts/preview.mjs"])] + [
        (plugin, ["node", f"test/ui/{name}.mjs"])
        for name in ("behavior", "remote-picker", "scopes", "paper-list")]
    reader = [(plugin, ["node", "scripts/dev.mjs", "--script", f"test/zotero/{name}.js",
                       "--build", "--home", "home-isolated", "--timeout", "180", *extra])
              for name, extra in [("cite-modes", ["--long-pdf"]), ("cite-formats", [])]]
    reader += [(plugin, ["npm", "run", "build"])]
    return {"audit": [], "core": core, "python": backend, "browser": browser,
            "reader": reader, "full": core + backend + browser + reader}[profile]


def checks(args: argparse.Namespace, ledger: dict) -> int:
    base = args.base or ledger["integrations"][-1]["fork_base"]
    problems = audit(ROOT, ledger, base)
    if problems:
        print("\n".join(problems), file=sys.stderr)
        return 1
    print(f"Audit passed against {base}.")
    commands = check_commands(args.profile, args.python, ROOT)
    for cwd, command in commands:
        print(f"[{cwd.relative_to(ROOT) or '.'}] {shlex.join(command)}")
    if not args.run:
        print("Plan only. Use --run after reviewing the code under test.")
        return 0
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    logs = ROOT / ".upstream-review/checks" / (stamp + "-" + uuid.uuid4().hex[:8])
    logs.mkdir(parents=True)
    env = os.environ.copy()
    for key in ("ZMC_LIVE", "ZMC_LIVE_HANDSHAKE", "ZMC_LIVE_BACKENDS", "ZMC_REAL_INSTALL",
                "ZMC_UI_TEST_FILTER"):
        env.pop(key, None)
    env["ZMC_DEV_DIR"] = ".dev-upstream-review"
    results = {"profile": args.profile, "fork_head": oid(ROOT, "HEAD"), "fork_base": base,
               "working_tree_dirty": bool(git(ROOT, "status", "--porcelain").stdout), "checks": []}
    print(f"Logs: {logs}", flush=True)
    for i, (cwd, command) in enumerate(commands, 1):
        log = logs / f"{i:02d}.log"
        print(f"Running {i}/{len(commands)}: {shlex.join(command)}", flush=True)
        with log.open("w") as stream:
            try:
                completed = subprocess.run(command, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT)
                code = completed.returncode
            except OSError as error:
                stream.write(str(error) + "\n")
                code = 127
        results["checks"].append({"cwd": str(cwd.relative_to(ROOT)), "command": command,
                                  "exit_code": code, "log": log.name})
        (logs / "results.json").write_text(json.dumps(results, indent=2) + "\n")
        print(f"{'PASS' if code == 0 else 'FAIL'}: {log}", flush=True)
        if code:
            print("\n".join(log.read_text(errors="replace").splitlines()[-20:]), file=sys.stderr)
            print("Stopped at the first failure; remaining checks were not run.", file=sys.stderr)
            return 1
    if not commands:
        (logs / "results.json").write_text(json.dumps(results, indent=2) + "\n")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    report = sub.add_parser("report", help="Inventory commits without executing upstream code")
    report.add_argument("--fetch", action="store_true", help="Fetch into the separate bare cache")
    report.add_argument("--cache", type=Path, default=ROOT / ".upstream-review/upstream.git")
    report.add_argument("--tip", default="refs/heads/review-tip")
    report.add_argument("--output", type=Path, help="Write Markdown here instead of stdout")
    check = sub.add_parser("check", help="Audit and show or run a local check profile")
    check.add_argument("--profile", choices=["audit", "core", "python", "browser", "reader", "full"], default="core")
    check.add_argument("--run", action="store_true", help="Execute the printed commands sequentially")
    check.add_argument("--base", help="Pre-integration fork commit for protected-path comparisons")
    check.add_argument("--python", default=sys.executable, help="Python executable in the prepared test environment")
    args = parser.parse_args()
    try:
        ledger = json.loads(LEDGER.read_text())
        if ledger["schema_version"] != 1:
            raise ValueError("Unsupported ledger schema version")
        if args.action == "check":
            return checks(args, ledger)
        cache = args.cache.resolve()
        bare_cache(cache, ledger, args.fetch)
        content = inventory(cache, ledger, args.tip, args.fetch)
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(content)
            print(f"Review inventory: {args.output.resolve()}")
        else:
            print(content, end="")
        return 0
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        detail = error.stderr if isinstance(error, subprocess.CalledProcessError) else str(error)
        print(f"upstream: {detail}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
