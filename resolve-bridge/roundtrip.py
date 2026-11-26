"""Round-trip test with a running Resolve: build the plan, read it back, compare, print PASS/FAIL.

    py -3.13 resolve-bridge/roundtrip.py <plan.json> [--out-dir <dir>] [--keep] [--prefix MCRoundtrip]

The test project is named <prefix>_<plan>_<timestamp> and is closed then deleted at the end
(unless --keep). No other project is touched.
"""
import argparse
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from multicam_build import BuildError, run  # noqa: E402

PREFIX = "MCRoundtrip"


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("plan")
    ap.add_argument("--out-dir", default=os.path.join(tempfile.gettempdir(), "mcam_roundtrip"))
    ap.add_argument("--keep", action="store_true", help="keep the test project in Resolve")
    ap.add_argument("--prefix", default=PREFIX, help="test project name prefix (default MCRoundtrip)")
    a = ap.parse_args()
    state, ok = {}, False
    try:
        done = run(a.plan, a.out_dir, a.prefix, state)
        ok = True
    except BuildError as e:
        print("ERROR:", e)
    print(f"project {state.get('project')}  timeline {state.get('timeline')}")
    print("\n".join(state.get("rows", [])))
    if ok:
        print("drp:", done["drp"], os.path.getsize(done["drp"]))
    print("ROUNDTRIP:", "PASS" if ok else "FAIL")
    name = state.get("project")
    if name and name.startswith(a.prefix + "_") and not a.keep:
        pm = state["pm"]
        print("CloseProject ->", pm.CloseProject(state["proj"]), " DeleteProject ->", pm.DeleteProject(name))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
