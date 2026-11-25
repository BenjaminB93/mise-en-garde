// @ts-check
// Espace organisateur (/) : connexion, import de fichiers (chaque fichier crée ou met à jour son épreuve, rangée par le serveur
// dans une compétition), compétitions et leurs épreuves : liens publics, renommage, déplacement, clôture, suppression.
import { Component, html } from '../vendor/htm-preact-3.1.1.js';
import { ApiError, IMPORT_ACCEPT, MAX_IMPORT_BYTES, TITLE_MAX, api, errorText, onUnauthorized } from './api.js';
import { longDate, shortDate, stampText } from './model.js';

/**
 * @typedef {{ id: number, slug: string, title: string, fileTitle: string, kind: string, date: string | null, importedAt: string,
 *   closedAt: string | null, placedManually: boolean, stats: { participants: number, finishedMatches: number, events: number } }} AdminCompetition
 * @typedef {{ id: number, slug: string, title: string, organizer: string | null, place: string | null, startDate: string | null, createdAt: string,
 *   followers: number, competitions: AdminCompetition[] }} AdminMeet
 * @typedef {{ kind: string, title: string, participants: number, pools: number, brackets: number, finishedMatches: number, newEvents: number, notifiedDevices: number }} ImportSummary
 * @typedef {{ action: 'created' | 'updated', meet: { id: number, slug: string, title: string }, competition: { id: number, slug: string, title: string }, summary: ImportSummary }} ImportResult
 * @typedef {{ id: number, file: File, status: 'waiting' | 'busy' | 'ok' | 'older' | 'error', text: string, older: { current: number, incoming: number } | null }} ImportLine
 * @typedef {{ busy?: boolean, error?: string | null, confirmDelete?: boolean, link?: string | null, copied?: boolean, editing?: boolean, draft?: string }} CardState
 */

/** @param {number} n @param {string} one @param {string} many */
export const plural = (n, one, many) => n + ' ' + (n > 1 ? many : one);

/** « 18 tireurs », « 1 équipe ». @param {string} kind @param {number} n */
export const who = (kind, n) => (kind === 'equipes' ? plural(n, 'équipe', 'équipes') : plural(n, 'tireur', 'tireurs'));

/** « Épée hommes M15 — créée dans Circuit exemple : 18 tireurs, 12 nouveaux événements, 3 appareils notifiés. » @param {ImportResult} r */
export function importText(r) {
  const s = r.summary;
  return r.competition.title + ' — ' + (r.action === 'created' ? 'créée' : 'mise à jour') + ' dans ' + r.meet.title + ' : ' + who(s.kind, s.participants) + ', '
    + plural(s.newEvents, 'nouvel événement', 'nouveaux événements') + ', ' + plural(s.notifiedDevices, 'appareil notifié', 'appareils notifiés') + '.';
}

/** Dates d'une compétition (début et dates de ses épreuves) : « samedi 21 novembre 2026 » ou « sam. 21 nov. au dimanche 22 novembre 2026 ». @param {AdminMeet} m */
export function meetDates(m) {
  const dates = [...new Set([m.startDate, ...m.competitions.map((c) => c.date)].filter((d) => d !== null))].sort();
  const first = dates[0], last = dates[dates.length - 1];
  if (!first || !last) return '';
  return first === last ? longDate(first) : shortDate(first) + ' au ' + longDate(last);
}

/** Adresse publique : compétition (c) ou épreuve (e). @param {'c' | 'e'} scope @param {string} slug */
export const publicUrl = (scope, slug) => location.origin + '/' + scope + '/' + encodeURIComponent(slug);

export class AdminApp extends Component {
  constructor(/** @type {any} */ props) {
    super(props);
    this.state = {
      /** @type {'loading' | 'login' | 'ready' | 'offline'} */ screen: 'loading',
      /** @type {string | null} */ user: null,
      login: { name: '', pw: '', busy: false, /** @type {string | null} */ error: null },
      /** @type {AdminMeet[] | null} */ meets: null,
      /** @type {string | null} */ listError: null,
      /** @type {ImportLine[]} */ imports: [],
      /** Clé 'm<id>' (compétition) ou 'c<id>' (épreuve). @type {Record<string, CardState>} */ cards: {},
    };
    /** Envois d'import un par un, dans l'ordre de dépôt. @type {Promise<void>} */
    this.queue = Promise.resolve();
    this.lineId = 0;
  }

