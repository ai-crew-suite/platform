"""
Zero-token deterministic requirements triage script.

Scans docs/requirements/, docs/implementation/, and workspace code/tests/coverage
to categorize every REQ-### into actionable audit buckets before using any LLM tokens.
"""

from __future__ import annotations

import csv
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REQ_DIR = ROOT / "docs" / "requirements"
IMP_DIR = ROOT / "docs" / "implementation"
CODE_DIRS = [ROOT / "apps", ROOT / "packages", ROOT / "plugins"]
OUT_CSV = ROOT / "audit-triage-report.csv"

REQ_PATTERN = re.compile(r"\b(REQ-\d{3,4})\b")
TEST_FILE_PATTERN = re.compile(r"(\.test\.|\.spec\.|__tests__|/tests?/)")


@dataclass
class ReqRecord:
    req_id: str
    spec_file: str = ""
    title: str = ""
    scope: str = "Unknown"
    imp_files: set[str] = field(default_factory=set)
    src_hits: set[str] = field(default_factory=set)
    test_hits: set[str] = field(default_factory=set)

    @property
    def bucket(self) -> str:
        if self.scope.lower() in {"deferred", "out-of-scope", "out of scope"}:
            return "SKIP_DEFERRED"
        if not self.imp_files and not self.src_hits:
            return "A_MISSING_PLAN_AND_CODE"
        if not self.src_hits:
            return "B_PLANNED_NO_CODE_REF"
        if not self.test_hits:
            return "C_CODE_NO_TEST_REF"
        return "D_CODE_AND_TEST_PRESENT"


def parse_release_scope() -> dict[str, str]:
    scope_map: dict[str, str] = {}
    scope_file = REQ_DIR / "RELEASE-SCOPE.md"
    if not scope_file.exists():
        return scope_map

    for line in scope_file.read_text(encoding="utf-8").splitlines():
        matches = REQ_PATTERN.findall(line)
        if not matches:
            continue
        lower = line.lower()
        if "deferred" in lower:
            status = "Deferred"
        elif "out of scope" in lower or "out-of-scope" in lower:
            status = "Out-of-Scope"
        elif "launch" in lower or "mvp" in lower or "in scope" in lower:
            status = "Launch"
        else:
            status = "Listed"
        for req_id in matches:
            scope_map[req_id] = status
    return scope_map


def parse_requirements(scope_map: dict[str, str]) -> dict[str, ReqRecord]:
    records: dict[str, ReqRecord] = {}
    for md_file in sorted(REQ_DIR.glob("[0-9][0-9]-*.md")):
        if md_file.name == "00-INDEX.md":
            continue
        lines = md_file.read_text(encoding="utf-8").splitlines()
        for idx, line in enumerate(lines):
            # Detect requirement headings or bold definitions
            if line.lstrip().startswith("#") or line.lstrip().startswith("**REQ-"):
                found = REQ_PATTERN.findall(line)
                for req_id in found:
                    rec = records.setdefault(req_id, ReqRecord(req_id=req_id))
                    rec.spec_file = md_file.name
                    rec.title = line.strip("#* ").strip()
                    rec.scope = scope_map.get(req_id, rec.scope)
                    # Check nearby lines for inline Scope metadata
                    window = "\n".join(lines[idx : idx + 8]).lower()
                    if rec.scope == "Unknown":
                        if "deferred" in window:
                            rec.scope = "Deferred"
                        elif "launch" in window:
                            rec.scope = "Launch"
    return records


def scan_implementation_plans(records: dict[str, ReqRecord]) -> None:
    for md_file in sorted(IMP_DIR.glob("*.md")):
        content = md_file.read_text(encoding="utf-8")
        for req_id in set(REQ_PATTERN.findall(content)):
            if req_id in records:
                records[req_id].imp_files.add(md_file.name)


def scan_codebase(records: dict[str, ReqRecord]) -> None:
    allowed_ext = {".ts", ".tsx", ".js", ".sql", ".yaml", ".yml"}
    for base_dir in CODE_DIRS:
        if not base_dir.exists():
            continue
        for file_path in base_dir.rglob("*"):
            if not file_path.is_file() or file_path.suffix not in allowed_ext:
                continue
            rel = str(file_path.relative_to(ROOT))
            if any(part in rel for part in ("node_modules/", "/dist/", "/coverage/")):
                continue
            try:
                text = file_path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            for req_id in set(REQ_PATTERN.findall(text)):
                if req_id not in records:
                    continue
                if TEST_FILE_PATTERN.search(rel):
                    records[req_id].test_hits.add(rel)
                else:
                    records[req_id].src_hits.add(rel)


def summarize_low_coverage() -> list[tuple[str, float]]:
    low_files: list[tuple[str, float]] = []
    for cov_file in ROOT.glob("*/*/coverage/coverage-summary.json"):
        data = json.loads(cov_file.read_text(encoding="utf-8"))
        for file_path, metrics in data.items():
            if file_path == "total":
                continue
            branch_pct = metrics.get("branches", {}).get("pct", 100.0)
            stmt_pct = metrics.get("statements", {}).get("pct", 100.0)
            if branch_pct < 60.0 or stmt_pct < 70.0:
                rel = str(Path(file_path).relative_to(ROOT)) if file_path.startswith(str(ROOT)) else file_path
                low_files.append((rel, min(branch_pct, stmt_pct)))
    return sorted(low_files, key=lambda item: item[1])


def main() -> None:
    scope_map = parse_release_scope()
    records = parse_requirements(scope_map)
    scan_implementation_plans(records)
    scan_codebase(records)

    bucket_counts: dict[str, int] = {}
    with OUT_CSV.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["Bucket", "REQ_ID", "Scope", "Spec_File", "Title", "Plan_Files", "Src_Files", "Test_Files"])
        for rec in sorted(records.values(), key=lambda r: (r.bucket, r.req_id)):
            bucket_counts[rec.bucket] = bucket_counts.get(rec.bucket, 0) + 1
            writer.writerow([
                rec.bucket,
                rec.req_id,
                rec.scope,
                rec.spec_file,
                rec.title,
                "; ".join(sorted(rec.imp_files)),
                "; ".join(sorted(rec.src_hits)),
                "; ".join(sorted(rec.test_hits)),
            ])

    print("=== Requirement Triage Summary ===")
    for bucket, count in sorted(bucket_counts.items()):
        print(f"  {bucket:<28} {count}")
    print(f"\nFull CSV written to: {OUT_CSV.relative_to(ROOT)}")

    low_cov = summarize_low_coverage()
    if low_cov:
        print("\n=== Lowest Coverage Source Files (High Risk for Missing Failure Behavior) ===")
        for path, pct in low_cov[:15]:
            print(f"  {pct:5.1f}%  {path}")


if __name__ == "__main__":
    main()

