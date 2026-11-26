# Multicam Switcher : plan (v2, après relecture critique)

Une app Windows très simple, pour un seul utilisateur. On dépose jusqu'à 4 vidéos RAW 4K : l'app les synchronise seule, on choisit l'angle en direct avec les touches 1 à 4, on corrige, puis on exporte vers DaVinci Resolve une timeline avec V1 à V4 synchronisées et V5 montée (projet `.drp` en prime).

> Découpage du travail : [DEVELOPMENT.md](DEVELOPMENT.md). Les décisions issues des spikes sont dans [docs/DECISIONS.md](docs/DECISIONS.md), écrit uniquement par la phase 0.

---

## 1. Environnement (machine cible unique)

- Windows 11, Ryzen 9 9900X, 62 Go de RAM, **RTX 4070 Ti SUPER** (NVENC/NVDEC).
- **Resolve 20.0.0.49**, à `C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe`, probablement en version gratuite. L'API de scripting v20 est présente.
- **ffmpeg 8**, à `C:\ffmpeg\bin`. Il **ne décode pas le BRAW**, mais il décode le ProRes RAW.
- Le runtime Blackmagic RAW 4.5 est installé (DLL seulement, sans les headers du SDK).
- Node, Python 3.11, Git. MSVC n'a pas été vérifié ; il ne sert que si le lot BRAW est nécessaire.

## 2. Stack

**Electron + TypeScript + React** (`electron-vite`, Zustand, Vitest), avec un script **Python** pour Resolve, car l'API n'existe qu'en Python ou Lua.

- Un seul langage pour tout le cœur de l'app. Chromium lit sans effort 4 proxys H.264 grâce au décodage matériel.
- Node lance `ffmpeg`, `ffprobe` et Python comme sous-processus.
- Pas de packaging : l'app tourne depuis le dépôt (`npm run start`) sur l'unique machine.

## 3. Ce que fait la v1, et ce qu'elle ne fait pas

**Dans la v1**
- Import de 1 à 4 clips, un clip par angle, tous à la même cadence ; sinon le fichier est refusé avec une phrase d'explication.
- Proxys automatiques.
- Synchro audio automatique, corrigeable à la souris.
- Coupes en direct avec les touches 1 à 4, puis correction.
- Annuler et rétablir, sauvegarde automatique.
- Export vers Resolve.

