# Mise en garde

Suivi de compétitions d'escrime : l'organisateur importe le fichier XML de la compétition (format FIE, exporté par Engarde, BellePoule, FencingTime…) et le réimporte au fil des tours ; les spectateurs ouvrent le lien public, choisissent les tireurs, équipes ou clubs qu'ils suivent et reçoivent une notification (Web Push) à chaque poule, match annoncé, résultat et classement. Pas de compte spectateur.

Node 26 (TypeScript exécuté tel quel, sans build), Hono, SQLite (`node:sqlite`), front statique dans `public/` (Preact + htm, sans build).

## En local

```sh
npm ci
cp .env.example .env
npm run dev                   # http://localhost:3000, redémarre à chaque modification
```

Compte organisateur : `npm run create-admin -- <nom>`. Notifications : `npm run vapid-keys`, puis copier les deux lignes dans `.env`. Fichiers d'exemple à importer : `test/fixtures/fie/`.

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
sudo docker network create mise-en-garde_edge   # une fois ; le proxy le rejoint aussi
mkdir data && sudo chown 1000:1000 data     # le conteneur tourne en utilisateur node (uid 1000)
cp .env.example .env && chmod 600 .env
nano .env                                   # SITE_DOMAIN=paris.exemple.fr, clés VAPID (voir ci-dessous)
sudo docker compose up -d --build
sudo docker compose ps                      # le service doit passer à « healthy »
sudo docker compose exec mise-en-garde node src/cli/create-admin.ts <nom>
```

Clés VAPID (notifications) : générées une seule fois, en changer désabonne tous les appareils. Sur le PC, `npm run vapid-keys`, puis copier les deux lignes dans le `.env` du serveur. Sans clés, le site marche sans notifications.

Côté proxy : un bloc pour `SITE_DOMAIN` qui relaie vers `mise-en-garde:3000`, et le réseau `mise-en-garde_edge` ajouté à son compose.

## Mettre à jour

```sh
git push pi main
ssh -t <utilisateur>@<serveur> "cd mise-en-garde && sudo docker compose up -d --build"
```

Les migrations de la base s'appliquent au démarrage.

## Journaux

```sh
sudo docker compose logs -f mise-en-garde
```

## Licence

[GNU AGPL-3.0 ou ultérieure](LICENSE). Une version modifiée mise à disposition d'autres personnes doit leur donner accès à son code source.
