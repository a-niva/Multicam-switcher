"""Build a DaVinci Resolve project from a TimelinePlan (PLAN.md §7, §9), verify it, export a .drp.

    py -3.13 multicam_build.py --plan <nom>.plan.json --out-dir <dossier>

MUST run with Python 3.13: 3.11/3.12 crash (access violation) while loading fusionscript.dll.
Rules come from docs/DECISIONS.md (validated on Resolve Studio 20.0.0.49):
    T0           = timeline.GetStartFrame()      # read it, never assume 90000
    startFrame   = srcIn                         # 0-based frame inside the clip (NOT the source TC)
    endFrame     = srcOut                        # exclusive
    recordFrame  = T0 + recIn                    # absolute
    trackIndex   = track.index, mediaType = 1 (video) / 2 (audio), always explicit
Plan v2: plan["sources"] holds one entry per clip (a camera may have several clips); every item
names its clip by index: item["source"]. Each clip file is imported once.
Anti-crash rules: never reuse a project/timeline name, stop at the first failure (nothing chained
after a refused call), no OTIO import here.

stdout = one JSON object per line:
    {"step": "...", "progress": 0..1}   {"error": "..."}   {"done": {"project", "timeline", "drp", "items"}}
Exit code 0 on success, 1 on failure.
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import time

API = os.path.join(os.environ.get("PROGRAMDATA", r"C:\ProgramData"),
                   r"Blackmagic Design\DaVinci Resolve\Support\Developer\Scripting")
# The app passes the install folder the user picked (Resolve outside its default folder).
LIB = os.environ.get("RESOLVE_SCRIPT_LIB", r"C:\Program Files\Blackmagic Design\DaVinci Resolve\fusionscript.dll")
RESOLVE_EXE = os.environ.get("MULTICAM_RESOLVE_EXE", r"C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe")
NTSC = {(24000, 1001): "23.976", (30000, 1001): "29.97", (60000, 1001): "59.94", (48000, 1001): "47.952"}
MAX_TRACKS = {"video": 5, "audio": 4}


class BuildError(Exception):
    def __init__(self, message, details=None):
        super().__init__(message)
        self.details = details or []


def emit(obj):
    print(json.dumps(obj), flush=True)  # ASCII-only JSON: independent of the console code page


def progress(step, value):
    emit({"step": step, "progress": round(value, 3)})


def safe_name(name):
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", str(name)).strip(" .")
    return s or "Projet"


def fps_setting(fps):
    key = (fps["num"], fps["den"])
    if key in NTSC:
        return NTSC[key]
    v = fps["num"] / fps["den"]
    return str(int(v)) if v == int(v) else str(round(v, 3))


def source_path(src, plan_dir):
    p = src["path"]
    return p if os.path.isabs(p) else os.path.normpath(os.path.join(plan_dir, p))


def validate(plan, plan_dir):
    """Resolve silently accepts out-of-range clipInfos and breaks on overlaps: check everything first."""
    errors = []
    try:
        fps = plan["fps"]
        if not (int(fps["num"]) > 0 and int(fps["den"]) > 0):
            errors.append("cadence invalide")
        sources = list(plan["sources"])
        tracks = plan["tracks"]
    except (KeyError, TypeError) as e:
        return [f"plan incomplet ({e})"]
    for n, s in enumerate(sources):
        name = f"clip {n + 1} ({os.path.basename(str(s.get('path', '')))})"
        if not isinstance(s.get("durationFrames"), int) or s["durationFrames"] <= 0:
            errors.append(f"{name} : durée invalide")
        if not os.path.isfile(source_path(s, plan_dir)):
            errors.append(f"{name} : fichier introuvable {source_path(s, plan_dir)}")
    seen = set()
    for t in tracks:
        kind, idx = t.get("kind"), t.get("index")
        label = f"{'V' if kind == 'video' else 'A'}{idx}"
        if kind not in MAX_TRACKS or not isinstance(idx, int) or not 1 <= idx <= MAX_TRACKS[kind]:
            errors.append(f"piste invalide {kind} {idx}")
            continue
        if (kind, idx) in seen:
            errors.append(f"piste {label} en double")
        seen.add((kind, idx))
        items = t.get("items", [])
        n_before = len(errors)
        for i in items:
            ref = i.get("source")
            ints = all(isinstance(i.get(k), int) and not isinstance(i.get(k), bool)
                       for k in ("source", "srcIn", "srcOut", "recIn"))
            src = sources[ref] if ints and 0 <= ref < len(sources) else None
            if src is None:
                errors.append(f"{label} : clip {ref} absent du plan ou élément invalide")
            elif not (0 <= i["srcIn"] < i["srcOut"] <= src["durationFrames"]) or i["recIn"] < 0:
                errors.append(f"{label} : élément hors bornes {i} (clip de {src['durationFrames']} images)")
        if len(errors) > n_before:
            continue
        ordered = sorted(items, key=lambda i: i["recIn"])
        for a, b in zip(ordered, ordered[1:]):
            if a["recIn"] + a["srcOut"] - a["srcIn"] > b["recIn"]:
                errors.append(f"{label} : chevauchement à recIn {b['recIn']}")
    return errors


def resolve_running():
    out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq Resolve.exe", "/NH"],
                         capture_output=True, text=True, creationflags=0x08000000).stdout
    return "resolve.exe" in out.lower()


def connect(timeout_s=90.0, interval_s=3.0):
    """Start Resolve if needed, then retry scriptapp('Resolve') for up to timeout_s. None on timeout."""
    os.environ.setdefault("RESOLVE_SCRIPT_API", API)
    os.environ.setdefault("RESOLVE_SCRIPT_LIB", LIB)
    mod = os.path.join(os.environ["RESOLVE_SCRIPT_API"], "Modules")
    if mod not in sys.path:
        sys.path.append(mod)
    if not resolve_running():
        if not os.path.isfile(RESOLVE_EXE):
            raise BuildError(f"DaVinci Resolve introuvable ({RESOLVE_EXE})")
        progress("Démarrage de Resolve", 0.08)
        subprocess.Popen([RESOLVE_EXE], close_fds=True, creationflags=0x00000008)  # DETACHED_PROCESS
    import DaVinciResolveScript as dvr  # noqa: E402
    deadline = time.time() + timeout_s
    while True:
        resolve = dvr.scriptapp("Resolve")
        if resolve is not None and resolve.GetProjectManager() is not None:
            return resolve
        if time.time() >= deadline:
            return None
        time.sleep(interval_s)


def create_unique_project(pm, prefix, name):
    base = f"{prefix}_{safe_name(name)}_{datetime.datetime.now().strftime('%Y%m%d_%H%M%S')}"
    existing = set(pm.GetProjectListInCurrentFolder() or [])
    for n in range(100):
        pname = base if n == 0 else f"{base}_{n}"
        if pname in existing:
            continue
        proj = pm.CreateProject(pname)  # None if the name exists: never overwrites
        if proj:
            return proj, pname
    raise BuildError("impossible de créer un projet Resolve au nom unique")


def build(resolve, plan, plan_dir, prefix, state):
    """Create project + timeline. Fills `state` (project name...) as it goes, so callers can clean up."""
    pm = resolve.GetProjectManager()
    progress("Création du projet", 0.15)
    proj, pname = create_unique_project(pm, prefix, plan["name"])
    state.update(project=pname, proj=proj, pm=pm)
    if not proj.SetSetting("timelineFrameRate", fps_setting(plan["fps"])):  # before any import
        raise BuildError(f"réglage de la cadence {fps_setting(plan['fps'])} refusé par Resolve")

    mp = proj.GetMediaPool()
    mpi = {}  # source index -> MediaPoolItem
    by_path = {}
    sources = plan["sources"]
    for n, s in enumerate(sources):
        progress(f"Import du clip {n + 1}/{len(sources)} (caméra {s['angle']})", 0.2 + 0.3 * n / max(1, len(sources)))
        path = source_path(s, plan_dir)
        key = os.path.normcase(os.path.abspath(path))
        if key not in by_path:  # one import per file, even if two clips point to it
            res = mp.ImportMedia([path])
            if not res:
                raise BuildError(f"Resolve refuse d'importer {path}")
            by_path[key] = res[0]
        item = by_path[key]
        frames = int(item.GetClipProperty("Frames") or 0)
        if frames < s["durationFrames"]:
            raise BuildError(f"{os.path.basename(path)} : Resolve voit {frames} images, le plan en attend "
                             f"{s['durationFrames']}")
        mpi[n] = item

    progress("Création de la timeline", 0.55)
    tl_name = safe_name(plan["name"])
    tl = mp.CreateEmptyTimeline(tl_name)  # new project: the name cannot already exist
    if not tl:
        raise BuildError(f"création de la timeline « {tl_name} » refusée")
    state["timeline"] = tl_name
    proj.SetCurrentTimeline(tl)
    for kind in ("video", "audio"):
        need = max([t["index"] for t in plan["tracks"] if t["kind"] == kind] or [1])
        while tl.GetTrackCount(kind) < need:
            ok = tl.AddTrack(kind) if kind == "video" else tl.AddTrack("audio", "stereo")
            if not ok:
                raise BuildError(f"ajout d'une piste {kind} refusé")
    for t in plan["tracks"]:
        tl.SetTrackName(t["kind"], t["index"], t["name"])

    progress("Placement des clips", 0.65)
    T0 = tl.GetStartFrame()
    infos, wanted = [], []
    for t in plan["tracks"]:
        for i in t["items"]:
            infos.append({"mediaPoolItem": mpi[i["source"]], "startFrame": i["srcIn"], "endFrame": i["srcOut"],
                          "recordFrame": T0 + i["recIn"], "trackIndex": t["index"],
                          "mediaType": 1 if t["kind"] == "video" else 2})
            wanted.append([t["kind"], t["index"]])
    appended = (mp.AppendToTimeline(infos) or []) if infos else []
    if len(appended) != len(infos):
        raise BuildError(f"AppendToTimeline n'a placé que {len(appended)} élément(s) sur {len(infos)}")
    for item, want in zip(appended, wanted):
        got = item.GetTrackTypeAndIndex() if item else None
        if not got or [got[0], int(got[1])] != want:
            raise BuildError(f"un élément prévu sur {want[0]} {want[1]} est arrivé sur {got} : "
                             "redémarrez Resolve puis relancez l'export")
    return tl, mpi


def media_key(m):
    """Identity of a MediaPoolItem: its media id (two clips may share a file name), else its name."""
    if m is None:
        return None
    try:
        mid = m.GetMediaId()
    except Exception:  # noqa: BLE001 - older API without GetMediaId
        mid = None
    return mid or m.GetName()


def verify(tl, plan, mpi):
    """Full read-back against the plan. Returns (ok, rows)."""
    T0 = tl.GetStartFrame()
    names = {n: m.GetName() for n, m in mpi.items()}
    keys = {n: media_key(m) for n, m in mpi.items()}
    rows, ok = [], True
    for kind in ("video", "audio"):
        need = max([t["index"] for t in plan["tracks"] if t["kind"] == kind] or [1])
        if tl.GetTrackCount(kind) != need:
            ok = False
            rows.append(f"{kind}: {tl.GetTrackCount(kind)} pistes, {need} attendues")
    for t in plan["tracks"]:
        label = f"{'V' if t['kind'] == 'video' else 'A'}{t['index']}"
        if tl.GetTrackName(t["kind"], t["index"]) != t["name"]:
            ok = False
            rows.append(f"{label} BAD nom '{tl.GetTrackName(t['kind'], t['index'])}' attendu '{t['name']}'")
        got = sorted(tl.GetItemListInTrack(t["kind"], t["index"]) or [], key=lambda x: x.GetStart())
        exp = sorted(t["items"], key=lambda i: i["recIn"])
        if len(got) != len(exp):
            ok = False
            rows.append(f"{label} BAD {len(got)} élément(s), {len(exp)} attendu(s)")
            continue
        for g, e in zip(got, exp):
            dur = e["srcOut"] - e["srcIn"]
            m = g.GetMediaPoolItem()
            tt = g.GetTrackTypeAndIndex() or [None, None]
            actual = (g.GetStart() - T0, g.GetDuration(), g.GetLeftOffset(), g.GetEnd() - g.GetStart(),
                      m.GetName() if m else None, tt[0], int(tt[1]) if tt[1] is not None else None)
            want = (e["recIn"], dur, e["srcIn"], dur, names[e["source"]], t["kind"], t["index"])
            good = actual == want and media_key(m) == keys[e["source"]]
            ok &= good
            rows.append(f"{label} {'OK ' if good else 'BAD'} rec={actual[0]} dur={actual[1]} srcIn={actual[2]} "
                        f"clip={actual[4]}" + ("" if good else f"  attendu rec={want[0]} dur={want[1]} "
                                                               f"srcIn={want[2]} clip={want[4]} piste={want[5]}"))
    return ok, rows


def load_plan(plan_path):
    try:
        with open(plan_path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise BuildError(f"plan illisible ({e})")


def run(plan_path, out_dir, prefix="Multicam", state=None, export_drp=True):
    """Validate, connect, build, verify, export. Raises BuildError. Returns the `done` payload."""
    state = {} if state is None else state
    plan_path = os.path.abspath(plan_path)
    plan_dir = os.path.dirname(plan_path)
    progress("Validation du plan", 0.02)
    plan = load_plan(plan_path)
    errors = validate(plan, plan_dir)
    if errors:
        raise BuildError("plan invalide : " + " ; ".join(errors[:5]), errors)

    progress("Connexion à Resolve", 0.05)
    resolve = connect()
    if resolve is None:
        raise BuildError("Resolve ne répond pas au scripting externe après 90 s (il faut DaVinci Resolve "
                         "Studio, avec Préférences > Système > Général > External scripting using = Local ; "
                         "la version gratuite ne le permet pas)")
    tl, mpi = build(resolve, plan, plan_dir, prefix, state)

    progress("Vérification de la timeline", 0.8)
    ok, rows = verify(tl, plan, mpi)
    state["rows"] = rows
    if not ok:
        bad = [r for r in rows if "BAD" in r or "attendu" in r]
        raise BuildError("la timeline relue ne correspond pas au plan (" + " ; ".join(bad[:3]) +
                         ") : redémarrez Resolve puis relancez l'export", rows)

    pm = state["pm"]
    pm.SaveProject()
    done = {"project": state["project"], "timeline": state["timeline"], "items": sum(
        len(t["items"]) for t in plan["tracks"]), "drp": None}
    if export_drp:
        progress("Export du .drp", 0.92)
        os.makedirs(out_dir, exist_ok=True)
        drp = os.path.join(os.path.abspath(out_dir), safe_name(plan["name"]) + ".drp")
        if os.path.exists(drp):  # ExportProject could overwrite: keep the older file
            drp = os.path.join(os.path.dirname(drp), f"{safe_name(plan['name'])}_"
                               f"{datetime.datetime.now().strftime('%Y%m%d_%H%M%S')}.drp")
        if not pm.ExportProject(state["project"], drp) or not os.path.isfile(drp):
            raise BuildError(f"timeline vérifiée, mais l'export du .drp vers {drp} a échoué")
        done["drp"] = drp
    progress("Terminé", 1.0)
    return done


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--prefix", default="Multicam")
    a = ap.parse_args()
    try:
        emit({"done": run(a.plan, a.out_dir, a.prefix)})
    except BuildError as e:
        emit({"error": str(e)})
        sys.exit(1)
    except Exception as e:  # noqa: BLE001 - always report something parseable
        emit({"error": f"erreur inattendue : {type(e).__name__}: {e}"})
        sys.exit(1)


if __name__ == "__main__":
    main()