  componentDidMount() {
    onUnauthorized(() => this.setState({ screen: 'login', user: null, meets: null, cards: {} }));
    this.boot();
  }

  componentWillUnmount() { onUnauthorized(null); }

  async boot() {
    this.setState({ screen: 'loading' });
    try {
      const r = await api.me();
      this.setState({ screen: 'ready', user: r.user.username });
      await this.loadList();
    } catch (e) {
      this.setState({ screen: e instanceof ApiError && e.status === 401 ? 'login' : 'offline' });
    }
  }

  async loadList() {
    try {
      const r = await api.meets();
      this.setState({ meets: r.meets, listError: null });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) this.setState({ listError: errorText(e) });
    }
  }

  /** @param {{ name?: string, pw?: string, busy?: boolean, error?: string | null }} patch */
  setLogin(patch) { this.setState((/** @type {any} */ s) => ({ login: { ...s.login, ...patch } })); }

  async submitLogin() {
    const { name, pw } = this.state.login;
    if (!name.trim() || !pw) return;
    this.setLogin({ busy: true, error: null });
    try {
      const r = await api.login(name.trim(), pw);
      this.setState({ screen: 'ready', user: r.user.username, login: { name: '', pw: '', busy: false, error: null } });
      await this.loadList();
    } catch (e) {
      this.setLogin({ busy: false, error: errorText(e) });
    }
  }

  async logout() {
    try { await api.logout(); } catch { /* session déjà fermée côté serveur */ }
    this.setState({ screen: 'login', user: null, meets: null, cards: {}, imports: [] });
  }

  /** @param {string} key @param {CardState} patch */
  setCard(key, patch) { this.setState((/** @type {any} */ s) => ({ cards: { ...s.cards, [key]: { ...s.cards[key], ...patch } } })); }

  /** @param {number} id @param {Partial<ImportLine>} patch */
  setLine(id, patch) {
    this.setState((/** @type {any} */ s) => ({ imports: s.imports.map((/** @type {ImportLine} */ l) => (l.id === id ? { ...l, ...patch } : l)) }));
  }

  /** Fichiers déposés : une ligne chacun, envoyés l'un après l'autre. @param {File[]} files */
  importFiles(files) {
    /** @type {ImportLine[]} */
    const lines = files.map((file) => ({ id: ++this.lineId, file, status: 'waiting', text: '', older: null }));
    this.setState((/** @type {any} */ s) => ({ imports: [...s.imports, ...lines] }));
    for (const l of lines) this.enqueue(l.id, l.file, false);
  }

  /** @param {number} id @param {File} file @param {boolean} force */
  enqueue(id, file, force) {
    this.queue = this.queue.then(() => this.send(id, file, force));
    return this.queue;
  }

  /** @param {number} id @param {File} file @param {boolean} force */
  async send(id, file, force) {
    if (file.size > MAX_IMPORT_BYTES) {
      this.setLine(id, { status: 'error', text: errorText(new ApiError(413, 'payload_too_large')) });
      return;
    }
    this.setLine(id, { status: 'busy', text: '', older: null });
    try {
      /** @type {ImportResult} */
      const r = await api.importFile(file, force);
      this.setLine(id, { status: 'ok', text: importText(r) });
      await this.loadList();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'older_file') {
        this.setLine(id, { status: 'older', older: { current: Number(e.details.current), incoming: Number(e.details.incoming) } });
      } else {
        this.setLine(id, { status: 'error', text: errorText(e) });
      }
    }
  }

  /** Après une modification : la liste est relue (une compétition vidée peut avoir été absorbée ou supprimée). @param {string} key @param {() => Promise<unknown>} action */
  async mutate(key, action) {
    this.setCard(key, { busy: true, error: null });
    try {
      await action();
      this.setCard(key, { busy: false, confirmDelete: false, editing: false });
      await this.loadList();
    } catch (e) {
      this.setCard(key, { busy: false, confirmDelete: false, error: errorText(e) });
    }
  }

  /** @param {AdminMeet} m */
  rename(m) {
    const cs = this.state.cards['m' + m.id] || {};
    const title = (cs.draft || '').trim();
    if (!title || title === m.title) { this.setCard('m' + m.id, { editing: false }); return; }
    this.mutate('m' + m.id, () => api.patchMeet(m.id, { title }));
  }

  /** @param {AdminCompetition} c @param {string} value id de la compétition de destination ou 'new' */
  move(c, value) {
    if (!value) return;
    this.mutate('c' + c.id, () => api.patchCompetition(c.id, { meetId: value === 'new' ? 'new' : Number(value) }));
  }

  /** Copie sur geste explicite ; presse-papiers refusé ou absent : le lien est affiché pour une copie manuelle. @param {string} key @param {string} url */
  async copyLink(key, url) {
    try {
      await navigator.clipboard.writeText(url);
      this.setCard(key, { copied: true, link: null });
      setTimeout(() => this.setCard(key, { copied: false }), 2500);
    } catch {
      this.setCard(key, { link: url, copied: false });
    }
  }

  render() {
    const st = this.state;
    if (st.screen === 'loading') return html`<main class="page"><p class="note" role="status">Chargement…</p></main>`;
    if (st.screen === 'offline') {
      return html`<main class="page">
        <h1 class="h1">Mise en garde</h1>
        <p class="alert" role="alert">Serveur injoignable.</p>
        <button type="button" class="btn" onClick=${() => this.boot()}>Réessayer</button>
      </main>`;
    }
    if (st.screen === 'login') return this.renderLogin();
    return html`<main class="page">
      <header class="topbar">
        <h1 class="h1">Compétitions</h1>
        <span class="topbar-user"><span class="muted">${st.user}</span>
          <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.logout()}>Se déconnecter</button></span>
      </header>
      ${this.renderImport()}
      ${st.listError ? html`<p class="alert" role="alert">${st.listError} <button type="button" class="linkbtn" onClick=${() => this.loadList()}>Réessayer</button></p>` : null}
      ${st.meets === null ? (st.listError ? null : html`<p class="note" role="status">Chargement…</p>`)
        : st.meets.length === 0 ? html`<p class="note">Aucune compétition. Importer un premier fichier ci-dessus.</p>`
        : html`<ul class="stack plain">${st.meets.map((m) => html`<li key=${m.id}>${this.renderMeet(m, st.meets || [])}</li>`)}</ul>`}
    </main>`;
  }

  renderLogin() {
    const f = this.state.login;
    const ok = !!f.name.trim() && !!f.pw && !f.busy;
    return html`<main class="page narrow">
      <h1 class="h1">Mise en garde</h1>
      <p class="muted">Espace organisateur</p>
      <form class="stack" onSubmit=${(/** @type {Event} */ ev) => { ev.preventDefault(); this.submitLogin(); }}>
        <label class="field"><span>Nom d’utilisateur</span>
          <input type="text" autocomplete="username" autocapitalize="none" spellcheck="false" value=${f.name}
            onInput=${(/** @type {any} */ ev) => this.setLogin({ name: ev.currentTarget.value, error: null })} /></label>
        <label class="field"><span>Mot de passe</span>
          <input type="password" autocomplete="current-password" value=${f.pw}
            onInput=${(/** @type {any} */ ev) => this.setLogin({ pw: ev.currentTarget.value, error: null })} /></label>
        ${f.error ? html`<p class="alert" role="alert">${f.error}</p>` : null}
        <button type="submit" class="btn btn-primary" disabled=${!ok}>${f.busy ? 'Connexion…' : 'Se connecter'}</button>
      </form>
    </main>`;
  }

  renderImport() {
    const lines = this.state.imports;
    const busy = lines.some((l) => l.status === 'waiting' || l.status === 'busy');
    return html`<section class="card stack" aria-label="Import">
      <p class="small muted">Chaque fichier (Engarde, BellePoule…) crée ou met à jour son épreuve, rangée automatiquement dans sa compétition.</p>
      <div class="row-btns">
        <label class="btn btn-primary filebtn" for="files">
          ${busy ? 'Envoi…' : 'Importer des fichiers'}
          <input id="files" type="file" multiple accept=${IMPORT_ACCEPT} class="sr-only"
            onChange=${(/** @type {any} */ ev) => {
              const input = /** @type {HTMLInputElement} */ (ev.currentTarget);
              const files = input.files ? [...input.files] : [];
              input.value = '';
              if (files.length) this.importFiles(files);
            }} /></label>
        ${lines.length && !busy ? html`<button type="button" class="btn btn-small btn-ghost" onClick=${() => this.setState({ imports: [] })}>Effacer les résultats</button>` : null}
      </div>
      ${lines.length ? html`<ul class="plain stack-tight">${lines.map((l) => html`<li key=${l.id}>${this.renderLine(l)}</li>`)}</ul>` : null}
    </section>`;
  }

  /** @param {ImportLine} l */
  renderLine(l) {
    const name = html`<strong>${l.file.name}</strong>`;
    if (l.status === 'waiting') return html`<p class="small muted">${name} : en attente</p>`;
    if (l.status === 'busy') return html`<p class="small muted" role="status">${name} : envoi…</p>`;
    if (l.status === 'ok') return html`<p class="ok-box small" role="status">${l.text}</p>`;
    if (l.status === 'error') return html`<p class="alert small" role="alert">${name} : ${l.text}</p>`;
    const o = l.older;
    return html`<div class="warn-box stack" role="alertdialog" aria-label=${'Fichier plus ancien : ' + l.file.name}>
      <p class="small">${name} semble plus ancien que l’état actuel de son épreuve : ${o && o.incoming < o.current
        ? plural(o.incoming, 'match fini', 'matchs finis') + ' contre ' + o.current + ' actuellement.'
        : 'il ne contient ni poule ni tableau (fichier d’inscriptions ?), alors que des poules ou des tableaux sont publiés.'}
        L’importer remplacera l’état publié.</p>
      <div class="row-btns">
        <button type="button" class="btn btn-small btn-danger" onClick=${() => { this.setLine(l.id, { status: 'waiting' }); this.enqueue(l.id, l.file, true); }}>Importer quand même</button>
        <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.setLine(l.id, { status: 'error', text: 'non importé.' })}>Ignorer</button>
      </div>
    </div>`;
  }

  /** @param {AdminMeet} m @param {AdminMeet[]} all */
  renderMeet(m, all) {
    const key = 'm' + m.id;
    const cs = /** @type {CardState} */ (this.state.cards[key] || {});
    const dates = meetDates(m);
    const where = [m.organizer, m.place].filter(Boolean).join(' · ');
    return html`<article class="card stack" aria-labelledby=${'t-' + key}>
      ${cs.editing
        ? html`<form class="row-btns" onSubmit=${(/** @type {Event} */ ev) => { ev.preventDefault(); this.rename(m); }}>
            <label class="field"><span>Titre de la compétition</span>
              <input type="text" maxlength=${TITLE_MAX} value=${cs.draft ?? m.title}
                onInput=${(/** @type {any} */ ev) => this.setCard(key, { draft: ev.currentTarget.value })} /></label>
            <button type="submit" class="btn btn-small btn-primary" disabled=${!!cs.busy || !(cs.draft ?? '').trim()}>Enregistrer</button>
            <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.setCard(key, { editing: false })}>Annuler</button>
          </form>`
        : html`<div class="card-head">
            <h2 class="h2" id=${'t-' + key}>${m.title}</h2>
            <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.setCard(key, { editing: true, draft: m.title, error: null })}>Renommer</button>
          </div>`}
      <p class="muted small">
        ${where ? html`${where}<br />` : null}
        ${dates ? html`${dates}<br />` : null}
        ${plural(m.competitions.length, 'épreuve', 'épreuves')} · ${plural(m.followers, 'suiveur', 'suiveurs')}
      </p>
      ${cs.error ? html`<p class="alert" role="alert">${cs.error}</p>` : null}
      <div class="row-btns">
        <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.copyLink(key, publicUrl('c', m.slug))}>${cs.copied ? 'Lien copié' : 'Copier le lien de la compétition'}</button>
        <a class="btn btn-small btn-ghost" href=${'/c/' + encodeURIComponent(m.slug)} target="_blank" rel="noopener">Ouvrir</a>
      </div>
      ${cs.link ? html`<label class="field"><span>Lien de la compétition (copier à la main)</span>
        <input type="text" readonly value=${cs.link} onFocus=${(/** @type {any} */ ev) => ev.currentTarget.select()} /></label>` : null}

      <ul class="plain list">${m.competitions.map((c) => html`<li key=${c.id}>${this.renderCompetition(c, m, all)}</li>`)}</ul>

      <div class="row-btns">
        ${cs.confirmDelete
          ? html`<span class="confirm" role="group" aria-label="Confirmer la suppression">
              <span class="small">Supprimer « ${m.title} », ses ${plural(m.competitions.length, 'épreuve', 'épreuves')}, ses suivis et son historique ?</span>
              <button type="button" class="btn btn-small btn-danger" disabled=${!!cs.busy} onClick=${() => this.mutate(key, () => api.deleteMeet(m.id))}>Supprimer définitivement</button>
              <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.setCard(key, { confirmDelete: false })}>Annuler</button>
            </span>`
          : html`<button type="button" class="btn btn-small btn-ghost danger-text" disabled=${!!cs.busy} onClick=${() => this.setCard(key, { confirmDelete: true })}>Supprimer la compétition</button>`}
      </div>
    </article>`;
  }

  /** @param {AdminCompetition} c @param {AdminMeet} meet @param {AdminMeet[]} all */
  renderCompetition(c, meet, all) {
    const key = 'c' + c.id;
    const cs = /** @type {CardState} */ (this.state.cards[key] || {});
    const closed = c.closedAt !== null;
    const teams = c.kind === 'equipes';
    const others = all.filter((x) => x.id !== meet.id);
    return html`<div class="stack-tight entry">
      <div class="card-head">
        <p class="h3">${c.title}</p>
        ${closed ? html`<span class="tag">Clôturée</span>` : null}
      </div>
      <p class="muted small">
        ${c.fileTitle && c.fileTitle !== c.title ? html`<span class="faint">${c.fileTitle}</span><br />` : null}
        ${[c.date ? longDate(c.date) : '', teams ? 'par équipes' : '', c.placedManually ? 'placée à la main' : ''].filter(Boolean).join(' · ')}
        ${c.date || teams || c.placedManually ? html`<br />` : null}
        Dernier import : ${stampText(c.importedAt)} · ${who(c.kind, c.stats.participants)}
        · ${plural(c.stats.finishedMatches, 'match fini', 'matchs finis')} · ${plural(c.stats.events, 'événement', 'événements')}
      </p>
      ${cs.error ? html`<p class="alert small" role="alert">${cs.error}</p>` : null}
      <div class="row-btns">
        <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.copyLink(key, publicUrl('e', c.slug))}>${cs.copied ? 'Lien copié' : 'Copier le lien de l’épreuve'}</button>
        <a class="btn btn-small btn-ghost" href=${'/e/' + encodeURIComponent(c.slug)} target="_blank" rel="noopener">Ouvrir</a>
        <button type="button" class="btn btn-small btn-ghost" disabled=${!!cs.busy}
          onClick=${() => this.mutate(key, () => api.patchCompetition(c.id, { closed: !closed }))}>${closed ? 'Rouvrir' : 'Clôturer'}</button>
        <label class="sr-only" for=${'move-' + c.id}>Déplacer « ${c.title} »</label>
        <select id=${'move-' + c.id} class="select-small" value="" disabled=${!!cs.busy}
          onChange=${(/** @type {any} */ ev) => { const v = ev.currentTarget.value; ev.currentTarget.value = ''; this.move(c, v); }}>
          <option value="">Déplacer vers…</option>
          ${others.map((x) => html`<option value=${String(x.id)} key=${x.id}>${x.title}</option>`)}
          <option value="new">Nouvelle compétition</option>
        </select>
      </div>
      ${cs.link ? html`<label class="field"><span>Lien de l’épreuve (copier à la main)</span>
        <input type="text" readonly value=${cs.link} onFocus=${(/** @type {any} */ ev) => ev.currentTarget.select()} /></label>` : null}
      <div class="row-btns">
        ${cs.confirmDelete
          ? html`<span class="confirm" role="group" aria-label="Confirmer la suppression">
              <span class="small">Supprimer l’épreuve « ${c.title} » et son historique ?</span>
              <button type="button" class="btn btn-small btn-danger" disabled=${!!cs.busy} onClick=${() => this.mutate(key, () => api.deleteCompetition(c.id))}>Supprimer définitivement</button>
              <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.setCard(key, { confirmDelete: false })}>Annuler</button>
            </span>`
          : html`<button type="button" class="btn btn-small btn-ghost danger-text" disabled=${!!cs.busy} onClick=${() => this.setCard(key, { confirmDelete: true })}>Supprimer l’épreuve</button>`}
      </div>
    </div>`;
  }
}
