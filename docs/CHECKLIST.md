# Checklist humaine finale (DEVELOPMENT.md, lot I)

Trois vérifications, à faire dans l'ordre. Cochez au fur et à mesure. Préparation : `npm ci`, `npm run build`, `powershell -File scripts/make-fixtures.ps1`.

## 1. Fixtures : synchro, coupes, correction, annuler/rétablir

- [ ] `npm run start`. La fenêtre affiche « Déposez 1 à 4 vidéos ».
- [ ] Déposez les 4 fichiers de `fixtures\media\` (angle1 à angle4.mp4) en une fois. Les 4 tuiles et pistes apparaissent tout de suite, avec « proxy NN % ».
- [ ] Quelques secondes plus tard, « Synchronisation… » puis les pistes se décalent seules. Attendu (voir `fixtures/expected.json`) : Cam A commence à 00:00:04:12, Cam B à 00:00:05:24, Cam C à 0, Cam D à 00:00:14:12. Aucune piste n'affiche « synchro incertaine ».
- [ ] Contrôle visuel : mettez la tête de lecture vers 00:00:16:00. Les 4 tuiles affichent le **même timecode incrusté** (en bas de l'image), et les 3 claps sont alignés sur les 4 formes d'onde.
- [ ] `Espace`, puis faites **10 coupes** avec `1`–`4` pendant la lecture (et au moins un clic sur une tuile). Après la première, le bouton indique « Synchro verrouillée ». Une touche vers un angle hors champ fait clignoter la tuile et ne coupe pas.
- [ ] Le programme (grande image) suit chaque coupe immédiatement ; on entend l'angle 1 (ou le premier disponible).
- [ ] Correction : cliquez un segment (il se surligne), `2` change son angle ; glissez un bord de segment ; `Suppr` supprime un segment ; `Échap` désélectionne.
- [ ] `Ctrl+Z` plusieurs fois, puis `Ctrl+Y` : les coupes reviennent exactement.
- [ ] L'en-tête affiche « enregistré ». Fermez l'app, relancez `npm run start`, « Rouvrir le dernier projet » : tout est revenu (coupes, décalages, verrou).

## 2. Export : timeline correcte dans Resolve, .drp rouvrable

- [ ] Resolve Studio ouvert (ou fermé : il est lancé automatiquement). Dans l'app, « Exporter vers Resolve ».
- [ ] En fin d'export, l'en-tête affiche « Projet Resolve « Multicam_<nom>_<date> » créé et vérifié » et le lien « Ouvrir le dossier » ouvre `fixtures\media\Multicam_Export\` qui contient `<nom>.plan.json`, `<nom>.otio` et `<nom>.drp`.
- [ ] Dans Resolve, ouvrez le projet : pistes V1–V4 « Cam 1..4 » décalées comme dans l'app, V5 « MONTAGE » avec les mêmes coupes et angles que la piste Montage de l'app (même timecode à chaque coupe, compté depuis 01:00:00:00), A1–A4 sous V1–V4.
- [ ] Dans un terminal : `py -3.13 resolve-bridge/roundtrip.py fixtures\media\Multicam_Export\<nom>.plan.json`. La dernière ligne doit être `ROUNDTRIP: PASS` (toutes les lignes `OK`, aucun écart). Le projet `MCRoundtrip_*` est supprimé automatiquement.
- [ ] Le `.drp` : dans le Project Manager de Resolve, *Import Project* sur `<nom>.drp`, il s'ouvre avec la même timeline.
- [ ] Ménage : supprimez dans Resolve les projets d'essai, et le dossier `fixtures\media\Multicam_Export`.

## 3. Vraies rushes Sony A7 III et Canon EOS RP en 4K

Tournage de test (5 minutes suffisent) : **même cadence** sur les deux boîtiers (tous en 25p, ou tous en 23,976p), son activé sur les deux (micro interne suffit), claquez des mains 2 ou 3 fois devant les deux caméras, et démarrez les enregistrements à quelques secondes d'écart.

- [ ] Copiez les `.MP4` sur le disque local (Sony : `PRIVATE\M4ROOT\CLIP\C0001.MP4` ; Canon : `DCIM\100CANON\MVI_0001.MP4`), dans un même dossier de tournage.
- [ ] Déposez les deux fichiers (Sony en premier : il devient l'angle 1, la référence audio). Un fichier d'une autre cadence doit être refusé avec une phrase (« Cadence différente du premier clip… »).
- [ ] Les proxys se créent (progression dans les tuiles ; compter environ le temps réel ou moins avec NVENC). On peut lire les angles déjà prêts.
- [ ] **Lecture fluide** : 1 minute de lecture sans saccade, tuiles et programme stables ; une fenêtre qui recouvre l'app ne bloque pas la lecture.
- [ ] **Synchro correcte** : pas de « synchro incertaine » ; à un clap, l'image des deux tuiles montre les mains qui se touchent au même instant (à une image près). Sinon, corrigez avec `‹ ›` et notez l'écart.
- [ ] Faites quelques coupes, puis exportez.
- [ ] **Relink sur les fichiers d'origine** : dans Resolve, clic droit sur un clip du Media Pool > *Clip Attributes* / inspecteur : le fichier est le `.MP4` d'origine en 3840×2160 (jamais `proxy.mp4`), la cadence du projet est celle du tournage (25 ou 23.976), et la durée des clips V1/V2 correspond à celle des fichiers.
- [ ] Vérifiez l'audio dans Resolve : A1/A2 contiennent le son de chaque caméra (nombre de canaux correct, pas de piste audio placée sur une piste vidéo). En cas d'écart, redémarrez Resolve et relancez l'export ; notez-le.
- [ ] `py -3.13 resolve-bridge/roundtrip.py <dossier>\Multicam_Export\<nom>.plan.json` → `ROUNDTRIP: PASS`.
