"""S5: probe MediaPool.AppendToTimeline semantics on Resolve 20 (run with Python 3.13).

Creates a throw-away project P0_Spike_<ts>, imports spikes/media/cam*.mov, runs
a series of placements and dumps everything read back to spikes/out/s5_result.json.
Leaves the project open (named in the output) so S4 can reuse it; cleanup.py deletes it.
"""
import datetime
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from resolve_env import connect  # noqa: E402

MEDIA = os.path.join(HERE, "media")
OUT = os.path.join(HERE, "out")


def item_info(it):
    d = {"name": it.GetName()}
    for k in ("GetStart", "GetEnd", "GetDuration", "GetLeftOffset", "GetRightOffset",
              "GetSourceStartFrame", "GetSourceEndFrame", "GetSourceStartTime", "GetSourceEndTime"):
        fn = getattr(it, k, None)
        try:
            d[k] = fn() if fn else "n/a"
        except Exception as e:  # noqa: BLE001
            d[k] = f"err {e}"
    mpi = it.GetMediaPoolItem()
    d["mpi"] = mpi.GetName() if mpi else None
    return d


def dump_tracks(tl):
    res = {}
    for kind in ("video", "audio"):
        for i in range(1, tl.GetTrackCount(kind) + 1):
            key = f"{kind[0].upper()}{i}"
            items = tl.GetItemListInTrack(kind, i) or []
            res[key] = {"name": tl.GetTrackName(kind, i),
                        "subType": tl.GetTrackSubType(kind, i) if kind == "audio" else None,
                        "items": [item_info(x) for x in items]}
    return res


def ensure_tracks(tl, nv=5, na=4, audio_type="stereo"):
    while tl.GetTrackCount("video") < nv:
        assert tl.AddTrack("video"), "AddTrack video failed"
    while tl.GetTrackCount("audio") < na:
        assert tl.AddTrack("audio", audio_type), "AddTrack audio failed"


