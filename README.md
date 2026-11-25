# Mise en garde

Suivi de compétitions d'escrime, sans compte spectateur.

- L'organisateur dépose un ou plusieurs fichiers au format FIE (Engarde `.xml`, BellePoule `.cotcot`, FencingTime…), sans rien créer avant, et les redépose au fil des tours. Chaque fichier crée ou met à jour son épreuve (une arme, un sexe, une catégorie).
- Les épreuves d'un même organisateur, à 5 jours au plus les unes des autres, sont regroupées en une compétition. L'organisateur peut déplacer une épreuve à la main ; elle n'est alors plus jamais regroupée automatiquement.
- Deux liens publics : `/c/<slug>` montre toute la compétition (pour les coachs et les arbitres), `/e/<slug>` une seule épreuve (pour un tireur et ses proches). Les suivis valent pour toute la compétition, quel que soit le lien utilisé.
- Les spectateurs suivent des tireurs, des équipes, des clubs ou des arbitres. Ils reçoivent une notification (Web Push) pour : la poule (piste, heure), la poule terminée (victoires et défaites), le classement après les poules, un match de tableau annoncé avec piste ou heure, un résultat, le classement final, et chaque affectation d'un arbitre suivi. Suivre un club n'inclut pas ses arbitres.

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
