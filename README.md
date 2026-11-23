# Mise en garde

Pronostics entre amis, sans argent réel. Node 26 (TypeScript exécuté tel quel, sans build), Hono, SQLite (`node:sqlite`), front statique dans `public/` (Preact + htm, sans build).

## En local

```sh
npm ci
cp .env.example .env
npm run dev                   # http://localhost:3000, redémarre à chaque modification
```

Tests : `npm test` ; types : `npm run typecheck`.

## Déployer

L'appli n'ouvre aucun port : un reverse proxy HTTPS commun (projet séparé) la joint sur le réseau Docker `mise-en-garde_edge`, service `mise-en-garde`, port 3000.

Le code arrive sur le serveur par `git push` : `~/mise-en-garde` y est un dépôt git dont les fichiers suivent chaque push (`updateInstead`). `.env` et `data/`, ignorés par git, ne sont jamais touchés par un push.

Première installation :

```sh
# Sur le serveur
git init -b main ~/mise-en-garde && cd ~/mise-en-garde
git config receive.denyCurrentBranch updateInstead

# Sur le PC
git remote add pi <utilisateur>@<serveur>:mise-en-garde
git push pi main

# Sur le serveur, dans ~/mise-en-garde
docker network create mise-en-garde_edge    # une fois ; le proxy le rejoint aussi
mkdir data && sudo chown 1000:1000 data     # le conteneur tourne en utilisateur node (uid 1000)
cp .env.example .env && chmod 600 .env
nano .env                                   # SITE_DOMAIN=paris.exemple.fr
docker compose up -d --build
docker compose ps                           # le service doit passer à « healthy »
```

Côté proxy : un bloc pour `SITE_DOMAIN` qui relaie vers `mise-en-garde:3000`, et le réseau `mise-en-garde_edge` ajouté à son compose.

## Mettre à jour

```sh
git push pi main
ssh <utilisateur>@<serveur> "cd mise-en-garde && docker compose up -d --build"
```

Les migrations de la base s'appliquent au démarrage.

## Journaux

```sh
docker compose logs -f mise-en-garde
```

## Licence

[GNU AGPL-3.0 ou ultérieure](LICENSE). Une version modifiée mise à disposition d'autres personnes doit leur donner accès à son code source.
