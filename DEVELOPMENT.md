# Découpage du développement (parallélisable)

Ce fichier complète [PLAN.md](PLAN.md). Chaque **lot** a un propriétaire unique (une personne ou un agent dans son propre worktree ou sa branche), un **périmètre de dossiers exclusif**, des **entrées et sorties contractuelles** et des **critères d'acceptation testables**. Les lots d'une même vague n'ont aucune dépendance entre eux.

## Règles communes

- **Branches** : `lot/Lxx-nom`, avec une PR vers `main`. Chaque lot n'écrit **que** dans ses dossiers.
- **Contrats figés** : `src/shared/types.ts`, `src/shared/ipc.ts` et `fixtures/` appartiennent à la vague 0. Pour les modifier, il faut une PR « contract » dédiée, relue avant tout merge dépendant.
- **Tests** : Vitest pour la logique (`src/shared/**` couvert à plus de 90 %). Chaque lot livre ses tests et une commande pour les lancer.
- **Pas de magie** : tous les temps sont en images entières et les fps sont des `Rational` (voir PLAN §5).
- **Outils externes** : la résolution des chemins de `ffmpeg`, `ffprobe`, `python` et `Resolve.exe` passe par `src/main/tools.ts` (vague 0). Rien n'est codé en dur ailleurs.

## Vue d'ensemble

```
Vague 0 (séquentiel, 1 lot)    W0 Socle + contrats + fixtures
                                 │
Vague 1 (parallèle, 8 lots)   ┌──┼──┬──┬──┬──┬──┬──┐
                              L1 L2 L3 L4 L5 L6 L7 L8
                              ingest braw player sync edit export resolve shell
                                 │
Vague 2 (parallèle, 3 lots)   I1 Écran Synchro · I2 Écran Montage · I3 Flux d'export
                                 │
Vague 3                       I4 E2E + packaging + finition
```

Spikes M0 (PLAN §9) : S1 et S5 vont au lot L7, S2 au lot L2, S2b au lot L1, S3 au lot L3, S4 au lot L6. Chaque lot commence par son spike et inscrit sa conclusion dans PLAN.md.

---

## Vague 0 : W0 Socle et contrats (1 lot, à faire en premier, environ 1 jour)

**Périmètre** : racine du dépôt, `src/shared/types.ts`, `src/shared/ipc.ts`, `src/main/tools.ts`, `fixtures/`, `scripts/`.

**À livrer**
1. Projet `electron-vite` (React 19, TS strict, ESLint, Prettier, Vitest, Zustand) avec `contextIsolation` et un preload typé.
2. `types.ts` : exactement le modèle de PLAN §5.
3. `ipc.ts` : la liste des canaux typés (signatures seulement, implémentations factices qui renvoient des fixtures) :
   - `media:probe(paths) -> MediaInfo[]`
   - `proxy:start(angleId, path)`, plus l'événement `proxy:progress {angleId, ProxyInfo}`
   - `proxy:readPeaks(path) -> ArrayBuffer`, `proxy:readSyncPcm(path) -> ArrayBuffer`
   - `project:save(project, path?)`, `project:load(path) -> Project`, `project:autosave(project)`
   - `export:write(format: 'fcpxml'|'otio', plan, outPath)`
   - `resolve:status() -> {installed, running, externalScripting: boolean|'unknown', edition?}`
   - `resolve:buildDrp(plan, outPath)`, plus l'événement `resolve:progress`
4. `tools.ts` : détection de ffmpeg (PATH, puis `C:\ffmpeg\bin`, puis réglage manuel), de Python 3 64 bits et de `Resolve.exe`.
5. **Fixtures** (`scripts/make-fixtures.ps1`, avec ffmpeg) : 4 clips de 60 s en 1280×720 à 25 fps, chacun `testsrc2` avec son numéro incrusté, son timecode de départ et un audio commun (bruit rose + 3 « bips clap ») décalé de **0 / +37 / −112 / +250 images**. Ils sont accompagnés de `fixtures/expected.json` (offsets attendus), `fixtures/project.sample.mcam.json` (avec une dizaine de coupes) et `fixtures/plan.sample.json` (le `TimelinePlan` attendu pour ce projet, calculé à la main).
6. CI locale : `npm run check` enchaîne typecheck, lint et tests.

