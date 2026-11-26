# Multicam Switcher

Montage multicaméra simple pour Windows. Déposez jusqu'à 4 vidéos (même cadence) : l'app les synchronise par le son, vous coupez en direct avec les touches 1 à 4, puis « Exporter vers Resolve » crée un projet DaVinci Resolve avec V1–V4 synchronisées, V5 montée et A1–A4.

*Simple multicam switcher for Windows: drop up to 4 clips, auto-sync by audio, cut live with keys 1–4, export a DaVinci Resolve timeline (V1–V4 synced + V5 edit). UI in French.*

![Montage](docs/screens/03-montage.png)

## Télécharger et utiliser

1. Téléchargez `MulticamSwitcher-portable.zip` dans les [Releases](https://github.com/a-niva/Multicam-switcher/releases/latest).
2. Dézippez et lancez `Multicam Switcher.exe`. Rien à installer : ffmpeg et Python sont inclus.
3. Mode d'emploi : `LISEZMOI.txt` dans le dossier.

Au premier lancement, Windows peut afficher « Windows a protégé votre ordinateur » (application non signée) : « Informations complémentaires » puis « Exécuter quand même ».

- **Système** : Windows 10/11 64 bits. Proxys accélérés sur NVIDIA (NVENC) et AMD (AMF), sinon encodage logiciel.
- **Export Resolve automatique** : DaVinci Resolve **Studio** 20, avec *Préférences > Système > Général > External scripting using* = **Local**. Resolve est lancé tout seul si besoin.
- **Resolve gratuit** : l'export écrit aussi un `.otio` à importer via *File > Import > Timeline*.

## Raccourcis

| Touche | Action |
|---|---|
| `Espace` | Lecture / pause |
| `1`–`4` | Coupe vers l'angle N à la tête de lecture ; si un plan est sélectionné, change son angle |
| `←` `→` | ±1 image (`Shift` : ±1 s) |
| `C` | Coupe le plan à la tête de lecture (puis `1`–`4` pour changer l'angle de la partie droite) |
| `Suppr` | Supprime le plan sélectionné |
| `Ctrl+Z` / `Ctrl+Y` | Annuler / rétablir |
| `Échap` | Désélectionne |

Les icônes au-dessus de la timeline (lecture, couper, supprimer, annuler, rétablir, verrou de synchro, zoom) affichent leur nom et leur raccourci au survol, et les raccourcis de base sont rappelés en bas de la fenêtre. Clic droit sur un plan : changer d'angle, couper ici, supprimer. Un clic sur une tuile vaut sa touche. Cliquer sur la règle déplace la tête de lecture, cliquer sur un plan le sélectionne, glisser un bord de plan déplace la coupe. Glisser une piste caméra (ou `‹ ›`) corrige la synchro, tant que le cadenas de synchro est ouvert (il se ferme à la première coupe, un clic le rouvre).

Les projets sont enregistrés automatiquement dans `%APPDATA%\MulticamSwitcher\projects`, les proxys dans `%LOCALAPPDATA%\MulticamSwitcher\cache` (supprimable sans risque). L'export écrit `<nom>.plan.json`, `<nom>.otio` et `<nom>.drp` dans `<dossier de l'angle 1>\Multicam_Export\`.

## Développement

Prérequis : Node.js 22+, Git, ffmpeg dans `C:\ffmpeg\bin` (ou le PATH), Python 3.13 via `py -3.13` (3.11 et 3.12 plantent avec le module Resolve), DaVinci Resolve Studio 20 pour l'export.

```
npm ci
npm run start      # version construite (faire npm run build après une modification)
npm run dev        # version de développement
npm run check      # typecheck + tests
npm run package    # version portable : Bureau\MulticamSwitcher-portable\ + .zip
```

- `powershell -File scripts/make-fixtures.ps1` : 4 clips de test synchronisés dans `fixtures/media/`.
- `node scripts/e2e-fixtures.mjs [--export] [--shots docs/screens] [--exe "<dossier>\Multicam Switcher.exe"]` : pilote l'app construite (ou portable) sur les fixtures. Données dans un dossier temporaire ; avec `--export`, les projets Resolve s'appellent `MCTestI_*` et sont à supprimer ensuite, ainsi que `fixtures/media/Multicam_Export`.
- `py -3.13 resolve-bridge/roundtrip.py <plan.json>` : reconstruit un plan dans Resolve, le relit et affiche `ROUNDTRIP: PASS`.
- Conception : [PLAN.md](PLAN.md), [DEVELOPMENT.md](DEVELOPMENT.md), [docs/DECISIONS.md](docs/DECISIONS.md), recette : [docs/CHECKLIST.md](docs/CHECKLIST.md).

La version portable embarque ffmpeg/ffprobe (build GPL de [gyan.dev](https://www.gyan.dev/ffmpeg/builds/), copiés depuis `C:\ffmpeg`, avec leur licence) et Python 3.13 « embeddable » (téléchargé depuis python.org, signature vérifiée).

## Licence

Code sous licence [MIT](LICENSE). La version portable inclut des composants tiers sous leurs propres licences : FFmpeg (GPL, sources sur [ffmpeg.org](https://ffmpeg.org/download.html) et [gyan.dev](https://www.gyan.dev/ffmpeg/builds/)), Python (PSF), Electron/Chromium (MIT/BSD). DaVinci Resolve est une marque de Blackmagic Design ; ce projet n'y est pas affilié.
