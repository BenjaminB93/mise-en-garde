// @ts-check
// Espace organisateur (/) : connexion, compétitions, imports de fichiers XML, lien public, clôture, suppression.
import { Component, html } from '../vendor/htm-preact-3.1.1.js';
import { ApiError, MAX_IMPORT_BYTES, TITLE_MAX, api, errorText, onUnauthorized } from './api.js';
import { stampText } from './model.js';

/**
 * @typedef {{ id: number, slug: string, title: string, kind: string | null, importedAt: string | null, closedAt: string | null, createdAt: string,
 *   stats: { participants: number, finishedMatches: number, events: number, followers: number } }} AdminCompetition
 * @typedef {{ kind: string, title: string, participants: number, pools: number, brackets: number, finishedMatches: number, newEvents: number, notifiedDevices: number }} ImportSummary
 * @typedef {{ busy?: boolean, error?: string | null, summary?: ImportSummary | null, older?: { file: File, current: number, incoming: number } | null,
 *   confirmDelete?: boolean, link?: string | null, copied?: boolean }} CardState
 */

/** @param {number} n @param {string} one @param {string} many */
export const plural = (n, one, many) => n + ' ' + (n > 1 ? many : one);

/** « 12 tireurs, 2 poules, 1 tableau ; 8 nouveaux événements, 3 appareils notifiés ». @param {ImportSummary} s */
export function summaryText(s) {
  const who = s.kind === 'equipes' ? plural(s.participants, 'équipe', 'équipes') : plural(s.participants, 'tireur', 'tireurs');
  return who + ', ' + plural(s.pools, 'poule', 'poules') + ', ' + plural(s.brackets, 'tableau', 'tableaux') + ', '
    + plural(s.finishedMatches, 'match fini', 'matchs finis') + ' ; ' + plural(s.newEvents, 'nouvel événement', 'nouveaux événements')
    + ', ' + plural(s.notifiedDevices, 'appareil notifié', 'appareils notifiés') + '.';
}

/** Adresse publique d'une compétition. @param {string} slug */
export const publicUrl = (slug) => location.origin + '/c/' + encodeURIComponent(slug);

export class AdminApp extends Component {
  constructor(/** @type {any} */ props) {
    super(props);
    this.state = {
      /** @type {'loading' | 'login' | 'ready' | 'offline'} */ screen: 'loading',
      /** @type {string | null} */ user: null,
      login: { name: '', pw: '', busy: false, /** @type {string | null} */ error: null },
      /** @type {AdminCompetition[] | null} */ comps: null,
      /** @type {string | null} */ listError: null,
      create: { title: '', busy: false, /** @type {string | null} */ error: null },
      /** @type {Record<number, CardState>} */ cards: {},
    };
  }

  componentDidMount() {
    onUnauthorized(() => this.setState({ screen: 'login', user: null, comps: null, cards: {} }));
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
      const r = await api.competitions();
      this.setState({ comps: r.competitions, listError: null });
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
    this.setState({ screen: 'login', user: null, comps: null, cards: {} });
  }

  /** @param {number} id @param {CardState} patch */
  setCard(id, patch) { this.setState((/** @type {any} */ s) => ({ cards: { ...s.cards, [id]: { ...s.cards[id], ...patch } } })); }

  /** @param {AdminCompetition} c */
  replaceComp(c) {
    this.setState((/** @type {any} */ s) => ({ comps: (s.comps || []).map((/** @type {AdminCompetition} */ x) => (x.id === c.id ? c : x)) }));
  }

  async createComp() {
    const title = this.state.create.title.trim();
    if (!title) return;
    this.setState({ create: { title, busy: true, error: null } });
    try {
      const r = await api.createCompetition(title);
      this.setState((/** @type {any} */ s) => ({ comps: [r.competition, ...(s.comps || [])], create: { title: '', busy: false, error: null } }));
    } catch (e) {
      this.setState({ create: { title, busy: false, error: errorText(e) } });
    }
  }