**Acceptation** : `npm run dev` ouvre une fenêtre vide avec les 3 onglets, `npm run check` passe, les fixtures sont générées.

---

## Vague 1 : 8 lots en parallèle

### L1 Ingest et proxys (process main)
- **Périmètre** : `src/main/ingest/**`
- **Entrée** : chemins de fichiers. **Sortie** : `MediaInfo`, puis cache `proxy.mp4`, `sync.pcm`, `peaks.bin` et `meta.json` (PLAN §4.1).
- **Tâches** : `ffprobe` vers `MediaInfo` (fps rationnels, TC, audio) ; détection du RAW (`braw`, `prores_raw`, `r3d`) ; file de jobs (concurrence 2, annulation, reprise depuis le cache) ; commandes ffmpeg NVENC avec repli `libx264` si NVENC est absent ; calcul des peaks ; délégation à `braw-proxy.exe` (contrat CLI de L2) pour le BRAW ; spike S2b sur ProRes RAW.
- **Acceptation** : les 4 fixtures sont ingérées ; un second ingest est instantané (cache) ; progression monotone ; tests sur le parsing ffprobe à partir de sorties JSON enregistrées.

### L2 CLI BRAW (natif)
- **Périmètre** : `native/braw-proxy/**` (CMake, C++17, SDK Blackmagic RAW pour Windows, à télécharger sur le site développeur Blackmagic et ne pas committer si la licence l'interdit).
- **Contrat CLI** (figé dès le début du lot pour que L1 avance en parallèle) :
  ```
  braw-proxy.exe info  <clip.braw>                       -> JSON {width,height,fps:{num,den},frames,startTimecode,audio:{channels,sampleRate}}
  braw-proxy.exe video <clip.braw> --scale quarter|half  -> stdout: rgb24 brut, frame par frame
  braw-proxy.exe audio <clip.braw>                       -> stdout: PCM s16le entrelacé
  stderr: JSON lignes {"progress":0.42} / {"error":"..."}
  ```
  L1 l'utilise ainsi : `braw-proxy video ... | ffmpeg -f rawvideo -pix_fmt rgb24 -s WxH -r fps -i - ... h264_nvenc`.
- **Tâches** : spike S2 (débit) ; pipeline CUDA, puis OpenCL, puis CPU en repli ; gamma et gamut Rec.709 pour le proxy ; lecture des métadonnées (TC).
- **Acceptation** : un BRAW 4K réel donne un proxy 720p lisible, à au moins 2× le temps réel avec CUDA, et le TC correspond à celui affiché par Blackmagic RAW Player.

### L3 Moteur de lecture (renderer)
- **Périmètre** : `src/renderer/player/**`
- **API exposée** (hook et store) : `usePlayer()` renvoie `{frame, playing, play(), pause(), seek(frame), step(n), shuttle(rate), setMainAudio(id)}`, ainsi que le composant `<AngleTile angleId />` et `<ProgramViewer />`.
- **Tâches** : 4 `<video>` asservis à l'horloge maître (règles PLAN §4.2) ; mapping temps projet vers temps clip via `offsetFrames` ; état « hors champ » ; J/K/L ; frame-step exact ; spike S3 avec page de mesure de la dérive.
- **Acceptation** : sur les fixtures, le numéro incrusté des 4 tuiles reste identique pendant 10 min de lecture (dérive < 1 image, mesurée et journalisée) ; un seek affiche la bonne image en moins de 150 ms.

### L4 Synchronisation (algorithme)
- **Périmètre** : `src/shared/sync/**`, `src/renderer/sync/worker.ts`
- **API** : `autoSyncAudio(ref: Int16Array, others: Int16Array[], sampleRate, fps) -> {offsetFrames, confidence}[]`, `syncByTimecode(media: MediaInfo[], fps) -> number[]`, `computePeaks()` si non fourni par L1.
- **Tâches** : GCC-PHAT par FFT (lib FFT légère ou implémentation maison), recherche grossière puis fine (PLAN §8), score de confiance, Web Worker avec progression.
- **Acceptation** : sur les fixtures, les offsets de `expected.json` sont retrouvés **exactement**, avec une confiance > 0,8 ; un audio aléatoire non corrélé donne une confiance < 0,3 ; temps < 3 s pour 4 × 60 s.

### L5 Logique d'édition des coupes
- **Périmètre** : `src/shared/edit/**`, `src/renderer/store/projectStore.ts`
- **API pure** (sans UI) : `cutAt(cuts, frame, angle, reactionOffset)`, `removeCutNear(cuts, frame, tolerance)`, `moveCut(cuts, index, frame)` (borné par les coupes voisines), `setSegmentAngle(cuts, frame, angle)`, `normalize(cuts)` (fusion des segments adjacents de même angle, première coupe à 0), `toSegments(cuts, durationFrames)`, `isAngleAvailable(angle, frame)`.
- **Store** : Zustand avec immer, undo/redo par patchs, `projectStore` comme source de vérité unique, autosave débouncé via IPC.
- **Acceptation** : tests par propriétés (fast-check) qui vérifient que les invariants tiennent après n'importe quelle suite d'opérations (coupes triées, uniques, première à 0, pas de doublon d'angle adjacent) ; undo de N opérations = état initial.

### L6 Exporteurs FCPXML et OTIO
- **Périmètre** : `src/shared/export/**`
- **API** : `buildTimelinePlan(project) -> TimelinePlan`, `toFcpxml(plan) -> string` (FCPXML 1.10), `toOtio(plan) -> string`.
- **Tâches** : construction du plan (V1–V4 complets, V5 en segments, A1–A4, A5 en option, PLAN §7) ; timecodes de départ, fps NTSC (`1001/24000s` en FCPXML), chemins `file:///` Windows encodés ; spike S4 (import manuel dans Resolve 20).
- **Acceptation** : `buildTimelinePlan(project.sample)` est strictement égal à `plan.sample.json` ; tests snapshot XML et OTIO ; **import manuel dans Resolve 20** des deux formats sur les fixtures avec offsets et coupes exacts (captures dans la PR).

### L7 Pont Resolve
- **Périmètre** : `resolve-bridge/**` (Python), `src/main/resolve/**`
- **Tâches** :
  - spikes S1 et S5 en premier ;
  - `build_drp.py --plan plan.json --out projet.drp [--fallback-fcpxml f.fcpxml]` suivant les étapes de PLAN §7.3, avec progression en JSON lignes ;
  - mode B : `Multicam_Import.py` installé dans le dossier Scripts/Utility, qui lit `%APPDATA%\MulticamSwitcher\jobs\pending.json` et écrit un `result.json` ;
  - côté Node : `resolve:status`, lancement de `Resolve.exe` si besoin (attente de l'API, timeout 60 s), lancement du script avec les variables `RESOLVE_SCRIPT_API`/`LIB`/`PYTHONPATH`, relais de la progression ;
  - nom de projet unique (suffixe horodaté) pour ne jamais écraser un projet existant.
- **Entrée de test** : `fixtures/plan.sample.json`, qui ne dépend donc pas de L6.
- **Acceptation** : dans le mode disponible, un `.drp` est créé, puis réimporté dans Resolve : 5 pistes vidéo et 4 audio, coupes et offsets exacts, médias liés aux fichiers d'origine.

### L8 Shell et design system
- **Périmètre** : `src/renderer/shell/**`, `src/renderer/ui/**`, `src/renderer/styles/**`
- **Tâches** : tokens CSS (couleurs, une par angle, espacements, typo) ; layout des 3 onglets ; écran Import complet (dépôt, 4 emplacements, réordonnancement, cartes métadonnées et progression, branché sur les IPC `media:probe` et `proxy:*`, avec les fixtures factices de W0) ; gestionnaire de raccourcis central (`useShortcuts(mode, map)`, sans conflit, avec l'overlay `?`) ; boîte de dialogue d'export (UI seule) ; panneau Réglages (chemin ffmpeg, `reactionOffsetFrames`, mode Resolve) ; toasts et erreurs.
- **Acceptation** : écran Import fonctionnel sur les fixtures ; raccourcis déclarés par mode et listés automatiquement dans l'overlay ; contraste AA.

---

## Vague 2 : intégration (3 lots en parallèle)

| Lot | Périmètre | Dépend de | Contenu | Acceptation |
|---|---|---|---|---|
| **I1 Écran Synchro** | `src/renderer/screens/sync/**` | L3, L4, L5, L8 | Pistes avec formes d'onde (Canvas), drag avec aimantation, nudge clavier, cadenas de référence, Auto-sync (audio ou TC) avec confiances, zoom, « Écouter A+B » | Fixtures alignées en un clic ; correction manuelle d'une image au clavier |
| **I2 Écran Montage** | `src/renderer/screens/edit/**`, `src/renderer/timeline/**` | L3, L5, L8 | Grille et viewer, timeline Canvas (MONTAGE + V1–V4 + règle), touches 1–4 en direct, Alt+N, Suppr, `[` `]`, drag des bords de segment, refus si hors champ | Montage de 10 coupes sur les fixtures en lecture, corrections, undo complet |
| **I3 Flux d'export** | `src/renderer/screens/export/**`, câblage IPC export/resolve | L6, L7, L8 | Boîte d'export câblée : FCPXML, OTIO, DRP (choix automatique du mode A ou B, guidage pas à pas en mode B), progression, ouverture du dossier | Les 3 formats sont produits depuis l'UI et s'ouvrent correctement dans Resolve |

## Vague 3 : I4 Bout en bout et finition

- Scénario e2e Playwright : import des fixtures, auto-sync, 10 coupes, export FCPXML, puis vérification du fichier contre le plan attendu.
- Test manuel sur de vrais BRAW 4K (4 angles, prise de 10 min ou plus).
- `electron-builder` en exe portable, avec ffmpeg inclus ou installation guidée, et `braw-proxy.exe` inclus.
- Gestion d'erreurs (fichier déplacé, disque plein, Resolve fermé en cours de route), journal dans `%LOCALAPPDATA%\MulticamSwitcher\logs`.

---

## Ordre de merge et points de contrôle

1. W0, puis revue des contrats (**gate** : plus aucune modification de `types.ts` sans PR « contract »).
2. Vague 1 : merges dans n'importe quel ordre. Chaque lot reste mergeable seul grâce aux fixtures et aux mocks IPC.
3. **Gate M1** quand L1, L3, L5, L6 et L8 sont mergés : I2 peut démarrer en MVP (synchro manuelle provisoire via un champ offset).
4. Vague 2, puis **gate M2/M3** (démonstration complète sur fixtures, puis sur vrais RAW).
5. Vague 3, puis release.

## Charge indicative (1 dev ou 1 agent par lot)

| Lot | Estimation | Risque |
|---|---|---|
| W0 | 1 j | Faible |
| L1 | 2 j | Faible |
| L2 | 3 j | **Élevé** (SDK, COM, CUDA) |
| L3 | 3 j | **Moyen-élevé** (dérive) |
| L4 | 2 j | Moyen |
| L5 | 1,5 j | Faible |
| L6 | 2 j | Moyen (import Resolve) |
| L7 | 2,5 j | **Élevé** (édition gratuite, API) |
| L8 | 2 j | Faible |
| I1 / I2 / I3 | 2 / 3 / 1,5 j | Moyen |
| I4 | 2 j | Moyen |

Chemin critique : W0, puis L3, puis I2, puis I4, soit environ 9 jours. Avec 8 lots en parallèle, le projet complet tient en **2 à 3 semaines calendaires**.

## Brief type pour lancer un agent sur un lot

> Tu travailles sur le lot **Lxx** du projet Multicam Switcher. Lis `PLAN.md` (sections citées dans le lot) et la section Lxx de `DEVELOPMENT.md`. Tu écris **uniquement** dans le périmètre indiqué. Ne modifie jamais `src/shared/types.ts` ni `src/shared/ipc.ts` : si un contrat manque, arrête-toi et signale-le. Commence par le spike associé s'il y en a un et consigne sa conclusion dans PLAN.md §9. Livre le code, les tests et une PR `lot/Lxx-…` dont la description montre que les critères d'acceptation sont remplis.
