# Multicam Switcher

Déposez jusqu'à 4 vidéos (même cadence), l'app les synchronise par l'audio, vous coupez en direct avec les touches 1 à 4, puis « Exporter vers Resolve » crée un projet Resolve avec V1–V4 synchronisées et V5 montée. Détails : [PLAN.md](PLAN.md).

![Montage](docs/screens/03-montage.png)

## Prérequis (Windows)

- **ffmpeg** dans `C:\ffmpeg\bin` (ou dans le PATH).
- **Python 3.13** accessible par `py -3.13` (3.11 et 3.12 plantent avec le module Resolve).
- **DaVinci Resolve Studio 20**, avec *Préférences > Système > Général > External scripting using* = **Local**. Resolve est lancé automatiquement s'il ne tourne pas.
- Node.js 22 ou plus récent, Git.

## Lancer

```
npm ci
npm run start
```

`npm run start` lance la version construite : après une mise à jour du code, faites `npm run build` avant. `npm run dev` lance la version de développement.

Les projets sont enregistrés automatiquement dans `%APPDATA%\MulticamSwitcher\projects`, et les proxys dans `%LOCALAPPDATA%\MulticamSwitcher\cache` (vous pouvez supprimer ce dossier sans risque). L'export écrit `<nom>.plan.json`, `<nom>.otio` (secours : *File > Import > Timeline*) et `<nom>.drp` dans `<dossier de l'angle 1>\Multicam_Export\`.

## Raccourcis

| Touche | Action |
|---|---|
| `Espace` | Lecture / pause |
| `1`–`4` | Coupe vers l'angle N à la tête de lecture ; si un segment est sélectionné, change son angle |
| `←` `→` | ±1 image (`Shift` : ±1 s) |
| `Suppr` | Supprime le segment sélectionné |
| `Ctrl+Z` / `Ctrl+Y` | Annuler / rétablir |
| `Échap` | Désélectionne |

Un clic sur une tuile vaut sa touche. Cliquer sur la règle déplace la tête de lecture, cliquer sur un segment le sélectionne, glisser un bord de segment déplace la coupe. Glisser une piste caméra (ou `‹ ›`) corrige la synchro, tant que « Synchro verrouillée » n'est pas actif (il s'active à la première coupe, un clic le libère).

## Développement

- `npm run check` : typecheck et tests.
- `powershell -File scripts/make-fixtures.ps1` : 4 clips de test synchronisés dans `fixtures/media/`.
- `node scripts/e2e-fixtures.mjs [--export] [--shots docs/screens]` : pilote l'app construite sur les fixtures (dépôt, synchro, coupes, export). Données dans un dossier temporaire (`MULTICAM_DATA_DIR`) ; avec `--export`, les projets Resolve s'appellent `MCTestI_*` et sont à supprimer ensuite, ainsi que `fixtures/media/Multicam_Export`.
- `py -3.13 resolve-bridge/roundtrip.py <plan.json>` : reconstruit un plan dans Resolve, le relit et affiche `ROUNDTRIP: PASS` (projet de test supprimé à la fin).
- Checklist de recette : [docs/CHECKLIST.md](docs/CHECKLIST.md).

## Version portable (� partager)

`npm run package` construit un dossier autonome, sans rien � installer, plus son zip :
`Bureau\MulticamSwitcher-portable\` (environ 575 Mo, zip d'environ 230 Mo).

- Contenu : l'app, ffmpeg/ffprobe (copi�s depuis `C:\ffmpeg`, avec leur licence GPL) et un Python 3.13 � embeddable �
  (t�l�charg� depuis python.org, signature Authenticode v�rifi�e) pour le pont Resolve. Mode d'emploi : `LISEZMOI.txt`.
- GPU : proxys en NVENC (NVIDIA), sinon AMF (AMD), sinon x264 logiciel, au premier profil qui marche.
- Export : cr�ation automatique du projet avec Resolve **Studio** 20 (scripting externe = Local) ; avec la version
  gratuite, import manuel du `.otio`.
- V�rification : `node scripts/e2e-fixtures.mjs --export --exe "<dossier>\Multicam Switcher.exe"`.
