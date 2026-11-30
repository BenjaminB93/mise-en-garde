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

Fonctionnement interne, format des fichiers importés, règles métier et pièges connus : [docs/notes-techniques.md](docs/notes-techniques.md). Proposer un changement (branche, PR, tests) : [CONTRIBUTING.md](CONTRIBUTING.md).

## Héberger

### Ce qu'il faut

- **Une machine allumée en permanence** avec Docker : Raspberry Pi 4 ou 5 (OS **64 bits**), NAS qui fait tourner Docker (Synology Container Manager, QNAP Container Station…), mini-PC ou serveur loué. L'appli tient dans 256 Mo de RAM ; l'image se construit sur la machine (arm64 ou amd64).
- **Un nom de domaine** qui pointe vers l'adresse IP publique de la connexion : domaine à soi, ou sous-domaine d'un service DNS dynamique (DDNS) si l'IP de la box change (DDNS intégré à la box ou au NAS, DuckDNS…).
- **Les ports 80 et 443 de la box redirigés vers la machine**, et eux seuls (pas d'« hôte DMZ », qui exposerait aussi SSH et le reste). Let's Encrypt vérifie le domaine en le joignant sur ces ports : ils restent ouverts en permanence pour le renouvellement du certificat.
- **HTTPS obligatoire** : les navigateurs refusent les notifications Web Push et l'installation sur l'écran d'accueil sans lui.

Vérifier le domaine depuis l'extérieur (téléphone en 4G) : `nslookup paris.exemple.fr` doit donner l'IP publique de la box.

### Installer Docker (Raspberry Pi OS, Debian, Ubuntu)

```sh
curl -fsSL https://get.docker.com | sudo sh
sudo docker compose version        # doit afficher une version 2.x
```

Sur un NAS, Docker s'installe depuis son magasin d'applications et les commandes ci-dessous passent par SSH.

Les commandes Docker sont lancées avec `sudo` : ajouter l'utilisateur au groupe `docker` revient à lui donner root sans mot de passe.

### Récupérer le code

Le plus simple, sur le serveur :

```sh
git clone https://github.com/BenjaminB93/mise-en-garde.git ~/mise-en-garde
cd ~/mise-en-garde
```

Pour pousser depuis un PC un code modifié localement (serveur sans accès aux dépôts distants, par exemple), le dossier du serveur devient un dépôt qui reçoit les `git push` :

```sh
# Sur le serveur
git init -b main ~/mise-en-garde && cd ~/mise-en-garde
git config receive.denyCurrentBranch updateInstead     # les fichiers suivent chaque push

# Sur le PC
git remote add pi <utilisateur>@<serveur>:mise-en-garde
git push pi main
```

`.env` et `data/`, ignorés par git, ne sont jamais touchés par un `pull` ni un `push`.

### Lancer l'appli

L'appli n'ouvre aucun port : elle n'est joignable que par le reverse proxy, sur le réseau Docker `mise-en-garde_edge` (service `mise-en-garde`, port 3000).

```sh
# Dans ~/mise-en-garde
sudo docker network create mise-en-garde_edge     # une fois
mkdir data && sudo chown 1000:1000 data            # le conteneur tourne en utilisateur node (uid 1000)
cp .env.example .env && chmod 600 .env
nano .env                                          # SITE_DOMAIN=paris.exemple.fr (sans https://)
sudo docker compose up -d --build
sudo docker compose ps                             # le service doit passer à « healthy » (une minute environ)
```

Notifications : générer les clés VAPID une seule fois (en changer désabonne tous les appareils), puis copier les deux lignes affichées dans `.env` et relancer. Sans clés, le site marche sans notifications.

```sh
sudo docker compose run --rm --no-deps mise-en-garde node src/cli/vapid-keys.ts
nano .env
sudo docker compose up -d
```

Compte organisateur (mot de passe saisi deux fois au clavier) :

```sh
sudo docker compose exec mise-en-garde node src/cli/create-admin.ts <nom>
```

### Reverse proxy HTTPS

Il reçoit le trafic 80/443, obtient le certificat et relaie vers l'appli.

**Serveur dédié à l'appli** (Pi, mini-PC, serveur loué) : utiliser le Caddy fourni dans [proxy/](proxy/).

```sh
cd ~/mise-en-garde/proxy
cp .env.example .env
nano .env                          # même SITE_DOMAIN que l'appli
sudo docker compose up -d
sudo docker compose logs -f caddy  # « certificate obtained successfully » au bout de quelques secondes
```

Le site répond alors sur `https://<SITE_DOMAIN>`. Le certificat se renouvelle seul ; le volume `caddy_data` le conserve et ne doit pas être supprimé. Après une modification du Caddyfile : `sudo docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`.

**Proxy déjà en place** (plusieurs applis sur le serveur) : le relier au réseau `mise-en-garde_edge` (`external: true` dans son compose) et ajouter un bloc qui relaie le domaine vers `mise-en-garde:3000`, comme dans [proxy/caddy/Caddyfile](proxy/caddy/Caddyfile). Le proxy doit être le seul devant l'appli et remplacer le `X-Forwarded-For` reçu (ou y ajouter l'IP du client en dernier) : l'appli lit la dernière entrée.

