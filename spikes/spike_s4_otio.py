"""S4: hand-written minimal OTIO (2 angles, offset, V3 with 3 segments) imported into Resolve 20.

Plan used (25 fps, recIn relative to timeline start, srcOut exclusive, relative to clip):
  angle 1 = cam1.mov (TC 10:00:00:00) offset 0
  angle 2 = cam2.mov (TC 10:00:02:12) offset 37
  V1 cam1 src[0,250)  rec 0
  V2 cam2 src[0,250)  rec 37          (leading Gap of 37)
  V3 cam1 src[0,80)   rec 0 | cam2 src[43,123) rec 80 | cam1 src[160,250) rec 160
  A1 cam1 src[0,250)  rec 0
Two variants of Clip.source_range.start_time:
  'tc'  : source TC frames + srcIn (OTIO convention, matches available_range)
  'rel' : srcIn only (0-based)
Imports both into the open spike project and reads the placements back.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

FPS = 25
MEDIA = os.path.join(HERE, "media")
OUT = os.path.join(HERE, "out")
SRC = {1: ("cam1.mov", 10 * 3600 * FPS), 2: ("cam2.mov", 10 * 3600 * FPS + 2 * FPS + 12)}
CLIP_LEN = 250
TRACKS = [
    ("Video", "Cam 1", [(1, 0, 250, 0)]),
    ("Video", "Cam 2", [(2, 0, 250, 37)]),
    ("Video", "MONTAGE", [(1, 0, 80, 0), (2, 43, 123, 80), (1, 160, 250, 160)]),
    ("Audio", "A1", [(1, 0, 250, 0)]),
]
EXPECTED, _count = {}, {"Video": 0, "Audio": 0}
for _kind, _name, _items in TRACKS:  # expected (name, recIn, duration, leftOffset) per track
    _count[_kind] += 1
    EXPECTED[f"{_kind[0]}{_count[_kind]}"] = [[SRC[a][0], rec, so - si, si] for a, si, so, rec in _items]


def rt(v):
    return {"OTIO_SCHEMA": "RationalTime.1", "rate": float(FPS), "value": float(v)}


def tr(start, dur):
    return {"OTIO_SCHEMA": "TimeRange.1", "start_time": rt(start), "duration": rt(dur)}


def file_url(p):
    return "file:///" + p.replace("\\", "/")


def make_otio(variant, name, schema="Clip.2", url="path"):
    tracks = []
    for kind, tname, items in TRACKS:
        children, cursor = [], 0
        for angle, si, so, rec in items:
            if rec > cursor:
                children.append({"OTIO_SCHEMA": "Gap.1", "name": "", "metadata": {},
                                 "source_range": tr(0, rec - cursor), "effects": [], "markers": []})
            fname, tc0 = SRC[angle]
            base = tc0 if variant == "tc" else 0
            full = os.path.join(MEDIA, fname)
            ref = {"OTIO_SCHEMA": "ExternalReference.1", "name": fname, "metadata": {},
                   "target_url": full if url == "path" else file_url(full),
                   "available_range": tr(base, CLIP_LEN)}
            clip = {"OTIO_SCHEMA": schema, "name": fname, "metadata": {},
                    "source_range": tr(base + si, so - si), "effects": [], "markers": [], "enabled": True}
            if schema == "Clip.2":
                clip["media_references"] = {"DEFAULT_MEDIA": ref}
                clip["active_media_reference_key"] = "DEFAULT_MEDIA"
            else:
                clip["media_reference"] = ref
            children.append(clip)
            cursor = rec + so - si
        tracks.append({"OTIO_SCHEMA": "Track.1", "name": tname, "kind": kind, "metadata": {},
                       "source_range": None, "children": children, "effects": [], "markers": []})
    return {"OTIO_SCHEMA": "Timeline.1", "name": name, "metadata": {},
            "global_start_time": rt(3600 * FPS),
            "tracks": {"OTIO_SCHEMA": "Stack.1", "name": "tracks", "metadata": {}, "source_range": None,
                       "children": tracks, "effects": [], "markers": []}}


def main():
    from resolve_env import connect
    from spike_s5_append import dump_tracks
    R0 = json.load(open(os.path.join(OUT, "s5_result.json"), encoding="utf-8"))
    resolve = connect()
    pm = resolve.GetProjectManager()
    proj = pm.LoadProject(R0["project"]) or pm.GetCurrentProject()
    assert proj.GetName() == R0["project"], f"current project is {proj.GetName()}, refusing"
    mp = proj.GetMediaPool()
    result = {"expected": EXPECTED}
    # WARNING (crash observed 2026-11-26): re-importing with a timelineName that already exists in the
    # project, right after a cancelled import, crashed Resolve 20.0.0.49 ("transaction 'Import Timeline'
    # still open"). Timeline names are therefore made unique per run. Only the 'tc/path' variants are
    # known-good; the 'url' and 'rel' variants are known to be rejected (kept for the record, skipped).
    import time
    stamp = time.strftime("%H%M%S")
    known_bad = {("tc", "Clip.1", "url"), ("tc", "Clip.2", "url"), ("rel", "Clip.2", "path")}
    run_bad = "--include-rejected" in sys.argv
    for variant, schema, url, imp in [("tc", "Clip.1", "url", True), ("tc", "Clip.1", "path", True),
                                      ("tc", "Clip.2", "url", True), ("tc", "Clip.2", "path", True),
                                      ("rel", "Clip.2", "path", True), ("tc", "Clip.2", "path", False)]:
        if (variant, schema, url) in known_bad and not run_bad:
            continue
        name = f"S4_{variant}_{schema.replace('.', '')}_{url}_{'imp' if imp else 'pool'}_{stamp}"
        variant_key = name
        path = os.path.join(OUT, name + ".otio")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(make_otio(variant, name, schema, url), f, indent=2)
        opts = {"timelineName": name, "importSourceClips": imp}
        if not imp:
            opts["sourceClipsFolders"] = [mp.GetRootFolder()]
        tl = mp.ImportTimelineFromFile(path, opts)
        print(f"== {name}: ImportTimelineFromFile ->", "Timeline" if tl else tl)
        variant = variant_key
        if not tl:
            result[variant] = None
            time.sleep(3)  # let Resolve close the failed import transaction before the next call
            continue
        tracks = dump_tracks(tl)
        got = {k: [[i["mpi"], i["GetStart"] - tl.GetStartFrame(), i["GetDuration"], i["GetLeftOffset"]]
                   for i in v["items"]] for k, v in tracks.items() if v["items"]}
        ok = all(got.get(k) == v for k, v in EXPECTED.items())
        print("   startTC", tl.GetStartTimecode(), "tracks V", tl.GetTrackCount("video"), "A", tl.GetTrackCount("audio"))
        for k, v in got.items():
            exp = EXPECTED.get(k)
            print("  ", k, v, "OK" if v == exp else f"!= expected {exp}")
        print("   MATCH:", ok)
        result[variant] = {"startTC": tl.GetStartTimecode(), "got": got, "match": ok}
    json.dump(result, open(os.path.join(OUT, "s4_result.json"), "w"), indent=2)
    pm.SaveProject()


if __name__ == "__main__":
    main()
