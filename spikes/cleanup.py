"""Delete every spike project (name starts with P0_Spike_) in the current Project Manager folder.
Touches nothing else. Usage: py -3.13 spikes/cleanup.py [--dry-run]"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from resolve_env import connect  # noqa: E402

PREFIX = "P0_Spike_"
dry = "--dry-run" in sys.argv
resolve = connect()
assert resolve, "Resolve not reachable"
pm = resolve.GetProjectManager()
cur = pm.GetCurrentProject()
print("current project:", cur.GetName() if cur else None, "| folder:", pm.GetCurrentFolder())
names = [n for n in (pm.GetProjectListInCurrentFolder() or []) if n.startswith(PREFIX)]
print("spike projects:", names)
if cur and cur.GetName().startswith(PREFIX) and not dry:
    print("CloseProject", cur.GetName(), "->", pm.CloseProject(cur))
for n in names:
    if dry:
        continue
    print("DeleteProject", n, "->", pm.DeleteProject(n))
print("remaining spike projects:", [n for n in (pm.GetProjectListInCurrentFolder() or []) if n.startswith(PREFIX)])