**NAS dont l'interface occupe déjà 80/443** (Synology notamment) : utiliser son reverse proxy intégré plutôt que Caddy. Publier le port de l'appli sur la machine seule avec un fichier `docker-compose.override.yml` à côté de `docker-compose.yml` (ignoré par git, lu automatiquement par `docker compose`) :

```yaml
services:
  mise-en-garde:
    ports:
      - "127.0.0.1:3000:3000"
```

Puis, dans le NAS (Synology : Panneau de configuration > Portail de connexion > Avancé > Proxy inversé) : source `https://<SITE_DOMAIN>:443`, destination `http://localhost:3000`, et un certificat Let's Encrypt pour ce domaine (Synology : Panneau de configuration > Sécurité > Certificat).

### Vérifier

```sh
curl -sI https://paris.exemple.fr/api/health      # HTTP/2 200, avec strict-transport-security
```

Puis ouvrir le site sur un téléphone, se connecter avec le compte organisateur, importer un fichier de `test/fixtures/fie/`, suivre un tireur et accepter les notifications.

## Dépôt automatique des fichiers

Un programme (par exemple un script qui reçoit les fichiers du logiciel de gestion par FTP) peut importer à la place de l'organisateur :

1. Dans l'espace organisateur, section « Dépôt automatique » : créer une clé et la copier (elle n'est affichée qu'une fois).
2. Le programme envoie chaque fichier en `POST /api/ingest`, octets bruts du fichier dans le corps, avec `Authorization: Bearer <clé>`.

Le fichier suit exactement le même chemin qu'un import manuel : il rejoint les compétitions de l'organisateur de la clé et déclenche les mêmes notifications. La clé ne donne accès à rien d'autre ; la révoquer dans la même section si elle a fuité. Une clé par programme ou par poste permet d'en révoquer une sans toucher aux autres.

| Réponse | Sens | Que faire |
| ------- | ---- | --------- |
| `200` | Importé (`action` : `created` ou `updated`) | Rien |
| `409` `older_file` | Moins de matchs finis que l'état publié (ancienne sauvegarde ?) | Journaliser ; `?force=1` remplace quand même l'état publié |
| `409` `closed` | Épreuve clôturée | La rouvrir dans l'espace organisateur |
| `400` `invalid_xml` / `unsupported_format` | Fichier illisible ou pas au format XML FIE | Journaliser |
| `401` | Clé absente, inconnue ou révoquée | Vérifier la clé |
| `413` | Fichier de plus de 8 Mo | Journaliser |

Exemple en Python (bibliothèque standard seule) :

```python
import json, urllib.error, urllib.parse, urllib.request
from pathlib import Path

URL = "https://paris.exemple.fr/api/ingest"
KEY = "clé copiée depuis l'espace organisateur"   # à lire depuis un fichier ou une variable d'environnement

def deposer(fichier: Path) -> None:
    req = urllib.request.Request(URL, data=fichier.read_bytes(), method="POST", headers={
        "Authorization": f"Bearer {KEY}",
        "Content-Type": "application/xml",
        "X-File-Name": urllib.parse.quote(fichier.name),
    })
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            print(fichier.name, json.load(r)["action"])
    except urllib.error.HTTPError as e:
        print(fichier.name, e.code, e.read().decode(errors="replace"))
```

## Mettre à jour

```sh
cd ~/mise-en-garde
git pull                                   # ou, depuis le PC : git push pi main
sudo docker compose up -d --build
```

Les migrations de la base s'appliquent au démarrage.

Pour que le serveur suive seul la branche `main` du dépôt GitHub (déploiement quelques minutes après chaque merge, sans port entrant) : [deploy/README.md](deploy/README.md).

## Sauvegarder

Toute la donnée est dans `data/app.sqlite` (plus `.env` pour les clés VAPID). Copie à chaud cohérente :

```sh
sudo rm -f data/sauvegarde.sqlite        # VACUUM INTO refuse d'écraser un fichier
sudo docker compose exec mise-en-garde node -e "new (require('node:sqlite').DatabaseSync)('/data/app.sqlite').exec(\"VACUUM INTO '/data/sauvegarde.sqlite'\")"
```

Puis copier `data/sauvegarde.sqlite` hors du serveur.

## Journaux

```sh
sudo docker compose logs -f mise-en-garde
```

## Licence

[GNU AGPL-3.0 ou ultérieure](LICENSE). Une version modifiée mise à disposition d'autres personnes doit leur donner accès à son code source.
