"""Write a TimelinePlan for the fixtures (scripts/make-fixtures.ps1) with a 6-segment montage.

    py -3.13 resolve-bridge/fixture_plan.py <out.plan.json> [--multi]

Same shape as buildTimelinePlan(): one source per clip; V1-V4 / A1-A4 = every clip of a camera at
its normalized offset, V5 MONTAGE = segments cut along the clips of their camera (holes = nothing).
--multi uses fixtures/expected-multi.json (camera 2 = two clips with a hole).
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CUTS = [(0, 3), (150, 1), (300, 2), (400, 4), (600, 2), (649, 4)]  # (timeline frame, camera)


def main():
    multi = "--multi" in sys.argv[2:]
    exp = json.load(open(os.path.join(ROOT, "fixtures", "expected-multi.json" if multi else "expected.json"),
                         encoding="utf-8-sig"))
    clips = exp["clips"] if multi else exp["angles"]
    clips = sorted(clips, key=lambda c: (c["angle"], c["offsetFramesNormalized"]))
    sources = [{"id": f"fixture{n}", "angle": c["angle"], "path": os.path.join(ROOT, c["file"].replace("/", os.sep)),
                "durationFrames": c["durationFrames"]} for n, c in enumerate(clips)]
    total = exp["timelineFrames"]
    placed = [(n, c["angle"], c["offsetFramesNormalized"], c["offsetFramesNormalized"] + c["durationFrames"])
              for n, c in enumerate(clips)]
    cam = lambda k: [{"source": n, "srcIn": 0, "srcOut": e - s, "recIn": s}  # noqa: E731
                     for n, a, s, e in placed if a == k]
    montage = []
    for (start, k), nxt in zip(CUTS, CUTS[1:] + [(total, None)]):
        for n, a, s, e in placed:
            lo, hi = max(start, s), min(nxt[0], e)
            if a == k and hi > lo:
                montage.append({"source": n, "srcIn": lo - s, "srcOut": hi - s, "recIn": lo})
    ids = [1, 2, 3, 4]
    plan = {
        "name": "fixtures_multi_roundtrip" if multi else "fixtures_roundtrip",
        "fps": exp["fps"],
        "durationFrames": total,
        "sources": sources,
        "tracks": [{"kind": "video", "index": k, "name": f"Cam {k}", "items": cam(k)} for k in ids]
        + [{"kind": "video", "index": 5, "name": "MONTAGE", "items": montage}]
        + [{"kind": "audio", "index": k, "name": f"Cam {k}", "items": cam(k)} for k in ids],
    }
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        json.dump(plan, f, indent=2)
    print(sys.argv[1], len(sources), "clips,", len(montage), "montage segments")


if __name__ == "__main__":
    main()
