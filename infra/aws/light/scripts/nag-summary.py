#!/usr/bin/env python3
"""Summarize cdk-nag / CloudFormation validation results from cdk.out/validation-report.json.

Usage:
    python3 -I scripts/nag-summary.py [cdk.out]

Exits 1 if any unacknowledged violations exist.
"""

import json
import sys
from pathlib import Path

out = Path(sys.argv[1] if len(sys.argv) > 1 else "cdk.out")
report = json.loads((out / "validation-report.json").read_text())

violations = 0
for plugin in report["pluginReports"]:
    found = sum(len(v["violatingConstructs"]) for v in plugin["violations"])
    suppressed = plugin.get("suppressedViolations", [])
    violations += found
    print(
        f"{plugin['pluginName']}: violations={found} "
        f"suppressed(listed)={sum(len(s['violatingConstructs']) for s in suppressed)}"
    )
    for item in suppressed:
        for construct in item["violatingConstructs"]:
            print(f"  suppressed {item['ruleName']}  {construct['constructPath']}")
    for item in plugin["violations"]:
        for construct in item["violatingConstructs"]:
            print(f"  VIOLATION {item['ruleName']}  {construct['constructPath']}")

sys.exit(1 if violations else 0)
