# race-studio

Logiciel perso pour monter des vidéos de course avec les données de la montre (Garmin .fit) : overlay de widgets, découpe des extraits, mix musique + son original, export multi-formats, aide de Claude pour caler les extraits.

Contexte complet et décisions : `docs/REPRISE.md`. Feuille de route : `docs/PLAN.md`. Ces deux fichiers restent en local (ignorés par git, retirés de l'historique GitHub) : ne jamais les commiter.
L'utilisateur parle français : répondre en français, simplement, sans jargon.

## Commandes

- `nvm use` : passer à Node 26 (`.nvmrc`)
- `npm install` : installer
- `npm run dev` : serveur (http://127.0.0.1:4300) + interface (http://localhost:5173)
- `npm run typecheck` : vérifier les types des trois paquets
- `npm test` : tests du code commun (Node 26 lit le TypeScript directement)
- Données de test du cross : `example/` (non versionné) ; l'ouvrir dans l'interface

## Organisation

- `apps/web` : interface React + Vite (TypeScript). Appelle le serveur via `/api` (proxy Vite).
- `apps/server` : serveur Node (Fastify, lancé avec tsx). Lit les fichiers, fait les copies d'aperçu, lance ffmpeg.
- `packages/core` : code partagé aperçu/export : lecture .fit (`@garmin/fitsdk`), format du projet, calage, puis calcul des widgets et de l'overlay. Un seul code de dessin des widgets pour l'aperçu et l'export. Pas de dépendance Node ici (tourne aussi dans le navigateur).
- Projet d'une course = un dossier avec `race-studio.json` (chemins relatifs) et `.race-studio/` (copies d'aperçu, fichiers de travail).

## Règles importantes

- Aucune donnée de course dans la repo (vidéos, audio, .fit, exports, copies d'aperçu) : tout passe par `.gitignore`.
- Seule exception : les captures du README (`docs/captures/`), faites par `scripts/captures.ts` avec les rushs floutés (thème sombre).
- Interface en thème sombre par défaut, thème clair au choix (bouton ☀ / ☾, `apps/web/src/theme.tsx`, gardé dans le navigateur) : couleurs uniquement par les variables CSS de `styles.css`.
- Aperçu sur des copies 720p H.264 ; l'export repart toujours des originaux.
- Sortie ffmpeg : toujours un `-r` explicite (ex. `-r 60000/1001`), sinon le débit double.
- Widgets dessinés sur Canvas par `core/draw.ts`, le même code dans le navigateur et sur le serveur (`@napi-rs/canvas`, police Barlow Condensed des deux côtés). Ne jamais dessiner un widget ailleurs.
- Vitesse et allure calculées depuis la distance, sur une fenêtre centrée ±4 s (pas de retard) ; altitude lissée ±7 s ; D+ avec 1 m d'hystérésis ; allure masquée hors 2–15 min/km.
- Calage automatique (`core/autosync.ts`, `apps/server/src/autosync.ts`) : orientation de la caméra lue dans la piste « djmd » des rushs DJI (quaternion par image), agitation + fréquence des pas comparées à la cadence de la montre, puis départ (immobile → course) calé sur le début de l'activité. Mesures en cache dans `.race-studio/autosync/`. Proposition seulement : l'utilisateur applique. Cross de Nuillé : 21660,4 trouvé contre 21659 à la main.
- Rythme (`core/beats.ts`, `apps/server/src/beats.ts`) : tempo, temps et débuts de mesure trouvés dans chaque musique (flux spectral, autocorrélation jugée avec ses multiples, suivi par programmation dynamique), cache `.race-studio/beats/`. `snapCutsToBeats` cale les coupes : fins des morceaux avant le bouche-trou, débuts après (depuis la fin de la musique), le bouche-trou absorbe ; appliqué aussi aux propositions de Claude. « On & On » : 87,3 BPM trouvé (morceau à ~175, compté en demi-tempo).
- Strava (`core/strava.ts`, `drawRecap` dans `core/draw.ts`) : image récap 4:5 et vidéo de 29,5 s (Strava coupe à 30 s) tirée du montage, exportée par la file d'export avec un montage de remplacement. Aucune connexion à Strava.
- Calage caméra/montre : `sync.offsetSec` = secondes à ajouter au `creation_time` du rush pour obtenir l'heure UTC du .fit (cross de Nuillé : 21659).
- Le serveur arrête ses ffmpeg quand il s'éteint (sinon ils continuent seuls).
- Extraits (`segments` du projet : `clip`, `start`, `end` dans le rush) : chronologie respectée par défaut (verrou `chronoLock`), 2-3 s avant le départ, pas deux fois la même montée, peu de rushs recadrés, garder le passage sous l'arche d'arrivée. Un extrait « bouche-trou » peut absorber le reste pour tomber pile sur la durée de la musique.
- Musiques : `musics` du projet, jouées à la suite avec un fondu enchaîné de 2 s ; la durée visée du montage est leur durée totale.
- Mix par défaut : 70 % musique / 30 % son original. Son original `loudnorm I=-24 TP=-4 LRA=11`, musique avec fondus (0,5 s entrée / 3 s sortie), `amix normalize=0` puis `alimiter` 0,95. Recette unique dans `core/audio.ts` (`buildMixGraph`) : l'aperçu (depuis les copies d'aperçu) et l'export (depuis les originaux) l'utilisent tous les deux.
- Encodeur choisi automatiquement : VideoToolbox sur Mac (M2 Pro), NVENC sur PC, sinon libx264/libx265.
- Export (`core/export.ts`, `apps/server/src/export.ts`) : image depuis les rushs originaux recadrés (`segments[].frame`), widgets et titre dessinés par `core/draw.ts` côté serveur et posés par ffmpeg, son par `buildMixGraph`. Sorties dans `<dossier>/exports/`.
- Retouches par rush (`clips[].adjust` : rotation, miroir, horizon, couleurs, stabilisation) et vitesse par morceau (`segments[].speed`) : recette unique dans `core/adjust.ts` (filtres ffmpeg + équivalent CSS pour l'aperçu). Stabilisation seulement à l'export (vidstab, analyse à 960 px).
- Étalonnage automatique (`project.grade`, `core/grade.ts`) : mesure de chaque rush (`apps/server/src/grade.ts`), correction par canal (droite, puissance, saturation) appliquée par `lutrgb`/`colorchannelmixer` à l'export et par un filtre SVG dans l'aperçu ; recette injectée dans les retouches via `effectiveAdjusts`. Conversion RVB toujours avec `in_color_matrix=bt709:out_color_matrix=bt709`.
- Enregistrement du projet : en-tête `x-project-rev` ; le serveur refuse (409) une version périmée. Un script peut faire un PUT sans cet en-tête.
- Versions du montage (`apps/server/src/versions.ts`) : photos de `race-studio.json` dans `.race-studio/versions/`, en plus de la sauvegarde automatique ; remettre une version garde d'abord l'état actuel. Ouverture d'un projet : explorateur de dossiers maison (`/api/browse`), le navigateur ne donnant pas le chemin d'un dossier.
- Proposition d'extraits par Claude : bouton dans l'interface ; le serveur (`apps/server/src/propose.ts`) prépare planches d'images (toutes les 5 s) + résumé du .fit dans `.race-studio/claude/`, lance Claude Code sans fenêtre (`claude -p`, abonnement de l'utilisateur, jamais de clé d'API, outil Read seul), vérifie la réponse (`core/propose.ts`) et l'enregistre comme version. Une relecture humaine reste nécessaire.
- Pas de PowerShell, Python ni Tauri : tout en TypeScript. Les scripts PowerShell du skill race-overlay servent de recette.
