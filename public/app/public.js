// @ts-check
// Page publique d'une compétition (/c/<slug>) : suivre des tireurs, des équipes ou des clubs, notifications, poules, tableaux, actualité.
import { Component, html } from '../vendor/htm-preact-3.1.1.js';
import { ApiError, api, errorText } from './api.js';
import {
  clubList, currentBracketKey, describe, filterParticipants, fencerName, followedSet, indexParticipants, nameOf,
  ordinal, poolTable, sameFollowed, scoreFrom, situation, sortForAgenda, stampText, suites, toggleFollow, whereWhen,
} from './model.js';
import { disablePush, enablePush, pushSupported, syncPush, testPush } from './push.js';

/**
 * @typedef {import('./model.js').Snapshot} Snapshot
 * @typedef {import('./model.js').Followed} Followed
 * @typedef {import('./model.js').Participant} Participant
 * @typedef {import('./model.js').ParticipantIndex} ParticipantIndex
 * @typedef {import('./model.js').Match} Match
 * @typedef {{ type: string, title: string, body: string, participants: string[], createdAt: string }} PublicEvent
 * @typedef {'suivis' | 'participants' | 'poules' | 'tableau' | 'actu'} Tab
 */

export const MAX_FOLLOWS = 200;   // limite de l'API (participants + clubs)
export const SAVE_DELAY = 600;    // ms : plusieurs cases cochées d'affilée partent en une requête
const REFRESH_EVERY = 60_000;     // ms, page visible

/** @type {Tab[]} */
const TABS = ['suivis', 'participants', 'poules', 'tableau', 'actu'];

