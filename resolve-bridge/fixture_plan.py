"""Write a TimelinePlan for the fixtures (scripts/make-fixtures.ps1) with a 6-segment montage.

    py -3.13 resolve-bridge/fixture_plan.py <out.plan.json>

Same shape as buildTimelinePlan(): V1-V4 / A1-A4 = full clips at their normalized offsets,
V5 MONTAGE = segments trimmed to each clip.
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CUTS = [(0, 3), (150, 1), (300, 2), (400, 4), (600, 2), (649, 4)]  # (timeline frame, angle)


def main():
    exp = json.load(open(os.path.join(ROOT, "fixtures", "expected.json"), encoding="utf-8"))
    angles = {a["angle"]: a for a in exp["angles"]}
    off = {k: a["offsetFramesNormalized"] for k, a in angles.items()}
    dur = {k: a["durationFrames"] for k, a in angles.items()}
    total = exp["timelineFrames"]
    full = lambda k: [{"angle": k, "srcIn": 0, "srcOut": dur[k], "recIn": off[k]}]  # noqa: E731
    montage = []
    for (start, k), nxt in zip(CUTS, CUTS[1:] + [(total, None)]):
        s, e = max(start, off[k]), min(nxt[0], off[k] + dur[k])
        if e > s:
            montage.append({"angle": k, "srcIn": s - off[k], "srcOut": e - off[k], "recIn": s})
    ids = sorted(angles)
    plan = {
        "name": "fixtures_roundtrip",
        "fps": exp["fps"],
        "durationFrames": total,
        "sources": [{"angle": k, "path": os.path.join(ROOT, angles[k]["file"].replace("/", os.sep)),
                     "durationFrames": dur[k]} for k in ids],
        "tracks": [{"kind": "video", "index": k, "name": f"Cam {k}", "items": full(k)} for k in ids]
        + [{"kind": "video", "index": 5, "name": "MONTAGE", "items": montage}]
        + [{"kind": "audio", "index": k, "name": f"Cam {k}", "items": full(k)} for k in ids],
    }
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=2)
    print(sys.argv[1], len(montage), "montage segments")


if __name__ == "__main__":
    main()
