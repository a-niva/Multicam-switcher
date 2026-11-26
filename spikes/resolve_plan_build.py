"""Build a Resolve timeline from a TimelinePlan (PLAN.md §7) and verify it by read-back.

Validated in P0 against DaVinci Resolve Studio 20.0.0.49 (see docs/DECISIONS.md).
Must run with Python 3.13 (3.11/3.12 crash with an access violation when loading fusionscript.dll):
    py -3.13 spikes/resolve_plan_build.py spikes/example_plan.json --prefix P0_Spike --drp spikes/out/x.drp [--delete]

Conversion rules (TimelinePlan -> MediaPool.AppendToTimeline clipInfo):
    T0           = timeline.GetStartFrame()      # 90000 for the default 01:00:00:00 @ 25 fps
    startFrame   = srcIn                         # 0-based frame inside the clip (NOT source TC)
    endFrame     = srcOut                        # exclusive: duration = endFrame - startFrame
    recordFrame  = T0 + recIn                    # absolute timeline frame (includes the start TC)
    trackIndex   = track.index                   # 1-based, in the track type chosen by mediaType
    mediaType    = 1 for video tracks, 2 for audio tracks
Read-back check per item:
    GetStart() == T0 + recIn, GetDuration() == srcOut - srcIn, GetEnd() == GetStart() + GetDuration(),
    GetLeftOffset() == srcIn.
"""
import argparse
import datetime
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from resolve_env import connect  # noqa: E402

NTSC = {(24000, 1001): "23.976", (30000, 1001): "29.97", (60000, 1001): "59.94", (48000, 1001): "47.952"}


def fps_setting(fps):
    key = (fps["num"], fps["den"])
    if key in NTSC:
        return NTSC[key]
    v = fps["num"] / fps["den"]
    return str(int(v)) if v == int(v) else str(v)


def validate(plan):
    """Resolve accepts out-of-range and overlapping clipInfos silently or returns broken items: check first."""
    lengths = {s["angle"]: s["durationFrames"] for s in plan["sources"]}
    errors = []
    for t in plan["tracks"]:
        items = sorted(t["items"], key=lambda i: i["recIn"])
        for a, b in zip(items, items[1:]):
            if a["recIn"] + a["srcOut"] - a["srcIn"] > b["recIn"]:
                errors.append(f"{t['kind']}{t['index']}: overlap at recIn {b['recIn']}")
        for i in items:
            if not (0 <= i["srcIn"] < i["srcOut"] <= lengths[i["angle"]]) or i["recIn"] < 0:
                errors.append(f"{t['kind']}{t['index']}: bad item {i} (clip length {lengths[i['angle']]})")
    return errors


def create_unique_project(pm, prefix, name):
    base = f"{prefix}_{name}_{datetime.datetime.now().strftime('%Y%m%d_%H%M%S')}"
    for n in range(100):
        pname = base if n == 0 else f"{base}_{n}"
        proj = pm.CreateProject(pname)  # returns None if the name already exists: never overwrites
        if proj:
            return proj, pname
    raise RuntimeError("could not create a unique project")


def build(resolve, plan, plan_dir, prefix):
    errors = validate(plan)
    if errors:
        raise ValueError("invalid plan: " + "; ".join(errors))
    pm = resolve.GetProjectManager()
    proj, pname = create_unique_project(pm, prefix, plan["name"])
    # frame rate must be set before any media/timeline exists
    assert proj.SetSetting("timelineFrameRate", fps_setting(plan["fps"])), "SetSetting timelineFrameRate failed"
    mp = proj.GetMediaPool()
    mpi = {}
    for s in plan["sources"]:
        path = s["path"] if os.path.isabs(s["path"]) else os.path.normpath(os.path.join(plan_dir, s["path"]))
        res = mp.ImportMedia([path])
        assert res, f"ImportMedia failed for {path}"
        mpi[s["angle"]] = res[0]
        frames = int(res[0].GetClipProperty("Frames"))
        assert frames >= s["durationFrames"], f"{path}: Resolve sees {frames} frames < plan {s['durationFrames']}"

    tl = mp.CreateEmptyTimeline(plan["name"])
    assert tl, "CreateEmptyTimeline failed"
    proj.SetCurrentTimeline(tl)
    for kind in ("video", "audio"):
        need = max([t["index"] for t in plan["tracks"] if t["kind"] == kind] or [1])
        while tl.GetTrackCount(kind) < need:
            ok = tl.AddTrack(kind) if kind == "video" else tl.AddTrack("audio", "stereo")
            assert ok, f"AddTrack {kind} failed"
    for t in plan["tracks"]:
        tl.SetTrackName(t["kind"], t["index"], t["name"])

    T0 = tl.GetStartFrame()
    infos = []
    for t in plan["tracks"]:
        for i in t["items"]:
            infos.append({"mediaPoolItem": mpi[i["angle"]], "startFrame": i["srcIn"], "endFrame": i["srcOut"],
                          "recordFrame": T0 + i["recIn"], "trackIndex": t["index"],
                          "mediaType": 1 if t["kind"] == "video" else 2})
    appended = mp.AppendToTimeline(infos) if infos else []
    assert len(appended or []) == len(infos), f"AppendToTimeline returned {len(appended or [])}/{len(infos)}"
    return proj, pname, tl, mpi


