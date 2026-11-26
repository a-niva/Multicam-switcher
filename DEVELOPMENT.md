# Découpage du développement (v2)

Ce fichier complète [PLAN.md](PLAN.md). L'objectif est de coordonner le moins possible : chaque lot a un **périmètre de dossiers exclusif** et ne communique avec les autres que par les contrats posés en W0.

```
Vague 0 (parallèle)   P0 Spikes Resolve + BRAW      W0 Socle + contrats + helpers
                              │                           │
Vague 1 (parallèle)   E Resolve (après P0)   A Média · B Logique · C Lecteur · D Timeline   [F BRAW si P0 le décide]
                                                │
Vague 2               I Intégration + checklist humaine
```

## Règles communes

- Une branche par lot (`lot/<lettre>-<nom>`), mergée dans `main`. Un lot n'écrit **que** dans son périmètre.
- Contrats figés après W0 : `package.json` et le lockfile (W0 installe **toutes** les dépendances), `src/shared/types.ts`, `src/shared/time.ts`, `src/shared/ipc.ts`, `src/renderer/store/**`, `src/main/index.ts`, `test/helpers/**`. S'il manque quelque chose, le lot s'arrête et le signale ; il ne modifie pas ces fichiers lui-même.
- `PLAN.md` et `DEVELOPMENT.md` ne sont modifiés par aucun lot. P0 écrit `docs/DECISIONS.md`.
- Les tests ne visent que les bugs probables : timing à l'image près, synchro, placement dans Resolve. Pas d'objectif de couverture, pas d'e2e, pas de tests d'UI.
- Commande unique : `npm run check` (typecheck + Vitest).

---

## Vague 0

### P0 Spikes (1 agent, avec Resolve lancé sur la machine)
- **Périmètre** : `spikes/**` (scripts jetables), `docs/DECISIONS.md`.
- S1, S4 et S5 (PLAN §10) sur des clips générés par ffmpeg dans `spikes/`. Le projet de test Resolve a un nom unique et est supprimé à la fin ; aucun autre projet n'est touché.
- Il constate l'édition de Resolve, si c'est vérifiable (Q2). Pour Q1 et S2, il relève seulement ce qui est vérifiable sans l'utilisateur (MSVC présent ? SDK BRAW présent ?).
- **Sortie** : `docs/DECISIONS.md`, avec le mode de lancement du script, les formules exactes `plan → AppendToTimeline` (unités, bornes, timecode de départ de la timeline) et le verdict sur l'OTIO, plus le script Python de spike qui marche, à réutiliser en E.

