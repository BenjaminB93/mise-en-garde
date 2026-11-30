# Consignes pour les assistants de code

- **Avant tout changement**, lire [CONTRIBUTING.md](CONTRIBUTING.md) et suivre son cycle : branche, tests, commit, push, PR avec merge automatique. Jamais de push sur `main`, jamais de merge sans tests verts. Un merge part en production.
- Contexte métier, format XML FIE, règles de notification et pièges connus : [docs/notes-techniques.md](docs/notes-techniques.md). Le mettre à jour dans la même PR quand une règle change.
- Installation et déploiement : [README.md](README.md) et [deploy/README.md](deploy/README.md).
- Stack : Node 26 exécute le TypeScript tel quel (syntaxe effaçable seulement, imports en `.ts`, pas de build), Hono, `node:sqlite`, front Preact + htm sans build. Les règles métier vivent côté serveur (`src/domain/`, `src/usecases/`) ; le front affiche ce que l'API calcule.
- Vérifier avant de pousser : `npm run typecheck` et `npm test`. Toute règle du domaine s'accompagne d'un test dans `test/`.
- Dépôt public : aucune donnée personnelle (vrais fichiers de compétition, noms de tireurs, `.env`, adresses ou noms de machines du serveur) dans les fichiers ni dans les messages de commit.
- Commentaires et docs : décrire ce qui est, court ; l'historique vit dans git.
