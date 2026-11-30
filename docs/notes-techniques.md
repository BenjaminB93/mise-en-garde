# Notes techniques

État et décisions de l'appli, pour reprendre le code sans tout redécouvrir. Le détail de chaque règle est dans les commentaires du fichier cité.

## Vocabulaire

| Interface    | Code          | Ce que c'est |
| ------------ | ------------- | ------------ |
| Compétition  | `meet`        | Regroupement d'épreuves d'un même organisateur sur quelques jours. Lien public `/c/<slug>`, pour les coachs et les arbitres. |
| Épreuve      | `competition` | Une arme, un sexe, une catégorie : un fichier importé. Lien public `/e/<slug>`, pour un tireur et ses proches. |
| Participant  | `participant` | Tireur en individuel, équipe en épreuve par équipes. |
| Organisateur | `user`        | Seul compte de l'appli, créé en ligne de commande. Les spectateurs n'ont pas de compte. |
| Spectateur   | `device`      | Appareil anonyme identifié par un cookie, avec ses suivis et son abonnement Web Push. |

## Organisation du code

- `src/domain/` : règles pures, sans base ni réseau, testées dans `test/domain-*.test.ts`.
  - `fie-xml.ts` lit un fichier XML FIE et produit un `Snapshot` (`competition.ts`), le modèle normalisé indépendant du logiciel.
  - `text-decoding.ts` décode les octets du fichier (voir Encodage).
  - `meets.ts` donne l'identité d'une épreuve et choisit son regroupement.
  - `events.ts` dérive les événements notifiables d'un `Snapshot`.
  - `rankings.ts` gère les poules et tours terminés et les classements de tour.
  - `audience.ts` dit qui reçoit quoi et construit la vue publique.
