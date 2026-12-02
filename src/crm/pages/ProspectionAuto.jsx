import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SB, SB_KEY, sfetch } from '../api'
import { toast } from '../ui'

// Prospection auto — le prospecteur tourne sur un serveur loué, 24 h/24. Cette page ne parle qu'à Supabase :
//  • le bouton change la commande (« actif » / « pause ») que le serveur lit toutes les 5 s ;
//  • le serveur envoie son état, ses chiffres et son journal (lignes gardées 96 h) ;
//  • « Exporter » télécharge le journal complet pour l'audit.
const REST = SB + '/rest/v1'
const H = { apikey: SB_KEY, 'Content-Type': 'application/json' }
const get = async (q) => { const r = await sfetch(REST + q, { headers: H }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() }

const couleur = (l) => (/✅ LEAD|lead enregistré/.test(l) ? 'ok' : /❌|🛑|⛔|Erreur|erreur imprévue/.test(l) ? 'ko' : /⚠️|⏸|🔄|📡|🔑|⏳/.test(l) ? 'wa' : /═|Prospecteur v/.test(l) ? 'ti' : '')
const duree = (s) => { s = Math.max(0, Math.floor(s)); const j = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return (j ? j + ' j ' : '') + (h ? h + ' h ' : '') + (m || (!j && !h) ? m + ' min' : '') }
const ETATS = { en_cours: ['En cours', '#32ff7e'], pause: ['En pause', undefined], bloque: ['Bloqué par Facebook', '#ffb020'], attente: ['En attente', '#ffb020'], demarrage: ['Démarrage…', undefined], arrete: ['Arrêté', undefined] }
const IMPORTANT = /✅ LEAD|lead enregistré|⚠️|⛔|🛑|🔄|⏸|▶|📡|🔑|❌|📊|═|Erreur|erreur imprévue|Fenêtre|Sortie Internet/

export default function ProspectionAuto() {
  const [row, setRow] = useState(null), [lignes, setLignes] = useState([]), [err, setErr] = useState(''), [occ, setOcc] = useState(''), [filtre, setFiltre] = useState('tout'), [, tic] = useState(0)
  const dernier = useRef(0), vol = useRef(false), actif = useRef(true), logEl = useRef(null)

  const charger = useCallback(async () => {
    if (vol.current) return
    vol.current = true
    try {
      const [r] = await get('/prospecteur_cloud?id=eq.1&select=*')
      if (!actif.current) return
      setRow(r || null); setErr('')
      let part
      if (!dernier.current) { part = (await get('/prospecteur_cloud_logs?select=id,ligne&order=id.desc&limit=400')).reverse() }
      else { part = await get('/prospecteur_cloud_logs?select=id,ligne&order=id.asc&limit=1000&id=gt.' + dernier.current) }
      if (part.length && actif.current) { dernier.current = part[part.length - 1].id; setLignes((l) => [...l, ...part.map((x) => x.ligne)].slice(-2500)) }
    } catch (e) { if (actif.current) setErr(e.message === 'HTTP 404' ? 'Les tables ne sont pas encore créées dans Supabase (collez le bloc SQL fourni).' : 'Lecture impossible : ' + e.message) } finally { vol.current = false }
  }, [])
  useEffect(() => {
    actif.current = true
    const t1 = setInterval(charger, 4000), t2 = setInterval(() => tic((n) => n + 1), 1000)
    charger()
    return () => { actif.current = false; clearInterval(t1); clearInterval(t2) }
  }, [charger])
  useEffect(() => { const e = logEl.current; if (e && e.scrollHeight - e.scrollTop <= e.clientHeight + 140) e.scrollTop = e.scrollHeight }, [lignes, filtre])

  const commander = async (cmd) => {
    setOcc(cmd)
    try {
      const r = await sfetch(REST + '/prospecteur_cloud?id=eq.1', { method: 'PATCH', headers: { ...H, Prefer: 'return=representation' }, body: JSON.stringify({ commande: cmd, commande_at: new Date().toISOString() }) })
      if (!r.ok) throw new Error('HTTP ' + r.status)
      const d = await r.json(); if (d[0]) setRow(d[0])
      toast(cmd === 'actif' ? '▶ Démarrage demandé — le serveur reprend dans quelques secondes' : '⏸ Pause demandée — le serveur s\'arrête après la recherche en cours')
    } catch (e) { toast('Erreur : ' + e.message) }
    setOcc('')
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
      const tete = ['AdStack · journal du prospecteur (serveur) · exporté le ' + new Date().toLocaleString('fr-FR'), 'Version ' + ((row && row.version) || '?') + ' · état ' + ((row && row.etat) || '?') + ' · leads 24 h ' + (st.leads_24h ?? '?') + ' · recherches 24 h ' + (st.recherches_24h ?? '?'), '='.repeat(60), '']
      const txt = tete.concat(tout.map((x) => new Date(x.ts).toLocaleDateString('fr-FR') + ' ' + x.ligne)).join('\n')
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }))
      a.download = 'journal_prospecteur_' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.txt'; document.body.appendChild(a); a.click(); a.remove()
      toast('Journal exporté (' + tout.length + ' lignes)')
    } catch (e) { toast('Export impossible : ' + e.message) }
    setOcc('')
  }

  const s = (row && row.stats) || {}
  const vu = row && row.heartbeat_at ? (Date.now() - Date.parse(row.heartbeat_at)) / 1000 : null
  const horsLigne = vu === null || vu > 120
  const etat = horsLigne ? 'arrete' : (row && row.etat) || 'demarrage'
  const [lib, coul] = horsLigne ? ['Serveur hors ligne', '#ff5c5c'] : ETATS[etat] || [etat, undefined]
  const veutPause = row && row.commande === 'pause'
  const montrees = filtre === 'tout' ? lignes : lignes.filter((l) => IMPORTANT.test(l))
  return (<>
    {err && <div className="cx-banner warn">⚠ {err}</div>}
    {!err && horsLigne && row && <div className="cx-banner warn">⚠ Le serveur n'a pas donné signe de vie {vu === null ? 'depuis son installation' : 'depuis ' + duree(vu)}. Vérifiez qu'il est allumé (espace client Contabo) ; le journal ci-dessous est le dernier reçu.</div>}
    {!err && !horsLigne && etat === 'bloque' && <div className="cx-banner warn">⚠ {row.etat_detail || 'Facebook bloque les recherches'} — le prospecteur change d'adresse ou attend, puis reprend seul.</div>}
    {!err && !horsLigne && etat === 'attente' && <div className="cx-banner warn">⚠ {row.etat_detail || 'En attente'}</div>}
    <div className="cx-minis" style={{ marginBottom: 12 }}>
      <div className="cx-mini"><b style={{ color: coul }}>{row ? lib : '…'}</b><span>État{veutPause && etat === 'en_cours' ? ' · pause demandée' : !veutPause && etat === 'pause' ? ' · reprise demandée' : ''}</span></div>
      <div className="cx-mini"><b>{s.leads_24h ?? 0}</b><span>Leads · 24 h</span></div>
      <div className="cx-mini"><b>{s.leads_1h ?? 0}</b><span>Leads · dernière heure</span></div>
      <div className="cx-mini"><b>{s.recherches_1h ?? 0}</b><span>Recherches · dernière heure</span></div>
      <div className="cx-mini"><b>{s.depuis_s ? duree(s.depuis_s) : '—'}</b><span>En marche depuis</span></div>
    </div>
    <div className="cx-acts" style={{ marginBottom: 12 }}>
      {veutPause ? <button className="cx-btn primary" disabled={!!occ || !row} onClick={() => commander('actif')}>{occ === 'actif' ? 'Démarrage…' : '▶ Démarrer'}</button>
        : <button className="cx-btn" disabled={!!occ || !row} onClick={() => commander('pause')}>{occ === 'pause' ? 'Pause…' : '⏸ Mettre en pause'}</button>}
      <button className="cx-btn ghost" disabled={!!occ} onClick={exporter}>{occ === 'export' ? 'Export…' : '⬇ Exporter le journal'}</button>
      <button className="cx-btn ghost" onClick={() => { dernier.current = 0; setLignes([]); charger() }}>↻ Recharger</button>
      <button className={'cx-btn ghost' + (filtre === 'important' ? ' on' : '')} onClick={() => setFiltre(filtre === 'tout' ? 'important' : 'tout')}>{filtre === 'tout' ? 'Leads et alertes seulement' : 'Tout afficher'}</button>
    </div>
    <p className="cx-note" style={{ marginBottom: 8 }}>
      Le prospecteur tourne sur un serveur : votre ordinateur peut être éteint. Dernier signe de vie : {vu === null ? '—' : 'il y a ' + duree(vu)}
      {s.proxy ? ' · adresse ' + s.proxy + (s.ip ? ' (' + s.ip + ')' : '') : ''}{s.rotations ? ' · ' + s.rotations + ' changement(s) d\'adresse' : ''}{row && row.version ? ' · ' + row.version : ''}.
      {s.derniere ? ' Dernière recherche : ' + s.derniere.replace(/^\W+/, '') : ''}
    </p>
    <pre ref={logEl} className="cx-log">{montrees.length ? montrees.map((l, i) => <span key={i} className={couleur(l)}>{l + '\n'}</span>) : 'Aucun journal pour l\'instant.'}</pre>
  </>)
}
