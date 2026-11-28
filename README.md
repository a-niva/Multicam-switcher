# Multicam Switcher

Montage multicaméra simple pour Windows. Déposez vos vidéos ou leurs dossiers (jusqu'à 4 caméras, plusieurs clips par caméra, même cadence) : l'app range les clips par caméra, les synchronise par le son, vous coupez en direct avec les touches 1 à 4, puis « Exporter vers Resolve » crée un projet DaVinci Resolve avec V1–V4 synchronisées, V5 montée et A1–A4.

*Simple multicam switcher for Windows: drop up to 4 cameras (several clips each), auto-sync by audio, cut live with keys 1–4, export a DaVinci Resolve timeline (V1–V4 synced + V5 edit). UI in French.*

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
| `1`–`4` | Coupe vers la caméra N à la tête de lecture |
| `Maj`+`1`–`4` | Change la caméra du plan sélectionné |
| `←` `→` | ±1 image (`Shift` : ±1 s) |
| `C` | Coupe le plan à la tête de lecture (puis `Maj`+`1`–`4` pour changer la caméra de la partie droite) |
| `Suppr` | Supprime le plan sélectionné |
| `Ctrl+Z` / `Ctrl+Y` | Annuler / rétablir |
| `Échap` | Désélectionne (ferme aussi un menu ou un panneau) |
| Clic sur la pastille d'un clip | Panneau « Positions possibles » (clic sur une position : y placer le clip) |

Les icônes au-dessus de la timeline (lecture, couper, supprimer, annuler, rétablir, verrou de synchro, zoom) affichent leur nom et leur raccourci au survol, et les raccourcis de base sont rappelés en bas de la fenêtre. Clic droit sur un plan : changer de caméra, couper ici, supprimer. Un clic sur une tuile vaut sa touche. Cliquer sur la règle déplace la tête de lecture, cliquer sur un plan le sélectionne, glisser un bord de plan déplace la coupe. Glisser un clip d'une piste caméra corrige la synchro de ce clip seul, les boutons `‹ ›` décalent toute la caméra, tant que le cadenas de synchro est ouvert (il se ferme à la première coupe, un clic le rouvre).

**Plusieurs clips par caméra.** Une caméra qui s'arrête et repart, ou qui découpe ses fichiers (4 Go / 30 min sur Sony A7 III et Canon EOS RP), donne plusieurs clips : déposez-les tous, ou leurs dossiers. Les clips sont rangés par caméra : un dossier par caméra (par exemple les dossiers des cartes), sinon d'après le modèle de caméra inscrit dans le fichier, sinon d'après le début du nom (`C0001…`, `MVI_…`). Au-delà de 4 caméras, les clips en trop ne sont pas importés (un message le dit). Dans une caméra, les clips suivent leur date de tournage. Chaque clip est synchronisé par le son contre tous les clips des autres caméras, aidé par l'heure de tournage : une caméra arrêtée puis relancée retrouve la bonne place pour chaque clip. Un clip sans son exploitable est placé d'après son heure de tournage si l'horloge de sa caméra est connue, sinon il reste à la suite du précédent (« Incertain »).

**Concordance du son.** Une fine bande en haut de chaque clip montre, toutes les 2 s, si son son concorde avec celui des autres caméras à sa position : vert (concorde), ambre (faible), rouge (ne concorde pas), gris hachuré (aucune autre caméra ne filme). La pastille au début du clip dit d'où vient sa place : « Son · 97 % », « Heure · approx. », « Manuel », « Incertain ». **Clic sur la pastille** : le panneau « Positions possibles » montre la concordance du son selon la position, les 3 meilleures positions et l'heure de tournage ; un clic sur une position y place le clip (`Ctrl+Z` pour annuler). Déposer des fichiers sur une piste caméra (ou son nom) les ajoute à cette caméra. Clic droit sur un clip : « Déplacer vers la caméra N », « Retirer ce clip ». Entre deux clips d'une caméra, sa vignette est noire et sa touche est sans effet.

Les projets sont enregistrés automatiquement dans `%APPDATA%\MulticamSwitcher\projects`, les proxys dans `%LOCALAPPDATA%\MulticamSwitcher\cache` (supprimable sans risque). L'export écrit `<nom>.plan.json`, `<nom>.otio` et `<nom>.drp` dans `<dossier du premier clip de la caméra 1>\Multicam_Export\`.

## Développement

Prérequis : Node.js 22+, Git, ffmpeg dans `C:\ffmpeg\bin` (ou le PATH), Python 3.13 via `py -3.13` (3.11 et 3.12 plantent avec le module Resolve), DaVinci Resolve Studio 20 pour l'export.

```
npm ci
npm run start      # version construite (faire npm run build après une modification)
npm run dev        # version de développement
npm run check      # typecheck + tests
npm run package    # version portable : Bureau\MulticamSwitcher-portable\ + .zip
```

- `powershell -File scripts/make-fixtures.ps1` : 4 clips de test synchronisés dans `fixtures/media/`, et un jeu « multi » dans `fixtures/media/multi/camN/` (la caméra 2 en deux clips avec un trou ; décalages attendus dans `fixtures/expected-multi.json`).
- `SYNC_BENCH=1 npx vitest run src/shared/sync/bench.test.ts` : chronomètre la synchro de 3 caméras × 2 h synthétiques (`SYNC_BENCH_MIN` pour changer la durée).
- `node scripts/e2e-fixtures.mjs [--multi | --battery] [--export] [--shots docs/screens] [--port 9541] [--prefix MCTestI] [--exe "<dossier>\Multicam Switcher.exe"]` : pilote l'app construite (ou portable) sur les fixtures ; `--multi` dépose les 4 dossiers du jeu multi ; `--battery` (port 9551 par défaut) dépose le jeu « batterie » (caméra B arrêtée 40 s) et vérifie pastilles, bande de concordance et panneau « Positions possibles » (capture `06-concordance.png` avec `--shots`). Données dans un dossier temporaire ; avec `--export`, les projets Resolve s'appellent `MCTestI_*` (`MCMulti_*` avec `--multi`) et sont à supprimer ensuite, ainsi que le dossier `Multicam_Export` créé à côté du premier clip de la caméra 1.
- `py -3.13 resolve-bridge/fixture_plan.py <plan.json> [--multi]` écrit un plan pour les fixtures ; `py -3.13 resolve-bridge/roundtrip.py <plan.json> [--prefix MCRoundtrip]` : reconstruit un plan dans Resolve, le relit et affiche `ROUNDTRIP: PASS`.
- Conception : [PLAN.md](PLAN.md), [DEVELOPMENT.md](DEVELOPMENT.md), [docs/DECISIONS.md](docs/DECISIONS.md), recette : [docs/CHECKLIST.md](docs/CHECKLIST.md).

La version portable embarque ffmpeg/ffprobe (build GPL de [gyan.dev](https://www.gyan.dev/ffmpeg/builds/), copiés depuis `C:\ffmpeg`, avec leur licence) et Python 3.13 « embeddable » (téléchargé depuis python.org, signature vérifiée).

## Licence

Code sous licence [MIT](LICENSE). La version portable inclut des composants tiers sous leurs propres licences : FFmpeg (GPL, sources sur [ffmpeg.org](https://ffmpeg.org/download.html) et [gyan.dev](https://www.gyan.dev/ffmpeg/builds/)), Python (PSF), Electron/Chromium (MIT/BSD). DaVinci Resolve est une marque de Blackmagic Design ; ce projet n'y est pas affilié.