- `src/usecases/` : orchestration (import, notifications, suivis, purge). `src/infra/` : SQLite, Web Push, tâches périodiques. `src/http/` : routes Hono.
- `src/db/migrations/NNN-nom.sql` : appliquées au démarrage, numéro suivi par `PRAGMA user_version`.
- `/aide` : page d'aide publique (spectateurs et organisateurs) et « À propos », modèle `src/http/pages/aide.html` complété au démarrage par `help-page.ts`. Sa section « À propos » donne le lien du code source exigé par l'AGPL : `APP_INFO.source` (`src/app-info.ts`) lit le champ `repository` de `package.json`, qu'un fork déployé doit pointer vers son propre dépôt. Les noms de boutons y sont écrits tels qu'à l'écran.
- `public/` : front Preact + htm sans build. Il affiche ce que l'API calcule et ne refait aucune règle métier.
- Node 26 exécute le TypeScript tel quel. Seule la syntaxe effaçable est autorisée (pas d'`enum`, pas de `namespace`), et les imports portent l'extension `.ts`.

## Cycle d'un import

1. L'organisateur dépose un fichier (8 Mo au plus). Il le redépose au fil des tours, car les tableaux dépendent des résultats.
2. Le fichier est lu en entier et donne un `Snapshot` complet : l'état d'une épreuve est son dernier import, sans diff.
3. L'épreuve est retrouvée par sa clé d'identité, ou créée :
   - `fed:<ID fédéral>:<arme><sexe>:<catégorie>` quand le fichier a un ID fédéral ;
   - sinon le titre normalisé + la date + arme/sexe/catégorie.
   Le `TitreLong` seul ne suffit pas : Engarde y ajoute « M15 Hommes » dans les fichiers de résultats.
4. Un fichier plus ancien que l'état courant est refusé (`OlderFileError`) :
   - s'il a moins de matchs finis ;
   - ou s'il n'a ni poule ni tableau alors que l'état courant en a, ce qui arrive quand un fichier d'inscription est réimporté.
5. Les événements sont dérivés du seul `Snapshot`. Chaque événement a une clé stable : seules les clés jamais émises sont enregistrées puis notifiées. Réimporter le même fichier n'envoie donc rien, et un import manqué ne perd rien.

## Regroupement en compétitions

- Une épreuve rejoint le regroupement qui a le même organisateur normalisé (sans accents, casse ni ponctuation) et dont toutes les dates sont à 5 jours au plus de la sienne. S'il y en a plusieurs, le plus proche gagne.
- Un fichier sans organisateur (inscriptions extranet) rejoint le regroupement qui a le même titre nettoyé et la même date de début.
- L'organisateur peut déplacer une épreuve à la main. Elle n'est alors plus jamais regroupée automatiquement (`placed_manually`).
- Une fusion garde l'ancien lien valide (`meet_aliases`).
- Les suivis sont enregistrés au niveau du regroupement : suivre un tireur depuis `/e/...` le suit dans toutes les épreuves de la compétition.
- Les clés publiques des tireurs et des arbitres sont un HMAC de la clé interne (qui contient la licence) avec le sel du regroupement. La licence n'est jamais exposée.

## Notifications

Elles sont dérivées dans `events.ts`. Une convocation renotifie si sa piste, sa date ou son heure change, car ces valeurs font partie de sa clé.

| Type                | Quand |
| ------------------- | ----- |
| `poule`             | Poule publiée (piste, heure). |
| `poule-terminee`    | Tous les matchs de la poule sont saisis, au moins n(n-1)/2 avec un vainqueur. Donne victoires et défaites, sans dire « qualifié » ni « éliminé ». |
| `classement-poules` | Rang du tour (`RangFinal`) présent **et** toutes les poules du tour terminées. |
| `match`             | Match de tableau annoncé **avec** piste ou heure. Sans l'une ni l'autre, il n'y a rien d'utile à dire au tireur. |
| `resultat`          | Match de tableau fini. |
| `arbitre`           | Affectation d'un arbitre suivi à une poule ou à un match, envoyée même sans piste ni heure. |
| `classement`        | Classement final. |

- Suivre un club inclut ses tireurs et ses équipes, pas ses arbitres.
- En épreuve par équipes, l'audience est l'équipe, ses tireurs, leurs clubs et le club de l'équipe.
- Annonces (`announcements.ts`) : texte libre de l'organisateur à une compétition (titre 120 caractères, message 1 000). Envoyée à tous les appareils abonnés qui suivent au moins un tireur, club ou arbitre de la compétition ; la notification porte un extrait de 300 caractères et ouvre `/c/<slug>`, où les annonces s'affichent en tête (aussi sur `/e/<slug>`). Retirer une annonce l'enlève des pages, pas des appareils. Une fusion de compétitions emporte ses annonces.
- Purge périodique (`purge.ts`) : les suivis d'une compétition entièrement clôturée sont effacés au bout de 7 jours, un appareil sans suivi au bout de 30 jours d'inactivité.

## Format XML FIE

Spec FIE v3.1 (2003). Engarde écrit `Version="3.3"`, une extension non publiée. Le parseur est tolérant : un élément ou attribut inconnu est ignoré, une valeur absente donne `null`, et les noms sont lus sans casse.

- **Deux familles de fichiers :**
  - `BaseCompetitionIndividuelle` et `BaseCompetitionParEquipes` : inscriptions (tireurs, arbitres), sans phases ;
  - `CompetitionIndividuelle` et `CompetitionParEquipes` : déroulé, structuré en `Phases` :
    - `TourDePoules` > `Poule` (`Piste`, `Date`, `Heure`) > `Match` ;
    - `PhaseDeTableaux` > `SuiteDeTableaux` > `Tableau` (`Taille`) > `Match` (`Date`, `Heure`, `Piste`, souvent partiels).
- **Références :** dans les phases, un participant est un `<Tireur REF>` ou un `<Equipe REF>` qui renvoie à l'`ID` du bloc de tête. Les arbitres suivent le même principe (`<Arbitre REF>`, `Role` P/A/V).
- **Exempt :** le second `<Tireur>` du match est vide. Un participant seul n'est un exempt que dans le premier tableau de la première suite. Ailleurs, dans les suites de classement, il attend son adversaire.
- **Identifiants instables :** l'ID d'un match de poule varie selon le logiciel, donc la clé de ce match repose sur la paire de participants. La clé d'un tireur est `lic:<licence>`, sinon `id:<ID du fichier>`.
- **Dates et heures :** dates `jj.mm.aaaa`, heures `H:MM`, locales et sans fuseau.
- **Encodage :** le prologue n'est pas lu, car Engarde déclare `iso-8859-1` mais écrit parfois en UTF-8. Ordre d'essai : BOM, puis UTF-8 strict, sinon Windows-1252.
- **Entités :** les entités standard et numériques sont décodées (`&apos;` apparaît dans les noms). Les entités déclarées dans un DOCTYPE ne sont jamais expansées.
- **BellePoule** (`.cotcot`, UTF-8, même racine `CompetitionIndividuelle`) pose `Statut="Q"` dès la publication des poules et n'écrit `RangFinal` qu'après le classement des poules. C'est pour ça que `classement-poules` attend `RangFinal` et la fin du tour, et que les notifications de poules ne parlent jamais de qualification.
- **Sources :**
  - spec v3.1 : epee.dk/files/XML_Specifications_FIE.doc ;
  - tickets BellePoule Modern #1938 et #1957, qui décrivent la structure observée sur de vrais fichiers.

**Validé sur de vrais fichiers :**
- Engarde : deux exports finaux et deux inscriptions extranet ;
- BellePoule : une séquence de 12 captures, de l'appel au classement final.

Les fixtures de `test/fixtures/fie/` en sont des copies anonymisées. `bellepoule/` garde la séquence dans l'ordre.

**Données personnelles :** les vrais fichiers de compétition contiennent des noms, des licences et des dates de naissance de mineurs. Ils ne sont jamais commités : `fichiers-reels/` est ignoré par git. Les fixtures sont toujours anonymisées, et la date de naissance n'est jamais lue.

## Accès des organisateurs

Chaque compétition et chaque épreuve appartiennent au compte qui a importé le fichier (`owner_id`). Toute route `/api/admin` passe par `ownedMeet` ou `ownedCompetition` : la compétition d'un autre compte répond 404, comme si elle n'existait pas. Un même fichier importé par deux comptes donne deux épreuves distinctes. Un organisateur = un compte, créé en ligne de commande.

**Dépôt automatique** (`api-keys.ts`, `http/ingest.ts`) : un programme qui relaie les fichiers du logiciel de gestion (un script qui les reçoit par FTP, par exemple) les envoie en `POST /api/ingest` avec `Authorization: Bearer <clé>`. L'organisateur crée et révoque ses clés dans son espace ; la clé n'est montrée qu'à sa création, seul son SHA-256 est stocké, 20 au plus par compte. Une clé vaut son compte pour l'import seul : même `importFile`, mêmes règles d'accès et mêmes notifications que l'import manuel ; la session n'est pas acceptée sur `/api/ingest`, la clé ne l'est nulle part ailleurs. L'appli ne fait pas de FTP elle-même. Format de l'appel, réponses et exemple de script : page d'aide, section « Écrire le programme de dépôt ».

## Points ouverts

- FencingTime n'a pas encore été validé sur un vrai fichier.
