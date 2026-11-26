"""Connect to a running DaVinci Resolve from an external Python (S1).

Sets RESOLVE_SCRIPT_API / RESOLVE_SCRIPT_LIB / sys.path itself, so no global
environment configuration is needed. Usage: `from resolve_env import connect`.

MUST run under Python 3.13 (`py -3.13`): on this machine, Python 3.11.9 and 3.12.10 die with an
access violation (exit -1073741819) while loading fusionscript.dll (see spikes/probe_import.py).
"""
import os
import sys
import time

API = os.path.join(os.environ.get("PROGRAMDATA", r"C:\ProgramData"),
                   r"Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting")
LIB = r"C:\Program Files\Blackmagic Design\DaVinci Resolve\fusionscript.dll"

os.environ.setdefault("RESOLVE_SCRIPT_API", API)
os.environ.setdefault("RESOLVE_SCRIPT_LIB", LIB)
_mod = os.path.join(os.environ["RESOLVE_SCRIPT_API"], "Modules")
if _mod not in sys.path:
    sys.path.append(_mod)


def connect(timeout_s=90.0, interval_s=3.0):
    """Return the Resolve object, retrying while Resolve is starting. None on timeout."""
    import DaVinciResolveScript as dvr  # noqa: E402
    deadline = time.time() + timeout_s
    while True:
        resolve = dvr.scriptapp("Resolve")
        if resolve is not None and resolve.GetProjectManager() is not None:
            return resolve
        if time.time() >= deadline:
            return None
        time.sleep(interval_s)


if __name__ == "__main__":
    t0 = time.time()
    r = connect()
    print("scriptapp('Resolve') ->", r, f"after {time.time() - t0:.1f}s")
    if r is not None:
        print("GetProductName  :", r.GetProductName())
        print("GetVersionString:", r.GetVersionString())
        print("GetVersion      :", r.GetVersion())
