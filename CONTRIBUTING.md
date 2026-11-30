# Contribuer

Tout changement passe par une pull request (PR). `main` refuse les push directs. Une PR se merge seule quand les tests passent, sans approbation. **Un merge sur `main` part en production quelques minutes plus tard** (voir [deploy/README.md](deploy/README.md)).

## Installer (Windows, une fois)

Dans un terminal :

```sh
winget install Git.Git GitHub.cli OpenJS.NodeJS.LTS
```

Fermer et rouvrir le terminal (et l'éditeur), puis :

```sh
gh auth login                       # GitHub.com, HTTPS, « Login with a web browser »
gh auth setup-git                   # git utilise la même connexion pour push
gh repo clone BenjaminB93/mise-en-garde
cd mise-en-garde
npm ci
npm test                            # tout doit passer
```

`node --version` doit afficher 26 ou plus.

## Faire un changement

```sh
git switch main
git pull                            # partir de la dernière version
git switch -c nom-court-du-changement

# … modifications …

npm run typecheck
npm test                            # les deux doivent passer avant de pousser

git add -A
git status                          # relire la liste : aucun fichier à ne pas publier (voir Règles)
git commit -m "Ce que fait le changement, en une phrase"
git push -u origin nom-court-du-changement

gh pr create --fill                 # ouvre la PR
gh pr merge --auto --squash         # merge automatique dès que les tests passent sur GitHub
```

Suivre la PR : `gh pr checks --watch`. Si GitHub demande de mettre la branche à jour (`main` a bougé entre-temps) : `gh pr update-branch`.

Une fois la PR mergée :

```sh
git switch main
git pull
git branch -D nom-court-du-changement
```

Corriger une PR encore ouverte : nouveaux commits sur la même branche, puis `git push`. La PR se met à jour et les tests repartent.

## Règles

- Ne jamais commiter de vrais fichiers de compétition, de `.env`, de base SQLite ni de nom, licence ou date de naissance d'un tireur : les fichiers de test (`test/fixtures/`) sont anonymisés à la main. Le dépôt est public.
- Pas deux fichiers ou dossiers dont les noms ne diffèrent que par la casse (`Test` et `test`) : sous Windows et macOS, l'un écrase l'autre au checkout.
- Ne pas modifier `docker-compose.yml` ni `deploy/` sans prévenir le propriétaire du serveur : ces fichiers sont figés sur le serveur et doivent y être recopiés à la main.
- Un changement de règle métier, de format importé ou une décision : mettre à jour [docs/notes-techniques.md](docs/notes-techniques.md) dans la même PR.
- Un changement visible dans l'interface (bouton renommé, nouvelle fonction, notification) : relire la page d'aide [src/http/pages/aide.html](src/http/pages/aide.html) et la mettre à jour dans la même PR.
- Commits et textes de l'interface en français. Interface : pas de tutoiement, consignes à l'infinitif.
