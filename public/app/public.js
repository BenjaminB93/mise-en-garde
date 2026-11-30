// @ts-check
// Page publique : compétition entière (/c/<slug>, toutes ses épreuves) ou une épreuve (/e/<slug>). Suivre des tireurs, équipes,
// clubs et arbitres (suivis communs à toute la compétition), notifications, annonces de l'organisateur, poules, tableaux, arbitres, actualité.
import { Component, html } from '../vendor/htm-preact-3.1.1.js';
import { ApiError, api, errorText } from './api.js';
import {
  clubList, currentBracketKey, describe, filterParticipants, fencerName, fold, followCount, followedSet, indexParticipants, longDate, nameOf,
  normFollowed, ordinal, poolTable, refereeDuties, refereeName, refereesText, sameFollowed, scoreFrom, situation, sortForAgenda, sortedReferees,
  stampText, suites, toggleFollow, whereWhen,
} from './model.js';
import { disablePush, enablePush, pushSupported, syncPush, testPush } from './push.js';

/**
 * @typedef {import('./model.js').Snapshot} Snapshot
 * @typedef {import('./model.js').Followed} Followed
 * @typedef {import('./model.js').Participant} Participant
 * @typedef {import('./model.js').ParticipantIndex} ParticipantIndex
 * @typedef {import('./model.js').PublicCompetition} PublicCompetition
 * @typedef {import('./model.js').Match} Match
 * @typedef {{ type: string, title: string, body: string, participants: string[], competition: { slug: string, title: string }, createdAt: string }} PublicEvent
 * @typedef {{ id: number, title: string, body: string, createdAt: string }} Announcement
 * @typedef {'suivis' | 'poules' | 'tableau' | 'participants' | 'arbitres' | 'actu'} Tab
 * @typedef {{ comp: PublicCompetition, view: Snapshot, idx: ParticipantIndex }} Shown épreuve publiée et son index
 */

export const MAX_FOLLOWS = 300;   // limite de l'API (participants + clubs + arbitres)
export const RECENT_EVENTS = 50; // par épreuve, limite de l'API
export const SAVE_DELAY = 600;    // ms : plusieurs cases cochées d'affilée partent en une requête
const REFRESH_EVERY = 60_000;     // ms, page visible

/** @type {Tab[]} */
const TABS = ['suivis', 'poules', 'tableau', 'participants', 'arbitres', 'actu'];
/** Onglets qui portent sur toutes les épreuves quand aucune n'est choisie. @type {Tab[]} */
const ALL_TABS = ['suivis', 'actu'];

