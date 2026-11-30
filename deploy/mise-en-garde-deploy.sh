#!/bin/bash
# Déploie la dernière version de la branche suivie si elle a changé. Lancé par mise-en-garde-deploy.timer, en root.
# Installé par copie dans /usr/local/bin (jamais de lien) : le dépôt est mis à jour depuis GitHub, root ne doit pas
# exécuter ce qui vient d'y arriver. Même raison pour le compose, épinglé dans /etc/mise-en-garde/.
# Option --force : redéploie même si la version n'a pas changé (après un échec, par exemple).
set -euo pipefail

CONFIG=/etc/mise-en-garde/deploy.env
COMPOSE=/etc/mise-en-garde/docker-compose.yml

# shellcheck source=/dev/null
source "$CONFIG"
: "${APP_DIR:?APP_DIR manquant dans $CONFIG}"
BRANCH="${BRANCH:-main}"

cd "$APP_DIR"
OWNER="$(stat -c %U "$APP_DIR")"
OWNER_HOME="$(getent passwd "$OWNER" | cut -d: -f6)"
# Git sous le propriétaire du dépôt : des objets créés par root bloqueraient ses commandes git ensuite.
# setpriv plutôt que runuser : pas de session PAM, donc pas deux lignes de journal par appel toutes les 2 minutes.
as_owner() { setpriv --reuid="$OWNER" --regid="$OWNER" --init-groups env HOME="$OWNER_HOME" "$@"; }

remote="$(as_owner git ls-remote origin "refs/heads/$BRANCH" | cut -f1)"
[ -n "$remote" ] || { echo "branche $BRANCH introuvable sur origin"; exit 1; }
current="$(as_owner git rev-parse HEAD)"

if [ "$remote" = "$current" ] && [ "${1:-}" != "--force" ]; then
  exit 0
fi

echo "déploiement de ${remote:0:12} (en place : ${current:0:12})"
as_owner git fetch --quiet origin "$BRANCH"
# .env, data/ et docker-compose.override.yml sont ignorés par git : reset ne les touche pas.
as_owner git reset --quiet --hard "$remote"

# Changements à relire et à recopier à la main (voir deploy/README.md) ; le déploiement continue avec les copies installées.
cmp -s docker-compose.yml "$COMPOSE" || echo "ATTENTION : docker-compose.yml du dépôt différent de $COMPOSE (non appliqué)"
cmp -s deploy/mise-en-garde-deploy.sh "$0" || echo "ATTENTION : deploy/mise-en-garde-deploy.sh du dépôt différent de $0 (non appliqué)"

# --wait : échoue si le service ne passe pas « healthy ». Une image qui ne se construit pas laisse l'ancien conteneur en place.
docker compose -f "$COMPOSE" --project-directory "$APP_DIR" up -d --build --wait --wait-timeout 180
docker image prune -f >/dev/null
echo "déployé : $(as_owner git log -1 --format='%h %s')"
