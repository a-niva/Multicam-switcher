"""S5 diag: does mediaType=2 (audio only) depend on the current Resolve page?"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from resolve_env import connect  # noqa: E402

R0 = json.load(open(os.path.join(HERE, "out", "s5_result.json"), encoding="utf-8"))
resolve = connect()
pm = resolve.GetProjectManager()
proj = pm.LoadProject(R0["project"]) or pm.GetCurrentProject()
assert proj.GetName() == R0["project"], proj.GetName()
mp = proj.GetMediaPool()
c1 = [c for c in mp.GetRootFolder().GetClipList() if c.GetName() == "cam1.mov"][0]
stamp = int(time.time()) % 100000
start_page = resolve.GetCurrentPage()


def case(tag, media_type, page=None, **extra):
    if page:
        resolve.OpenPage(page)
        time.sleep(1.5)
    tl = mp.CreateEmptyTimeline(f"p_{tag}_{stamp}")
    proj.SetCurrentTimeline(tl)
    tl.AddTrack("audio", "stereo")
    T0 = tl.GetStartFrame()
    info = {"mediaPoolItem": c1, "startFrame": 0, "endFrame": 100, "recordFrame": T0 + 12, "trackIndex": 2,
            "mediaType": media_type}
    info.update(extra)
    r = mp.AppendToTimeline([info]) or []
    got = [x.GetTrackTypeAndIndex() for x in r]
    a = [len(tl.GetItemListInTrack("audio", i) or []) for i in (1, 2)]
    v = [len(tl.GetItemListInTrack("video", i) or []) for i in (1, 2)] if tl.GetTrackCount("video") >= 2 else \
        [len(tl.GetItemListInTrack("video", 1) or [])]
    print(f"{tag:22s} page={resolve.GetCurrentPage():9s} mediaType={media_type!r:5} returned={got} "
          f"audio counts A1,A2={a} video counts={v}")


case("edit_mt2", 2)
case("edit_mt2_float", 2.0)
case("edit_mt1", 1)
case("edit_none", None)
case("media_mt2", 2, page="media")
case("fairlight_mt2", 2, page="fairlight")
case("cut_mt2", 2, page="cut")
case("edit_again_mt2", 2, page="edit")
resolve.OpenPage(start_page)
pm.SaveProject()
