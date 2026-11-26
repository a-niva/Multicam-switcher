"""Diagnose loading fusionscript.dll from an external Python (S1)."""
import faulthandler
import os
import sys

faulthandler.enable()
RES_DIR = r"C:\Program Files\Blackmagic Design\DaVinci Resolve"
mode = sys.argv[1] if len(sys.argv) > 1 else "plain"
print("python", sys.version.split()[0], "mode", mode, flush=True)
if mode in ("dlldir", "chdir"):
    os.add_dll_directory(RES_DIR)
if mode == "chdir":
    os.chdir(RES_DIR)
sys.path.append(os.path.join(os.environ["PROGRAMDATA"],
                             r"Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting\Modules"))
os.environ["RESOLVE_SCRIPT_LIB"] = os.path.join(RES_DIR, "fusionscript.dll")
import DaVinciResolveScript as dvr  # noqa: E402
print("imported", dvr, flush=True)
r = dvr.scriptapp("Resolve")
print("scriptapp ->", r, flush=True)
if r:
    print(r.GetProductName(), r.GetVersionString(), flush=True)
