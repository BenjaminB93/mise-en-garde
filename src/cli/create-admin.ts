// Crée un compte organisateur, ou change son mot de passe s'il existe (ses sessions sont alors fermées).
// Mot de passe : variable ADMIN_PASSWORD, sinon saisi au clavier sans écho (deux fois), sinon première ligne de l'entrée standard.
// Usage : npm run create-admin -- <nom>
// Sur le serveur : docker compose exec mise-en-garde node src/cli/create-admin.ts <nom>
import { loadConfig } from '../config.ts';
import { openDb, transaction } from '../db/index.ts';
import { migrate } from '../db/migrate.ts';
import { PASSWORD_MAX, PASSWORD_MIN, normalizeUsername, passwordLengthOk, usernameKey } from '../domain/accounts.ts';
import { deleteUserSessions, getAccountByKey, insertUser, setPasswordHash } from '../infra/repos.ts';
import { hashPassword } from '../infra/secrets.ts';

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

// Saisie sans écho sur un terminal. Ctrl+C abandonne.
function promptHidden(label: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stderr.write(label);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stderr.write('\n');
          return resolve(value);
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          process.stderr.write('\n');
          fail('Abandon.', 130);
        }
        if (ch === '\u007f' || ch === '\b') value = [...value].slice(0, -1).join('');
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readStdinLine(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.split(/\r?\n/)[0] ?? '';
}

async function readPassword(): Promise<string> {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  if (!process.stdin.isTTY) return readStdinLine();
  const first = await promptHidden('Mot de passe : ');
  if (!passwordLengthOk(first)) return first;
  const second = await promptHidden('Confirmer le mot de passe : ');
  if (second !== first) fail('Les deux saisies diffèrent : rien n\'est modifié.', 1);
  return first;
}

const [nameArg, ...rest] = process.argv.slice(2);
const name = nameArg === undefined || rest.length ? null : normalizeUsername(nameArg);
if (name === null) {
  fail('Usage : npm run create-admin -- <nom>\nNom : 3 à 24 caractères, lettres, chiffres, « _ », « - », « . ».', 2);
}

const password = await readPassword();
if (!passwordLengthOk(password)) fail(`Mot de passe : ${PASSWORD_MIN} à ${PASSWORD_MAX} caractères. Rien n'est modifié.`, 2);
const pwHash = await hashPassword(password);

const config = loadConfig();
const db = openDb(config.dbPath);
migrate(db);
const key = usernameKey(name);
const existing = transaction(db, () => {
  const account = getAccountByKey(db, key);
  if (account) {
    setPasswordHash(db, account.id, pwHash);
    deleteUserSessions(db, account.id);
  } else {
    insertUser(db, { username: name, usernameKey: key, pwHash, createdAt: new Date().toISOString() });
  }
  return account;
});
db.close();

console.log(existing ? `Mot de passe de « ${existing.username} » changé, sessions fermées.` : `Compte « ${name} » créé.`);
