# race-studio

Un petit logiciel perso pour monter mes vidéos de course avec les données de ma montre :

- afficher des widgets par-dessus la vidéo (temps, distance, allure, vitesse, cardio, altitude, mini-carte) ;
- choisir et découper les meilleurs extraits ;
- mélanger la musique et le son original ;
- exporter dans le format voulu (partage 1080p, vertical, carré, qualité max) ;
- se faire aider par Claude pour choisir les extraits.

Il tourne en local : une page dans le navigateur, et un petit serveur sur l'ordinateur qui lit les fichiers et lance ffmpeg.

## Prérequis

- Node.js 26 (version indiquée dans `.nvmrc` : `nvm use`)
- ffmpeg avec libass (`brew install ffmpeg` sur Mac)

## Démarrer

```bash
npm install
npm run dev
```

Puis ouvrir http://localhost:5173.

## Où en est le projet

Voir [docs/PLAN.md](docs/PLAN.md). Le contexte et les choix de départ sont dans [docs/REPRISE.md](docs/REPRISE.md).

Les vidéos, la musique, les fichiers .fit et les exports ne sont jamais enregistrés dans la repo.
