# Multicam Switcher : plan

App de bureau Windows minimaliste. Elle charge jusqu'à 4 vidéos RAW 4K, les synchronise, permet de choisir l'angle en direct avec les touches 1 à 4, puis exporte vers DaVinci Resolve une timeline contenant les 4 pistes synchronisées et une 5e piste montée (`.drp`, FCPXML ou OTIO).

> Statut : planification, aucun code. Le découpage en lots parallèles est dans [DEVELOPMENT.md](DEVELOPMENT.md).

---

## 1. Environnement constaté (machine cible)

| Élément | Valeur | Conséquence |
|---|---|---|
| OS | Windows 11 | Cible unique en v1 |
| CPU / RAM | Ryzen 9 9900X, 62 Go | Large marge |
| GPU | RTX 4070 Ti SUPER | NVENC/NVDEC pour les proxys, CUDA pour le décodage BRAW |
| DaVinci Resolve | 20.0.0.49, `C:\Program Files\Blackmagic Design\DaVinci Resolve\Resolve.exe` | API de scripting v20 : `AppendToTimeline` avec `trackIndex`/`recordFrame`, `ImportTimelineFromFile` (FCPXML/OTIO), `ExportProject` (.drp) |
| Édition Resolve | Affichée « DaVinci Resolve », sans doute la version **gratuite** | Le scripting externe sera peut-être bloqué (voir spike S1) |
| Blackmagic RAW | Runtime 4.5 installé (`BlackmagicRawAPI.dll`, CUDA/OpenCL) | Décodage BRAW possible via le SDK (headers à télécharger) |
| ffmpeg | `C:\ffmpeg\bin`, avec `prores_raw`, `h264_nvenc`/cuvid | ProRes RAW décodable nativement. **BRAW non supporté par ffmpeg** |
| Toolchains | Node, Python 3.11, Rust/Cargo, .NET, Git | Tout ce qu'il faut est déjà là |

---

## 2. Choix technologique

### Décision : **Electron + TypeScript + React**, avec ffmpeg pour les proxys, un petit pont **Python** vers Resolve et un mini-CLI **C++** pour le BRAW

Pourquoi c'est le plus simple et le plus efficace ici :

1. **Un seul langage pour 90 % du code** (TypeScript : UI, logique de coupe, synchro, exporteurs). C'est plus facile à paralléliser entre plusieurs développeurs ou agents.
2. **Lecture synchronisée de 4 proxys 720p** : Chromium décode H.264 en matériel (NVDEC). Quatre flux 720p, c'est trivial, et `requestVideoFrameCallback` donne une précision à l'image près.
3. **UI épurée rapide à produire** : CSS et timeline en Canvas 2D maison. Pas de framework graphique lourd à apprendre.
4. **Node orchestre tout le reste** : il lance `ffmpeg`, `ffprobe`, le CLI BRAW et le script Python Resolve comme sous-processus.
5. **Python seulement là où c'est imposé** : l'API Resolve n'existe qu'en Python ou Lua. Ce script fera environ 200 lignes.

Alternatives écartées :

| Option | Raison du rejet |
|---|---|
| Tauri (Rust + web) | Deux langages pour un gain de poids inutile ici. Le service de vidéos locales via le protocole asset demande plus de réglages |
| Python + PySide6/Qt | Le lecteur multi-vidéo synchronisé et la timeline custom demandent plus de travail en Qt, et le rendu « design » est plus long à obtenir |
| C++/Qt natif ou Swift | Trop lourd pour le besoin. Swift est hors sujet sur Windows |
| Web pur | Pas d'accès aux fichiers, à ffmpeg ni à Resolve |

### Stack détaillée

- **App** : `electron-vite`, React 19, TypeScript strict, Zustand (+ immer) pour l'état, Vitest pour les tests unitaires, Playwright (mode Electron) pour l'e2e.
- **Médias** : `ffprobe` (métadonnées et timecode), `ffmpeg` avec `h264_nvenc` (proxys), extraction audio PCM.
- **BRAW** : CLI `braw-proxy.exe` (C++, SDK Blackmagic RAW, COM Windows). Il décode en quart de résolution via CUDA et envoie des frames RGB à `ffmpeg` (encodage NVENC) sur stdin.
- **Resolve** : `resolve-bridge/build_drp.py`, Python 3.11, module `DaVinciResolveScript`.
- **Packaging** : `electron-builder` (exe portable). Chemin ffmpeg configurable, `C:\ffmpeg\bin` par défaut.

