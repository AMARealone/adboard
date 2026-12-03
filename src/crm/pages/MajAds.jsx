import React, { useEffect, useState } from 'react'
import { Modal, toast } from '../ui'
import { SB, SB_KEY, sfetch } from '../api'
import { useCrm } from '../store'
import { N } from '../domain/notes'
import { pitchVariante } from '../domain/messages'
import { appelDansListe, jDepuisLead } from '../domain/rules'

// Leads concernés : en Lead, pas dans Appels, J+3 pas encore envoyé, au moins 3 jours depuis le passage en Lead
export function leadsAds(prospects) {
  return prospects.filter((p) => {
    const n = N(p)
    if (p.statut !== 'lead' || appelDansListe(p)) return false
    if (n.sent_j3 || n.j3_envoye) return false
    return jDepuisLead(p) >= 3
  })
}
export const texteAds = (v) => (v.cas === 0 ? '✅ 0 ad active · cas 0' : v.cas ? '✅ ' + v.ads + ' ads · ' + v.jours + ' j · cas ' + v.cas : v.maj ? '○ ' + v.raison : '⏳ à mettre à jour')
// Le serveur du prospecteur relit les ads des leads J+3 toutes les 30 min (v173b) : plus de script sur le PC
// v174b : bouton « Mettre à jour maintenant » — écrit l'heure de la demande dans prospecteur_cloud.maj_ads_demande ; le serveur la lit toutes les 15 s et passe avant sa recherche suivante
const PC = SB + '/rest/v1/prospecteur_cloud?id=eq.1', H = { apikey: SB_KEY, 'Content-Type': 'application/json' }
// v175 : deux façons de relire les ads — sur le serveur (demande lue toutes les 15 s) ou sur le PC (lien adstack-pc:// ouvert par le lanceur
// adstack_pc.ps1, qui prend toujours la dernière version du prospecteur sur le serveur). Le bouton conseillé suit l'état du serveur.
function useServeur() {
  const [s, setS] = useState(null)
  useEffect(() => {
    let vivant = true
    sfetch(PC.replace('?id=eq.1', '?id=eq.1&select=commande,etat,heartbeat_at'), { headers: H }).then((r) => (r.ok ? r.json() : [])).then((d) => {
      if (!vivant) return
      const row = d[0] || {}, vu = row.heartbeat_at ? (Date.now() - Date.parse(row.heartbeat_at)) / 1000 : 1e9
      setS(vu > 120 ? 'hors' : row.etat === 'bloque' ? 'bloque' : row.commande === 'pause' ? 'pause' : 'ok')
    }).catch(() => vivant && setS('hors'))
    return () => { vivant = false }
  }, [])
  return s
}
const ETAT_SRV = { ok: 'Serveur en marche', pause: 'Serveur en pause', bloque: 'Serveur bloqué par Facebook', hors: 'Serveur hors ligne' }
function BoutonMaintenant({ id }) {
  const srv = useServeur(), [etat, setEtat] = useState(''), [msg, setMsg] = useState('')
  const pcConseille = srv && srv !== 'ok'
  const go = async () => {
    setEtat('…'); setMsg('')
    try {
      const r = await sfetch(PC, { method: 'PATCH', headers: { ...H, Prefer: 'return=representation' }, body: JSON.stringify({ maj_ads_demande: new Date().toISOString() }) })
      if (!r.ok) throw new Error(r.status === 400 ? 'colonne absente : collez le bloc SQL fourni dans Supabase' : 'HTTP ' + r.status)
      const row = (await r.json())[0] || {}, vu = row.heartbeat_at ? (Date.now() - Date.parse(row.heartbeat_at)) / 1000 : 1e9
      if (vu > 120) setMsg('⚠ Demande enregistrée, mais le serveur ne répond plus : utilisez plutôt « Sur mon PC ».')
      else if (row.commande === 'pause') setMsg('⚠ Demande enregistrée, mais le prospecteur est en pause : cliquez sur Démarrer dans « Prospection auto », ou utilisez « Sur mon PC ».')
      else setMsg('✓ Demande envoyée. Le serveur commence dans la minute (environ 15 s par lead), puis cliquez sur « Actualiser ».')
      toast('📊 Mise à jour des ads demandée au serveur'); setEtat('ok')
    } catch (e) { setMsg('Erreur : ' + e.message); setEtat('') }
  }
  const surPC = () => {
    window.location.href = 'adstack-pc://maj-ads' + (id ? '/' + encodeURIComponent(id) : '')
    setMsg('💻 Une fenêtre s\'ouvre sur votre PC : elle prend la dernière version du prospecteur, relit les ads puis se termine. Cliquez ensuite sur « Actualiser ». Rien ne s\'ouvre ? Lancez une fois la commande d\'installation du lanceur.')
  }
  return (<>
    <button className={'cx-btn' + (pcConseille ? '' : ' primary')} disabled={etat === '…'} onClick={go}>{etat === '…' ? 'Envoi…' : '⚡ Sur le serveur'}</button>
    <button className={'cx-btn' + (pcConseille ? ' primary' : '')} onClick={surPC}>💻 Sur mon PC</button>
    {srv && <span className="cx-note" style={{ alignSelf: 'center' }}>{ETAT_SRV[srv]}{pcConseille ? ' · conseillé : sur votre PC' : ''}</span>}
    {msg && <p className="cx-note" style={{ flexBasis: '100%', marginTop: 8 }}>{msg}</p>}
  </>)
}
export function BoutonMajAdsProspect({ p }) {
  const { cfg, reload } = useCrm(), [ouvert, setOuvert] = useState(false), [ch, setCh] = useState(false), v = pitchVariante(p, cfg)
  return (<>
    <button className="cx-btn sm" onClick={() => setOuvert(true)}>📊 Mettre à jour ses ads{v.maj ? ' ✓' : ''}</button>
    {ouvert && <Modal title={'Ads de ' + (p.nom_marque || '')} onClose={() => setOuvert(false)}>
      <p className="cx-sub">Le serveur relit tout seul la bibliothèque publicitaire de ce lead (nombre d'ads + durée) à partir de 2 jours après son passage en Lead, puis à nouveau si le relevé a plus de 2 jours. Le cas, l'audit du bloc 1 et la faille du bloc 2 s'en déduisent tout seuls.</p>
      <div className="cx-when" style={{ margin: '8px 0' }}>Relevé actuel : {texteAds(v)}{v.age != null && v.maj ? ' · il y a ' + v.age + ' j' : ''}</div>
      <div className="cx-act" style={{ marginTop: 14, flexWrap: 'wrap' }}>
        <BoutonMaintenant id={p.id} />
        <button className="cx-btn" disabled={ch} onClick={async () => { setCh(true); try { await reload() } catch (_) {} setCh(false) }}>{ch ? '…' : 'Actualiser'}</button>
        <button className="cx-btn ghost" onClick={() => setOuvert(false)}>Fermer</button>
      </div>
      <p className="cx-note" style={{ marginTop: 10 }}>Le serveur passe tout seul toutes les 30 min. « Sur le serveur » le fait passer tout de suite (s'il est en marche) ; « Sur mon PC » relit ce lead depuis votre PC, utile quand le serveur est en pause ou bloqué.</p>
    </Modal>}
  </>)
}
export function BoutonMajAds({ compact }) {
  const { prospects, cfg } = useCrm(), [ouvert, setOuvert] = useState(false)
  const l = leadsAds(prospects), sans = l.filter((p) => !pitchVariante(p, cfg).maj).length
  return (<>
    <button className="cx-btn ghost sm" onClick={() => setOuvert(true)}>📊 Mettre à jour les ads{!compact && l.length ? ' · ' + (sans ? sans + '/' + l.length : l.length) : ''}</button>
    {ouvert && <MajAds onClose={() => setOuvert(false)} />}
  </>)
}
export function MajAds({ onClose }) {
  const { prospects, cfg, reload } = useCrm(), l = leadsAds(prospects), [ch, setCh] = useState(false)
  return (
    <Modal title="Mettre à jour les ads des leads J+3" onClose={onClose}>
      <p className="cx-sub">Le serveur relit tout seul, toutes les 30 min, la bibliothèque publicitaire de chaque lead ci-dessous (nombre d'ads + durée) pour que le message J+3 soit vrai au moment de l'envoi. Plus rien à lancer sur votre PC.</p>
      {l.length ? l.map((p) => { const v = pitchVariante(p, cfg); return (
        <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '7px 0', borderBottom: '1px solid var(--line, #2a2f3a)', fontSize: 13 }}>
          <span><b>{p.nom_marque || '—'}</b> <span className="cx-note">{N(p).ecrit_etat === 'actif' ? '· closing par écrit' : '· lead depuis ' + jDepuisLead(p) + ' j'}</span></span>
          <span style={{ textAlign: 'right', color: v.cas != null ? '#32ff7e' : v.maj ? undefined : '#ffb547' }}>{texteAds(v)}</span>
        </div>) }) : <div className="cx-empty"><b>Aucun lead à J+3 pour le moment</b></div>}
      <div className="cx-act" style={{ marginTop: 14, flexWrap: 'wrap' }}>
        {l.length > 0 && <BoutonMaintenant />}
        <button className="cx-btn" disabled={ch} onClick={async () => { setCh(true); try { await reload() } catch (_) {} setCh(false) }}>{ch ? '…' : 'Actualiser la liste'}</button>
        <button className="cx-btn ghost" onClick={onClose}>Fermer</button>
      </div>
      <p className="cx-note" style={{ marginTop: 10 }}>Toutes les 30 min, 12 leads au plus, les plus proches de J+3 d'abord ; « Sur le serveur » ou « Sur mon PC » relit tout de suite tous ceux qui restent (40 au plus). Le suivi est dans « Prospection auto » (lignes 📊 Ads J+3). Un lead sans lien vers sa bibliothèque de pubs ne peut pas être relu.</p>
    </Modal>
  )
}
