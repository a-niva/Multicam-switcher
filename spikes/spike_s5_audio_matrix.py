"""S5 diag: single audio-only (mediaType 2) appends, one fresh timeline per case, in the spike project."""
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


def case(tag, si, so, rec, idx, n_audio=4, video_first=None, add_video=4):
    tl = mp.CreateEmptyTimeline(f"m_{tag}_{stamp}")
    proj.SetCurrentTimeline(tl)
    for _ in range(add_video):
        tl.AddTrack("video")
    while tl.GetTrackCount("audio") < n_audio:
        tl.AddTrack("audio", "stereo")
    T0 = tl.GetStartFrame()
    if video_first:
        mp.AppendToTimeline([{"mediaPoolItem": c1, "startFrame": si, "endFrame": so, "recordFrame": T0 + rec,
                              "trackIndex": video_first, "mediaType": 1}])
    r = mp.AppendToTimeline([{"mediaPoolItem": c1, "startFrame": si, "endFrame": so, "recordFrame": T0 + rec,
                              "trackIndex": idx, "mediaType": 2}]) or []
    ok = [(x.GetTrackTypeAndIndex(), x.GetStart() - T0 if x.GetStart() is not None else None) for x in r]
    where = {f"A{i}": [(x.GetStart() - T0, x.GetDuration(), x.GetLeftOffset()) for x in tl.GetItemListInTrack("audio", i)]
             for i in range(1, tl.GetTrackCount("audio") + 1) if tl.GetItemListInTrack("audio", i)}
    print(f"page={resolve.GetCurrentPage()} {tag:20s} src[{si},{so}) rec+{rec} A{idx}: returned={ok} audio={where}")


case("s0_A1", 0, 100, 12, 1)
case("s0_A3", 0, 100, 12, 3)
case("s10_A3_S5like", 10, 59, 137, 3, video_first=2)
case("s10_A1", 10, 59, 137, 1)
case("s0_A3_rec137", 0, 59, 137, 3)
case("s10_A3_novideo", 10, 59, 137, 3)
case("s0_A1_rec0", 0, 100, 0, 1)
case("s0_A1_novtracks", 0, 100, 12, 1, add_video=0)
pm.SaveProject()