/** Onglet demandé par l'adresse (#poules…), sinon null. @param {string} hash @returns {Tab | null} */
export function tabFromHash(hash) {
  const t = /** @type {Tab} */ (hash.replace(/^#/, ''));
  return TABS.includes(t) ? t : null;
}

/** /c/<slug> ou /e/<slug> → { scope, slug }, sinon null. @param {string} pathname @returns {{ scope: import('./api.js').Scope, slug: string } | null} */
export function routeFromPath(pathname) {
  const m = /^\/([ce])\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try { return { scope: m[1] === 'e' ? 'e' : 'c', slug: decodeURIComponent(m[2] || '') }; } catch { return null; }
}

/** @param {Event} ev */
const checked = (ev) => /** @type {HTMLInputElement} */ (ev.currentTarget).checked;

/** Index des participants par vue, recalculé seulement quand la vue change. @type {WeakMap<Snapshot, ParticipantIndex>} */
const indexes = new WeakMap();
/** @param {Snapshot} view */
function indexOf(view) {
  let idx = indexes.get(view);
  if (!idx) indexes.set(view, idx = indexParticipants(view));
  return idx;
}

const NONE = /** @type {Followed} */ ({ participants: [], clubs: [], referees: [] });

export class PublicPage extends Component {
  constructor(/** @type {{ scope: import('./api.js').Scope, slug: string }} */ props) {
    super(props);
    this.state = {
      /** @type {'loading' | 'notfound' | 'error' | 'ready'} */ status: 'loading',
      /** @type {string | null} */ loadError: null,
      /** @type {'meet' | 'competition'} */ scope: props.scope === 'e' ? 'competition' : 'meet',
      /** @type {import('./model.js').PublicMeet | null} */ meet: null,
      /** @type {PublicCompetition[]} */ competitions: [],
      /** @type {PublicEvent[]} */ events: [],
      /** Annonces de l'organisateur, plus récentes d'abord. @type {Announcement[]} */ announcements: [],
      /** Suivis affichés (état optimiste). @type {Followed} */ followed: NONE,
      /** Derniers suivis confirmés par le serveur. @type {Followed} */ saved: NONE,
      saving: false,
      /** @type {string | null} */ saveError: null,
      /** @type {string | null} */ pushKey: null,
      /** @type {import('./push.js').PushState | null} */ push: null,
      pushBusy: false,
      /** @type {string | null} */ pushMsg: null,
      /** @type {Tab | null} */ tab: tabFromHash(typeof location === 'undefined' ? '' : location.hash),
      /** Épreuve choisie (slug) ; null : toutes. @type {string | null} */ sel: null,
      query: '',
      /** @type {string | null} */ club: null,
    };
    /** @type {ReturnType<typeof setTimeout> | null} */ this.saveTimer = null;
    /** @type {ReturnType<typeof setInterval> | null} */ this.refreshTimer = null;
    this.inFlight = false;
    this.dirty = false;
    this.pushStarted = false;
    this.onVisible = () => { if (document.visibilityState === 'visible') this.load(); };
    this.onWorkerMessage = (/** @type {MessageEvent} */ ev) => { if (ev.data && ev.data.type === 'push') this.load(); };
    this.onHash = () => this.setState({ tab: tabFromHash(location.hash) });
  }

  componentDidMount() {
    this.load();
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('hashchange', this.onHash);
    if (pushSupported()) navigator.serviceWorker.addEventListener('message', this.onWorkerMessage);
    this.refreshTimer = setInterval(() => { if (document.visibilityState === 'visible') this.load(); }, REFRESH_EVERY);
  }

  componentWillUnmount() {
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('hashchange', this.onHash);
    if (pushSupported()) navigator.serviceWorker.removeEventListener('message', this.onWorkerMessage);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.saveTimer) clearTimeout(this.saveTimer);
  }

  async load() {
    try {
      const r = await api.page(this.props.scope, this.props.slug);
      /** @type {PublicCompetition[]} */
      const comps = r.competitions || [];
      const followed = normFollowed(r.followed);
      if (r.meet) {
        const one = r.scope === 'competition' && comps[0] ? comps[0].title + ' – ' : '';
        document.title = one + r.meet.title + ' – Mise en garde';
      }
      this.setState((/** @type {any} */ s) => {
        // Modifications locales pas encore enregistrées : gardées telles quelles.
        const untouched = !this.inFlight && !this.saveTimer && sameFollowed(s.followed, s.saved);
        return {
          status: 'ready', loadError: null, scope: r.scope === 'competition' ? 'competition' : 'meet', meet: r.meet, competitions: comps,
          events: r.events || [], announcements: r.announcements || [], pushKey: r.push ? r.push.publicKey : null,
          sel: s.sel !== null && comps.some((c) => c.slug === s.sel) ? s.sel : null,
          saved: untouched ? followed : s.saved,
          followed: untouched ? followed : s.followed,
        };
      });
      // Une seule fois, au premier chargement réussi qui fournit la clé (le premier peut avoir échoué).
      const key = r.push ? r.push.publicKey : null;
      if (key && !this.pushStarted) {
        this.pushStarted = true;
        await this.initPush(key);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) this.setState({ status: 'notfound' });
      else this.setState((/** @type {any} */ s) => (s.status === 'ready' ? { loadError: errorText(e) } : { status: 'error', loadError: errorText(e) }));
    }
  }

  /** @param {string} key */
  async initPush(key) {
    try {
      this.setState({ push: await syncPush(key) });
    } catch {
      this.setState({ push: 'off' });
    }
  }

  /** Suivis modifiés : affichés tout de suite, enregistrés après un court délai. @param {Followed} next */
  setFollowed(next) {
    if (followCount(next) > MAX_FOLLOWS) {
      this.setState({ saveError: 'Limite de ' + MAX_FOLLOWS + ' suivis atteinte.' });
      return;
    }
    this.setState({ followed: next, saveError: null });
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.save(); }, SAVE_DELAY);
  }

  /** Une seule requête à la fois ; un changement pendant l'envoi repart à la fin. */
  async save() {
    if (this.inFlight) { this.dirty = true; return; }
    this.inFlight = true;
    const sent = this.state.followed;
    this.setState({ saving: true, saveError: null });
    try {
      const r = await api.putFollows(this.props.scope, this.props.slug, sent);
      const followed = normFollowed(r.followed);
      this.setState((/** @type {any} */ s) => ({ saved: followed, followed: sameFollowed(s.followed, sent) ? followed : s.followed }));
    } catch (e) {
      this.setState({ saveError: 'Suivis non enregistrés. ' + errorText(e) });
    } finally {
      this.inFlight = false;
      this.setState({ saving: false });
      if (this.dirty) { this.dirty = false; this.save(); }
    }
  }

  /** @param {Tab} tab */
  selectTab(tab) {
    this.setState({ tab });
    try { history.replaceState(null, '', '#' + tab); } catch { /* adresse inchangée */ }
  }

  /** @param {() => Promise<import('./push.js').PushState | 'sent' | 'gone' | 'failed'>} action */
  async pushAction(action) {
    this.setState({ pushBusy: true, pushMsg: null });
    try {
      const r = await action();
      if (r === 'sent') this.setState({ pushMsg: 'Notification de test envoyée.' });
      else if (r === 'gone') this.setState({ push: 'off', pushMsg: 'Abonnement expiré : réactiver les notifications.' });
      else if (r === 'failed') this.setState({ pushMsg: 'Échec de l’envoi. Réessayer plus tard.' });
      else this.setState({ push: r });
    } catch (e) {
      this.setState({ pushMsg: e instanceof ApiError ? errorText(e) : 'Activation impossible sur ce navigateur.' });
    } finally {
      this.setState({ pushBusy: false });
    }
  }

  /** Épreuve affichée : celle de la page, celle choisie, sinon (onglet propre à une épreuve) la première ; null : toutes. @param {Tab} tab */
  focused(tab) {
    const comps = this.state.competitions;
    if (this.state.scope === 'competition') return comps[0] || null;
    const sel = comps.find((c) => c.slug === this.state.sel) || null;
    return sel || (ALL_TABS.includes(tab) ? null : comps[0] || null);
  }

  /** Épreuves du périmètre (une, ou toutes). @param {PublicCompetition | null} focus @returns {Shown[]} */
  shown(focus) {
    return (focus ? [focus] : this.state.competitions).map((comp) => ({ comp, view: comp.view, idx: indexOf(comp.view) }));
  }

  /** Clés suivies (participants directs ou par club, arbitres) sur toute la page. */
  mineAll() {
    const keys = new Set(this.state.followed.referees);
    for (const s of this.shown(null)) for (const k of followedSet(s.idx, this.state.followed)) keys.add(k);
    return keys;
  }

  render() {
    const st = this.state;
    if (st.status === 'loading') return html`<main class="page"><p class="note" role="status">Chargement…</p></main>`;
    if (st.status === 'notfound') {
      return html`<main class="page"><h1 class="h1">Page introuvable</h1><p class="muted">Vérifier le lien reçu.</p></main>`;
    }
    if (st.status === 'error' || !st.meet) {
      return html`<main class="page"><h1 class="h1">Mise en garde</h1><p class="alert" role="alert">${st.loadError}</p>
        <button type="button" class="btn" onClick=${() => this.load()}>Réessayer</button></main>`;
    }
    const meet = st.meet;
    const mine = this.mineAll();
    const tab = st.tab || (mine.size || st.followed.clubs.length ? 'suivis' : 'participants');
    const focus = this.focused(tab);
    const one = st.scope === 'competition' ? st.competitions[0] || null : null;
    const where = [meet.organizer, meet.place].filter(Boolean).join(' · ');
    const allClosed = st.competitions.length > 0 && st.competitions.every((c) => c.closed);
    return html`<main class="page">
      <header class="stack-tight">
        ${one ? html`<p class="muted small">${meet.title}</p>` : null}
        <h1 class="h1">${one ? one.title : meet.title}</h1>
        ${!one && (where || meet.startDate) ? html`<p class="muted">${[where, longDate(meet.startDate)].filter(Boolean).join(' · ')}</p>` : null}
        ${one ? html`<p class="small"><a class="linkbtn" href=${'/c/' + encodeURIComponent(meet.slug)}>Voir toute la compétition</a></p>` : null}
      </header>
      ${st.loadError ? html`<p class="alert small" role="alert">${st.loadError}</p>` : null}
      ${this.renderAnnouncements()}
      ${this.renderPush()}
      ${st.saveError ? html`<p class="alert" role="alert">${st.saveError}
        <button type="button" class="linkbtn" onClick=${() => this.save()}>Réessayer</button></p>` : null}
      ${!one && st.competitions.length > 1 ? this.renderPicker(tab, focus) : null}
      ${focus ? html`<div class="stack-tight">
        ${describe(focus) ? html`<p class="muted small">${describe(focus)}</p>` : null}
        ${focus.importedAt ? html`<p class="faint small">Mis à jour : ${stampText(focus.importedAt)}</p>` : null}
        ${focus.closed ? html`<p class="banner" role="status">Épreuve clôturée : plus aucune mise à jour.</p>` : null}
      </div>` : allClosed ? html`<p class="banner" role="status">Compétition clôturée : plus aucune mise à jour.</p>` : null}
      ${st.competitions.length === 0 ? html`<div class="card"><p class="h2">Aucune épreuve publiée</p></div>` : this.renderTabs(tab, focus, mine)}
      <p class="faint small" aria-live="polite">${st.saving ? 'Enregistrement des suivis…' : ''}</p>
      <p class="footer small"><a href="/aide">Aide : suivre, notifications, iPhone</a></p>
    </main>`;
  }

  /** Sélecteur d'épreuve (compétition entière). @param {Tab} tab @param {PublicCompetition | null} focus */
  renderPicker(tab, focus) {
    const all = ALL_TABS.includes(tab);
    return html`<label class="field"><span>Épreuve</span>
      <select value=${focus ? focus.slug : ''} onChange=${(/** @type {any} */ ev) => this.setState({ sel: ev.currentTarget.value || null, club: null })}>
        ${all ? html`<option value="">Toutes les épreuves</option>` : null}
        ${this.state.competitions.map((c) => html`<option value=${c.slug} key=${c.slug}>${c.title}${c.closed ? ' (clôturée)' : ''}</option>`)}
      </select></label>`;
  }

  /** @param {Tab} tab @param {PublicCompetition | null} focus @param {Set<string>} mine */
  renderTabs(tab, focus, mine) {
    const shown = this.shown(focus);
    const teams = !!focus && focus.kind === 'equipes';
    /** @type {[Tab, string][]} */
    const tabs = [['suivis', 'Mes suivis'], ['poules', 'Poules'], ['tableau', 'Tableau'], ['participants', teams ? 'Équipes' : 'Tireurs'],
      ['arbitres', 'Arbitres'], ['actu', 'Actualité']];
    const count = mine.size;
    let panel;
    if (tab === 'suivis') panel = this.renderMine(shown);
    else if (tab === 'actu') panel = this.renderNews(focus, mine);
    else if (!shown[0]) panel = null;
    else if (tab === 'poules') panel = this.renderPools(shown[0], mine);
    else if (tab === 'tableau') panel = this.renderBrackets(shown[0], mine);
    else if (tab === 'participants') panel = this.renderParticipants(shown[0], mine);
    else panel = this.renderReferees(shown[0]);
    return html`
      <nav class="tabs" role="tablist" aria-label="Sections">
        ${tabs.map(([id, label]) => html`<button type="button" role="tab" id=${'tab-' + id} aria-selected=${tab === id ? 'true' : 'false'}
          aria-controls="panel" class="tab" onClick=${() => this.selectTab(id)}>${label}${id === 'suivis' && count ? html` <span class="count">${count}</span>` : null}</button>`)}
      </nav>
      <section id="panel" role="tabpanel" aria-labelledby=${'tab-' + tab} class="stack">${panel}</section>`;
  }

  /** Annonces de l'organisateur : la plus récente en entier, les précédentes repliées. */
  renderAnnouncements() {
    const [last, ...older] = this.state.announcements;
    if (!last) return null;
    /** @param {Announcement} a */
    const item = (a) => html`<p class="faint small">${stampText(a.createdAt)}</p><p class="h3">${a.title}</p><p class="prewrap">${a.body}</p>`;
    return html`<section class="announce stack-tight" aria-label="Annonce de l’organisateur">
      ${item(last)}
      ${older.length ? html`<details><summary class="small">Annonces précédentes (${older.length})</summary>
        <ul class="plain">${older.map((a) => html`<li key=${a.id} class="news">${item(a)}</li>`)}</ul></details>` : null}
    </section>`;
  }

  renderPush() {
    const st = this.state;
    if (!st.pushKey || st.push === null || st.push === 'unsupported') return null;
    const msg = st.pushMsg ? html`<p class="small" role="status">${st.pushMsg}</p>` : null;
    if (st.push === 'install') {
      return html`<div class="card stack-tight">
        <p class="h3">Notifications sur iPhone ou iPad</p>
        <p class="small">Ajouter d’abord ce site à l’écran d’accueil : bouton Partager, puis « Sur l’écran d’accueil ».
          Rouvrir ensuite la page depuis la nouvelle icône, choisir les tireurs ou arbitres à suivre et activer les notifications.
          <a class="linkbtn" href="/aide#iphone">Détails</a></p>
      </div>`;
    }
    if (st.push === 'denied') {
      return html`<div class="card"><p class="small">Notifications bloquées pour ce site : les autoriser dans les réglages du navigateur, puis recharger la page.</p></div>`;
    }
    if (st.push === 'on') {
      return html`<div class="card stack-tight">
        <p class="small"><strong>Notifications activées</strong> sur cet appareil pour les tireurs, équipes, clubs et arbitres suivis.</p>
        <div class="row-btns">
          <button type="button" class="btn btn-small btn-ghost" disabled=${st.pushBusy} onClick=${() => this.pushAction(testPush)}>Envoyer une notification de test</button>
          <button type="button" class="btn btn-small btn-ghost" disabled=${st.pushBusy} onClick=${() => this.pushAction(disablePush)}>Désactiver</button>
        </div>${msg}
      </div>`;
    }
    const key = st.pushKey;
    return html`<div class="card stack-tight">
      <p class="small">Recevoir une notification pour les poules, les matchs, les résultats et les affectations d’arbitres suivis.</p>
      <button type="button" class="btn btn-primary" disabled=${st.pushBusy} onClick=${() => this.pushAction(() => enablePush(key))}>Activer les notifications</button>
      ${msg}
    </div>`;
  }

  /** Mes suivis : matchs à venir et résultats des tireurs suivis, affectations des arbitres suivis, épreuve par épreuve. @param {Shown[]} shown */
  renderMine(shown) {
    const st = this.state;
    const clubs = st.followed.clubs;
    const refs = new Set(st.followed.referees);
    const clubLine = clubs.length ? html`<div class="chips" aria-label="Clubs suivis">${clubs.map((club) => html`<span class="chip" key=${club}>${club}
      <button type="button" class="chip-x" aria-label=${'Ne plus suivre ' + club}
        onClick=${() => this.setFollowed(toggleFollow(st.followed, 'clubs', club, false))}>×</button></span>`)}</div>` : null;
    const sections = shown.map((s) => {
      const fset = followedSet(s.idx, st.followed);
      const people = s.idx.list.filter((p) => fset.has(p.key));
      const referees = sortedReferees(s.view).filter((r) => refs.has(r.key));
      return { s, people, referees };
    }).filter((x) => x.people.length || x.referees.length);
    if (!sections.length) {
      return html`${clubLine}<p class="note">Aucun suivi ici.
        <button type="button" class="linkbtn" onClick=${() => this.selectTab('participants')}>Choisir des tireurs</button>
        ou <button type="button" class="linkbtn" onClick=${() => this.selectTab('arbitres')}>des arbitres</button></p>`;
    }
    const titled = shown.length > 1;
    return html`${clubLine}${sections.map(({ s, people, referees }) => html`<div class="stack" key=${s.comp.slug}>
      ${titled ? html`<h2 class="h2">${s.comp.title}</h2>` : null}
      ${people.length ? html`<ul class="stack plain">${sortForAgenda(s.view, people).map(({ p, s: sit }) => this.renderPerson(s, p, sit))}</ul>` : null}
      ${referees.length ? html`<ul class="stack plain">${referees.map((r) => {
        const duties = refereeDuties(s.view, s.idx, r.key).filter((d) => !d.done);
        return html`<li key=${r.key} class="card stack-tight">
          <div><p class="h3">Arbitre : ${refereeName(r)}</p>${r.club ? html`<p class="muted small">${r.club}</p>` : null}</div>
          ${duties.length ? this.dutyList(s, duties, true) : html`<p class="small muted">Aucune affectation à venir.</p>`}
        </li>`;
      })}</ul>` : null}
    </div>`)}`;
  }

  /** @param {Shown} s @param {Participant} p @param {ReturnType<typeof situation>} sit */
  renderPerson(s, p, sit) {
    const { view, idx } = s;
    const poolWhere = sit.pool ? whereWhen(sit.pool.piste, sit.pool.schedule, view.date) : '';
    const nextWhere = sit.next ? whereWhen(sit.next.match.piste, sit.next.match.schedule, view.date) : '';
    return html`<li key=${p.key} class="card stack-tight">
      <div><p class="h3">${p.name}</p>${p.clubs.length ? html`<p class="muted small">${p.clubs.join(', ')}</p>` : null}
        ${p.members.length ? html`<p class="faint small">${p.members.map(fencerName).join(', ')}</p>` : null}</div>
      ${sit.rank !== null ? html`<p><strong>Classement final : ${ordinal(sit.rank)}</strong></p>` : null}
      ${sit.next ? html`<p class="next">${sit.next.opponent !== null
        ? html`<strong>${sit.next.bracket.title}</strong> contre ${nameOf(idx, sit.next.opponent)}
            ${nextWhere ? html`<br /><span class="accent">${nextWhere}</span>` : null}`
        : html`<strong>${sit.next.bracket.title}</strong> : adversaire pas encore connu`}</p>` : null}
      ${sit.pool ? html`<p class="small">${sit.pool.title}${poolWhere ? ' · ' + poolWhere : ''}
        ${sit.row && sit.row.m ? ' — ' + sit.row.v + ' V / ' + (sit.row.m - sit.row.v) + ' D' : ''}
        ${sit.roundRank ? ' — ' + sit.roundRank.title.charAt(0).toLowerCase() + sit.roundRank.title.slice(1) + ' : ' + ordinal(sit.roundRank.rank) : ''}</p>` : null}
      ${sit.results.length ? html`<ul class="plain small">${sit.results.map((r, i) => html`<li key=${i}>${r.title} : ${r.won ? 'victoire' : 'défaite'} contre ${nameOf(idx, r.opponent)}
        ${r.score ? ' ' + r.score : ''}${r.issue ? ' (' + r.issue + ')' : ''}</li>`)}</ul>` : null}
    </li>`;
  }

  /** Affectations d'un arbitre. @param {Shown} s @param {import('./model.js').RefereeDuty[]} duties @param {boolean} highlight */
  dutyList(s, duties, highlight) {
    return html`<ul class="plain small duties">${duties.map((d) => {
      const where = d.done ? '' : whereWhen(d.piste, d.schedule, s.view.date);
      return html`<li key=${d.key} class=${d.done ? 'faint' : ''}>${d.title}${d.roleText ? ' (' + d.roleText + ')' : ''}${d.done ? ' — terminé' : ''}
        ${where ? html`${highlight ? html`<br />` : ' · '}<span class="accent">${where}</span>` : null}</li>`;
    })}</ul>`;
  }

  /** @param {Shown} s @param {Set<string>} mine */
  renderParticipants(s, mine) {
    const st = this.state;
    const { view, idx } = s;
    const clubs = clubList(idx);
    const shown = filterParticipants(idx.list, st.query, st.club);
    const viaClub = followedSet(idx, { participants: [], clubs: st.followed.clubs, referees: [] });
    const direct = new Set(st.followed.participants);
    const teams = view.kind === 'equipes';
    return html`
      <div class="filters">
        <label class="field"><span>Rechercher</span>
          <input type="search" placeholder=${teams ? 'Équipe, tireur ou club' : 'Nom ou club'} value=${st.query}
            onInput=${(/** @type {any} */ ev) => this.setState({ query: ev.currentTarget.value })} /></label>
        ${clubs.length ? html`<label class="field"><span>Club</span>
          <select value=${st.club ?? ''} onChange=${(/** @type {any} */ ev) => this.setState({ club: ev.currentTarget.value || null })}>
            <option value="">Tous les clubs</option>
            ${clubs.map((c) => html`<option value=${c.name} key=${c.name}>${c.name} (${c.count})</option>`)}
          </select></label>` : null}
      </div>
      ${st.club ? html`<label class="followrow card">
        <input type="checkbox" checked=${st.followed.clubs.includes(st.club)}
          onChange=${(/** @type {Event} */ ev) => st.club && this.setFollowed(toggleFollow(st.followed, 'clubs', st.club, checked(ev)))} />
        <span><strong>Suivre tout le club</strong><br /><span class="muted small">${st.club}, dans toutes les épreuves de la compétition, y compris les inscrits ajoutés plus tard (sans ses arbitres)</span></span>
      </label>` : null}
      <p class="faint small">${shown.length} ${teams ? (shown.length > 1 ? 'équipes' : 'équipe') : (shown.length > 1 ? 'tireurs' : 'tireur')}</p>
      <ul class="plain list">${shown.map((p) => {
        const club = viaClub.has(p.key) && !direct.has(p.key);
        return html`<li key=${p.key}><label class=${'followrow' + (mine.has(p.key) ? ' mine' : '')}>
          <input type="checkbox" checked=${mine.has(p.key)} disabled=${club}
            onChange=${(/** @type {Event} */ ev) => this.setFollowed(toggleFollow(st.followed, 'participants', p.key, checked(ev)))} />
          <span><span class="pname">${p.name}</span>
            ${p.clubs.length ? html`<br /><span class="muted small">${p.clubs.join(', ')}</span>` : null}
            ${club ? html`<br /><span class="faint small">suivi avec le club</span>` : null}
            ${p.members.length ? html`<br /><span class="faint small">${p.members.map(fencerName).join(', ')}</span>` : null}</span>
        </label></li>`;
      })}</ul>`;
  }

  /** Arbitres de l'épreuve : case suivre et affectations. @param {Shown} s */
  renderReferees(s) {
    const st = this.state;
    const followed = new Set(st.followed.referees);
    const q = fold(st.query.trim());
    const list = sortedReferees(s.view).filter((r) => !q || [refereeName(r), r.club || ''].some((x) => fold(x).includes(q)));
    if (!s.view.referees.length) return html`<p class="note">Aucun arbitre publié pour cette épreuve.</p>`;
    return html`
      <div class="filters">
        <label class="field"><span>Rechercher</span>
          <input type="search" placeholder="Nom ou club" value=${st.query}
            onInput=${(/** @type {any} */ ev) => this.setState({ query: ev.currentTarget.value })} /></label>
      </div>
      <p class="faint small">${list.length} ${list.length > 1 ? 'arbitres' : 'arbitre'}</p>
      <ul class="plain list">${list.map((r) => {
        const on = followed.has(r.key);
        const duties = refereeDuties(s.view, s.idx, r.key);
        return html`<li key=${r.key}><label class=${'followrow' + (on ? ' mine' : '')}>
          <input type="checkbox" checked=${on}
            onChange=${(/** @type {Event} */ ev) => this.setFollowed(toggleFollow(st.followed, 'referees', r.key, checked(ev)))} />
          <span><span class="pname">${refereeName(r)}</span>
            ${r.club ? html`<br /><span class="muted small">${r.club}</span>` : null}
            ${duties.length ? this.dutyList(s, duties, false) : html`<br /><span class="faint small">Pas encore d’affectation</span>`}</span>
        </label></li>`;
      })}</ul>`;
  }

  /** @param {Shown} s @param {Set<string>} mine */
  renderPools(s, mine) {
    const { view, idx } = s;
    if (!view.pools.length) return html`<p class="note">Pas encore de poules.</p>`;
    const rounds = [...new Set(view.pools.map((p) => p.round))].sort((a, b) => a - b);
    const multi = rounds.length > 1;
    return rounds.map((round) => {
      const ranking = view.roundRankings.find((r) => r.round === round);
      return html`<div class="stack" key=${round}>
        ${multi ? html`<h2 class="h2">Tour ${round}</h2>` : null}
        ${view.pools.filter((p) => p.round === round).map((pool) => {
          const done = pool.matches.filter((m) => m.winner !== null).length;
          const where = whereWhen(pool.piste, pool.schedule, view.date);
          const refs = refereesText(view, pool.referees);
          return html`<div class="card stack-tight" key=${pool.key}>
            <p class="h3">Poule ${pool.number}${where ? html` <span class="muted small">· ${where}</span>` : null}</p>
            ${refs ? html`<p class="small muted">${pool.referees.length > 1 ? 'Arbitres' : 'Arbitre'} : ${refs}</p>` : null}
            <table class="tbl">
              <caption class="sr-only">Poule ${pool.number}</caption>
              <thead><tr><th scope="col">Nom</th><th scope="col" class="num"><abbr title="Victoires / matchs">V/M</abbr></th>
                <th scope="col" class="num"><abbr title="Touches données moins reçues">Ind.</abbr></th></tr></thead>
              <tbody>${poolTable(pool).map((r) => html`<tr key=${r.key} class=${mine.has(r.key) ? 'mine' : ''}>
                <th scope="row">${nameOf(idx, r.key)}</th><td class="num">${r.v}/${r.m}</td>
                <td class="num">${r.m ? (r.td - r.tr > 0 ? '+' : '') + (r.td - r.tr) : ''}</td></tr>`)}</tbody>
            </table>
            ${pool.matches.length ? html`<details><summary>Matchs (${done}/${pool.matches.length} finis)</summary>
              <ul class="plain small matches">${pool.matches.map((m) => this.matchLine(s, m, mine))}</ul></details>` : null}
          </div>`;
        })}
        ${ranking && ranking.rows.length ? this.renderRanking(s, ranking, mine) : null}
      </div>`;
    });
  }

  /** Classement d'un tour de poules (calculé par l'API). @param {Shown} s @param {import('./model.js').RoundRanking} ranking @param {Set<string>} mine */
  renderRanking(s, ranking, mine) {
    const title = ranking.title;
    return html`<details class="card" open>
      <summary class="h3">${title}</summary>
      <table class="tbl">
        <caption class="sr-only">${title}</caption>
        <thead><tr><th scope="col" class="num">Rang</th><th scope="col">Nom</th><th scope="col" class="num"><abbr title="Victoires / matchs">V/M</abbr></th>
          <th scope="col" class="num"><abbr title="Touches données moins reçues">Ind.</abbr></th><th scope="col" class="num"><abbr title="Touches données">TD</abbr></th></tr></thead>
        <tbody>${ranking.rows.map((r) => {
          const p = s.idx.byKey.get(r.participant);
          return html`<tr key=${r.participant} class=${mine.has(r.participant) ? 'mine' : ''}>
            <td class="num">${r.rank !== null ? r.rank : ''}</td>
            <th scope="row">${nameOf(s.idx, r.participant)}${p && p.clubs.length ? html`<br /><span class="muted small">${p.clubs.join(', ')}</span>` : null}</th>
            <td class="num">${r.wins}/${r.bouts}</td><td class="num">${r.bouts ? (r.index > 0 ? '+' : '') + r.index : ''}</td><td class="num">${r.touchesGiven}</td></tr>`;
        })}</tbody>
      </table>
    </details>`;
  }

  /** @param {Shown} s @param {Set<string>} mine */
  renderBrackets(s, mine) {
    const { view, idx } = s;
    const ranking = view.finalRanking;
    const open = currentBracketKey(view.brackets);
    const all = suites(view.brackets);
    const rank = ranking.length ? html`<details class="card" open>
      <summary class="h3">Classement final</summary>
      <ol class="plain small ranking">${ranking.map((r) => html`<li key=${r.participant} class=${mine.has(r.participant) ? 'mine' : ''}>
        <span class="num">${ordinal(r.rank)}</span> ${nameOf(idx, r.participant)}</li>`)}</ol>
    </details>` : null;
    if (!view.brackets.length) return html`${rank}<p class="note">Pas encore de tableau.</p>`;
    return html`${rank}${all.map((su) => html`<div class="stack" key=${su.id}>
      ${all.length > 1 && su.title ? html`<h2 class="h2">${su.title}</h2>` : null}
      ${su.brackets.map((b) => {
        const real = b.matches.filter((m) => m.sides[0].participant !== null || m.sides[1].participant !== null);
        const done = real.filter((m) => m.winner !== null && m.sides[0].participant !== null && m.sides[1].participant !== null).length;
        return html`<details class="card" key=${b.key} open=${b.key === open}>
          <summary class="h3">${b.title} <span class="muted small">(${done} ${done > 1 ? 'matchs finis' : 'match fini'})</span></summary>
          ${real.length ? html`<ul class="plain small matches">${real.map((m) => this.matchLine(s, m, mine))}</ul>`
            : html`<p class="note">Matchs pas encore connus.</p>`}
        </details>`;
      })}
    </div>`)}`;
  }

  /** Match : deux côtés, scores, vainqueur en gras ; à venir : lieu, horaire et arbitres. @param {Shown} s @param {Match} m @param {Set<string>} mine */
  matchLine(s, m, mine) {
    const { view, idx } = s;
    const [a, b] = m.sides;
    const involved = (a.participant !== null && mine.has(a.participant)) || (b.participant !== null && mine.has(b.participant))
      || m.referees.some((r) => mine.has(r.referee));
    /** @param {import('./model.js').Side} side */
    const show = (side) => {
      if (side.participant === null) return html`<span class="faint">${m.winner !== null ? 'exempt' : 'à déterminer'}</span>`;
      const name = nameOf(idx, side.participant);
      return m.winner === side.participant ? html`<strong>${name}</strong>` : html`<span>${name}</span>`;
    };
    const both = a.participant !== null && b.participant !== null;
    const where = m.winner === null ? whereWhen(m.piste, m.schedule, view.date) : '';
    const refs = m.winner === null ? refereesText(view, m.referees) : '';
    const score = both && m.winner !== null ? scoreFrom(m, 0) : '';
    const issue = both && m.winner !== null ? m.issue || '' : '';
    return html`<li key=${m.key} class=${involved ? 'mine' : ''}>
      ${show(a)} <span class="score">${score || '–'}</span> ${show(b)}${issue ? html` <span class="faint">(${issue})</span>` : null}
      ${where ? html`<br /><span class="accent">${where}</span>` : null}
      ${refs ? html`<br /><span class="muted">Arbitrage : ${refs}</span>` : null}
    </li>`;
  }

  /**
   * Fil d'actualité du périmètre (épreuve choisie ou toutes). L'API donne les RECENT_EVENTS plus récents de chaque épreuve ;
   * toutes épreuves confondues, seuls les RECENT_EVENTS plus récents sont affichés.
   * @param {PublicCompetition | null} focus @param {Set<string>} mine
   */
  renderNews(focus, mine) {
    const titled = this.state.scope === 'meet' && !focus;
    const events = focus && this.state.scope === 'meet' ? this.state.events.filter((e) => e.competition && e.competition.slug === focus.slug)
      : this.state.events.slice(0, RECENT_EVENTS);
    if (!events.length) return html`<p class="note">Aucune actualité pour l’instant.</p>`;
    return html`<ul class="plain stack-tight">${events.map((e, i) => {
      const concerned = e.participants.some((k) => mine.has(k));
      return html`<li key=${i} class=${'news' + (concerned ? ' mine' : '')}>
        <p class="faint small">${stampText(e.createdAt)}${titled && e.competition ? ' · ' + e.competition.title : ''}${concerned ? ' · suivi' : ''}</p>
        <p><strong>${e.title}</strong><br />${e.body}</p>
      </li>`;
    })}</ul>`;
  }
}