def verify(tl, plan, mpi):
    T0 = tl.GetStartFrame()
    rows, ok = [], True
    names = {a: m.GetName() for a, m in mpi.items()}
    for t in plan["tracks"]:
        got = sorted(tl.GetItemListInTrack(t["kind"], t["index"]) or [], key=lambda x: x.GetStart())
        exp = sorted(t["items"], key=lambda i: i["recIn"])
        if len(got) != len(exp):
            ok = False
            rows.append(f"{t['kind']}{t['index']}: {len(got)} items, expected {len(exp)}")
            continue
        for g, e in zip(got, exp):
            dur = e["srcOut"] - e["srcIn"]
            m = g.GetMediaPoolItem()
            actual = (g.GetStart() - T0, g.GetDuration(), g.GetLeftOffset(), g.GetEnd() - g.GetStart(),
                      m.GetName() if m else None)
            wanted = (e["recIn"], dur, e["srcIn"], dur, names[e["angle"]])
            good = actual == wanted
            ok &= good
            rows.append(f"{t['kind'][0].upper()}{t['index']} {'OK ' if good else 'BAD'} "
                        f"rec={actual[0]} dur={actual[1]} srcIn={actual[2]} clip={actual[4]}"
                        + ("" if good else f"  expected rec={wanted[0]} dur={wanted[1]} srcIn={wanted[2]} clip={wanted[4]}"))
    return ok, rows, T0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("plan")
    ap.add_argument("--prefix", default="Multicam")
    ap.add_argument("--drp", help="ExportProject target .drp")
    ap.add_argument("--delete", action="store_true", help="close and delete the created project at the end")
    ap.add_argument("--result", help="write a JSON result here")
    a = ap.parse_args()
    plan_path = os.path.abspath(a.plan)
    plan = json.load(open(plan_path, encoding="utf-8"))
    resolve = connect()
    if resolve is None:
        sys.exit("scriptapp('Resolve') returned None: is Resolve running, External scripting = Local, Python 3.13?")
    pm = resolve.GetProjectManager()
    proj, pname, tl, mpi = build(resolve, plan, os.path.dirname(plan_path), a.prefix)
    ok, rows, T0 = verify(tl, plan, mpi)
    print(f"project {pname}  timeline '{tl.GetName()}' start {tl.GetStartTimecode()} (frame {T0})")
    print("\n".join(rows))
    print("VERIFY:", "PASS" if ok else "FAIL")
    res = {"project": pname, "T0": T0, "verify": ok, "rows": rows}
    pm.SaveProject()
    if a.drp:
        drp = os.path.abspath(a.drp)
        os.makedirs(os.path.dirname(drp), exist_ok=True)
        res["drp"] = pm.ExportProject(pname, drp)
        print("ExportProject ->", res["drp"], drp, os.path.getsize(drp) if os.path.exists(drp) else "missing")
    if a.delete:
        res["closed"] = pm.CloseProject(proj)
        res["deleted"] = pm.DeleteProject(pname)
        print("CloseProject ->", res["closed"], " DeleteProject ->", res["deleted"])
    if a.result:
        json.dump(res, open(a.result, "w", encoding="utf-8"), indent=2)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
