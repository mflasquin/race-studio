# Race Studio

Montage vidéo de course à pied avec les données de ta montre Garmin (.fit) : widgets d'allure, de cardio et de carte en surimpression, choix des extraits aidé par Claude, export multi-formats.

*Running race video editor with Garmin watch data overlays (pace, heart rate, map), AI-assisted clip selection and multi-format export.*

**[Français](#français) · [English](#english)**

![Race Studio : montage vidéo de course avec les données de la montre](docs/captures/editeur.jpg)

<sub>Les images de la course sont floutées dans les captures. · Race footage is blurred in the screenshots.</sub>

---

## Français

race-studio est un petit logiciel pour monter les vidéos d'une course à pied avec les données de la montre (fichier Garmin `.fit`).

- **Widgets :** temps, distance, allure, vitesse, cardio, altitude et mini-carte, posés par-dessus la vidéo.
- **Extraits :** choix et découpe des meilleurs moments sur une frise.
- **Son :** mélange de la musique et du son original.
- **Image :** retouches par rush (rotation, horizon, couleurs, stabilisation), étalonnage automatique, ralenti et accéléré.
- **Calage :** caméra et montre calées automatiquement (caméras DJI), ou à la main.
- **Export :** partage 1080p, vertical 9:16, carré, portrait 4:5 ou qualité max, et fichiers prêts pour Strava (image récap, vidéo de 30 s).
- **Claude :** propose les extraits en un clic, avec ton abonnement Claude, sans surcoût.

Tout tourne sur ton ordinateur. L'interface s'ouvre dans le navigateur, et un petit serveur lit les fichiers et lance ffmpeg.

### Guide d'installation

#### 1. Prérequis

| Outil | Pourquoi | Installation |
|---|---|---|
| **Node.js 26** | fait tourner le logiciel | Mac : `brew install nvm` puis `nvm install 26` · Windows : [nvm-windows](https://github.com/coreybutler/nvm-windows) ou [nodejs.org](https://nodejs.org) |
| **ffmpeg 7** ou plus | lit les vidéos, fabrique les aperçus et les exports | Mac : `brew install ffmpeg` · Windows : `winget install Gyan.FFmpeg` |
| **Git** | récupère le code | Mac : `xcode-select --install` · Windows : `winget install Git.Git` |
| **Claude Code** *(facultatif)* | bouton « Proposer des extraits » | voir [claude.com/claude-code](https://claude.com/claude-code), puis taper une fois `claude` dans un terminal pour te connecter |

Vérifie que tout répond :

```bash
node --version
```

```bash
ffmpeg -version
```

#### 2. Récupérer et installer

```bash
git clone git@github.com:mflasquin/race-studio.git
```

```bash
cd race-studio
```

```bash
nvm use
```

```bash
npm install
```

`nvm use` choisit Node 26 (version notée dans `.nvmrc`).

#### 3. Lancer

```bash
npm run dev
```

Ouvre ensuite **http://localhost:5173** dans ton navigateur (Chrome conseillé). Le serveur tourne sur le port 4300. Pour tout arrêter, fais `Ctrl+C` dans le terminal : les traitements ffmpeg en cours s'arrêtent avec lui.

#### Accélération matérielle

L'encodeur est choisi tout seul :
- VideoToolbox sur Mac (puces M1/M2/M3…) ;
- NVENC sur un PC avec carte NVIDIA ;
- sinon libx264 ou libx265, plus lent mais partout disponible.

### Guide d'utilisation

#### 1. Préparer le dossier de la course

Mets dans un même dossier :
- **les rushs** de la caméra (`.mp4`, `.mov`, `.m4v`, `.mkv`, `.mts`) ;
- **le fichier `.fit`** de la montre (export Garmin Connect : *Exporter le fichier d'origine*) ;
- **la musique**, si tu veux (`.mp3`, `.m4a`, `.aac`, `.wav`, `.flac`, `.ogg`) ;
- **un logo**, si tu veux (`.png`, `.jpg`, `.webp`, `.svg`).

Le logiciel ajoute dans ce dossier :
- `race-studio.json` : le projet, chemins relatifs, enregistré automatiquement ;
- `.race-studio/` : copies d'aperçu, versions, fichiers de travail ;
- `exports/` : les vidéos exportées.

Tes fichiers d'origine ne sont jamais modifiés.

#### 2. Ouvrir le projet

Sur l'écran d'accueil, clique sur **Parcourir…** pour choisir le dossier de la course (ou colle son chemin), puis sur **Ouvrir**. Les projets récents sont listés en dessous. Le bouton ☀ en haut à droite passe l'interface en thème clair (☾ pour revenir au sombre).

<img src="docs/captures/accueil.jpg" alt="Écran d'accueil" width="560">

<img src="docs/captures/explorateur.jpg" alt="Explorateur de dossiers" width="560">

À la première ouverture, le logiciel prépare des copies d'aperçu légères (720p) de chaque rush. La barre du haut affiche l'avancement, et le logiciel reste utilisable pendant ce temps. L'export, lui, repart toujours des fichiers d'origine.

#### 3. Caler la caméra sur la montre (onglet Calage)

L'horloge de la caméra n'est jamais exactement à l'heure. Avec une caméra DJI (Osmo Nano, Osmo Action…), clique sur **Trouver le décalage tout seul** : le logiciel compare les mouvements enregistrés par la caméra (les foulées, le départ) à la cadence de la montre, puis propose un décalage avec un indice de confiance. Rien ne change avant **Appliquer**, et tu peux toujours affiner à la main.

Sinon, ou pour vérifier :
1. Va dans le rush qui montre le départ et place la vidéo pile sur le coup de départ.
2. Clique sur **Le départ est ici**.
3. Affine si besoin avec les boutons −10 / −1 / −0,1 / +0,1 / +1 / +10 s.

Le panneau affiche l'heure réelle, le temps de course, la distance et le cardio à l'instant affiché : c'est pratique pour vérifier le calage à un autre moment de la course.

![Onglet Calage](docs/captures/calage.jpg)

#### 4. Choisir les extraits

La frise du haut (**Rushs**) montre tous tes rushs, celle du bas (**Montage**) le film final (voir la capture en haut de la page).

| Touche | Action |
|---|---|
| `Espace` | lecture / pause |
| `←` `→` | reculer / avancer de 5 s (1 s avec `Maj`) |
| `I` puis `O` | début puis fin d'un morceau à garder |
| `S` | couper le morceau en deux à la tête de lecture |
| `M` | passer de la vue Rushs à la vue Montage |
| `Suppr` | supprimer le morceau sélectionné |
| `⌘Z` / `Ctrl+Z` | annuler |
| `⌘S` / `Ctrl+S` | ouvrir les versions |
| `Échap` | désélectionner |

- **Ajuster un morceau :** fais glisser ses bords sur la frise.
- **Clic droit sur un morceau :** dupliquer, supprimer, ralenti ×0,5, tourner le rush, retoucher l'image.
- **Ordre des morceaux :** ils restent dans l'ordre chronologique. Décoche « Ordre chronologique » dans l'onglet Montage pour les réordonner librement.

#### 5. Musique et son (onglet Montage)

- **Musiques :** ajoute-en une ou plusieurs. Elles s'enchaînent avec un fondu de 2 s, et leur durée totale donne la durée visée du montage.
- **Mélange :** réglé par défaut à 70 % de musique et 30 % de son original. Le son des rushs est égalisé, pour avoir le même niveau partout.
- **Par morceau :** tu règles le volume du son original, ou tu baisses la musique pour entendre un moment (l'arrivée, un encouragement…).
- **Bouche-trou :** coche « bouche-trou » sur un morceau calme, puis clique sur **Ajuster à la musique**. Ce morceau s'allonge ou se raccourcit pour que la vidéo finisse pile avec la musique.
- **Caler sur le rythme :** le logiciel trouve le tempo et les temps de la musique (traits sur la piste musique de la frise). Le bouton **Caler sur le rythme** déplace les bords des morceaux, de moins d'une demi-mesure, pour que chaque changement de plan tombe sur un début de mesure (ou sur chaque temps, au choix). La fin reste pile sur la musique, et `⌘Z` annule. Les propositions de Claude sont calées de la même façon.

#### 6. Faire proposer les extraits par Claude (onglet Montage)

Le cadre **Proposer des extraits** demande à Claude de faire un montage à ta place.
1. Écris une consigne si tu veux (« plus de plans de l'arrivée », « évite le rush 0004 »).
2. Choisis **Opus** (meilleur) ou **Sonnet** (plus rapide).
3. Clique sur **Proposer des extraits**.

Claude regarde une image toutes les 5 s de chaque rush, avec les données de la montre (km, montées, départ, arrivée). Il propose une liste de morceaux calée sur la musique, en général en une à deux minutes.
- La proposition est mise en place directement, et ton montage d'avant est gardé dans les versions.
- Relis chaque morceau avant d'exporter.
- Il faut Claude Code installé et connecté à ton compte, mais tu n'as pas à l'ouvrir : le logiciel le lance en coulisses avec ton abonnement. Aucune clé d'API n'est utilisée, donc pas de facturation en plus. Chaque proposition compte dans ton quota d'utilisation habituel.

#### 7. Image (onglet Image)

- **Étalonnage du montage**, pour tous les rushs :
  - la case **Étalonnage automatique** donne la même lumière d'un rush à l'autre, des blancs justes, des noirs et des blancs bien placés ;
  - la **force** est réglable ;
  - un **style** se pose par-dessus : Naturel, Vif, Chaud, Froid ou Doux.
- **Retouches du rush affiché**, valables pour tous ses morceaux : rotation par quart de tour, miroir, horizon (±15°), luminosité, contraste, couleurs, stabilisation. La stabilisation est calculée à l'export seulement.
- **Vitesse du morceau :** de ×0,25 à ×4. Le son original suit sans déformer les voix, la musique ne change pas.

![Onglet Image](docs/captures/image.jpg)

#### 8. Widgets (onglet Widgets)

Choisis le format (paysage, vertical, carré, 4:5). Dans l'aperçu, fais glisser les widgets pour les placer, et tire le coin en bas à droite pour changer leur taille (`Maj` garde les proportions). Chaque format garde sa propre mise en page. Le titre d'ouverture se règle dans l'onglet Export ; le logo est pris tout seul dans le dossier de la course.

![Onglet Widgets, placement des widgets](docs/captures/widgets.jpg)

#### 9. Exporter (onglet Export)

- **Formats :** coche un ou plusieurs préréglages (Partage, Vertical 9:16, Carré 1:1, Portrait 4:5, Qualité max) ou fais un réglage sur mesure.
- **Options :** widgets, musique et titre peuvent être activés ou non.
- **Recadrage :** pour les formats qui recadrent l'image, un curseur choisit la zone gardée, morceau par morceau.
- **Exports :** ils passent dans une file. Chaque vidéo arrive dans `exports/`, et un bouton l'affiche dans le Finder ou l'Explorateur.
- **Image de couverture :** le logiciel peut aussi en fabriquer une à partir de l'instant affiché.
- **Strava :** deux fichiers à joindre toi-même à ton activité, sans connexion à ton compte : une image récapitulative (l'image affichée en fond, le titre, le parcours, le temps, la distance, l'allure, le D+ et le cardio), et une vidéo de 30 s tirée du montage (le départ, quelques morceaux, l'arrivée), car Strava coupe les vidéos plus longues.

![Onglet Export](docs/captures/export.jpg)

#### 10. Versions

Le montage s'enregistre automatiquement à chaque changement. Le bouton **Versions** (ou `⌘S`) permet en plus de faire une photo nommée du montage, de la remettre plus tard, de la renommer ou de la supprimer. Avant de remettre une version, le montage actuel est gardé : rien n'est perdu.

<img src="docs/captures/versions.jpg" alt="Versions du montage" width="560">

### Pour les développeurs

```bash
npm run typecheck
```

```bash
npm test
```

- `apps/web` : interface React + Vite.
- `apps/server` : serveur Node (Fastify) qui lit les fichiers et lance ffmpeg et Claude Code.
- `packages/core` : code commun à l'aperçu et à l'export : lecture du .fit, widgets, son, image, propositions.

Les règles du projet sont dans [CLAUDE.md](CLAUDE.md). Les vidéos, la musique, les fichiers `.fit` et les exports ne sont jamais enregistrés dans le dépôt.

---

## English

race-studio is a small app to edit running race videos using your watch data (Garmin `.fit` file).

- **Widgets:** time, distance, pace, speed, heart rate, elevation and mini-map, drawn over the video.
- **Clips:** pick and cut the best moments on a timeline.
- **Sound:** mix music with the original sound.
- **Picture:** per-clip fixes (rotation, horizon, colours, stabilisation), automatic colour grading, slow motion and speed-up.
- **Export:** 1080p share, vertical 9:16, square, portrait 4:5 or max quality.
- **Claude:** suggests the clips in one click, using your Claude subscription, at no extra cost.

Everything runs on your computer. The interface opens in your browser, and a small local server reads the files and runs ffmpeg.

### Installation guide

#### 1. Requirements

| Tool | Why | Install |
|---|---|---|
| **Node.js 26** | runs the app | Mac: `brew install nvm` then `nvm install 26` · Windows: [nvm-windows](https://github.com/coreybutler/nvm-windows) or [nodejs.org](https://nodejs.org) |
| **ffmpeg 7** or later | reads videos, builds previews and exports | Mac: `brew install ffmpeg` · Windows: `winget install Gyan.FFmpeg` |
| **Git** | gets the code | Mac: `xcode-select --install` · Windows: `winget install Git.Git` |
| **Claude Code** *(optional)* | "Proposer des extraits" (suggest clips) button | see [claude.com/claude-code](https://claude.com/claude-code), then run `claude` once in a terminal to sign in |

Check that everything answers:

```bash
node --version
```

```bash
ffmpeg -version
```

#### 2. Get and install

```bash
git clone git@github.com:mflasquin/race-studio.git
```

```bash
cd race-studio
```

```bash
nvm use
```

```bash
npm install
```

`nvm use` selects Node 26 (version set in `.nvmrc`).

#### 3. Run

```bash
npm run dev
```

Then open **http://localhost:5173** in your browser (Chrome recommended). The server runs on port 4300. Press `Ctrl+C` in the terminal to stop everything: running ffmpeg jobs stop with it.

#### Hardware acceleration

The encoder is picked automatically:
- VideoToolbox on Mac (M1/M2/M3… chips);
- NVENC on a PC with an NVIDIA card;
- otherwise libx264 or libx265, slower but available everywhere.

### User guide

The interface is in French. Button names are quoted as they appear, with a translation.

#### 1. Prepare the race folder

Put in one folder:
- **the camera clips** (`.mp4`, `.mov`, `.m4v`, `.mkv`, `.mts`);
- **the watch `.fit` file** (Garmin Connect: *Export Original*);
- **music**, optional (`.mp3`, `.m4a`, `.aac`, `.wav`, `.flac`, `.ogg`);
- **a logo**, optional (`.png`, `.jpg`, `.webp`, `.svg`).

The app adds to this folder:
- `race-studio.json`: the project, relative paths, saved automatically;
- `.race-studio/`: preview copies, versions, working files;
- `exports/`: exported videos.

Your original files are never modified.

#### 2. Open the project

On the start screen, click **Parcourir…** (Browse) to pick the race folder (or paste its path), then **Ouvrir** (Open). Recent projects are listed below. The ☀ button at the top right switches the interface to a light theme (☾ to go back to dark).

<img src="docs/captures/accueil.jpg" alt="Start screen" width="560">

<img src="docs/captures/explorateur.jpg" alt="Folder browser" width="560">

On first opening, the app builds light 720p preview copies of each clip. Progress is shown in the top bar, and the app stays usable meanwhile. Exports always use the original files.

#### 3. Sync camera and watch (Calage tab)

The camera clock is never exactly right. With a DJI camera (Osmo Nano, Osmo Action…), click **Trouver le décalage tout seul** (find the offset automatically): the app compares the motion recorded by the camera (strides, the start) with the watch cadence, then suggests an offset with a confidence level. Nothing changes until you click **Appliquer** (apply), and you can still fine-tune by hand.

Otherwise, or to double-check:
1. Go to the clip showing the start and put the video exactly on the starting signal.
2. Click **Le départ est ici** (The start is here).
3. Fine-tune if needed with the −10 / −1 / −0.1 / +0.1 / +1 / +10 s buttons.

The panel shows the real time, race time, distance and heart rate at the current frame: handy to check the sync at another point of the race.

![Calage (sync) tab](docs/captures/calage.jpg)

#### 4. Pick the clips

The top timeline (**Rushs**) shows all your clips, the bottom one (**Montage**) the final film (see the screenshot at the top of the page).

| Key | Action |
|---|---|
| `Space` | play / pause |
| `←` `→` | back / forward 5 s (1 s with `Shift`) |
| `I` then `O` | start then end of a part to keep |
| `S` | split the part at the playhead |
| `M` | switch between clips view and montage view |
| `Delete` | delete the selected part |
| `⌘Z` / `Ctrl+Z` | undo |
| `⌘S` / `Ctrl+S` | open versions |
| `Esc` | deselect |

- **Adjust a part:** drag its edges on the timeline.
- **Right-click a part:** duplicate, delete, slow motion ×0.5, rotate the clip, edit the picture.
- **Order of parts:** they stay in chronological order. Untick "Ordre chronologique" (chronological order) in the Montage tab to reorder them freely.

#### 5. Music and sound (Montage tab)

- **Music:** add one or more tracks. They play one after another with a 2 s crossfade, and their total length is the target length of the montage.
- **Mix:** the default is 70% music and 30% original sound. Clip audio is levelled so it sounds the same everywhere.
- **Per part:** you set the original sound volume, or lower the music to hear a moment (the finish, a cheer…).
- **Filler:** tick "bouche-trou" (filler) on a calm part, then click **Ajuster à la musique** (Fit to music). That part gets longer or shorter so the video ends exactly with the music.
- **Snap to the beat:** the app finds the tempo and beats of the music (marks on the music track of the timeline). The **Caler sur le rythme** (snap to the beat) button moves the edges of the parts, by less than half a bar, so each cut lands on the start of a bar (or on every beat, your choice). The end stays exactly on the music, and `⌘Z` undoes it. Claude's suggestions are snapped the same way.

#### 6. Let Claude suggest the clips (Montage tab)

The **Proposer des extraits** (Suggest clips) box asks Claude to edit the montage for you.
1. Write an instruction if you like ("more shots of the finish", "skip clip 0004").
2. Choose **Opus** (best) or **Sonnet** (faster).
3. Click the button.

Claude looks at one frame every 5 s of each clip, together with the watch data (km splits, climbs, start, finish). It suggests a list of parts fitted to the music, usually within one or two minutes.
- The suggestion is applied right away, and your previous montage is kept in the versions.
- Review every part before exporting.
- Claude Code must be installed and signed in to your account, but you never have to open it: the app runs it in the background with your subscription. No API key is used, so there is no extra billing. Each suggestion counts towards your usual usage limits.

#### 7. Picture (Image tab)

- **Montage colour grading**, for all clips:
  - the **Étalonnage automatique** (automatic grading) box gives the same brightness from one clip to the next, correct whites, and well-placed blacks and highlights;
  - the **strength** is adjustable;
  - a **style** goes on top: Naturel (natural), Vif (vivid), Chaud (warm), Froid (cool) or Doux (soft).
- **Fixes for the clip shown**, applied to all its parts: quarter-turn rotation, mirror, horizon (±15°), brightness, contrast, colours, stabilisation. Stabilisation is computed at export only.
- **Part speed:** from ×0.25 to ×4. The original sound follows without changing the pitch of voices, the music does not change.

![Image tab](docs/captures/image.jpg)

#### 8. Widgets (Widgets tab)

Pick the format (landscape, vertical, square, 4:5). In the preview, drag the widgets to place them, and drag the bottom-right corner to resize them (`Shift` keeps the proportions). Each format keeps its own layout. The opening title is set in the Export tab; the logo is picked up automatically from the race folder.

![Widgets tab, placing the widgets](docs/captures/widgets.jpg)

#### 9. Export (Export tab)

- **Formats:** tick one or more presets (Partage/share, Vertical 9:16, Carré/square 1:1, Portrait 4:5, Qualité max/max quality) or use custom settings.
- **Options:** widgets, music and title can each be turned on or off.
- **Framing:** for formats that crop the picture, a slider chooses the area kept, part by part.
- **Exports:** they go through a queue. Each video lands in `exports/`, and a button reveals it in Finder or Explorer.
- **Cover image:** the app can also make one from the current frame.
- **Strava:** two files to attach to your activity yourself, with no connection to your account: a summary image (the current frame as background, the title, the route, time, distance, pace, elevation gain and heart rate), and a 30 s video taken from the montage (the start, a few parts, the finish), since Strava cuts longer videos.

![Export tab](docs/captures/export.jpg)

#### 10. Versions

The montage is saved automatically on every change. The **Versions** button (or `⌘S`) also lets you take a named snapshot of the montage, restore it later, rename it or delete it. Before a version is restored, the current montage is kept: nothing is lost.

<img src="docs/captures/versions.jpg" alt="Montage versions" width="560">

### For developers

```bash
npm run typecheck
```

```bash
npm test
```

- `apps/web`: React + Vite interface.
- `apps/server`: Node server (Fastify) that reads files and runs ffmpeg and Claude Code.
- `packages/core`: code shared by the preview and the export: .fit parsing, widgets, sound, picture, suggestions.

Project rules are in [CLAUDE.md](CLAUDE.md) (French). Videos, music, `.fit` files and exports are never stored in the repository.
