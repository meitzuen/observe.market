import os
import sys
import unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".github", "scripts")
)
import delete_merged_branches as dmb  # noqa: E402

REPO = "me/repo"
MERGED = datetime(2026, 12, 24, tzinfo=timezone.utc)
NOW = MERGED + timedelta(minutes=10)


def run(conclusion="success", number=1, workflow=7, sha="merge1", branch="main"):
    return {
        "name": "Deploy",
        "workflow_id": workflow,
        "run_number": number,
        "head_sha": sha,
        "head_branch": branch,
        "status": "completed" if conclusion else "in_progress",
        "conclusion": conclusion,
    }


def pull(branch="feat", repo=REPO, base="main"):
    return {
        "number": 1,
        "merged_at": MERGED.isoformat(),
        "merge_commit_sha": "merge1",
        "head": {"ref": branch, "sha": "head1", "repo": {"full_name": repo}},
        "base": {"ref": base},
    }


class FakeGitHub:
    repo = REPO

    def __init__(self, pulls=None, runs=(), open_pulls=(), sha="head1"):
        self.pulls = pulls or [pull()]
        self.all_runs = list(runs)
        self.opened = list(open_pulls)
        self.refs = {p["head"]["ref"]: sha for p in self.pulls}
        self.deleted = []

    def merged_pulls(self, base):
        return self.pulls

    def open_pulls(self):
        return self.opened

    def branch_sha(self, branch):
        return self.refs.get(branch)

    def runs(self, head_sha=None, branch=None, event=None, status=None):
        return [
            r
            for r in self.all_runs
            if (head_sha is None or r["head_sha"] == head_sha)
            and (branch is None or r["head_branch"] == branch)
            and (status is None or r["conclusion"] == status)
        ]

    def delete_branch(self, branch):
        self.deleted.append(branch)
        del self.refs[branch]


class SweepTest(unittest.TestCase):
    def deleted(self, now=NOW, merged_after=MERGED - timedelta(days=1), dry_run=False, own=None, **kw):
        gh = FakeGitHub(**kw)
        dmb.sweep(gh, "main", merged_after, now, dry_run, own)
        return gh.deleted

    def test_deletes_after_success(self):
        self.assertEqual(self.deleted(runs=[run()]), ["feat"])

    def test_keeps_while_running_or_failed(self):
        for conclusion in (None, "failure", "cancelled", "timed_out"):
            with self.subTest(conclusion=conclusion):
                self.assertEqual(self.deleted(runs=[run(conclusion)]), [])

    def test_every_workflow_must_succeed(self):
        self.assertEqual(self.deleted(runs=[run(), run("failure", workflow=8)]), [])

    def test_newer_success_covers_cancelled_or_failed_run(self):
        for conclusion in ("cancelled", "failure"):
            with self.subTest(conclusion=conclusion):
                runs = [run(conclusion), run(number=2, sha="merge2")]
                self.assertEqual(self.deleted(runs=runs), ["feat"])

    def test_older_or_other_workflow_success_does_not_cover(self):
        for other in (run(number=1, sha="old"), run(number=9, workflow=8, sha="merge2")):
            with self.subTest(other=other):
                self.assertEqual(self.deleted(runs=[run("failure", number=2), other]), [])

    def test_no_workflow_waits_for_grace_period(self):
        self.assertEqual(self.deleted(now=MERGED + timedelta(seconds=5)), [])
        self.assertEqual(self.deleted(), ["feat"])

    def test_keeps_branch_with_new_commits(self):
        self.assertEqual(self.deleted(runs=[run()], sha="newer"), [])

    def test_keeps_branch_used_by_open_pull(self):
        for opened in (pull(), pull(branch="child", base="feat")):
            with self.subTest(opened=opened):
                self.assertEqual(self.deleted(runs=[run()], open_pulls=[opened]), [])

    def test_keeps_branch_with_active_workflow(self):
        runs = [run(), run(None, workflow=8, sha="head1", branch="feat")]
        self.assertEqual(self.deleted(runs=runs), [])

    def test_own_run_on_branch_does_not_block(self):
        own = {**run(None, workflow=9, sha="head1", branch="feat"), "name": "Sweep"}
        self.assertEqual(self.deleted(runs=[own], own="Sweep"), ["feat"])
        self.assertEqual(self.deleted(runs=[own], own="Other"), [])

    def test_ignores_forks_old_merges_and_default_branch(self):
        self.assertEqual(self.deleted(runs=[run()], pulls=[pull(repo="x/fork")]), [])
        self.assertEqual(self.deleted(runs=[run()], merged_after=MERGED), [])
        self.assertEqual(self.deleted(runs=[run()], pulls=[pull(branch="main")]), [])

    def test_dry_run_deletes_nothing(self):
        self.assertEqual(self.deleted(runs=[run()], dry_run=True), [])


if __name__ == "__main__":
    unittest.main()