---

## 3. Architecture

```
┌──────────────────────── Electron ─────────────────────────┐
│ Renderer (React)                                          │
│  Shell/Design ─ Player (4 vidéos + horloge maître)        │
│  Sync (pistes, formes d'onde, drag) ─ Timeline (V5 coupes)│
│  Store Zustand : Project (source de vérité, undo/redo)    │
│        │ IPC typé (preload, contextIsolation)             │
│ Main (Node)                                               │
│  ingest/   ffprobe, file de jobs proxys, cache            │
│  resolve/  détection Resolve, lancement du pont Python    │
│  project/  save/load/autosave .mcam.json                  │
└──────┬───────────────┬────────────────────┬───────────────┘
       │               │                    │
   ffmpeg/ffprobe  braw-proxy.exe     python build_drp.py
   (proxys,        (SDK BRAW ->       (API Resolve -> projet,
    audio, peaks)   ffmpeg stdin)      timeline, ExportProject .drp)
```

### Code partagé et pur (`src/shared/`), testable sans UI

- `types.ts` : le modèle de données (section 5).
- `edit/` : opérations sur la liste de coupes (ajout, suppression, déplacement, changement d'angle, fusion).
- `sync/` : corrélation audio (GCC-PHAT par FFT), exécutée dans un Web Worker.
- `export/` : `buildTimelinePlan(project)`, une description neutre de la timeline finale. Les sérialiseurs FCPXML et OTIO partent de ce plan, et le pont Resolve consomme le même plan en JSON. **Un seul calcul de timeline pour tous les formats.**

---

## 4. Pipeline média

### 4.1 Proxys (obligatoires pour le RAW)

Chaque source produit dans le cache `%LOCALAPPDATA%\MulticamSwitcher\cache\<hash(chemin+taille+mtime)>\` :

| Fichier | Contenu | Usage |
|---|---|---|
| `proxy.mp4` | H.264 NVENC 1280×720, GOP court (12 images), sans B-frames, avec audio AAC | Lecture grille et viewer, seek rapide |
| `sync.pcm` | Mono 8 kHz s16 (~57 Mo/h) | Corrélation audio |
| `peaks.bin` | Min/max par tranche de 10 ms | Formes d'onde dans la timeline |
| `meta.json` | MediaInfo, timecode de départ, empreinte | Réutilisation du cache |

Décodage selon le format source :

| Format | Décodeur | Remarque |
|---|---|---|
| H.264/H.265/ProRes | ffmpeg (NVDEC) | Direct |
| ProRes RAW | ffmpeg `prores_raw` | Débayérisation et rendu de couleur à valider (spike S2b) |
| **BRAW** | `braw-proxy.exe` (SDK, quart de résolution, CUDA, gamma Rec.709 pour un proxy lisible) vers ffmpeg | Lot dédié (L2) |
| R3D / ARRIRAW | Hors v1. Plan B : rendu des proxys par Resolve via l'API | |

Les proxys sont générés en parallèle (2 jobs à la fois par défaut), avec une barre de progression par angle. **L'export pointe toujours vers les RAW d'origine.**

### 4.2 Lecture synchronisée

- Un élément `<video>` par angle, alimenté par le proxy, avec un viewer principal qui réutilise le flux de l'angle actif (ou un canvas qui le recopie).
- **Horloge maître** : l'élément de l'audio principal. Les autres sont asservis :
  - écart > 1,5 image : seek ;
  - écart > 0,3 image : `playbackRate` ajusté à 1 ± 2 % jusqu'à se recaler.
- Hors de la plage d'un clip (avant son début ou après sa fin), la tuile affiche « hors champ » en noir.
- Audio : par défaut, seul l'angle « audio principal » est audible. `Ctrl+1..4` change la source écoutée.
- Plan B si la dérive pose problème : générer une **mosaïque 2×2** dans un seul fichier une fois la synchro validée. Un seul décodeur rend la synchro parfaite par construction.

---

## 5. Modèle de données (contrat partagé)

Tous les temps sont en **images entières** à la cadence du projet. Les fps sont rationnels (ex. 24000/1001). En v1, les 4 sources doivent avoir la même cadence ; sinon l'app affiche un avertissement bloquant.

```ts
type AngleId = 1 | 2 | 3 | 4;
type Rational = { num: number; den: number };

interface MediaInfo {
  path: string;                 // RAW d'origine
  codec: string; isRaw: boolean;
  width: number; height: number;
  fps: Rational;
  durationFrames: number;
  startTimecode?: string;       // "HH:MM:SS:FF"
  audioChannels: number; sampleRate: number;
}

interface ProxyInfo {
  status: 'pending' | 'running' | 'ready' | 'error';
  progress: number;             // 0..1
  videoPath?: string; syncPcmPath?: string; peaksPath?: string;
  error?: string;
}

interface Angle {
  id: AngleId;
  label: string;                // "Cam A", modifiable
  media: MediaInfo;
  proxy: ProxyInfo;
  offsetFrames: number;         // position du début du clip sur la timeline projet
  syncConfidence?: number;      // 0..1, rempli par l'auto-sync
}

interface Cut { frame: number; angle: AngleId } // triées ; la première est toujours à 0

interface Project {
  version: 1;
  name: string;
  fps: Rational;
  angles: Angle[];              // 1 à 4
  cuts: Cut[];
  mainAudio: AngleId;
  settings: { reactionOffsetFrames: number; audioFollowsVideo: boolean };
}

// Produit par buildTimelinePlan(), consommé par TOUS les exporteurs
interface TimelinePlan {
  name: string; fps: Rational; durationFrames: number; startTimecode: string;
  sources: { angle: AngleId; path: string; durationFrames: number; startTimecode?: string }[];
  tracks: {
    kind: 'video' | 'audio';
    index: number;              // V1..V5, A1..A4 (+A5 si audioFollowsVideo)
    name: string;               // "Cam A", "MONTAGE"
    items: { angle: AngleId; srcIn: number; srcOut: number; recIn: number }[];
  }[];
}
```

Le fichier projet `*.mcam.json` est sérialisé tel quel. Autosave toutes les 5 s et à chaque coupe.

---

## 6. Ergonomie et design

### Principes

Fond sombre neutre (#111), une seule couleur d'accent, et une couleur fixe par angle (1 bleu, 2 vert, 3 ambre, 4 rose) reprise partout : tuile, segment, piste, touche. Typo système, aucune icône décorative. Tout se fait au clavier et le reste est découvrable (`?` ouvre l'aide des raccourcis).

### Trois écrans en un seul flux (onglets en haut : **Import · Synchro · Montage**)

**1. Import**
- Une zone de dépôt avec 4 emplacements numérotés. On glisse 1 à 4 fichiers, ou un dossier.
- Chaque emplacement affiche une vignette, le codec, la résolution, les fps, la durée, le timecode et la progression du proxy.
- On peut réordonner les emplacements par glisser-déposer : l'ordre définit les touches 1 à 4.

**2. Synchro**
- Lecteur en grille 2×2 en haut. En bas, une piste par angle avec sa forme d'onde.
- Bouton **Auto-sync** avec, au choix, « Audio » (défaut) ou « Timecode ». Il affiche une confiance par angle ; en dessous de 0,5, la piste passe en orange.
- On aligne une piste à la souris (glisser horizontalement, aimantation sur les pics de forme d'onde) ou au clavier : `←/→` décale l'angle sélectionné d'une image, `Shift` de 10.
- Un angle sert de référence et ne bouge pas (cadenas).
- Zoom avec `Ctrl+molette`, jusqu'au niveau de l'échantillon pour caler un clap.
- Un bouton **Écouter A+B** joue deux angles en même temps : un écho révèle un décalage.

**3. Montage**
- Grille 2×2 à gauche, grand viewer à droite (programme : angle actif). Un bouton bascule en grille plein écran pour les petits écrans.
- La tuile de l'angle actif est entourée de sa couleur et chaque tuile porte un badge 1 à 4.
- Timeline en bas, de haut en bas : **piste MONTAGE (V5)** en segments colorés, puis V1 à V4 (étendue de chaque clip avec sa forme d'onde), une règle timecode et la tête de lecture.

### Raccourcis (mode Montage)

| Touche | Action |
|---|---|
| `Espace` | Lecture / pause |
| `J` `K` `L` | Shuttle arrière / stop / avant (appuis répétés : ×2, ×4) |
| `←` `→` | ±1 image (`Shift` : ±1 s) |
| **`1`–`4`** | **Coupe vers l'angle N à la tête de lecture** (en lecture comme en pause) |
| `Alt+1`–`4` | Change l'angle du segment courant, sans nouvelle coupe |
| `Suppr` | Supprime la coupe la plus proche (fusion avec le segment précédent) |
| `[` `]` | Coupe précédente / suivante |
| `Ctrl+1`–`4` | Choisit l'audio écouté |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Annuler / rétablir (historique illimité dans la session) |
| `Ctrl+S` / `Ctrl+E` | Sauver / exporter |
| `?` | Aide des raccourcis |

### Détails qui rendent l'outil agréable

- **Compensation du temps de réaction** : la coupe est placée à `tête − reactionOffsetFrames` (réglage de 0 à 10 images, 0 par défaut), parce qu'on appuie toujours un peu en retard.
- Une coupe vers l'angle déjà actif ne fait rien, et deux segments adjacents du même angle fusionnent automatiquement.
- Les bords de segment se glissent sur la piste MONTAGE, bornés par les coupes voisines, avec aimantation sur la tête de lecture.
- Un clic sur un segment y place la tête de lecture. Un double-clic sur un segment puis `1`–`4` change son angle.
- Si un angle choisi est hors champ à cet instant (pas d'image), la coupe est refusée avec un flash rouge discret sur la tuile.

---

## 7. Export

Une boîte de dialogue unique (`Ctrl+E`) propose trois sorties, avec deux options : audio principal seul ou les 4 pistes audio, et la piste A5 « l'audio suit la vidéo ».

Timeline produite, identique dans tous les formats puisqu'elle vient de `TimelinePlan` :

| Piste | Contenu |
|---|---|
| V5 « MONTAGE » | Segments de l'angle retenu (au-dessus, donc c'est elle qui est visible) |
| V1–V4 | Chaque angle en entier, placé selon son `offsetFrames` |
| A1–A4 | Audio de chaque angle, synchronisé |
| A5 (option) | Audio coupé qui suit la vidéo |

### 7.1 FCPXML 1.10 (toujours disponible, sans Resolve)
Import dans Resolve via *File > Import > Timeline*. C'est la solution la plus robuste et la sortie de référence pour les tests.

### 7.2 OTIO (`.otio`)
Sérialisé en JSON depuis le plan (pas besoin de la lib Python OTIO). Resolve l'importe nativement.

### 7.3 `.drp` (vrai projet Resolve)
Le pont `resolve-bridge/build_drp.py` reçoit `plan.json` et :
1. se connecte à Resolve (le lance via `Resolve.exe` si besoin, puis attend la connexion de l'API) ;
2. crée le projet `<nom>`, règle la cadence et la résolution de la timeline ;
3. importe les RAW d'origine dans le Media Pool ;
4. crée la timeline, ajoute les pistes (`AddTrack`), puis place chaque élément avec `AppendToTimeline([{mediaPoolItem, startFrame, endFrame, trackIndex, recordFrame, mediaType}])`. En secours, il fait `ImportTimelineFromFile(fcpxml)` ;
5. exécute `ProjectManager.ExportProject(nom, chemin.drp)` ;
6. renvoie sa progression et ses erreurs en JSON lignes sur stdout.

**Point d'incertitude (version gratuite)** : Resolve gratuit peut refuser le scripting **externe** (en ligne de commande). Deux modes sont donc prévus :
- **Mode A (externe)** : l'app lance Python directement. Cela demande *Préférences > Système > Général > Scripting externe : Local* et peut-être Studio ;
- **Mode B (menu Resolve, fonctionne en version gratuite)** : l'app installe `Multicam_Import.py` dans `%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Utility\` et écrit le job dans `%APPDATA%\MulticamSwitcher\jobs\pending.json`. L'utilisateur clique sur *Workspace > Scripts > Multicam_Import* dans Resolve, et le script fait le même travail.

L'app détecte automatiquement le mode disponible (spike S1) et guide l'utilisateur.

---

## 8. Synchronisation automatique

1. **Timecode** : si toutes les sources ont un TC de départ, `offset = TC − min(TC)`. C'est instantané.
2. **Audio (défaut)** : l'algorithme GCC-PHAT par FFT tourne sur `sync.pcm` (8 kHz) dans un Web Worker. Chaque angle est comparé à l'angle de référence. Pour la vitesse, la recherche commence grossière (enveloppe à 1 kHz) puis s'affine sur ±0,5 s à 8 kHz. Le score de confiance est le rapport pic / second pic. Le résultat est arrondi à l'image (précision sous-image perdue : c'est la limite des timelines Resolve via l'API).
3. **Manuel** : drag ou nudge au clavier, toujours possible après l'auto-sync.

Hors v1 : plusieurs clips par caméra (caméra arrêtée puis relancée) et dérive d'horloge sur les longues prises.

---

## 9. Risques et spikes (à faire en premier, 1 à 2 jours)

| # | Question | Méthode | Plan B |
|---|---|---|---|
| **S1** | Resolve 20 (gratuit ?) accepte-t-il le scripting externe ? | `python -c` avec `RESOLVE_SCRIPT_*` puis `scriptapp("Resolve")` ; vérifier l'édition dans *Aide > À propos* | Mode B (script dans le menu Workspace) |
| **S2** | Débit de décodage BRAW en quart de résolution avec CUDA via le SDK | Prototype `braw-proxy` sur un clip réel, objectif ≥ 2× temps réel | Proxys rendus par Resolve (Deliver via l'API) |
| S2b | Rendu ProRes RAW par ffmpeg (débayérisation, couleur) | `ffmpeg -c:v prores_raw` vers un PNG | Passer aussi par Resolve |
| **S3** | 4 `<video>` 720p synchronisés à moins d'une image sur 10 min | Page de test avec mesure de la dérive via `requestVideoFrameCallback` | Mosaïque 2×2 en un seul fichier |
| S4 | Import FCPXML 1.10 dans Resolve 20 avec 5 pistes vidéo et 4 audio, offsets exacts | FCPXML écrit à la main sur des clips de test | Construction directe par l'API (mode A ou B) |
| S5 | `AppendToTimeline` place-t-il bien `trackIndex`/`recordFrame` sur V5 et A1–A4, avec l'audio séparé (`mediaType`) ? | Script Resolve sur les clips de test | Import FCPXML puis `ExportProject` |

---

## 10. Jalons

| Jalon | Contenu | Critère de fin |
|---|---|---|
| **M0 Spikes** | S1–S5 | Décisions figées dans ce fichier |
| **M1 MVP** | Import de sources non-RAW, proxys, synchro manuelle, coupes 1–4, export FCPXML | Montage d'une prise de 4 caméras de test, import dans Resolve correct |
| **M2 Confort** | Auto-sync audio et TC, édition des coupes, undo/redo, autosave | Fixtures synthétiques : offsets retrouvés exactement |
| **M3 RAW + DRP** | Proxys BRAW (et ProRes RAW), export OTIO, pont Resolve modes A et B | `.drp` ouvert dans Resolve, relink sur les BRAW d'origine |
| **M4 Finition** | Aide raccourcis, réglages, packaging en exe portable, gestion d'erreurs | Installation sur une machine vierge (ffmpeg inclus ou guidé) |

## 11. Questions ouvertes (non bloquantes)

1. Quelle caméra et quel RAW exact (BRAW, ProRes RAW, R3D) ? Le plan suppose **BRAW** en priorité, vu le runtime installé.
2. Resolve **Studio** ou **gratuit** ? Cela détermine le mode A ou B du pont (le spike S1 tranche).
3. Durée typique d'une prise ? (Impact sur le cache : environ 1 à 2 Go de proxy par heure et par angle.)
4. Faut-il ajouter un 5e ou 6e angle plus tard ? Le modèle pourrait passer à `AngleId` 1–9 sans refonte.