**Hors v1**
- Synchro par timecode, plusieurs clips par caméra, dérive d'horloge.
- R3D et ARRIRAW, ProRes RAW tant qu'il n'a pas été demandé.
- Shuttle J/K/L, choix de la source audio, piste A5 « l'audio suit la vidéo ».
- Panneau Réglages, compensation du temps de réaction, labels modifiables, réordonnancement des angles.
- FCPXML (seul l'OTIO sert de secours), packaging, logs.

## 4. Pipeline média

Cache : `%LOCALAPPDATA%\MulticamSwitcher\cache\<hash(chemin+taille+mtime)>\`

| Fichier | Contenu |
|---|---|
| `proxy.mp4` | H.264 `h264_nvenc` **960×540**, GOP de 12 images, sans B-frames, audio AAC |
| `sync.pcm` | Mono 8 kHz s16, pour la corrélation |
| `peaks.bin` | Min/max par tranche de 10 ms, pour les formes d'onde |
| `meta.json` | `MediaInfo` |

- **Non-RAW et ProRes RAW** : ffmpeg directement.
- **BRAW** : la phase 0 vérifie d'abord si la caméra (ou Blackmagic Proxy Generator) produit déjà un dossier `Proxy/`. Si oui, on l'utilise et il n'y a rien à coder. Sinon, le lot F crée un CLI C++ avec le SDK (CUDA seul), qui envoie ses frames à ffmpeg ; les métadonnées BRAW viennent alors de ce CLI, pas de ffprobe.
- L'export pointe toujours vers les **RAW d'origine**.

## 5. Temps et lecture

- **Tout est en images entières** à la cadence du projet (fps rationnel, par exemple 24000/1001). Les conversions passent toutes par le seul module `src/shared/time.ts` (image ↔ secondes ↔ timecode). Pour afficher l'image N, la vidéo est placée à `(N + 0,5) / fps`.
- **Horloge projet** : elle est indépendante des vidéos (`performance.now`, avancée par `requestAnimationFrame`), et c'est elle qui date les coupes. Les 4 `<video>` la suivent : seek au-delà de 2 images d'écart, sinon `playbackRate` ajusté à 1 ± 3 %. Un léger écart dans les tuiles est sans importance, puisque la coupe utilise l'horloge.
- Hors de la plage de son clip, une tuile est noire et sa touche est ignorée.
- **Son** : on entend l'angle 1 (la référence) ; s'il est hors champ, le premier angle disponible.

## 6. Synchronisation

- Elle se lance seule dès que les `sync.pcm` sont prêts. Elle fait une corrélation croisée par FFT (simple, sans PHAT ni étage grossier/fin) de chaque angle contre l'angle 1, dans un Web Worker, et arrondit le résultat à l'image.
- Confiance = pic / second pic. En dessous du seuil, la piste affiche « synchro incertaine ».
- Correction : glisser la piste, ou ses boutons `‹ ›` (±1 image). Le bouton « Resynchroniser » relance le calcul.
- **Verrou « Synchro verrouillée »** : il s'active à la première coupe, et un clic le libère. Tant qu'il est actif, les pistes caméra ne bougent pas, ce qui évite de décaler un angle par accident pendant le montage.

## 7. Modèle de données (contrat, `src/shared/types.ts`)

```ts
type AngleId = 1 | 2 | 3 | 4;
type Rational = { num: number; den: number };

interface MediaInfo {
  path: string; codec: string; isRaw: boolean;
  width: number; height: number; fps: Rational;
  durationFrames: number; startTimecode?: string; // "HH:MM:SS:FF"
  hasAudio: boolean;
}
interface ProxyInfo {
  status: 'pending' | 'running' | 'ready' | 'error'; progress: number;
  videoPath?: string; syncPcmPath?: string; peaksPath?: string; error?: string;
}
interface Angle {
  id: AngleId; media: MediaInfo; proxy: ProxyInfo;
  offsetFrames: number;          // début du clip sur la timeline projet (peut être < 0 avant normalisation)
  syncConfidence?: number;
}
interface Cut { frame: number; angle: AngleId }  // triées, la première est à 0, jamais deux segments adjacents du même angle
interface Project {
  version: 1; name: string; fps: Rational;
  angles: Angle[]; cuts: Cut[]; syncLocked: boolean;
}

interface TimelinePlan {                         // produit par buildTimelinePlan(), consommé par l'OTIO ET par le script Resolve
  name: string; fps: Rational; durationFrames: number;
  sources: { angle: AngleId; path: string; durationFrames: number; startTimecode?: string }[];
  tracks: { kind: 'video' | 'audio'; index: number; name: string;   // V1–V4 "Cam 1..4", V5 "MONTAGE", A1–A4
            items: { angle: AngleId; srcIn: number; srcOut: number; recIn: number }[] }[];  // srcOut exclusif, relatif au clip
}
```

- Les offsets sont normalisés pour que le premier clip commence à l'image 0.
- Projet : `%APPDATA%\MulticamSwitcher\projects\<nom>.mcam.json`, avec sauvegarde automatique à chaque modification (débouncée).
- Annuler et rétablir : pile d'instantanés `{cuts, offsets}`.

## 8. Interface : un seul écran

```
┌────────────────────────────────────────────────────────────────────┐
│ Concert_2611 · enregistré                   [ Exporter vers Resolve ]│
├─────────────────────────────────────────┬──────────────────────────┤
│                                         │ ┌──────────┐ ┌──────────┐│
│                                         │ │1         │ │2         ││
│             PROGRAMME                   │ └──────────┘ └──────────┘│
│           (angle actif)                 │ ┌──────────┐ ┌──────────┐│
│                                         │ │3         │ │4 proxy   ││
│                                         │ └──────────┘ └── 64 % ──┘│
├─────────────────────────────────────────┴──────────────────────────┤
│ ▶ 00:03:12:08            [Synchro verrouillée]            − zoom + │
│ Montage │██1██│███2█████│█1█│████3██████│██2███                    │
│ 1 Cam A │▁▂▅▂▁▂▃▅▂▁▁▂▃▂▁▂▅▃▂▁▂▃▂                                   │
│ 2 Cam B │   ▁▂▅▂▁▂▃▅▂▁▁▂▃▂▁▂▅▃▂   synchro incertaine ‹ ›           │
│ 3 Cam C │ ▁▂▅▂▁▂▃▅▂▁▁▂▃▂▁▂▅▃                                       │
│ 4 Cam D │▁▂▅▂▁▂▃▅▂▁▁▂▃▂▁▂▅▃▂▁▂                                     │
└────────────────────────────────────────────────────────────────────┘
```

**Style.** Fond #111, texte gris clair, typo système. Chaque angle a une couleur fixe (1 bleu, 2 vert, 3 ambre, 4 rose), reprise sur sa tuile, ses segments et sa piste. La tuile active est entourée de sa couleur. Pas d'icônes décoratives, pas de toasts, pas de modales.

**Une seule timeline.** Glisser une piste caméra la décale (sauf si la synchro est verrouillée). Glisser un bord de segment Montage déplace la coupe, dans les limites des coupes voisines. Cliquer sur la règle déplace la tête de lecture. Cliquer sur un segment le sélectionne.

**États.**
- **Vide** : toute la fenêtre est une zone de dépôt (« Déposez 1 à 4 vidéos »), avec un lien « Rouvrir le dernier projet ».
- **Chargement** : tuiles et pistes apparaissent dès le probe, la progression du proxy s'affiche dans la tuile, et on peut déjà lire les angles prêts.
- **Erreur** : un message en ligne dans la tuile concernée, une phrase et une action (« Réessayer » ou « Relocaliser »).
- **Export** : un seul bouton. À la fin, une ligne de consigne (par exemple « Dans Resolve : Workspace > Scripts > Multicam Import ») et un lien « Ouvrir le dossier ».

**Raccourcis (7)**

| Touche | Action |
|---|---|
| `Espace` | Lecture / pause |
| `1`–`4` | Coupe vers l'angle N à la tête de lecture ; si un segment est sélectionné, change son angle |
| `←` `→` | ±1 image (`Shift` : ±1 s) |
| `Suppr` | Supprime le segment sélectionné (fusion avec le précédent) |
| `Ctrl+Z` / `Ctrl+Y` | Annuler / rétablir |
| `Échap` | Désélectionne |

Un clic sur une tuile fait la même chose que sa touche. Une coupe vers l'angle déjà actif est ignorée, et une touche dont l'angle est hors champ aussi (la tuile clignote brièvement).

## 9. Export vers Resolve

Le bouton « Exporter vers Resolve » écrit dans `<dossier de l'angle 1>\Multicam_Export\` :
1. `<nom>.plan.json`, le `TimelinePlan`, qui est la source de vérité ;
2. `<nom>.otio`, le fichier de secours, importable à la main via *File > Import > Timeline*.

Il installe ou met à jour le script `Multicam_Import.py`, puis le lance de la façon que la phase 0 a validée :
- en externe, si le scripting externe est disponible ;
- sinon depuis le menu Resolve : le script est placé dans `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility\` et lit le dernier `plan.json` dans `%APPDATA%\MulticamSwitcher\jobs\pending.json`.

Le script :
1. crée le projet `Multicam_<nom>_<horodatage>`, sans jamais écraser un projet existant ;
2. importe les RAW ;
3. crée la timeline avec V1 à V5 et A1 à A4 via `AppendToTimeline` (sémantique de `recordFrame`/`startFrame`/`endFrame` confirmée en phase 0) ;
4. **vérifie** le résultat par relecture (`GetItemListInTrack`, `GetStart`, `GetLeftOffset`) contre le plan ;
5. exécute `ExportProject` vers `<nom>.drp`, en prime.

## 10. Spikes de la phase 0 (bloquants, avant le découpage)

| # | Question | Décision produite |
|---|---|---|
| Q1 (humain) | Quelle caméra, quel RAW ? La caméra génère-t-elle des proxys ? | Lot F oui ou non |
| Q2 (humain ou vérifiable) | Resolve Studio ou gratuit ? | Mode de lancement du script |
| S1 | Le scripting externe marche-t-il ici (`scriptapp("Resolve")` avec Resolve lancé) ? | Lancement externe ou depuis le menu |
| S5 | `AppendToTimeline` : unités de `recordFrame` (timecode de départ de la timeline ?), borne de `endFrame`, `trackIndex` sur V5 et A1–A4, `mediaType` vidéo seule ou audio seul ; relecture par l'API | Règles de conversion du script |
| S4 | Un `.otio` minimal (2 angles, offset, 3 coupes) importé dans Resolve 20 donne-t-il les bons placements ? | OTIO gardé ou supprimé |
| S2 | Seulement si Q1 donne BRAW sans proxys : SDK téléchargeable, MSVC présent, décodage en quart de résolution avec CUDA ≥ temps réel ? | Faisabilité du lot F |
