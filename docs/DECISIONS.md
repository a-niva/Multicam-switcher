# Décisions de la phase 0 (spikes)

Phase 0 exécutée le 2026-11-26 sur la machine cible, avec DaVinci Resolve **Studio** 20.0.0.49. Les scripts sont dans `spikes/`. Les médias et sorties (`spikes/media/`, `spikes/out/`) ne sont pas versionnés : on les régénère avec `py -3.13 spikes/make_media.py`.

## Q1 / S2 : RAW et BRAW

- **Q1 est réglée par l'utilisateur** : Sony A7 III et Canon EOS RP, tous deux en H.264, donc sans RAW. **Le lot F est abandonné** et S2 est sans objet.
- État relevé pour mémoire : MSVC est présent (`vswhere` liste « Visual Studio Build Tools 2022 » et « Visual Studio Community 2022 », sans `cl` dans le PATH). Les headers du SDK BRAW (`BlackmagicRawAPI.h`) sont absents de `C:\Program Files`.

## Q2 : édition de Resolve

C'est **DaVinci Resolve Studio 20.0.0.49**, ce que confirment trois sources :
- `resolve.GetProductName()` renvoie `DaVinci Resolve Studio` et `GetVersionString()` renvoie `20.0.0.49` ;
- le log `davinci_resolve.log` contient `Running DaVinci Resolve Studio v20.0.0.0049` ;
- une licence studio est présente dans `C:\ProgramData\...\Support\License\blackmagic.lic`.

## S1 : mode de lancement retenu, le scripting externe