def main():
    os.makedirs(OUT, exist_ok=True)
    resolve = connect()
    assert resolve, "scriptapp('Resolve') returned None"
    pm = resolve.GetProjectManager()
    name = "P0_Spike_" + datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    proj = pm.CreateProject(name)
    assert proj, f"CreateProject({name}) failed"
    R = {"project": name, "product": resolve.GetProductName(), "version": resolve.GetVersionString()}
    print("project", name)

    R["setFps"] = proj.SetSetting("timelineFrameRate", "25")
    R["setW"] = proj.SetSetting("timelineResolutionWidth", "960")
    R["setH"] = proj.SetSetting("timelineResolutionHeight", "540")
    R["projFps"] = proj.GetSetting("timelineFrameRate")

    mp = proj.GetMediaPool()
    paths = [os.path.join(MEDIA, f"cam{n}.mov") for n in (1, 2, 3)]
    clips = mp.ImportMedia(paths)
    assert clips and len(clips) == 3, f"ImportMedia -> {clips}"
    by = {c.GetName(): c for c in clips}
    c1, c2, c3 = by["cam1.mov"], by["cam2.mov"], by["cam3.mov"]
    R["clipProps"] = {c.GetName(): {k: c.GetClipProperty(k) for k in
                                    ("Start TC", "End TC", "Frames", "Start", "End", "FPS", "Duration")}
                      for c in clips}

    # ---------------- timeline A: core placements ----------------
    tl = mp.CreateEmptyTimeline("S5_A")
    proj.SetCurrentTimeline(tl)
    ensure_tracks(tl)
    T0 = tl.GetStartFrame()
    R["A_startFrame"], R["A_startTC"] = T0, tl.GetStartTimecode()
    calls = {}

    def app(tag, infos):
        res = mp.AppendToTimeline(infos)
        calls[tag] = {"in": [{k: (v if k != "mediaPoolItem" else v.GetName()) for k, v in d.items()}
                             for d in infos],
                      "out": [item_info(x) for x in (res or [])]}
        print(tag, "->", [(x["GetStart"], x["GetEnd"], x["GetDuration"], x["GetLeftOffset"])
                          for x in calls[tag]["out"]])

    # 1. bounds + recordFrame absolute: cam1 src 0..99 at T0, V1 video only
    app("v1_src0_99_rec_T0", [{"mediaPoolItem": c1, "startFrame": 0, "endFrame": 99,
                               "trackIndex": 1, "recordFrame": T0, "mediaType": 1}])
    # 2. srcIn offset + recordFrame offset: cam2 src 10..59 at T0+137, V2 video only
    app("v2_src10_59_rec_T0p137", [{"mediaPoolItem": c2, "startFrame": 10, "endFrame": 59,
                                    "trackIndex": 2, "recordFrame": T0 + 137, "mediaType": 1}])
    # 3. audio only on A3 (cam2 src 10..59 at T0+137)
    app("a3_src10_59_rec_T0p137", [{"mediaPoolItem": c2, "startFrame": 10, "endFrame": 59,
                                    "trackIndex": 3, "recordFrame": T0 + 137, "mediaType": 2}])
    # 4. no mediaType, trackIndex 4: where do video and audio go?
    app("noMediaType_track4", [{"mediaPoolItem": c3, "startFrame": 0, "endFrame": 24,
                                "trackIndex": 4, "recordFrame": T0 + 300}])
    # 5. V5 montage: 3 contiguous segments in one call, same clip reused (cam1 twice)
    app("v5_three_segments", [
        {"mediaPoolItem": c1, "startFrame": 0, "endFrame": 49, "trackIndex": 5, "recordFrame": T0 + 0, "mediaType": 1},
        {"mediaPoolItem": c2, "startFrame": 50, "endFrame": 99, "trackIndex": 5, "recordFrame": T0 + 50, "mediaType": 1},
        {"mediaPoolItem": c1, "startFrame": 100, "endFrame": 149, "trackIndex": 5, "recordFrame": T0 + 100, "mediaType": 1},
    ])
    # 6. float startFrame/endFrame fractional (endFrame=x.0) behaviour vs int: cam3 on V3
    app("v3_float_bounds", [{"mediaPoolItem": c3, "startFrame": 0.0, "endFrame": 100.0,
                             "trackIndex": 3, "recordFrame": float(T0 + 400), "mediaType": 1}])
    # 7. startFrame expressed as source TC frames (10:00:00:00 = 900000): accepted?
    app("v1_src_as_TC", [{"mediaPoolItem": c1, "startFrame": 900000, "endFrame": 900049,
                          "trackIndex": 1, "recordFrame": T0 + 600, "mediaType": 1}])
    R["A_calls"] = calls
    R["A_tracks"] = dump_tracks(tl)

    # ---------------- timeline B: recordFrame relative (small value) ----------------
    tlb = mp.CreateEmptyTimeline("S5_B_relative")
    proj.SetCurrentTimeline(tlb)
    ensure_tracks(tlb, 2, 1)
    calls = {}
    app("rec_25_relative", [{"mediaPoolItem": c1, "startFrame": 0, "endFrame": 24,
                             "trackIndex": 1, "recordFrame": 25, "mediaType": 1}])
    app("rec_omitted", [{"mediaPoolItem": c1, "startFrame": 0, "endFrame": 24,
                         "trackIndex": 2, "mediaType": 1}])
    R["B_startFrame"] = tlb.GetStartFrame()
    R["B_calls"] = calls
    R["B_tracks"] = dump_tracks(tlb)

    # ---------------- timeline C: non-default start TC ----------------
    tlc = mp.CreateEmptyTimeline("S5_C_startTC0")
    proj.SetCurrentTimeline(tlc)
    R["C_setStartTC"] = tlc.SetStartTimecode("00:00:00:00")
    TC = tlc.GetStartFrame()
    R["C_startFrame"], R["C_startTC"] = TC, tlc.GetStartTimecode()
    calls = {}
    app("rec_TC0_plus_10", [{"mediaPoolItem": c1, "startFrame": 0, "endFrame": 24,
                             "trackIndex": 1, "recordFrame": TC + 10, "mediaType": 1}])
    R["C_calls"] = calls
    R["C_tracks"] = dump_tracks(tlc)

    proj.SetCurrentTimeline(tl)
    pm.SaveProject()
    drp = os.path.join(OUT, name + ".drp")
    R["exportProject"] = pm.ExportProject(name, drp)
    R["exportProject_exists"] = os.path.exists(drp)
    R["exportProject_size"] = os.path.getsize(drp) if os.path.exists(drp) else 0

    with open(os.path.join(OUT, "s5_result.json"), "w", encoding="utf-8") as f:
        json.dump(R, f, indent=2, default=str)
    print(json.dumps({k: v for k, v in R.items() if not k.endswith(("_calls", "_tracks"))}, indent=1, default=str))


if __name__ == "__main__":
    main()
