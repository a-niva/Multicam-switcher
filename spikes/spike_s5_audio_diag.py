"""S5 diag: why audio clipInfos vanish when mixed with video in one AppendToTimeline call.
Uses the existing spike project (from s5_result.json); one fresh timeline per strategy."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from resolve_env import connect  # noqa: E402

R0 = json.load(open(os.path.join(HERE, "out", "s5_result.json"), encoding="utf-8"))
resolve = connect()
pm = resolve.GetProjectManager()
proj = pm.LoadProject(R0["project"])
assert proj and proj.GetName() == R0["project"]
mp = proj.GetMediaPool()
clips = {c.GetName(): c for c in mp.GetRootFolder().GetClipList()}
c1, c2 = clips["cam1.mov"], clips["cam2.mov"]
print("root clips:", [(c.GetName(), c.GetClipProperty("Audio Ch"), c.GetClipProperty("Type")) for c in mp.GetRootFolder().GetClipList()])
print("c1 audio mapping:", c1.GetAudioMapping())


def newtl(name):
    import time
    tl = mp.CreateEmptyTimeline(f"{name}_{int(time.time()) % 100000}")
    proj.SetCurrentTimeline(tl)
    for _ in range(2):
        tl.AddTrack("audio", "stereo")
    tl.AddTrack("video")
    return tl, tl.GetStartFrame()


def show(tag, tl, ret):
    T0 = tl.GetStartFrame()
    s = {}
    for k in ("video", "audio"):
        for i in range(1, tl.GetTrackCount(k) + 1):
            it = tl.GetItemListInTrack(k, i) or []
            if it:
                s[f"{k[0].upper()}{i}"] = [(x.GetName(), x.GetStart() - T0, x.GetDuration(), x.GetLeftOffset()) for x in it]
    print(tag, "returned", len(ret or []), "->", s)
    print("    returned items:", [(x.GetName(), x.GetTrackTypeAndIndex(), x.GetStart() - T0, x.GetDuration()) for x in (ret or [])])


def V(c, si, so, rec, idx, T0):
    return {"mediaPoolItem": c, "startFrame": si, "endFrame": so, "recordFrame": T0 + rec, "trackIndex": idx, "mediaType": 1}


def A(c, si, so, rec, idx, T0):
    return {"mediaPoolItem": c, "startFrame": si, "endFrame": so, "recordFrame": T0 + rec, "trackIndex": idx, "mediaType": 2}


tl, T0 = newtl("diag_mixed_one_call")
r = mp.AppendToTimeline([V(c1, 0, 100, 12, 1, T0), V(c2, 0, 100, 49, 2, T0), A(c1, 0, 100, 12, 1, T0), A(c2, 0, 100, 49, 2, T0)])
show("mixed one call (V then A)", tl, r)

tl, T0 = newtl("diag_audio_first_one_call")
r = mp.AppendToTimeline([A(c1, 0, 100, 12, 1, T0), A(c2, 0, 100, 49, 2, T0), V(c1, 0, 100, 12, 1, T0), V(c2, 0, 100, 49, 2, T0)])
show("mixed one call (A then V)", tl, r)

tl, T0 = newtl("diag_two_calls")
r1 = mp.AppendToTimeline([V(c1, 0, 100, 12, 1, T0), V(c2, 0, 100, 49, 2, T0)])
r2 = mp.AppendToTimeline([A(c1, 0, 100, 12, 1, T0), A(c2, 0, 100, 49, 2, T0)])
show("video call then audio call", tl, (r1 or []) + (r2 or []))

tl, T0 = newtl("diag_one_call_per_item")
rs = [mp.AppendToTimeline([x]) for x in
      (V(c1, 0, 100, 12, 1, T0), V(c2, 0, 100, 49, 2, T0), A(c1, 0, 100, 12, 1, T0), A(c2, 0, 100, 49, 2, T0))]
show("one call per item", tl, sum((x or [] for x in rs), []))

tl, T0 = newtl("diag_audio_only_multi")
r = mp.AppendToTimeline([A(c1, 0, 100, 12, 1, T0), A(c2, 0, 100, 49, 2, T0), A(c1, 0, 50, 0, 3, T0)])
show("audio-only call, 3 items", tl, r)
pm.SaveProject()
