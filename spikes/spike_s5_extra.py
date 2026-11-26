"""S5 extra checks on the open spike project: stereo clip on mono track, overlap, out-of-order list."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from resolve_env import connect  # noqa: E402
from spike_s5_append import dump_tracks, item_info  # noqa: E402

R0 = json.load(open(os.path.join(HERE, "out", "s5_result.json"), encoding="utf-8"))
resolve = connect()
pm = resolve.GetProjectManager()
proj = pm.LoadProject(R0["project"]) or pm.GetCurrentProject()
assert proj.GetName() == R0["project"], f"current project is {proj.GetName()}, refusing"
mp = proj.GetMediaPool()
clips = {c.GetName(): c for c in mp.GetRootFolder().GetClipList()}
c1, c2 = clips["cam1.mov"], clips["cam2.mov"]

tl = mp.CreateEmptyTimeline("S5_D_extra")
proj.SetCurrentTimeline(tl)
T0 = tl.GetStartFrame()
print("A1 type", tl.GetTrackSubType("audio", 1))
print("AddTrack mono", tl.AddTrack("audio", "mono"))
print("AddTrack video", tl.AddTrack("video"))
out = {}


def app(tag, infos):
    res = mp.AppendToTimeline(infos)
    out[tag] = [item_info(x) for x in (res or [])]
    print(tag, "returned", res if not res else [(x["mpi"], x["GetStart"], x["GetDuration"], x["GetLeftOffset"]) for x in out[tag]])


app("stereo_on_mono_A2", [{"mediaPoolItem": c1, "startFrame": 0, "endFrame": 50,
                           "trackIndex": 2, "recordFrame": T0, "mediaType": 2}])
# out-of-order list on V1
app("out_of_order_V1", [
    {"mediaPoolItem": c1, "startFrame": 100, "endFrame": 150, "trackIndex": 1, "recordFrame": T0 + 100, "mediaType": 1},
    {"mediaPoolItem": c2, "startFrame": 0, "endFrame": 100, "trackIndex": 1, "recordFrame": T0, "mediaType": 1},
])
# overlap on V1: [T0+50, T0+125) over existing items
app("overlap_V1", [{"mediaPoolItem": c2, "startFrame": 200, "endFrame": 275 - 50, "trackIndex": 1,
                    "recordFrame": T0 + 50, "mediaType": 1}])
# srcOut beyond clip length (250 frames)
app("beyond_end_V2", [{"mediaPoolItem": c1, "startFrame": 200, "endFrame": 300, "trackIndex": 2,
                       "recordFrame": T0, "mediaType": 1}])
tracks = dump_tracks(tl)
for k, v in tracks.items():
    print(k, v["subType"], [(i["mpi"], i["GetStart"], i["GetEnd"], i["GetDuration"], i["GetLeftOffset"]) for i in v["items"]])
json.dump({"calls": out, "tracks": tracks}, open(os.path.join(HERE, "out", "s5_extra.json"), "w"), indent=2, default=str)
pm.SaveProject()