- La préférence « External scripting using » vaut déjà **Local** (`System.Scripting.Mode = 1` dans `config.dat`). L'utilisateur n'a rien à changer.
- **Il faut Python 3.13.** Avec Python 3.11.9 (le `python` par défaut) et 3.12.10, l'import de `fusionscript.dll` plante (access violation, code -1073741819) dans `module_from_spec`, quelles que soient les variantes essayées (`add_dll_directory`, `chdir`). Avec Python 3.13.2 (`py -3.13`), `scriptapp("Resolve")` renvoie un objet. Preuve : `spikes/probe_import.py`.
- Lancement : Resolve doit tourner (on le démarre avec `Start-Process Resolve.exe` s'il est absent). On exécute ensuite `py -3.13 Multicam_Import.py ...`. `spikes/resolve_env.py` positionne lui-même `RESOLVE_SCRIPT_API`, `RESOLVE_SCRIPT_LIB` et `sys.path`, puis réessaie `scriptapp` pendant 90 s au plus, le temps que Resolve démarre.
- Le mode menu (`%APPDATA%\...\Fusion\Scripts\Utility\`) n'est pas nécessaire. Il reste une voie de secours, non testée ici.

## S5 : règles `TimelinePlan` → `MediaPool.AppendToTimeline`

Mesures faites sur des clips de 250 images à 25 fps, avec des timecodes source de 10:00:00:00, 10:00:02:12 et 00:00:00:00.

```
T0          = timeline.GetStartFrame()   # 90000 = 01:00:00:00 à 25 fps (à lire, ne pas le supposer)
startFrame  = srcIn                      # image 0-based dans le clip, PAS le TC source
endFrame    = srcOut                     # EXCLUSIF : durée = endFrame - startFrame (entiers ou flottants)
recordFrame = T0 + recIn                 # ABSOLU : il inclut le TC de départ de la timeline
trackIndex  = track.index                # 1-based, dans le type de piste choisi par mediaType
mediaType   = 1 (vidéo seule) pour Vn, 2 (audio seul) pour An
```

Relecture et vérification de chaque item : `GetStart() == T0 + recIn`, `GetDuration() == srcOut - srcIn`, `GetEnd() == GetStart() + GetDuration()` (GetEnd est exclusif), `GetLeftOffset() == srcIn` et `GetMediaPoolItem().GetName()` correct. Ne pas se fier à `GetSourceEndFrame()`, qui est incohérent : selon les items, il vaut srcOut-1 ou srcOut.

Faits établis :
- **recordFrame est absolu.** Avec `recordFrame=25`, l'item est placé à l'image 25, c'est-à-dire avant le début de la timeline (90000), et sans erreur. Si on omet recordFrame, l'item est ajouté en fin de piste. Avec une timeline réglée sur `SetStartTimecode("00:00:00:00")`, on a T0 = 0 et la même formule reste valable.
- **startFrame est relatif au clip.** Avec `startFrame=900000` (le TC 10:00:00:00 exprimé en images), l'item est accepté sans erreur, mais il est faux (LeftOffset 900000, RightOffset négatif). De même, `srcOut > durée du clip` est accepté sans erreur. **Il faut donc valider `0 ≤ srcIn < srcOut ≤ Frames` avant l'appel.**
- **Chevauchement** sur une piste déjà occupée : l'API renvoie un objet invalide (toutes ses méthodes renvoient None) et rien n'est placé. Le plan ne doit donc contenir aucun chevauchement.
- **V5 en plusieurs segments** : on passe plusieurs clipInfos dans un même appel, et on peut réutiliser le même mediaPoolItem. L'ordre de la liste n'a pas d'importance, chaque clipInfo est placé à son recordFrame.
- **mediaType omis** : la vidéo va sur V[trackIndex] et l'audio sur A[trackIndex], mais l'appel ne renvoie qu'un seul item. On passe donc toujours mediaType de façon explicite.
- **Pistes** : une timeline vide démarre avec V1 et A1 (A1 en stéréo). On complète avec `AddTrack("video")` et `AddTrack("audio", "stereo")` jusqu'à obtenir V1–V5 et A1–A4, puis on les nomme avec `SetTrackName`. Un clip stéréo placé sur une piste mono est accepté.
- **Projet** : on appelle `SetSetting("timelineFrameRate", "25")` avant tout import (pour 23,976 fps, la valeur est `"23.976"`). `CreateProject(nom)` renvoie None si le nom existe déjà, ce qui évite tout écrasement. `ExportProject(nom, chemin.drp)` renvoie True et produit un fichier d'environ 34 Ko. `CloseProject`, puis `DeleteProject`, renvoient True.

**Exemple numérique vérifié** (`spikes/example_plan.json`, sortie de `py -3.13 spikes/resolve_plan_build.py spikes/example_plan.json --prefix P0_Spike --drp spikes/out/spike_example.drp --delete`, après un redémarrage propre de Resolve) :

```
project P0_Spike_spike_example_20261126_114229  timeline 'spike_example' start 01:00:00:00 (frame 90000)
V1 OK  rec=12 dur=250 srcIn=0 clip=cam1.mov        <- {srcIn 0, srcOut 250, recIn 12}  => startFrame 0, endFrame 250, recordFrame 90012
V2 OK  rec=49 dur=250 srcIn=0 clip=cam2.mov
V3 OK  rec=0 dur=250 srcIn=0 clip=cam3.mov
V5 OK  rec=0 dur=60 srcIn=0 clip=cam3.mov
V5 OK  rec=60 dur=80 srcIn=48 clip=cam1.mov        <- {srcIn 48, srcOut 128, recIn 60} => startFrame 48, endFrame 128, recordFrame 90060
V5 OK  rec=140 dur=60 srcIn=91 clip=cam2.mov
V5 OK  rec=200 dur=62 srcIn=188 clip=cam1.mov
A1 OK  rec=12 dur=250 srcIn=0 clip=cam1.mov        <- même clipInfo que V1 avec mediaType 2, trackIndex 1
A2 OK  rec=49 dur=250 srcIn=0 clip=cam2.mov
A3 OK  rec=0 dur=250 srcIn=0 clip=cam3.mov
VERIFY: PASS
ExportProject -> True ...\spikes\out\spike_example.drp 33974
CloseProject -> True  DeleteProject -> True
```

`spikes/resolve_plan_build.py` est le script de référence pour le lot E. Il contient `validate()`, `build()`, `verify()` et l'export `.drp`.

## ⚠ Instabilités observées (important pour le lot E)

1. **Crash de Resolve (2026-11-26 11:38:18, dump `Resolve.exe.27632.dmp`).** Voici la séquence relevée dans `ResolveDebug.txt` :
   - un premier `ImportTimelineFromFile` d'un `.otio` dont le `target_url` est en `file:///` a été refusé (« Operation canceled ») ;
   - l'appel suivant, `ImportTimelineFromFile("...S4_tc_Clip1_path_imp.otio", {"timelineName": "S4_tc_Clip1_path_imp", "importSourceClips": True})`, portait un nom de timeline **déjà présent dans le projet** (créé par une exécution précédente du même script). Resolve affiche alors « Printing Stack Info » ;
   - l'appel `ImportTimelineFromFile` suivant a provoqué le message « Trying to create transaction 'Import Timeline' which is still open! », puis le crash.

   Tout cela s'est produit 55 s après le démarrage de Resolve, juste après un `LoadProject` du projet de spike. Règles qui en découlent : **ne jamais réutiliser un nom de timeline**, n'enchaîner aucun import après un import refusé (on s'arrête et on signale), et utiliser un seul import par exécution. Cet appel n'a pas été rejoué. `spike_s4_otio.py` utilise désormais des noms uniques et saute les variantes connues pour être refusées.
2. **L'audio passe sur une piste vidéo (non reproduit).** Après une longue session (plusieurs imports OTIO, dont des imports refusés), les clipInfos `mediaType: 2` étaient placés sur **V[trackIndex]** au lieu de A[trackIndex]. `GetTrackTypeAndIndex()` renvoyait `['video', n]`, et ce comportement persistait dans des projets neufs. Il disparaît après un redémarrage de Resolve (`resolve.Quit()` puis relance) et ne s'est pas reproduit en rejouant le même enchaînement. **Le lot E doit donc vérifier `GetTrackTypeAndIndex()` et faire la relecture complète.** En cas d'écart, il faut signaler l'échec et demander de redémarrer Resolve, sans corriger en silence.
3. Pendant la session, `resolve.OpenPage(...)` n'a eu aucun effet (la page restait `edit`). Le lot E ne doit pas en dépendre.

## S4 : verdict OTIO

**L'OTIO est fiable, à trois conditions**, vérifiées avec `spikes/spike_s4_otio.py` sur 2 angles, un offset de 37 et 3 segments sur V3, plus A1 :
- `target_url` doit être un **chemin Windows simple** (`C:\...\cam1.mov`). Un `file:///C:/...` est refusé (`ImportTimelineFromFile` renvoie None) ;
- `source_range.start_time` doit valoir **TC source en images + srcIn** (par exemple 900000 + srcIn pour 10:00:00:00 à 25 fps), et `available_range.start_time` doit valoir TC source en images. La variante relative (srcIn seul) est refusée ;
- l'import se fait avec `importSourceClips: True` (le défaut). Avec `False` et `sourceClipsFolders`, les placements sont corrects mais les items ne sont pas liés au média (`GetMediaPoolItem()` renvoie None).

`Clip.1` (`media_reference`) et `Clip.2` (`media_references.DEFAULT_MEDIA`, le format exporté par Resolve) fonctionnent tous les deux. Les décalages se font avec des `Gap.1`, et `global_start_time` vaut 90000 à 25 fps, ce qui donne une timeline à 01:00:00:00. Résultat : V1 `[cam1, 0, 250, 0]`, V2 `[cam2, 37, 250, 0]`, V3 `[cam1, 0, 80, 0] [cam2, 80, 80, 43] [cam1, 160, 90, 160]` et A1 conformes (MATCH: True). L'export OTIO par Resolve (`timeline.Export(path, resolve.EXPORT_OTIO)`), puis le réimport, reproduisent aussi les placements.

**Décision** : on garde l'OTIO comme fichier de secours (import manuel par *File > Import > Timeline*). Le lot B (`toOtio`) doit appliquer ces trois règles et inclure le TC de départ des sources. Le script du lot E, lui, passe par `AppendToTimeline` et n'importe pas l'OTIO, ce qui évite l'instabilité 1.

## Nettoyage

Tous les projets `P0_Spike_*` ont été supprimés (`spikes/cleanup.py` : 5 projets supprimés, liste restante vide). Aucun autre projet n'a été touché. Resolve n'était pas lancé au début de la phase 0. Je l'ai démarré, redémarré une fois volontairement, puis il a planté une fois et je l'ai relancé. **Il est resté ouvert sur « Untitled Project »**, et l'utilisateur peut le fermer.

## Points ouverts pour l'utilisateur ou les lots suivants

- Installer et figer Python 3.13 comme interpréteur du pont Resolve (lot E : appeler `py -3.13`, pas `python`).
- Le lot E doit vérifier avec les vrais fichiers de l'A7 III et de l'EOS RP : l'audio (nombre de canaux et type de piste à créer, stéréo ou autre), l'éventuelle cadence 23,976 ou 29,97 (valeur de `timelineFrameRate` et TC non-drop dans l'OTIO), et le fait que `Frames` côté Resolve correspond bien à `durationFrames` côté ffprobe.
- L'instabilité 2 (audio placé en vidéo) n'est pas expliquée. Il faut la surveiller avec la relecture.

## Lot I : faits établis à l'intégration (2026-11-26)

- **Contrat** : `ProxyInfo.errorKind` (`'missing'` : fichier absent ou refusé, action « Relocaliser » ; `'failed'` : création du proxy échouée, action « Réessayer »), rempli par `src/main/media` (aussi sur `MediaAddResult.rejected[]`).
- **Variables d'environnement de test** : `MULTICAM_DATA_DIR` redirige projets, jobs et cache dans un seul dossier ; `MULTICAM_RESOLVE_PREFIX` nomme les projets Resolve `<préfixe>_<nom>_<date>` au lieu de `Multicam_...`.
- **Chromium** : `disable-features=CalculateNativeWinOcclusion`, sinon `requestAnimationFrame` (horloge, lecture) s'arrête quand la fenêtre est recouverte.
- **Export = ce que montre l'app** : après la synchro auto, les offsets sont normalisés (le plus tôt à 0), donc `buildTimelinePlan` n'applique aucun décalage. Si une piste a été glissée avant 0, le plan décale tout (pistes et coupes) du même `shift` ; l'image projet `f` de l'app devient l'image `f + shift` de la timeline, avec le même angle et la même image source. Vérifié image par image (`src/renderer/store/export.test.ts`, `scripts/e2e-fixtures.mjs`).
- **Mesures sur les fixtures** (app construite, `scripts/e2e-fixtures.mjs --export`) : proxys + synchro en 1,5 s, offsets `[112, 149, 0, 362]` exacts, confiances 11,95 / 11,58 / 10,59 (seuil 2) ; export vers Resolve Studio 20.0.0.49 en 2 s, `roundtrip.py` : `ROUNDTRIP: PASS` (V1–V5 et A1–A4, 15 items).

## Plusieurs clips par caméra (projet version 2, 2026-11-26)

- **Modèle** : `Angle { id, clips: Clip[] }`, `Clip { id, media, proxy, offsetFrames, syncConfidence? }`, clips d'une caméra triés par position et jamais chevauchants. Un projet version 1 est converti au chargement (`migrateProject`, `src/shared/project.ts`) : chaque angle devient une caméra d'un seul clip (`a<N>c1`), même position, même confiance.
- **Regroupement à l'import** (`src/shared/media/group.ts`, pur) : `media:scan` parcourt les dossiers déposés (vidéos seulement) et lit chaque fichier avec ffprobe ; on range ensuite 1) par dossier parent, 2) si tout est dans un seul dossier, par modèle de caméra (`make`/`model`, `com.apple.quicktime.*`, marque XAVC → « Sony XAVC », `CAEP` → « Canon », sinon tag `encoder`), 3) sinon par préfixe du nom (lettres avant les chiffres). Au-delà de 4 caméras, les groupes en trop sont refusés avec une phrase. Ordre dans une caméra : `creation_time`, puis le nom. Avant synchro, les clips d'une caméra sont mis bout à bout. Un ajout à un projet existant rejoint la caméra dont il partage le dossier ou le modèle (sans contradiction de modèle ou de préfixe), sinon une caméra libre. Les fixtures « simples » portent un tag de modèle par caméra : sans lui, 4 fichiers du même dossier, même encodeur et même préfixe formeraient une seule caméra.
- **Synchro** (remplacée, voir la section suivante) : l'unité est le clip. Référence = clip au son le plus long ; chaque clip contre la référence, puis jusqu'à 3 tours de relais (clips faibles contre clips sûrs d'une autre caméra ; décalages composés, confiance du maillon le plus faible, `resolveSync` suit les chaînes). Un clip sans son, ou dont la meilleure confiance reste sous le seuil, garde sa place à la suite du clip précédent de sa caméra et est marqué « synchro incertaine » (confiance 1 s'il n'a aucun résultat). Si deux clips d'une caméra se chevauchent, le plus sûr garde sa place, l'autre passe juste après et est marqué (`resolveOverlaps`).
- **Plan d'export** : `sources` = un élément par clip (`id`, `angle`, `path`, `durationFrames`, `startTimecode?`), les items désignent leur clip par `source` (index). V1–V4 et A1–A4 : tous les clips de la caméra à leur place ; V5 : chaque plan découpé selon les clips de sa caméra qui le couvrent, rien dans les trous. Le script Resolve importe chaque fichier une fois, place par clip et relit tout comme avant ; il compare aussi `GetMediaId()`, car deux caméras Sony donnent deux `C0001.MP4`.
- **Mesures** (fixtures « multi » : caméra 2 en deux clips de 8 s séparés de 4 s, un dossier par caméra) : `node scripts/e2e-fixtures.mjs --multi --export` regroupe en 4 caméras, synchronise les 5 clips en 3 s aux positions attendues (149 et 449 pour la caméra 2, confiances 5,96 à 11,49), coupe autour du trou, puis exporte vers Resolve Studio 20 (plan = app image par image). `roundtrip.py` sur ce plan donne `ROUNDTRIP: PASS` (17 éléments, dont V5 coupé sur la fin du clip et sur le trou).

## Synchro sur longues durées, heure de tournage, concordance (2026-11-28)

Cas réel : caméra A filme 1 h sans arrêt, caméra B s'arrête 5 min (batterie) et donne deux clips. B2 se retrouvait collé à B1 : sur 1 h, la corrélation pleine à 8 kHz était lente (FFT de 2^26) et son rapport pic / second pic s'effondrait (passages semblables), donc B2 était jugé faible et enchaîné ; l'heure de tournage n'était pas utilisée.

- **Grossier puis fin** (`src/shared/sync/match.ts`) : enveloppe de sonie à 100 Hz tirée de `sync.pcm` (log de l'énergie par blocs de 10 ms moins sa moyenne glissante sur 0,5 s, insensible au gain et presque à tout filtrage) ; une corrélation FFT sur tous les décalages possibles (1 h = 360 k points) ; les 5 meilleurs pics (espacés d'au moins 1 s, ≥ 50 % du meilleur) sont affinés à 8 kHz, ±1 s, sur les 30 s les plus vivantes du recouvrement, après pré-accentuation (pic net). Position à l'échantillon, puis arrondie à l'image.
- **Fiabilité 0–1** (`src/shared/sync/solve.ts`, remplace « pic / second pic », seuil `SYNC_RELIABILITY_THRESHOLD` = 0,5 au lieu de `SYNC_CONFIDENCE_THRESHOLD` = 2) : chaque candidat a une preuve 0–1 tirée de la netteté du pic fin (hauteur / dispersion des autres décalages de la fenêtre ; le bruit seul donne ≈ 4,5, preuve = (z − 5) / 7 bornée), pondérée par sa corrélation relative au meilleur candidat du clip (sinon un alignement partiel — deux claps sur trois, ou un seul clap entendu par un clip qui ne recouvre pas — sature aussi), et par l'accord avec l'heure de tournage (facteur 0,6 + 0,4 × gaussienne, σ = 3 s). Les positions qui concordent à 2 images près entre plusieurs partenaires s'additionnent (1 − Π(1 − p)). Fiabilité = meilleur score × (0,4 + 0,6 × (1 − second / meilleur)), plus un bonus si l'heure confirme. Une position qui chevaucherait un clip déjà placé de la même caméra est quasi exclue (× 0,1).
- **Placement global** : ancre = clip au son le plus long ; puis, tour par tour, chaque clip non placé est comparé à TOUS les clips déjà placés par le son des autres caméras (le relais est implicite) et le plus fiable est placé s'il atteint 0,5. À la fin, chaque clip placé est réévalué contre tous les autres (fiabilité affichée, 3 meilleures positions, courbe).
- **Indice horaire** : les clips d'une caméra partagent une horloge. Dès qu'un clip d'une caméra est placé par le son, `creation_time` + décalage de cette horloge prédit la place des autres. Selon l'appareil, `creation_time` est le début ou la fin du clip : les deux hypothèses sont essayées ; dès que deux clips d'une caméra sont placés par le son, celle qui les met d'accord (à 2 s près) est retenue (et sert de choix par défaut aux caméras qui ne peuvent pas trancher ; sinon « début »). La prévision pondère les candidats et lance aussi une recherche fine autour d'elle (±10 s) si aucun candidat n'y est. Un clip sans son exploitable mais avec une heure cohérente (place libre sur sa caméra) est placé d'après l'heure (source « heure ») ; sans aucun indice seulement, il est mis à la suite du précédent (source « aucune », « Incertain »).
- **Modèle** : `Clip.sync?: { source: 'son' | 'heure' | 'manuel' | 'aucune', reliability, candidates (3 max, images timeline), predictedOffsetFrames?, curve? (200 points), curveRange? }`, champs optionnels ; `syncConfidence` des anciens projets est encore lu (< 2 = « Incertain »). Glisser un clip, ‹ ›, ou choisir une position dans le panneau passe la source à « manuel » (le reste est gardé pour le panneau).
- **Concordance locale** (`src/shared/sync/concordance.ts`) : par fenêtres de 2 s, son du clip contre celui de chaque clip d'une autre caméra qui la recouvre, à la position actuelle (signaux décimés à 2 kHz, pré-accentués) : corrélation dans ±(5 ms + ½ image) rapportée à la dispersion jusqu'à ±0,3 s ; meilleure caméra retenue ; null si personne d'autre ne filme ou silence. Calculée dans le worker après la synchro et après chaque déplacement (débouncé 400 ms, seuls les clips dont l'entourage a changé), gardée en mémoire (pas dans le fichier projet).
- **Worker** : un seul worker pour la fenêtre (`syncClient.ts`), qui garde les PCM (transférés, pas copiés) entre synchro et concordances ; progression affichée (« Synchronisation… 42 % »).
- **Représentation** : bande de 5 px en haut de chaque clip (vert ≥ 0,6, ambre ≥ 0,3, rouge sinon, gris hachuré si personne d'autre ne filme ; agrégée par pixel au zoom arrière), pastille au début du clip (« Son · 97 % », « Heure · approx. », « Manuel », « Incertain ») ; clic sur la pastille : panneau « Positions possibles » (courbe de concordance selon la position, 3 meilleures positions numérotées avec leur %, trait pointillé « heure de tournage », trait « position actuelle ») ; clic sur une position = déplacer le clip (Ctrl+Z, refusé si la synchro est verrouillée avec la phrase habituelle).
- **Mesures** (Ryzen 9 9900X, `SYNC_BENCH=1 npx vitest run src/shared/sync/bench.test.ts`) : 3 caméras × 2 h synthétiques (B en deux clips avec un arrêt de 5 min) : synchro 1,3 s, concordance des 4 clips 3,8 s, positions exactes (hors génération du son et lecture des fichiers). Fixtures : `--battery` (A 3 min, B arrêtée 40 s, horloge B en avance de 3 min 17 s) : proxys + synchro en 3,6 s, B2 à 3000 exactement, prévision horaire 3000 ; `simple` et `multi` toujours exacts (fiabilités 0,87 à 1).
- **Leçon des fixtures** : des claps identiques à cadence régulière rendent le son ambigu (plusieurs positions aussi « nettes ») ; d'où la pondération par corrélation relative, et des claps à intervalles pseudo-aléatoires dans le jeu « battery ».
- **Limites** : si aucun clip d'une caméra ne peut être calé par le son, son horloge reste inconnue et l'heure n'aide pas (on n'utilise pas les écarts d'heure entre clips d'une même caméra sans calage). Aucune hypothèse sur l'accord des horloges entre caméras. Un son répétitif (boucle musicale) sans heure de tournage reste « Incertain » : c'est voulu, le panneau propose les positions.
