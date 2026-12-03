import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SB, SB_KEY, sfetch } from '../api'
import { toast } from '../ui'
import { usePref } from '../prefs'

// Prospection auto — le prospecteur tourne sur un serveur loué, 24 h/24. Cette page ne parle qu'à Supabase :
//  • le bouton change la commande (« actif » / « pause ») que le serveur lit toutes les 5 s ;
//  • le serveur envoie son état, ses chiffres et son journal (lignes gardées 96 h) ;
//  • « Exporter » télécharge le journal complet pour l'audit.
const REST = SB + '/rest/v1'
const H = { apikey: SB_KEY, 'Content-Type': 'application/json' }
const get = async (q) => { const r = await sfetch(REST + q, { headers: H }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() }

const duree = (s) => { s = Math.max(0, Math.floor(s)); if (s < 60) return s + ' s'; const j = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return (j ? j + ' j ' : '') + (h ? h + ' h ' : '') + (!j ? m + ' min' : '') }
const ETATS = {
  en_cours: { l: 'En cours', t: 'ok', d: 'Le prospecteur cherche des annonceurs.' },
  pause: { l: 'En pause', t: 'mu', d: 'Il attend le bouton Démarrer.' },
  bloque: { l: 'Bloqué par Facebook', t: 'wa', d: 'Il change d\'adresse ou attend, puis reprend seul.' },
  attente: { l: 'En attente', t: 'wa', d: 'Coupure Internet ou API Claude : il reprend seul.' },
  demarrage: { l: 'Démarrage', t: 'ac', d: 'Ouverture de Chrome et chargement de la mémoire.' },
  arrete: { l: 'Serveur hors ligne', t: 'er', d: 'Aucun signe de vie depuis plus de 2 minutes.' },
}
const R_LEAD = /✅ LEAD|lead enregistré|📛 Annonceur|🏷 {0,2}Produit|📣 Pubs|📱 Numéro|🛒 Page produit|🌍 Pays/
const R_ALERTE = /⚠️|⛔|🛑|❌|🔑|📡|BIBLIOTHÈQUE MUETTE|Erreur|erreur imprévue/
const R_RECH = /🔍|annonceurs · |cartes de pub lues|recherche faite en|Aucune annonce/
const FILTRES = { tout: ['Tout', null], recherches: ['Recherches', R_RECH], leads: ['Leads', R_LEAD], alertes: ['Alertes', R_ALERTE], adresses: ['Adresses', /🔄|🌐|Proxy|proxy|⏸|▶/] }
const classe = (l) => (/✅ LEAD|lead enregistré/.test(l) ? 'ok' : /❌|🛑|⛔|Erreur|erreur imprévue|BIBLIOTHÈQUE MUETTE/.test(l) ? 'ko' : /⚠️|⏸|🔄|📡|🔑|⏳/.test(l) ? 'wa' : /🔍/.test(l) ? 'q' : /═|Prospecteur v|🌐|▶/.test(l) ? 'ti' : '')
const heureDe = (l) => (l.match(/^(\d\d:\d\d):\d\d/) || [])[1] || ''
const sansHeure = (l) => l.replace(/^\d\d:\d\d:\d\d\s+/, '').replace(/^[\s│├└─]+/, '')

function lireRecherche(l) {
  const m = l && l.match(/n° (\d+) · \[([A-Z]{2})\] « (.+?) »/)
  return m ? { n: m[1], pays: m[2], mot: m[3], h: heureDe(l) } : null
}
// Regroupe les lignes d'une fiche lead (✅ LEAD, puis Annonceur, Pays, Produit, Pubs, Numéro, Page produit)
function lireLeads(rows) {
  const out = []
  let cur = null
  for (const { id, ligne: l } of rows) {
    const t = sansHeure(l)
    const m = t.match(/✅ LEAD n° (\d+) · (\d\d\/\d\d \d\d:\d\d) · trouvé par la recherche « (.+?) » en ([A-Z]{2})/)
    if (m) { cur = { id, n: m[1], quand: m[2], mot: m[3], pays: m[4] }; out.push(cur); continue }
    if (!cur || id - cur.id > 14) continue
    let x
    if ((x = t.match(/📛 Annonceur\s*:\s*(.+?)\s{2,}\((.+)\)$/) || t.match(/📛 Annonceur\s*:\s*(.+)$/))) { cur.nom = x[1].trim(); if (x[2]) cur.page = x[2] }
    else if ((x = t.match(/🏷\s*Produit\s*:\s*"?(.+?)"?\s*(←.*)?$/))) cur.produit = x[1]
    else if ((x = t.match(/📣 Pubs\s*:\s*(.+)$/))) cur.pubs = x[1]
    else if ((x = t.match(/📱 Numéro\s*:\s*([^·]+)/))) cur.num = x[1].trim()
    else if ((x = t.match(/🛒 Page produit\s*:\s*(\S+)/))) cur.site = x[1]
  }
  return out.reverse()
}

export default function ProspectionAuto() {
  const [row, setRow] = useState(null), [lignes, setLignes] = useState([]), [leads, setLeads] = useState([]), [err, setErr] = useState(''), [occ, setOcc] = useState('')
  const [filtre, setFiltre] = useState('tout'), [q, setQ] = useState(''), [suivre, setSuivre] = useState(true), [, tic] = useState(0)
  const [vue, setVue] = usePref('pa_vue', 'leads')   // téléphone : un seul bloc à la fois (Leads, Alertes ou Journal)
  const dernier = useRef(0), vol = useRef(false), actif = useRef(true), logEl = useRef(null), majLeads = useRef(0)

  const chargerLeads = useCallback(async () => {
    try {
      const motifs = ['*LEAD n°*', '*Annonceur  :*', '*Produit    :*', '*Pubs       :*', '*Numéro     :*', '*Page produit :*']
      const or = '(' + motifs.map((m) => 'ligne.like.' + encodeURIComponent(m)).join(',') + ')'
      const rows = await get('/prospecteur_cloud_logs?select=id,ligne&order=id.desc&limit=240&or=' + or)
      if (actif.current) setLeads(lireLeads(rows.reverse()).slice(0, 12))
    } catch (_) {}
  }, [])
  const charger = useCallback(async () => {
    if (vol.current) return
    vol.current = true
    try {
      const [r] = await get('/prospecteur_cloud?id=eq.1&select=*')
      if (!actif.current) return
      setRow(r || null); setErr('')
      let part
      if (!dernier.current) part = (await get('/prospecteur_cloud_logs?select=id,ligne&order=id.desc&limit=600')).reverse()
      else part = await get('/prospecteur_cloud_logs?select=id,ligne&order=id.asc&limit=1000&id=gt.' + dernier.current)
      if (part.length && actif.current) {
        dernier.current = part[part.length - 1].id
        setLignes((l) => [...l, ...part.map((x) => x.ligne)].slice(-3000))
        if (part.some((x) => /✅ LEAD/.test(x.ligne)) || Date.now() - majLeads.current > 60000) { majLeads.current = Date.now(); chargerLeads() }
      }
    } catch (e) { if (actif.current) setErr(e.message === 'HTTP 404' ? 'Les tables ne sont pas encore créées dans Supabase (collez le bloc SQL fourni).' : 'Lecture impossible : ' + e.message) } finally { vol.current = false }
  }, [chargerLeads])
  useEffect(() => {
    actif.current = true
    const t1 = setInterval(charger, 4000), t2 = setInterval(() => tic((n) => n + 1), 1000)
    charger(); chargerLeads()
    return () => { actif.current = false; clearInterval(t1); clearInterval(t2) }
  }, [charger, chargerLeads])

  const visibles = useMemo(() => {
    const re = FILTRES[filtre][1], s = q.trim().toLowerCase()
    return lignes.filter((l) => (!re || re.test(l)) && (!s || l.toLowerCase().includes(s)))
  }, [lignes, filtre, q])
  useEffect(() => { const e = logEl.current; if (e && suivre) e.scrollTop = e.scrollHeight }, [visibles, suivre, vue])

  const commander = async (cmd) => {
    setOcc(cmd)
    try {
      const r = await sfetch(REST + '/prospecteur_cloud?id=eq.1', { method: 'PATCH', headers: { ...H, Prefer: 'return=representation' }, body: JSON.stringify({ commande: cmd, commande_at: new Date().toISOString() }) })
      if (!r.ok) throw new Error('HTTP ' + r.status)
      const d = await r.json(); if (d[0]) setRow(d[0])
      toast(cmd === 'actif' ? '▶ Démarrage demandé : le serveur reprend dans quelques secondes' : '⏸ Pause demandée : le serveur s\'arrête après la recherche en cours')
    } catch (e) { toast('Erreur : ' + e.message) }
    setOcc('')
  }
  // v175 : « Sur mon PC » — met le serveur en pause puis ouvre le lanceur du PC (adstack_pc.ps1), qui prend la dernière version et la mémoire du serveur
  const lancerPC = async () => {
    if (row && row.commande !== 'pause') await commander('pause')
    window.location.href = 'adstack-pc://prospecter'
    toast('💻 Ouverture sur votre PC : le serveur est mis en pause et sa mémoire passe sur le PC')
  }
  const exporter = async () => {
    setOcc('export')
    try {
      const tout = []
      for (let from = 0; ; from += 1000) {
        const r = await sfetch(REST + '/prospecteur_cloud_logs?select=ts,ligne&order=id.asc', { headers: { ...H, Range: from + '-' + (from + 999), 'Range-Unit': 'items' } })
        if (!r.ok && r.status !== 206) throw new Error('HTTP ' + r.status)
        const part = await r.json(); tout.push(...part)
        if (part.length < 1000) break
      }
      const st = (row && row.stats) || {}
      const tete = ['AdStack · journal du prospecteur (serveur) · exporté le ' + new Date().toLocaleString('fr-FR'), 'Version ' + ((row && row.version) || '?') + ' · état ' + ((row && row.etat) || '?') + ' · leads 24 h ' + (st.leads_24h ?? '?') + ' · recherches 24 h ' + (st.recherches_24h ?? '?') + ' · changements d\'adresse ' + (st.rotations ?? 0), '='.repeat(60), '']
      const txt = tete.concat(tout.map((x) => new Date(x.ts).toLocaleDateString('fr-FR') + ' ' + x.ligne)).join('\n')
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }))
      a.download = 'journal_prospecteur_' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.txt'; document.body.appendChild(a); a.click(); a.remove()
      toast('Journal exporté (' + tout.length + ' lignes)')
    } catch (e) { toast('Export impossible : ' + e.message) }
    setOcc('')
  }
  const copier = async () => { try { await navigator.clipboard.writeText(visibles.join('\n')); toast('Copié (' + visibles.length + ' lignes)') } catch (_) { toast('Copie impossible') } }

  const s = (row && row.stats) || {}
  const vu = row && row.heartbeat_at ? (Date.now() - Date.parse(row.heartbeat_at)) / 1000 : null
  const horsLigne = !!row && (vu === null || vu > 120)
  const etat = !row ? 'demarrage' : horsLigne ? 'arrete' : row.etat || 'demarrage'
  const E = ETATS[etat] || { l: etat, t: 'mu', d: '' }
  const veutPause = !row || row.commande === 'pause'
  const enAttenteOrdre = row && !horsLigne && ((veutPause && etat !== 'pause') || (!veutPause && etat === 'pause'))
  const rech = useMemo(() => { for (let i = lignes.length - 1; i >= 0; i--) { const r = lireRecherche(lignes[i]); if (r) return r } return lireRecherche(s.derniere) }, [lignes, s.derniere])
  const alertes = useMemo(() => lignes.filter((l) => R_ALERTE.test(l) || /🔄/.test(l)).slice(-5).reverse(), [lignes])
  const taux = s.recherches_24h ? (100 * (s.leads_24h || 0)) / s.recherches_24h : null
  const detail = (row && row.etat_detail && !horsLigne && etat !== 'en_cours') ? row.etat_detail : E.d

  return (<div className={'pa pa-v-' + vue}>
    {err && <div className="cx-banner warn">⚠ {err}</div>}

    <section className={'pa-hero t-' + E.t}>
      <div className="pa-etat">
        <div className="pa-pill"><i />{E.l}{enAttenteOrdre && <em>{veutPause ? 'pause demandée…' : 'reprise demandée…'}</em>}</div>
        <p className="pa-detail">{detail}</p>
        <div className="pa-now">
          {rech && etat === 'en_cours' ? <><span className="pa-lbl">Recherche en cours</span><b>n° {rech.n}</b><span className="pa-tag">{rech.pays}</span><span className="pa-mot">« {rech.mot} »</span>{rech.h && <span className="pa-h">depuis {rech.h}</span>}</>
            : <span className="pa-lbl">{vu === null ? 'Pas encore de signe de vie du serveur' : 'Dernier signe de vie il y a ' + duree(vu)}</span>}
        </div>
        <div className="pa-meta">{s.depuis_s ? 'En marche depuis ' + duree(s.depuis_s) : 'Pas encore démarré'}{s.ip ? ' · ' + s.ip : ''}{s.proxy ? ' · proxy ' + s.proxy : ''}{s.rotations ? ' · ' + s.rotations + ' chgt' : ''}</div>
      </div>
      <div className="pa-cmd">
        {veutPause
          ? <button className="pa-go" disabled={!!occ || !row || horsLigne} onClick={() => commander('actif')}><span>▶</span>{occ === 'actif' ? 'Démarrage…' : 'Démarrer'}</button>
          : <button className="pa-go stop" disabled={!!occ || !row} onClick={() => commander('pause')}><span>⏸</span>{occ === 'pause' ? 'Pause…' : 'Mettre en pause'}</button>}
        <small>{veutPause ? 'Le serveur reste allumé et attend.' : 'Il finit sa recherche puis s\'arrête.'}</small>
        <button className={'pa-pc' + (horsLigne || etat === 'bloque' ? ' conseil' : '')} disabled={!!occ} onClick={lancerPC} title="Met le serveur en pause et lance la dernière version du prospecteur sur votre PC, avec la mémoire du serveur">💻 Lancer sur mon PC</button>
        {(horsLigne || etat === 'bloque') && <small className="pa-pc-conseil">Le serveur {horsLigne ? 'ne répond pas' : 'est bloqué'} : lancez-le sur votre PC.</small>}
      </div>
    </section>

    <section className="pa-kpis">
      <div><span>Leads · 24 h</span><b className="ok">{s.leads_24h ?? 0}</b><em>{s.leads_1h ?? 0} sur la dernière heure</em></div>
      <div><span>Recherches · 1 h</span><b>{s.recherches_1h ?? 0}</b><em>{s.recherches_24h ?? 0} sur 24 h</em></div>
      <div><span>Leads / 100 rech.</span><b>{taux === null ? '—' : taux.toFixed(1).replace('.', ',')}</b><em>sur 24 h</em></div>
      <div><span>En marche depuis</span><b>{s.depuis_s ? duree(s.depuis_s) : '—'}</b><em>{s.leads ?? 0} lead{(s.leads || 0) > 1 ? 's' : ''} · {s.recherches ?? 0} recherches</em></div>
      <div><span>Adresse de sortie</span><b className="pa-ip">{s.ip || '—'}</b><em>{s.proxy ? 'proxy ' + s.proxy : 'sans proxy'}{s.rotations ? ' · ' + s.rotations + ' changement' + (s.rotations > 1 ? 's' : '') : ''}</em></div>
    </section>

    <nav className="pa-mtabs" aria-label="Sections">
      {[['leads', 'Leads', leads.length], ['alertes', 'Alertes', alertes.length], ['journal', 'Journal', null]].map(([k, l, n]) => (
        <button key={k} className={vue === k ? 'on' : ''} onClick={() => setVue(k)}>{l}{n ? <em>{n}</em> : null}</button>))}
    </nav>

    <section className="pa-cols">
      <div className="pa-box pa-s-leads">
        <header><b>Derniers leads</b><span>{leads.length ? leads.length + ' récents' : ''}</span></header>
        {leads.length ? <ul className="pa-leads">{leads.map((d) => (
          <li key={d.id}>
            <div className="pa-l1"><b>{d.nom || 'Lead n° ' + d.n}</b><span className="pa-tag">{d.pays}</span><span className="pa-h">{d.quand}</span></div>
            <div className="pa-l2">{d.produit && <span>{d.produit}</span>}{d.pubs && <span>{d.pubs}</span>}</div>
            <div className="pa-l3">via « {d.mot} »{d.site && <> · <a href={d.site} target="_blank" rel="noreferrer">page produit</a></>}{d.page && <> · <a href={d.page} target="_blank" rel="noreferrer">page Facebook</a></>}</div>
          </li>))}</ul> : <p className="pa-vide">Aucun lead dans les 4 derniers jours du journal. Ils apparaîtront ici dès qu'il en trouve.</p>}
      </div>
      <div className="pa-box pa-s-alertes">
        <header><b>Alertes récentes</b><span>{alertes.length ? '' : 'rien à signaler'}</span></header>
        {alertes.length ? <ul className="pa-alertes">{alertes.map((l, i) => <li key={i} className={classe(l)}><span className="pa-h">{heureDe(l)}</span>{sansHeure(l)}</li>)}</ul>
          : <p className="pa-vide">Pas d'alerte dans les dernières lignes : blocage Facebook, panne de l'API ou changement d'adresse apparaîtraient ici.</p>}
      </div>
    </section>

    <section className="pa-box pa-journal pa-s-journal">
      <header>
        <b>Journal en direct</b>
        <div className="pa-seg">{Object.entries(FILTRES).map(([k, [l]]) => <button key={k} className={filtre === k ? 'on' : ''} onClick={() => setFiltre(k)}>{l}</button>)}</div>
        <input className="pa-q" type="search" placeholder="Chercher dans le journal…" value={q} onChange={(e) => setQ(e.target.value)} />
      </header>
      <pre ref={logEl} className="pa-log" onScroll={(e) => { const x = e.currentTarget; const enBas = x.scrollHeight - x.scrollTop <= x.clientHeight + 40; if (enBas !== suivre) setSuivre(enBas) }}>
        {visibles.length ? visibles.map((l, i) => <span key={i} className={classe(l)}><i>{heureDe(l)}</i>{sansHeure(l) + '\n'}</span>) : <span className="pa-vide">{lignes.length ? 'Aucune ligne pour ce filtre.' : 'Aucun journal pour l\'instant.'}</span>}
      </pre>
      <footer>
        <span>{visibles.length} ligne{visibles.length > 1 ? 's' : ''} affichée{visibles.length > 1 ? 's' : ''} · journal gardé 4 jours{row && row.version ? ' · ' + row.version : ''}</span>
        {!suivre && <button className="cx-btn sm" onClick={() => setSuivre(true)}>↓ Revenir au direct</button>}
        <button className="cx-btn sm ghost" onClick={copier}>Copier</button>
        <button className="cx-btn sm ghost" onClick={() => { dernier.current = 0; setLignes([]); charger(); chargerLeads() }}>↻ Recharger</button>
        <button className="cx-btn sm primary" disabled={!!occ} onClick={exporter}>{occ === 'export' ? 'Export…' : '⬇ Exporter pour l\'audit'}</button>
      </footer>
    </section>

    <div className={'pa-bar t-' + E.t}>
      <div className="pa-bar-etat"><i /><span><b>{E.l}</b><small>{enAttenteOrdre ? (veutPause ? 'pause demandée…' : 'reprise demandée…') : vu === null ? '—' : 'vu il y a ' + duree(vu)}</small></span></div>
      {veutPause
        ? <button className="pa-go" disabled={!!occ || !row || horsLigne} onClick={() => commander('actif')}><span>▶</span>{occ === 'actif' ? '…' : 'Démarrer'}</button>
        : <button className="pa-go stop" disabled={!!occ || !row} onClick={() => commander('pause')}><span>⏸</span>{occ === 'pause' ? '…' : 'Pause'}</button>}
    </div>
  </div>)
}