  /** @param {AdminCompetition} c @param {File} file @param {boolean} force */
  async importFile(c, file, force) {
    if (file.size > MAX_IMPORT_BYTES) {
      this.setCard(c.id, { error: errorText(new ApiError(413, 'payload_too_large')), summary: null, older: null });
      return;
    }
    this.setCard(c.id, { busy: true, error: null, summary: null, older: null });
    try {
      const r = await api.importFile(c.id, file, force);
      this.setCard(c.id, { busy: false, summary: r.summary });
      await this.loadList();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'older_file') {
        this.setCard(c.id, { busy: false, older: { file, current: Number(e.details.current), incoming: Number(e.details.incoming) } });
      } else {
        this.setCard(c.id, { busy: false, error: errorText(e) });
      }
    }
  }

  /** @param {AdminCompetition} c */
  async toggleClosed(c) {
    this.setCard(c.id, { busy: true, error: null });
    try {
      const r = await api.patchCompetition(c.id, { closed: c.closedAt === null });
      this.replaceComp(r.competition);
      this.setCard(c.id, { busy: false });
    } catch (e) {
      this.setCard(c.id, { busy: false, error: errorText(e) });
    }
  }

  /** @param {AdminCompetition} c */
  async deleteComp(c) {
    this.setCard(c.id, { busy: true, error: null });
    try {
      await api.deleteCompetition(c.id);
      this.setState((/** @type {any} */ s) => ({ comps: (s.comps || []).filter((/** @type {AdminCompetition} */ x) => x.id !== c.id) }));
    } catch (e) {
      this.setCard(c.id, { busy: false, confirmDelete: false, error: errorText(e) });
    }
  }

  /** Copie sur geste explicite ; presse-papiers refusé ou absent : le lien est affiché pour une copie manuelle. @param {AdminCompetition} c */
  async copyLink(c) {
    const url = publicUrl(c.slug);
    try {
      await navigator.clipboard.writeText(url);
      this.setCard(c.id, { copied: true, link: null });
      setTimeout(() => this.setCard(c.id, { copied: false }), 2500);
    } catch {
      this.setCard(c.id, { link: url, copied: false });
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
      ${this.renderCreate()}
      ${st.listError ? html`<p class="alert" role="alert">${st.listError} <button type="button" class="linkbtn" onClick=${() => this.loadList()}>Réessayer</button></p>` : null}
      ${st.comps === null ? (st.listError ? null : html`<p class="note" role="status">Chargement…</p>`)
        : st.comps.length === 0 ? html`<p class="note">Aucune compétition. Créer la première ci-dessus.</p>`
        : html`<ul class="stack plain">${st.comps.map((c) => html`<li key=${c.id}>${this.renderComp(c)}</li>`)}</ul>`}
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

  renderCreate() {
    const f = this.state.create;
    return html`<form class="card stack" onSubmit=${(/** @type {Event} */ ev) => { ev.preventDefault(); this.createComp(); }}>
      <label class="field"><span>Nouvelle compétition</span>
        <input type="text" maxlength=${TITLE_MAX} placeholder="Titre (ex. Circuit national épée)" value=${f.title}
          onInput=${(/** @type {any} */ ev) => this.setState({ create: { ...f, title: ev.currentTarget.value, error: null } })} /></label>
      ${f.error ? html`<p class="alert" role="alert">${f.error}</p>` : null}
      <button type="submit" class="btn btn-primary" disabled=${!f.title.trim() || f.busy}>Créer</button>
    </form>`;
  }

  /** @param {AdminCompetition} c */
  renderComp(c) {
    const cs = /** @type {CardState} */ (this.state.cards[c.id] || {});
    const closed = c.closedAt !== null;
    const inputId = 'file-' + c.id;
    const stats = c.stats;
    return html`<article class="card stack" aria-labelledby=${'t-' + c.id}>
      <div class="card-head">
        <h2 class="h2" id=${'t-' + c.id}>${c.title}</h2>
        ${closed ? html`<span class="tag">Clôturée</span>` : null}
      </div>
      <p class="muted small">
        ${c.importedAt ? 'Dernier import : ' + stampText(c.importedAt) : 'Aucun import'}
        ${c.kind ? ' · ' + (c.kind === 'equipes' ? 'par équipes' : 'individuel') : ''}<br />
        ${plural(stats.participants, c.kind === 'equipes' ? 'équipe' : 'participant', c.kind === 'equipes' ? 'équipes' : 'participants')}
        · ${plural(stats.finishedMatches, 'match fini', 'matchs finis')} · ${plural(stats.followers, 'suiveur', 'suiveurs')}
        · ${plural(stats.events, 'événement', 'événements')}
      </p>

      ${cs.summary ? html`<p class="ok-box" role="status">Import réussi : ${summaryText(cs.summary)}
        <button type="button" class="linkbtn" onClick=${() => this.setCard(c.id, { summary: null })}>Fermer</button></p>` : null}
      ${cs.error ? html`<p class="alert" role="alert">${cs.error}</p>` : null}
      ${cs.older ? html`<div class="warn-box stack" role="alertdialog" aria-label="Fichier plus ancien">
        <p>Ce fichier semble plus ancien que l’état actuel : ${cs.older.incoming < cs.older.current
          ? plural(cs.older.incoming, 'match fini', 'matchs finis') + ' contre ' + cs.older.current + ' actuellement.'
          : 'il ne contient ni poule ni tableau (fichier d’inscriptions ?), alors que des poules ou des tableaux sont publiés.'}
          L’importer remplacera l’état publié.</p>
        <div class="row-btns">
          <button type="button" class="btn btn-danger" onClick=${() => cs.older && this.importFile(c, cs.older.file, true)}>Importer quand même</button>
          <button type="button" class="btn btn-ghost" onClick=${() => this.setCard(c.id, { older: null })}>Annuler</button>
        </div>
      </div>` : null}

      <div class="row-btns">
        ${closed ? null : html`<label class=${'btn btn-primary filebtn' + (cs.busy ? ' disabled' : '')} for=${inputId}>
          ${cs.busy ? 'Envoi…' : 'Importer un fichier XML'}
          <input id=${inputId} type="file" accept=".xml,application/xml,text/xml" class="sr-only" disabled=${!!cs.busy}
            onChange=${(/** @type {any} */ ev) => {
              const input = /** @type {HTMLInputElement} */ (ev.currentTarget);
              const file = input.files && input.files[0];
              input.value = '';
              if (file) this.importFile(c, file, false);
            }} /></label>`}
        <button type="button" class="btn btn-ghost" onClick=${() => this.copyLink(c)}>${cs.copied ? 'Lien copié' : 'Copier le lien public'}</button>
        <a class="btn btn-ghost" href=${'/c/' + encodeURIComponent(c.slug)} target="_blank" rel="noopener">Ouvrir la page</a>
      </div>
      ${cs.link ? html`<label class="field"><span>Lien public (copier à la main)</span>
        <input type="text" readonly value=${cs.link} onFocus=${(/** @type {any} */ ev) => ev.currentTarget.select()} /></label>` : null}

      <div class="row-btns">
        <button type="button" class="btn btn-small btn-ghost" disabled=${!!cs.busy} onClick=${() => this.toggleClosed(c)}>${closed ? 'Rouvrir' : 'Clôturer'}</button>
        ${cs.confirmDelete
          ? html`<span class="confirm" role="group" aria-label="Confirmer la suppression">
              <span class="small">Supprimer « ${c.title} », ses suivis et son historique ?</span>
              <button type="button" class="btn btn-small btn-danger" disabled=${!!cs.busy} onClick=${() => this.deleteComp(c)}>Supprimer définitivement</button>
              <button type="button" class="btn btn-small btn-ghost" onClick=${() => this.setCard(c.id, { confirmDelete: false })}>Annuler</button>
            </span>`
          : html`<button type="button" class="btn btn-small btn-ghost danger-text" disabled=${!!cs.busy} onClick=${() => this.setCard(c.id, { confirmDelete: true })}>Supprimer</button>`}
      </div>
    </article>`;
  }
}