/** Onglet demandé par l'adresse (#poules…), sinon null. @param {string} hash @returns {Tab | null} */
export function tabFromHash(hash) {
  const t = /** @type {Tab} */ (hash.replace(/^#/, ''));
  return TABS.includes(t) ? t : null;
}

/** Slug d'une adresse /c/<slug>, sinon null. @param {string} pathname */
export function slugFromPath(pathname) {
  const m = /^\/c\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try { return decodeURIComponent(m[1] || ''); } catch { return null; }
}

/** @param {Event} ev */
const checked = (ev) => /** @type {HTMLInputElement} */ (ev.currentTarget).checked;

export class PublicPage extends Component {
  constructor(/** @type {{ slug: string }} */ props) {
    super(props);
    this.state = {
      /** @type {'loading' | 'notfound' | 'error' | 'ready'} */ status: 'loading',
      /** @type {string | null} */ loadError: null,
      /** @type {import('./model.js').PublicCompetition | null} */ competition: null,
      /** @type {Snapshot | null} */ view: null,
      /** @type {PublicEvent[]} */ events: [],
      /** Suivis affichés (état optimiste). @type {Followed} */ followed: { participants: [], clubs: [] },
      /** Derniers suivis confirmés par le serveur. @type {Followed} */ saved: { participants: [], clubs: [] },
      saving: false,
      /** @type {string | null} */ saveError: null,
      /** @type {string | null} */ pushKey: null,
      /** @type {import('./push.js').PushState | null} */ push: null,
      pushBusy: false,
      /** @type {string | null} */ pushMsg: null,
      /** @type {Tab | null} */ tab: tabFromHash(typeof location === 'undefined' ? '' : location.hash),
      query: '',
      /** @type {string | null} */ club: null,
    };
    /** @type {ReturnType<typeof setTimeout> | null} */ this.saveTimer = null;
    /** @type {ReturnType<typeof setInterval> | null} */ this.refreshTimer = null;
    this.inFlight = false;
    this.dirty = false;
    this.pushStarted = false;
    /** @type {Snapshot | null} */ this.idxView = null;
    /** @type {ParticipantIndex} */ this.idxCache = { list: [], byKey: new Map() };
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

  /** Index des participants, recalculé seulement quand la compétition change. */
  get idx() {
    if (this.state.view !== this.idxView) {
      this.idxView = this.state.view;
      this.idxCache = this.state.view ? indexParticipants(this.state.view) : { list: [], byKey: new Map() };
    }
    return this.idxCache;
  }

  async load() {
    try {
      const r = await api.competition(this.props.slug);
      if (r.competition && r.competition.title) document.title = r.competition.title + ' – Mise en garde';
      this.setState((/** @type {any} */ s) => {
        // Modifications locales pas encore enregistrées : gardées telles quelles.
        const untouched = !this.inFlight && !this.saveTimer && sameFollowed(s.followed, s.saved);
        return {
          status: 'ready', loadError: null, competition: r.competition, view: r.view, events: r.events || [],
          pushKey: r.push ? r.push.publicKey : null,
          saved: untouched ? r.followed : s.saved,
          followed: untouched ? r.followed : s.followed,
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
    if (next.participants.length + next.clubs.length > MAX_FOLLOWS) {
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
      const r = await api.putFollows(this.props.slug, sent);
      this.setState((/** @type {any} */ s) => ({ saved: r.followed, followed: sameFollowed(s.followed, sent) ? r.followed : s.followed }));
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

  render() {
    const st = this.state;
    if (st.status === 'loading') return html`<main class="page"><p class="note" role="status">Chargement…</p></main>`;
    if (st.status === 'notfound') {
      return html`<main class="page"><h1 class="h1">Compétition introuvable</h1><p class="muted">Vérifier le lien reçu.</p></main>`;
    }
    if (st.status === 'error' || !st.competition) {
      return html`<main class="page"><h1 class="h1">Mise en garde</h1><p class="alert" role="alert">${st.loadError}</p>
        <button type="button" class="btn" onClick=${() => this.load()}>Réessayer</button></main>`;
    }
    const c = st.competition;
    const sub = describe(c);
    return html`<main class="page">
      <header class="stack-tight">
        <h1 class="h1">${c.title}</h1>
        ${sub ? html`<p class="muted">${sub}</p>` : null}
        ${c.importedAt ? html`<p class="faint small">Mis à jour : ${stampText(c.importedAt)}</p>` : null}
      </header>
      ${c.closed ? html`<p class="banner" role="status">Compétition clôturée : plus aucune mise à jour.</p>` : null}
      ${st.loadError ? html`<p class="alert small" role="alert">${st.loadError}</p>` : null}
      ${st.view ? this.renderBody(st.view) : html`<div class="card"><p class="h2">Compétition pas encore publiée</p>
        <p class="muted">La liste des tireurs apparaîtra ici dès sa publication par l’organisateur.</p></div>`}
    </main>`;
  }

  /** @param {Snapshot} view */
  renderBody(view) {
    const st = this.state;
    const idx = this.idx;
    const mine = followedSet(idx, st.followed);
    const tab = st.tab || (mine.size ? 'suivis' : 'participants');
    const teams = view.kind === 'equipes';
    /** @type {[Tab, string][]} */
    const tabs = [['suivis', teams ? 'Mes équipes' : 'Mes tireurs'], ['participants', teams ? 'Équipes' : 'Tireurs'],
      ['poules', 'Poules'], ['tableau', 'Tableau'], ['actu', 'Actualité']];
    let panel;
    if (tab === 'suivis') panel = this.renderMine(view, mine);
    else if (tab === 'participants') panel = this.renderParticipants(view, mine);
    else if (tab === 'poules') panel = this.renderPools(view, mine);
    else if (tab === 'tableau') panel = this.renderBrackets(view, mine);
    else panel = this.renderNews(mine);
    return html`
      ${this.renderPush()}
      ${st.saveError ? html`<p class="alert" role="alert">${st.saveError}
        <button type="button" class="linkbtn" onClick=${() => this.save()}>Réessayer</button></p>` : null}
      <nav class="tabs" role="tablist" aria-label="Sections">
        ${tabs.map(([id, label]) => html`<button type="button" role="tab" id=${'tab-' + id} aria-selected=${tab === id ? 'true' : 'false'}
          aria-controls="panel" class="tab" onClick=${() => this.selectTab(id)}>${label}${id === 'suivis' && mine.size ? html` <span class="count">${mine.size}</span>` : null}</button>`)}
      </nav>
      <section id="panel" role="tabpanel" aria-labelledby=${'tab-' + tab} class="stack">${panel}</section>
      <p class="faint small" aria-live="polite">${st.saving ? 'Enregistrement des suivis…' : ''}</p>`;
  }

  renderPush() {
    const st = this.state;
    if (!st.pushKey || st.push === null || st.push === 'unsupported') return null;
    const msg = st.pushMsg ? html`<p class="small" role="status">${st.pushMsg}</p>` : null;
    if (st.push === 'install') {
      return html`<div class="card stack-tight">
        <p class="h3">Notifications sur iPhone ou iPad</p>
        <p class="small">Ajouter d’abord ce site à l’écran d’accueil : bouton Partager, puis « Sur l’écran d’accueil ».
          Rouvrir ensuite la page depuis la nouvelle icône, choisir les tireurs à suivre et activer les notifications.</p>
      </div>`;
    }
    if (st.push === 'denied') {
      return html`<div class="card"><p class="small">Notifications bloquées pour ce site : les autoriser dans les réglages du navigateur, puis recharger la page.</p></div>`;
    }
    if (st.push === 'on') {
      return html`<div class="card stack-tight">
        <p class="small"><strong>Notifications activées</strong> sur cet appareil pour les tireurs, équipes et clubs suivis.</p>
        <div class="row-btns">
          <button type="button" class="btn btn-small btn-ghost" disabled=${st.pushBusy} onClick=${() => this.pushAction(testPush)}>Envoyer une notification de test</button>
          <button type="button" class="btn btn-small btn-ghost" disabled=${st.pushBusy} onClick=${() => this.pushAction(disablePush)}>Désactiver</button>
        </div>${msg}
      </div>`;
    }
    const key = st.pushKey;
    return html`<div class="card stack-tight">
      <p class="small">Recevoir une notification pour les poules, les matchs et les résultats des tireurs suivis.</p>
      <button type="button" class="btn btn-primary" disabled=${st.pushBusy} onClick=${() => this.pushAction(() => enablePush(key))}>Activer les notifications</button>
      ${msg}
    </div>`;
  }

  /** @param {Snapshot} view @param {Set<string>} mine */
  renderMine(view, mine) {
    const idx = this.idx;
    const st = this.state;
    const clubs = st.followed.clubs;
    const list = idx.list.filter((p) => mine.has(p.key));
    const clubLine = clubs.length ? html`<div class="chips" aria-label="Clubs suivis">${clubs.map((club) => html`<span class="chip" key=${club}>${club}
      <button type="button" class="chip-x" aria-label=${'Ne plus suivre ' + club}
        onClick=${() => this.setFollowed(toggleFollow(st.followed, 'clubs', club, false))}>×</button></span>`)}</div>` : null;
    if (!list.length) {
      return html`${clubLine}<p class="note">${view.kind === 'equipes' ? 'Aucune équipe suivie' : 'Aucun tireur suivi'}.
        <button type="button" class="linkbtn" onClick=${() => this.selectTab('participants')}>Choisir dans la liste</button></p>`;
    }
    return html`${clubLine}<ul class="stack plain">${sortForAgenda(view, list).map(({ p, s }) => html`<li key=${p.key} class="card stack-tight">
      <div><p class="h3">${p.name}</p>${p.clubs.length ? html`<p class="muted small">${p.clubs.join(', ')}</p>` : null}
        ${p.members.length ? html`<p class="faint small">${p.members.map(fencerName).join(', ')}</p>` : null}</div>
      ${s.rank !== null ? html`<p><strong>Classement final : ${ordinal(s.rank)}</strong></p>` : null}
      ${s.next ? html`<p class="next">${s.next.opponent !== null
        ? html`<strong>${s.next.bracket.title}</strong> contre ${nameOf(idx, s.next.opponent)}
            ${whereWhen(s.next.match.piste, s.next.match.schedule, view.date) ? html`<br /><span class="accent">${whereWhen(s.next.match.piste, s.next.match.schedule, view.date)}</span>` : null}`
        : html`<strong>${s.next.bracket.title}</strong> : adversaire pas encore connu`}</p>` : null}
      ${s.pool ? html`<p class="small">Poule ${s.pool.number}${whereWhen(s.pool.piste, s.pool.schedule, view.date) ? ' · ' + whereWhen(s.pool.piste, s.pool.schedule, view.date) : ''}
        ${s.row && s.row.m ? ' — ' + s.row.v + ' V / ' + (s.row.m - s.row.v) + ' D' : ''}
        ${s.roundResult && s.roundResult.status ? ' — ' + [s.roundResult.rank ? 'classé ' + ordinal(s.roundResult.rank) : '', s.roundResult.statusText || ''].filter(Boolean).join(', ') : ''}</p>` : null}
      ${s.results.length ? html`<ul class="plain small">${s.results.map((r, i) => html`<li key=${i}>${r.title} : ${r.won ? 'victoire' : 'défaite'} contre ${nameOf(idx, r.opponent)}
        ${r.score ? ' ' + r.score : ''}${r.issue ? ' (' + r.issue + ')' : ''}</li>`)}</ul>` : null}
    </li>`)}</ul>`;
  }

  /** @param {Snapshot} view @param {Set<string>} mine */
  renderParticipants(view, mine) {
    const st = this.state;
    const idx = this.idx;
    const clubs = clubList(idx);
    const shown = filterParticipants(idx.list, st.query, st.club);
    const viaClub = new Set(followedSet(idx, { participants: [], clubs: st.followed.clubs }));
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
        <span><strong>Suivre tout le club</strong><br /><span class="muted small">${st.club}, y compris les inscrits ajoutés plus tard</span></span>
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

  /** @param {Snapshot} view @param {Set<string>} mine */
  renderPools(view, mine) {
    const idx = this.idx;
    if (!view.pools.length) return html`<p class="note">Pas encore de poules.</p>`;
    const rounds = [...new Set(view.pools.map((p) => p.round))].sort((a, b) => a - b);
    return rounds.map((round) => html`<div class="stack" key=${round}>
      ${rounds.length > 1 ? html`<h2 class="h2">Tour ${round}</h2>` : null}
      ${view.pools.filter((p) => p.round === round).map((pool) => {
        const results = new Map(view.roundResults.filter((r) => r.round === round).map((r) => [r.participant, r]));
        const done = pool.matches.filter((m) => m.winner !== null).length;
        const where = whereWhen(pool.piste, pool.schedule, view.date);
        return html`<div class="card stack-tight" key=${pool.key}>
          <p class="h3">Poule ${pool.number}${where ? html` <span class="muted small">· ${where}</span>` : null}</p>
          <table class="tbl">
            <caption class="sr-only">Poule ${pool.number}</caption>
            <thead><tr><th scope="col">Nom</th><th scope="col" class="num"><abbr title="Victoires / matchs">V/M</abbr></th>
              <th scope="col" class="num"><abbr title="Touches données moins reçues">Ind.</abbr></th><th scope="col" class="num">Rang</th></tr></thead>
            <tbody>${poolTable(pool).map((r) => {
              const rr = results.get(r.key);
              return html`<tr key=${r.key} class=${mine.has(r.key) ? 'mine' : ''}>
                <th scope="row">${nameOf(idx, r.key)}</th><td class="num">${r.v}/${r.m}</td><td class="num">${r.m ? (r.td - r.tr > 0 ? '+' : '') + (r.td - r.tr) : ''}</td>
                <td class="num">${rr && rr.rank ? rr.rank : ''}${rr && rr.status ? html` <span class="faint" title=${rr.statusText || ''}>${rr.status}</span>` : null}</td></tr>`;
            })}</tbody>
          </table>
          ${pool.matches.length ? html`<details><summary>Matchs (${done}/${pool.matches.length} finis)</summary>
            <ul class="plain small matches">${pool.matches.map((m) => this.matchLine(m, mine, view.date))}</ul></details>` : null}
        </div>`;
      })}
    </div>`);
  }

  /** @param {Snapshot} view @param {Set<string>} mine */
  renderBrackets(view, mine) {
    const idx = this.idx;
    const ranking = view.finalRanking;
    const open = currentBracketKey(view.brackets);
    const all = suites(view.brackets);
    const rank = ranking.length ? html`<details class="card" open>
      <summary class="h3">Classement final</summary>
      <ol class="plain small ranking">${ranking.map((r) => html`<li key=${r.participant} class=${mine.has(r.participant) ? 'mine' : ''}>
        <span class="num">${ordinal(r.rank)}</span> ${nameOf(idx, r.participant)}</li>`)}</ol>
    </details>` : null;
    if (!view.brackets.length) return html`${rank}<p class="note">Pas encore de tableau.</p>`;
    return html`${rank}${all.map((s) => html`<div class="stack" key=${s.id}>
      ${all.length > 1 && s.title ? html`<h2 class="h2">${s.title}</h2>` : null}
      ${s.brackets.map((b) => {
        const real = b.matches.filter((m) => m.sides[0].participant !== null || m.sides[1].participant !== null);
        const done = real.filter((m) => m.winner !== null && m.sides[0].participant !== null && m.sides[1].participant !== null).length;
        return html`<details class="card" key=${b.key} open=${b.key === open}>
          <summary class="h3">${b.title} <span class="muted small">(${done} ${done > 1 ? 'matchs finis' : 'match fini'})</span></summary>
          ${real.length ? html`<ul class="plain small matches">${real.map((m) => this.matchLine(m, mine, view.date))}</ul>`
            : html`<p class="note">Matchs pas encore connus.</p>`}
        </details>`;
      })}
    </div>`)}`;
  }

  /** Match : deux côtés, scores, vainqueur en gras ; à venir : lieu et horaire. @param {Match} m @param {Set<string>} mine @param {string | null} [day] */
  matchLine(m, mine, day) {
    const idx = this.idx;
    const [a, b] = m.sides;
    const involved = (a.participant !== null && mine.has(a.participant)) || (b.participant !== null && mine.has(b.participant));
    /** @param {import('./model.js').Side} s */
    const side = (s) => {
      if (s.participant === null) return html`<span class="faint">${m.winner !== null ? 'exempt' : 'à déterminer'}</span>`;
      const name = nameOf(idx, s.participant);
      return m.winner === s.participant ? html`<strong>${name}</strong>` : html`<span>${name}</span>`;
    };
    const both = a.participant !== null && b.participant !== null;
    const where = m.winner === null ? whereWhen(m.piste, m.schedule, day) : '';
    const score = both && m.winner !== null ? scoreFrom(m, 0) : '';
    const issue = both && m.winner !== null ? m.issue || '' : '';
    return html`<li key=${m.key} class=${involved ? 'mine' : ''}>
      ${side(a)} <span class="score">${score || '–'}</span> ${side(b)}${issue ? html` <span class="faint">(${issue})</span>` : null}
      ${where ? html`<br /><span class="accent">${where}</span>` : null}
    </li>`;
  }

  /** @param {Set<string>} mine */
  renderNews(mine) {
    const events = this.state.events;
    if (!events.length) return html`<p class="note">Aucune actualité pour l’instant.</p>`;
    return html`<ul class="plain stack-tight">${events.map((e, i) => {
      const concerned = e.participants.some((k) => mine.has(k));
      return html`<li key=${i} class=${'news' + (concerned ? ' mine' : '')}>
        <p class="faint small">${stampText(e.createdAt)}${concerned ? ' · suivi' : ''}</p>
        <p><strong>${e.title}</strong><br />${e.body}</p>
      </li>`;
    })}</ul>`;
  }
}
