"""刪除「已合併，而且合併後的 workflow 都成功」的 PR branch。

由 .github/workflows/delete-merged-branches.yml 執行，只看 MERGED_AFTER 之後合併的 PR。
下列情況會保留 branch，等下次執行再判斷：
- 合併後的部署或測試還在跑或失敗，而且 main 上還沒有較新的成功紀錄
- branch 在合併後又有新 commit
- branch 還有開著的 PR，或還有 workflow 在上面執行
"""

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

# 合併後過這麼久仍沒有任何 workflow，才視為這個 PR 不需要部署或測試
NO_RUN_GRACE = timedelta(seconds=60)


def parse_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


class GitHub:
    def __init__(self, repo, token):
        self.repo = repo
        self.base = f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}/repos/{repo}"
        self.token = token

    def request(self, method, path, **params):
        query = f"?{urllib.parse.urlencode(params)}" if params else ""
        req = urllib.request.Request(
            f"{self.base}{path}{query}",
            method=method,
            headers={
                "Authorization": f"Bearer {self.token}",
                "Accept": "application/vnd.github+json",
            },
        )
        with urllib.request.urlopen(req, timeout=30) as res:
            body = res.read()
        return json.loads(body) if body else None

    def merged_pulls(self, base):
        pulls = self.request(
            "GET", "/pulls", state="closed", base=base, sort="updated", direction="desc", per_page=100
        )
        return [p for p in pulls if p["merged_at"]]

    def open_pulls(self):
        return self.request("GET", "/pulls", state="open", per_page=100)

    def branch_sha(self, branch):
        try:
            ref = self.request("GET", f"/git/ref/heads/{urllib.parse.quote(branch)}")
        except urllib.error.HTTPError as err:
            if err.code == 404:
                return None
            raise
        return ref["object"]["sha"]

    def runs(self, **filters):
        return self.request("GET", "/actions/runs", per_page=100, **filters)["workflow_runs"]

    def delete_branch(self, branch):
        self.request("DELETE", f"/git/refs/heads/{urllib.parse.quote(branch)}")


def unresolved_run(gh, pull, base):
    """回傳合併 commit 上還不能算成功的 workflow；都沒問題就回傳 None。"""
    for run in gh.runs(head_sha=pull["merge_commit_sha"], branch=base, event="push"):
        if run["conclusion"] in ("success", "skipped"):
            continue
        # 失敗後已修好，或排隊時被較新的部署取代：較新的成功紀錄已包含這次合併
        newer = gh.runs(branch=base, status="success")
        if any(
            r["workflow_id"] == run["workflow_id"] and r["run_number"] > run["run_number"]
            for r in newer
        ):
            continue
        return run
    return None


def keep_reason(gh, pull, base, open_pulls, now, own_workflow=None):
    """回傳保留 branch 的原因；可以刪就回傳 None。"""
    branch = pull["head"]["ref"]
    if branch == base:
        return "是預設 branch"
    if any(
        (p["head"]["repo"] or {}).get("full_name") == gh.repo and p["head"]["ref"] == branch
        or p["base"]["ref"] == branch
        for p in open_pulls
    ):
        return "還有開著的 PR"
    # PR 關閉時觸發的這個 workflow 自己也算在該 branch 上，要排除，否則會擋住自己
    if any(
        r["status"] != "completed" and r["name"] != own_workflow for r in gh.runs(branch=branch)
    ):
        return "還有 workflow 在這個 branch 上執行"
    run = unresolved_run(gh, pull, base)
    if run:
        return f"{run['name']} 尚未成功（{run['conclusion'] or run['status']}）"
    if (
        now - parse_time(pull["merged_at"]) < NO_RUN_GRACE
        and not gh.runs(head_sha=pull["merge_commit_sha"], branch=base, event="push")
    ):
        return "剛合併，等 workflow 開始"
    # 放最後查，縮短確認到刪除之間的空檔
    if gh.branch_sha(branch) != pull["head"]["sha"]:
        return "合併後又有新 commit"
    return None


def sweep(gh, base, merged_after, now, dry_run=False, own_workflow=None):
    lines = []
    open_pulls = gh.open_pulls()
    for pull in gh.merged_pulls(base):
        branch = pull["head"]["ref"]
        if parse_time(pull["merged_at"]) <= merged_after:
            continue
        if (pull["head"]["repo"] or {}).get("full_name") != gh.repo:
            continue  # fork 的 branch 不歸我們管
        if gh.branch_sha(branch) is None:
            continue
        reason = keep_reason(gh, pull, base, open_pulls, now, own_workflow)
        if reason:
            lines.append(f"- 保留 `{branch}`（#{pull['number']}）：{reason}")
            continue
        if not dry_run:
            gh.delete_branch(branch)
        lines.append(f"- {'可刪除' if dry_run else '已刪除'} `{branch}`（#{pull['number']}）")
    return lines or ["- 沒有待處理的 branch"]


def main():
    gh = GitHub(os.environ["GITHUB_REPOSITORY"], os.environ["GH_TOKEN"])
    lines = sweep(
        gh,
        os.environ.get("BASE_BRANCH", "main"),
        parse_time(os.environ["MERGED_AFTER"]),
        datetime.now(timezone.utc),
        dry_run=os.environ.get("DRY_RUN") == "true",
        own_workflow=os.environ.get("GITHUB_WORKFLOW"),
    )
    print("\n".join(lines))
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
