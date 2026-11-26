"""S4 diagnostics: export an AppendToTimeline-built timeline to OTIO with Resolve, re-import it,
and re-try the hand-written files with variations. Run after spike_s5_append.py / spike_s4_otio.py."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from resolve_env import connect  # noqa: E402
from spike_s5_append import dump_tracks  # noqa: E402

OUT = os.path.join(HERE, "out")
R0 = json.load(open(os.path.join(OUT, "s5_result.json"), encoding="utf-8"))
resolve = connect()
pm = resolve.GetProjectManager()
proj = pm.LoadProject(R0["project"]) or pm.GetCurrentProject()
assert proj.GetName() == R0["project"], f"current project is {proj.GetName()}, refusing"
mp = proj.GetMediaPool()


def find_tl(name):
    for i in range(1, proj.GetTimelineCount() + 1):
        t = proj.GetTimelineByIndex(i)
        if t.GetName() == name:
            return t
    return None


def show(tl):
    T0 = tl.GetStartFrame()
    for k, v in dump_tracks(tl).items():
        if v["items"]:
            print("  ", k, [[i["mpi"], i["GetStart"] - T0, i["GetDuration"], i["GetLeftOffset"]] for i in v["items"]])


src = find_tl("S5_A")
proj.SetCurrentTimeline(src)
exp_path = os.path.join(OUT, "resolve_export_S5_A.otio")
print("EXPORT_OTIO const:", getattr(resolve, "EXPORT_OTIO", None))
print("Export ->", src.Export(exp_path, resolve.EXPORT_OTIO), os.path.exists(exp_path))

for path, opts in [
    (exp_path, {"timelineName": "S4_reimport_resolve_export"}),
    (exp_path, {"timelineName": "S4_reimport_resolve_export_noimport", "importSourceClips": False}),
    (os.path.join(OUT, "S4_otio_tc.otio"), {"timelineName": "S4_tc_noopts"}),
    (os.path.join(OUT, "S4_otio_tc.otio"), {}),
    (os.path.join(OUT, "S4_otio_tc.otio"), {"timelineName": "S4_tc_nosrc", "importSourceClips": False,
                                            "sourceClipsFolders": [mp.GetRootFolder()]}),
]:
    tl = mp.ImportTimelineFromFile(path, opts)
    print("Import", os.path.basename(path), {k: v for k, v in opts.items() if k != "sourceClipsFolders"}, "->", tl)
    if tl:
        print("   name", tl.GetName(), "startTC", tl.GetStartTimecode())
        show(tl)