### W0 Socle (1 agent)
- **Périmètre** : tout le reste du dépôt à ce stade.
- **À livrer**
  1. Scaffold `electron-vite` (React 19, TypeScript strict, Zustand, Vitest), avec `contextIsolation` et un preload typé. Toutes les dépendances de la v1, dont une lib FFT (par exemple `fft.js`).
  2. `src/shared/types.ts`, exactement le modèle de PLAN §7.
  3. `src/shared/time.ts` et ses tests : conversions image ↔ secondes ↔ timecode, seek à `(N + 0,5) / fps`, à 25 et 23,976 fps, sur des durées de plus d'une heure.
  4. `src/shared/ipc.ts` : les canaux typés suivants, avec des handlers factices (un fichier par domaine) enregistrés une fois pour toutes dans `src/main/index.ts` :
     - `media:add(paths) → Angle[]`, puis l'événement `media:progress`
     - `media:readPeaks` et `media:readSyncPcm(path) → ArrayBuffer`
     - `project:save(project)`, `project:loadLast() → Project | null`
     - `export:resolve(plan) → {folder, instruction}`, puis l'événement `export:progress`
     Les handlers à remplir sont `src/main/media/handlers.ts` (A), `src/main/project/handlers.ts` (W0 le fait complètement, c'est simple) et `src/main/resolve/handlers.ts` (E).
  5. **Store** `src/renderer/store/` : état `{project, frame, playing, selection, activeAngle}`, plus des actions qui appellent les fonctions pures de `src/shared/edit/` et `src/shared/sync/`, plus l'annulation par instantanés `{cuts, offsets}` et la sauvegarde automatique débouncée.
  6. **Stubs signés**, avec une implémentation naïve ou `throw 'TODO'` : `src/shared/edit/cuts.ts`, `src/shared/sync/correlate.ts`, `src/shared/export/plan.ts`, `src/shared/export/otio.ts` (pour B).
  7. **Shell** sur un seul écran (PLAN §8) : header, emplacements `<ProgramView/>` et `<AngleGrid/>` (pour C) et `<Timeline/>` (pour D), état vide avec dépôt de fichiers, tokens CSS (couleurs d'angle, espacements).
  8. **Raccourcis** : `src/renderer/shortcuts.ts`, qui déclare les 7 raccourcis et les branche sur les actions du store.
  9. **Helpers de test** `test/helpers/` : `makeProject(opts)`, `synthPcm({offsetSamples, noise, gain, lowpass})` (PCM synthétique en mémoire), mock de `window.api`.
  10. **Fixtures** : `scripts/make-fixtures.ps1` génère, sans les committer, 4 clips de 20 s en 960×540 à 25 fps (`testsrc2` + numéro + audio commun avec des « claps »), décalés de 0 / +37 / −112 / +250 images, plus `fixtures/expected.json`.
- **Acceptation** : `npm run check` passe ; `npm run dev` affiche l'état vide ; les fixtures sont générées.

---

## Vague 1 (dès que W0 est mergé ; E dès que P0 et W0 le sont)

### A Média (process main)
- **Périmètre** : `src/main/media/**`
- ffprobe vers `MediaInfo` (fps rationnels, timecode, audio) ; refus en une phrase si la cadence diffère du premier clip.
- Génération de `proxy.mp4` (NVENC 540p), `sync.pcm`, `peaks.bin` et `meta.json` (PLAN §4), avec cache par hash et 2 jobs en parallèle, progression via `media:progress`.
- Point d'extension `decodeRaw(path)` qui renvoie une commande d'entrée, pour F plus tard.
- **Tests** : parsing ffprobe sur 2 ou 3 JSON enregistrés (dont 23,976 fps) ; ingestion des fixtures (script, pas Vitest).

### B Logique pure
- **Périmètre** : `src/shared/edit/**`, `src/shared/sync/**`, `src/shared/export/**`, `src/renderer/workers/**`
- Opérations sur les coupes : `cutAt`, `setSegmentAngle`, `removeSegment`, `moveCutEdge` (borné par les coupes voisines), `normalize`, `toSegments`, `isAngleAvailable`.
- Corrélation croisée FFT avec confiance, et normalisation des offsets, dans un worker.
- `buildTimelinePlan(project)` et `toOtio(plan)` selon le verdict de P0 sur l'OTIO. Si l'OTIO n'est pas encore tranché quand B démarre, B l'implémente quand même ; I le retirera si P0 dit non.
- **Tests** : une quinzaine de cas sur les coupes (invariants : triées, première à 0, fusion des segments adjacents) ; synchro sur `synthPcm` avec offsets exacts, plus un cas dégradé (bruit, gain, filtre) ; plan sur un cas golden relu (2 angles, 3 coupes, offset négatif, 23,976 fps).

### C Lecteur
- **Périmètre** : `src/renderer/player/**`
- Horloge projet (PLAN §5), 4 `<video>` asservis, `<AngleGrid/>` (badges, contour de l'angle actif, tuile noire hors champ, progression ou erreur en ligne, clic équivalent à la touche) et `<ProgramView/>`.
- Il lit et écrit `frame`/`playing` uniquement via le store.
- **Test** : le mapping image projet → `currentTime` de chaque angle, en tests unitaires. Le reste se vérifie à l'œil sur les fixtures.

### D Timeline
- **Périmètre** : `src/renderer/timeline/**`
- Canvas : règle et tête de lecture, piste Montage (segments colorés, sélection, glisser des bords), 4 pistes caméra (formes d'onde à partir de `peaks.bin`, glisser pour décaler, boutons `‹ ›`, « synchro incertaine », « Resynchroniser »), bouton « Synchro verrouillée », zoom.
- **Test** : conversion pixel ↔ image et aimantation, en tests unitaires.

### E Resolve
- **Périmètre** : `resolve-bridge/**`, `src/main/resolve/**`
- Il part du script de spike de P0 et des formules de `docs/DECISIONS.md`.
- `Multicam_Import.py` construit la timeline à partir de `plan.json`, la vérifie par relecture et exporte le `.drp` (PLAN §9).
- Handler `export:resolve` : écriture de `plan.json` et de l'OTIO, installation du script, lancement selon le mode validé, renvoi de la consigne.
- **Test** : `resolve-bridge/roundtrip.py`, qui construit la timeline, la relit et la compare au plan. Il est exécuté à la main avec Resolve ouvert ; sa sortie fait office de preuve.

### F BRAW (seulement si P0 et l'utilisateur le décident)
- **Périmètre** : `native/braw-proxy/**`. Prérequis humains : télécharger le SDK BRAW et installer MSVC.
- Commandes `braw-proxy info|video|audio`, avec frames RGB en quart de résolution via CUDA sur stdout, branchées sur `decodeRaw` de A.

---

## Vague 2 : I Intégration (1 agent)

- Assemblage complet : lancement automatique de la synchro dès que l'audio est prêt, activation du verrou à la première coupe, flux d'export depuis le bouton, états d'erreur, « Rouvrir le dernier projet ».
- Correction des écarts entre les lots. Seul ce lot peut toucher à tous les dossiers.
- **Checklist humaine finale**, la seule vérification manuelle :
  1. Fixtures : synchro automatique exacte, 10 coupes en lecture, correction, annuler et rétablir.
  2. Export : timeline correcte dans Resolve (sortie de `roundtrip.py` sans écart), `.drp` créé et rouvrable.
  3. Vraies rushes 4K, 4 angles : lecture fluide, synchro correcte, relink sur les RAW d'origine.

## Charge indicative

| Lot | Durée | Risque |
|---|---|---|
| P0 | 1 j | Élevé, mais c'est son rôle |
| W0 | 1,5 j | Faible |
| A | 1,5 j | Faible |
| B | 2 j | Moyen |
| C | 2 j | Moyen |
| D | 2,5 j | Moyen |
| E | 1,5 j | Moyen, une fois P0 fait |
| F | 3 j | Élevé |
| I | 2 j | Moyen |

Chemin critique : W0, puis D, puis I, soit environ 6 jours.

## Brief type d'un lot

> Lot **X** du projet Multicam Switcher. Lis `PLAN.md`, la section X de `DEVELOPMENT.md` et `docs/DECISIONS.md` s'il existe. Écris **uniquement** dans ton périmètre. Ne modifie pas les contrats figés : s'il en manque un, arrête-toi et signale-le. Garde le code simple et sans fonctionnalité hors v1. `npm run check` doit passer. Commite sur ta branche et termine par un rapport court : ce qui est fait, ce qui reste, et les écarts par rapport aux contrats.
