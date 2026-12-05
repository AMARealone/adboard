// Règles métier : qui est dans Appels, Leads, Acheteurs, et ce qui est dû.
// 27/11/2026 : les relances après appel (Closing J+1/J+4/J+11) et le closing par écrit sont retirés.
// Un prospect qui était en Closing revient dans Appels (« Appel fait » → Décider) ; un prospect qui était en Écrit revient dans Suivi ou Leads selon son statut.
import { N } from './notes'
import { APPEL_DELAI_MS } from './defaults'
import { estAcheteur, etapeDue } from './acheteurs'

// Un acheteur est un état final : il n'apparaît plus dans Appels ni Leads (il est dans Acheteurs).
export const actif = (p) => p && p.statut !== 'a_contacter' && p.statut !== 'archive'
export const appelDansListe = (p) => actif(p) && !!N(p).appel_reserve
export const appelAffiche = (p) => appelDansListe(p) && !estAcheteur(p)
export const horsLeads = (p) => appelDansListe(p)
export const estInstagram = (p) => (p.canal_contact ? p.canal_contact === 'instagram' : !!p.lien_instagram)
// Messenger (05/12/2026) : un annonceur sans numéro WhatsApp est contacté sur Messenger, par sa Page Facebook (m.me/<page>).
// Le prospecteur v179 enregistre canal_contact = 'messenger' et notes.lien_messenger ; sinon le lien est déduit de page_facebook.
export const lienMessenger = (p) => {
  const n = N(p); if (n.lien_messenger) return n.lien_messenger
  const u = String((p && p.page_facebook) || ''); if (!u) return ''
  const id = (u.match(/[?&]id=(\d+)/) || [])[1] || (u.replace(/^https?:\/\/(www\.|m\.|web\.)?facebook\.com\//i, '').split(/[/?#]/)[0] || '')
  return id && !/^(profile\.php|pages|people|groups|watch)$/i.test(id) ? 'https://m.me/' + id : ''
}
const waValide = (p) => !!numeroWa(p) && !p.whatsapp_invalide
// Canal de la conversation, partout (À contacter, Suivi, Leads, Acheteurs) : le canal choisi au premier contact,
// sinon le même ordre qu'avant (Instagram s'il existe, puis WhatsApp), et Messenger seulement quand il n'y a ni l'un ni l'autre.
export const canalPrincipal = (p) => {
  const c = p.canal_contact || p.dernier_canal_clique
  if (c === 'messenger') return lienMessenger(p) ? 'messenger' : waValide(p) ? 'whatsapp' : 'instagram'
  if (c === 'instagram') return 'instagram'
  if (c === 'whatsapp' || c === 'sms') return 'whatsapp'
  return p.lien_instagram ? 'instagram' : waValide(p) || numeroWa(p) ? 'whatsapp' : lienMessenger(p) ? 'messenger' : 'whatsapp'
}
export const NOM_CANAL = { whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger' }
export const nomCanal = (p) => NOM_CANAL[canalPrincipal(p)]
// Numéro saisi à la main (ex. « +221 77 123 45 67 », « 00221771234567 ») → chiffres avec indicatif, ou '' s'il est incomplet.
// Sans « + » ni « 00 » devant, il faut au moins 11 chiffres (indicatif compris) : un numéro local seul est refusé, on ne devine pas le pays.
export const numeroSaisi = (txt) => {
  const brut = String(txt || '').trim(); if (!brut) return ''
  const ch = brut.replace(/\D/g, ''), intl = /^\s*(\+|00)/.test(brut)
  const n = /^\s*00/.test(brut) ? ch.slice(2) : ch
  if (!(intl || n.length >= 11) || n.length < 9 || n.length > 15) return ''
  return n
}
export const numeroWa = (p) => (p.lien_wa || '').replace('https://wa.me/', '').split('?')[0].replace(/\D/g, '')

const ts = (v) => { const t = Date.parse(v || ''); return isNaN(t) ? null : t }
export const appelProgrammeTs = (n) => ts(n.appel_programme_at)
export const appelEcheance = (n) => { const pr = appelProgrammeTs(n); if (pr !== null) return pr; const t = ts(n.appel_reserve_at); return t === null ? null : t + APPEL_DELAI_MS }
export const appelEnRetard = (n, now = Date.now()) => { if (!n || n.appel_fait) return false; const e = appelEcheance(n); return e !== null && now >= e }

// Relances Leads J+3 / J+10 / J+21 : « envoyée » = case cochée à la main OU envoi depuis le CRM
export const RELANCES = [3, 10, 21]
export const relanceEnvoyee = (n, j) => !!(n['sent_j' + j] || n['j' + j + '_envoye'])
export const prochaineRelance = (n) => { for (const j of RELANCES) if (!relanceEnvoyee(n, j)) return j; return null }
export const jDepuisLead = (p, now = Date.now()) => Math.floor((now - new Date(p.date_lead || p.date_contact || now)) / 86400000)
// Échéancier : J+3 se compte depuis l'entrée en lead ; J+10 se compte 7 jours après l'ENVOI de J+3 ; J+21 se compte 11 jours après l'ENVOI de J+10.
// Le retard d'une relance ne décale donc que la suivante, jamais les autres. Si la date d'envoi précédente est inconnue (anciennes données), on retombe sur J+X depuis le lead.
export const RELANCES_DELAIS = [3, 7, 11]
export function etatRelances(p, now = Date.now()) {
  const n = N(p), pj = prochaineRelance(n)
  if (pj === null) return { pj: null, ecoule: 0, delai: 0, reste: 0, retard: 0 }
  const i = RELANCES.indexOf(pj), lead = new Date(p.date_lead || p.date_contact || now).getTime()
  let ref = lead, delai = pj
  if (i > 0) { const t = ts(n['j' + RELANCES[i - 1] + '_envoye_at']); if (t !== null) { ref = t; delai = RELANCES_DELAIS[i] } }
  else delai = RELANCES_DELAIS[0]
  const ecoule = Math.floor((now - ref) / 86400000)
  return { pj, ecoule, delai, reste: delai - ecoule, retard: Math.max(0, ecoule - delai) }
}
export function leadsARelancer(prospects) { return prospects.filter((p) => p.statut === 'lead' && !horsLeads(p) && !N(p).pas_interesse && !estAcheteur(p)) }

// « À faire aujourd'hui » : tout ce qui est dû, trié par urgence
export function aFaire(prospects, cfg, now = Date.now()) {
  const out = { appels: [], noshow: [], relances: [], acheteurs: [], ads: 0 }
  const noshowDelaiH = typeof cfg.noshow_delai_h === 'number' ? cfg.noshow_delai_h : 2
  const finJour = new Date(now); finJour.setHours(23, 59, 59, 999)
  for (const p of prospects) {
    const n = N(p)
    if (estAcheteur(p)) { const e = etapeDue(p, now); if (e) out.acheteurs.push({ p, etape: e }); continue }
    if (appelAffiche(p)) {
      const e = appelEcheance(n)
      const pr = appelProgrammeTs(n)
      if (!n.appel_fait && pr !== null && now >= pr + noshowDelaiH * 3600000 && (p.statut === 'lead' || p.statut === 'en_suivi')) out.noshow.push({ p, depuis: now - pr })
      else if (e !== null && e <= finJour.getTime()) out.appels.push({ p, retard: now >= e, at: e })
    } else if (p.statut === 'lead' && !horsLeads(p) && !n.pas_interesse) {
      const e = etatRelances(p, now)
      if (e.pj !== null && e.reste <= 0) out.relances.push({ p, j: e.pj, retard: e.retard })
    }
  }
  out.appels.sort((a, b) => a.at - b.at)
  out.relances.sort((a, b) => b.retard - a.retard)
  return out
}
