# Déploiement automatique depuis GitHub

Le serveur vérifie toutes les 2 minutes la branche `main` du dépôt GitHub. Si elle a changé, il met à jour son dossier et reconstruit l'appli. Aucun port entrant n'est nécessaire : seul le serveur ouvre des connexions, vers GitHub. Un merge sur `main` est donc en ligne quelques minutes plus tard.

GitHub devient la seule source : un `git push` direct vers le serveur serait écrasé à la vérification suivante.

## Ce qui n'est pas pris du dépôt

Le script et le compose s'exécutent en root. Ils sont donc **copiés** à l'installation, et une mise à jour venue de GitHub ne les modifie jamais :

- `/usr/local/bin/mise-en-garde-deploy` (copie de `mise-en-garde-deploy.sh`) ;
- `/etc/mise-en-garde/docker-compose.yml` (copie du `docker-compose.yml` de la racine).

Une modification de l'un de ces fichiers dans le dépôt n'a d'effet qu'après relecture et nouvelle copie. Le journal la signale (`ATTENTION : … non appliqué`).

Le reste du dépôt (code, `Dockerfile`, dépendances) est construit et exécuté dans le conteneur confiné.

Limite : la construction de l'image se fait sur le réseau de l'hôte (`build.network: host`). Un `Dockerfile` ou une dépendance malveillante peut donc joindre le réseau local pendant le build. Relire les changements du `Dockerfile` et de `package-lock.json` avant de merger.

## Installer

Prérequis : l'appli déjà installée et lancée (voir le [README](../README.md)), le dossier `~/mise-en-garde` avec son `.env` et son `data/`.

**1. Relier le dossier au dépôt GitHub**, en tant que propriétaire du dossier (pas root) :

```sh
cd ~/mise-en-garde
git remote add origin https://github.com/BenjaminB93/mise-en-garde.git   # dépôt public
git fetch origin
git status                           # aucune modification locale ne doit apparaître : elle serait perdue
git reset --hard origin/main
git config --unset receive.denyCurrentBranch   # refuse désormais les push directs (GitHub est la source)
```

**Dépôt privé** : utiliser une *deploy key*, une clé SSH en lecture seule attachée à ce seul dépôt.

```sh
ssh-keygen -t ed25519 -N "" -C "deploy mise-en-garde" -f ~/.ssh/deploy_mise-en-garde
cat ~/.ssh/deploy_mise-en-garde.pub    # à coller dans GitHub : Settings > Deploy keys > Add deploy key, sans « Allow write access »
git remote set-url origin git@github.com:<compte>/mise-en-garde.git
git config core.sshCommand "ssh -i ~/.ssh/deploy_mise-en-garde -o IdentitiesOnly=yes"
git fetch origin                       # accepter l'empreinte de github.com à la première connexion
```

Comparer l'empreinte affichée à celles publiées par GitHub (docs.github.com, « GitHub's SSH key fingerprints »).

**2. Installer le script, le compose épinglé et la configuration :**

```sh
cd ~/mise-en-garde
sudo install -d -m 755 /etc/mise-en-garde
sudo install -m 644 docker-compose.yml /etc/mise-en-garde/docker-compose.yml
sudo install -m 644 deploy/deploy.env.example /etc/mise-en-garde/deploy.env
sudo nano /etc/mise-en-garde/deploy.env        # APP_DIR=/home/<utilisateur>/mise-en-garde
sudo install -m 755 deploy/mise-en-garde-deploy.sh /usr/local/bin/mise-en-garde-deploy
```

**3. Vérifier que le compose épinglé résout bien les chemins vers le dossier de l'appli :**

```sh
sudo docker compose version            # 2.17 ou plus (option --wait-timeout)
sudo docker compose -f /etc/mise-en-garde/docker-compose.yml --project-directory ~/mise-en-garde config | grep -E 'context|source|SITE_URL'
```

`context` et `source` doivent pointer vers `~/mise-en-garde` et `~/mise-en-garde/data`, et `SITE_URL` doit contenir le domaine.

**4. Premier passage à la main, puis activation du timer :**

```sh
sudo /usr/local/bin/mise-en-garde-deploy --force
sudo install -m 644 deploy/mise-en-garde-deploy.service deploy/mise-en-garde-deploy.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mise-en-garde-deploy.timer
systemctl list-timers mise-en-garde-deploy.timer   # prochaine vérification
```

## Suivre

```sh
journalctl -u mise-en-garde-deploy -n 50        # vérifications et déploiements
journalctl -u mise-en-garde-deploy -f           # en direct, pendant un merge
```

Un passage sans changement n'écrit rien. Un déploiement écrit `déploiement de …` puis `déployé : <commit> <message>`.

## En cas d'échec

Si l'image ne se construit pas, l'ancien conteneur reste en place. Si le nouveau conteneur ne passe pas « healthy » dans les 3 minutes, l'unité est en échec et le journal le montre. Dans les deux cas, le dossier est déjà sur le nouveau commit : la vérification suivante ne réessaie pas. Il faut un nouveau commit sur `main`, ou `sudo /usr/local/bin/mise-en-garde-deploy --force`.

Revenir à la version précédente : faire un `git revert` sur GitHub et le merger. Le serveur suit.

## Mettre à jour le script ou le compose

Après relecture du changement sur GitHub :

```sh
cd ~/mise-en-garde
sudo install -m 755 deploy/mise-en-garde-deploy.sh /usr/local/bin/mise-en-garde-deploy
sudo install -m 644 docker-compose.yml /etc/mise-en-garde/docker-compose.yml
sudo /usr/local/bin/mise-en-garde-deploy --force
```

## Désactiver

```sh
sudo systemctl disable --now mise-en-garde-deploy.timer
```

L'appli continue de tourner, et les mises à jour se font de nouveau à la main (voir le [README](../README.md)).
