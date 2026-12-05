import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { fetchProspects, fetchConfig, mergeNotes, mergeConfig, shorten, supprimerProspect } from './api'
import { N } from './domain/notes'
import { toast, confirmDlg } from './ui'
import { estInstagram, numeroWa, numeroSaisi, canalPrincipal, lienMessenger } from './domain/rules'

const Ctx = createContext(null)
export const useCrm = () => useContext(Ctx)

export function CrmProvider({ children }) {
  const [prospects, setProspects] = useState([])
  const [cfg, setCfg] = useState({}), cfgId = useRef(null)
  const [state, setState] = useState({ loading: true, error: '', n: 0 })
  const [fiche, setFiche] = useState(null)
  const ref = useRef([]); ref.current = prospects

  const reload = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }))
    try {
      const [rows, c] = await Promise.all([fetchProspects((n) => setState((s) => ({ ...s, n }))), fetchConfig()])
      cfgId.current = c.id; setCfg(c.cfg); setProspects(rows); setState({ loading: false, error: '', n: rows.length })
    } catch (e) { setState({ loading: false, error: e.message, n: 0 }) }
  }, [])
  useEffect(() => { reload() }, [reload])

  // Écriture optimiste : l'écran se met à jour tout de suite, la base reçoit seulement les clés modifiées.
  const derniereErreur = useRef('')
  const mutate = useCallback(async (id, { notes, body } = {}) => {
    const before = ref.current.find((p) => p.id === id); if (!before) return false
    const cur = N(before), next = { ...cur }
    Object.keys(notes || {}).forEach((k) => { if (notes[k] === undefined) delete next[k]; else next[k] = notes[k] })
    const optimistic = { ...before, ...(body || {}), notes: JSON.stringify(next) }
    setProspects((l) => l.map((p) => (p.id === id ? optimistic : p)))
    try {
      const saved = await mergeNotes(id, notes, body)
      setProspects((l) => l.map((p) => (p.id === id ? { ...p, notes: saved } : p)))
      return true
    } catch (e) {
      setProspects((l) => l.map((p) => (p.id === id ? before : p)))
      derniereErreur.current = e.message; toast('Échec, rien n\'a été enregistré : ' + e.message); return false
    }
  }, [])
  const saveCfg = useCallback(async (changes) => {
    if (!cfgId.current) { toast('Pas de ligne de configuration'); return false }
    try { const next = await mergeConfig(cfgId.current, changes); setCfg(next); return true } catch (e) { toast('Échec : ' + e.message); return false }
  }, [])

  const now = () => new Date().toISOString()
  const A = useMemo(() => ({
    // — Appels
    reserver: (id, programmeIso, via) => mutate(id, { notes: { appel_reserve: true, appel_reserve_at: now(), appel_via: via || undefined, appel_programme_at: programmeIso || undefined, appel_fait: undefined, appel_fait_at: undefined } }),
    programmer: (id, iso) => mutate(id, { notes: { appel_programme_at: iso || undefined } }),
    annulerAppel: async (id) => { if (!(await confirmDlg('Annuler la réservation d\'appel ?\nLe prospect retrouve son étape (Suivi ou Leads).', 'Annuler la réservation'))) return false; return mutate(id, { notes: { appel_reserve: undefined, appel_reserve_at: undefined, appel_via: undefined, appel_programme_at: undefined, appel_fait: undefined, appel_fait_at: undefined } }) },
    appelFait: (id) => mutate(id, { notes: { appel_fait: true, appel_fait_at: now() } }),
    noShow: async (id, auto) => {
      const p = ref.current.find((x) => x.id === id); if (!p || (p.statut !== 'en_suivi' && p.statut !== 'lead')) return false
      if (!auto && !(await confirmDlg((p.nom_marque || 'Ce prospect') + ' ne s\'est pas présenté ?\nIl repart en Leads.', 'Oui, no-show'))) return false
      const n = N(p), lead = p.statut === 'lead'
      const ok = await mutate(id, { notes: { appel_reserve: undefined, appel_reserve_at: undefined, appel_fait: undefined, appel_fait_at: undefined, appel_via: undefined, appel_programme_at: undefined, no_show_count: (n.no_show_count || 0) + 1, no_show_at: now() }, body: lead ? {} : { statut: 'lead', date_lead: now() } })
      if (ok) toast((p.nom_marque || 'Prospect') + ' : no-show → ' + (lead ? 'de retour dans Leads' : 'passé en Lead')); return ok
    },
    // — Décision après appel : a payé ou pas intéressé (plus de relances après appel depuis le 27/11/2026)
    decision: async (id, choix) => {
      const p = ref.current.find((x) => x.id === id); if (!p) return false
      const nom = p.nom_marque || 'ce prospect'
      if (choix === 'paye' && !(await confirmDlg('Confirmer : ' + nom + ' a payé ?\nIl passe en « Acheteur ».', 'Oui, a payé'))) return false
      if (choix === 'perdu' && !(await confirmDlg('Marquer ' + nom + ' « pas intéressé » ?\nIl retourne dans Suivi (réversible).', 'Pas intéressé'))) return false
      const t = now()
      let notes = {}, body = {}
      if (choix === 'paye') { notes = { closing_etat: 'paye', closing_paye_at: t }; body = { statut: 'acheteur', date_achat: t } }
      else if (choix === 'perdu') {
        notes = { appel_reserve: undefined, appel_reserve_at: undefined, appel_fait: undefined, appel_fait_at: undefined, appel_via: undefined, appel_programme_at: undefined, closing_etat: undefined, closing_at: undefined, closing_paye_at: undefined, pas_interesse: true, pas_interesse_at: t }
        if (p.statut === 'lead') body = { statut: 'en_suivi', date_lead: null }
      } else return false
      let ok = await mutate(id, { notes, body })
      if (!ok && choix === 'paye') {
        // La base a refusé le statut « acheteur » (ou la date) : on enregistre au moins le paiement dans les notes, la section Acheteurs s'appuie dessus.
        const cause = derniereErreur.current
        ok = await mutate(id, { notes })
        if (ok) { toast('Paiement enregistré ✓ dans les notes, mais la base a refusé le statut « acheteur » : ' + cause); return ok }
      }
      if (ok) toast(choix === 'paye' ? 'Marqué payé ✓ : il est maintenant dans Acheteurs' : 'Pas intéressé : retourné dans Suivi'); return ok
    },
    // — Acheteurs
    acheteurOffre: (id, cle) => mutate(id, { notes: { acheteur_offre: cle || undefined } }),
    retirerAcheteur: async (id) => {
      const p = ref.current.find((x) => x.id === id); if (!p) return false
      if (!(await confirmDlg((p.nom_marque || 'Ce client') + ' n\'a finalement pas acheté ?\nIl retourne dans Leads (son historique reste).', 'Retirer des acheteurs'))) return false
      const n = N(p)
      const ok = await mutate(id, { notes: { closing_etat: n.closing_etat === 'paye' ? undefined : n.closing_etat, closing_paye_at: undefined, ecrit_etat: n.ecrit_etat === 'paye' ? undefined : n.ecrit_etat, ecrit_paye_at: undefined }, body: { statut: 'lead', date_achat: null } })
      if (ok) toast((p.nom_marque || 'Le client') + ' : retiré des acheteurs, retour dans Leads'); return ok
    },
    // — Infos de l'appel : prénom et offre recommandée (servent aussi à Khalil). closing_vars : anciennes variables, conservées si déjà remplies.
    infosAppel: (id, v) => {
      return mutate(id, { notes: { closing_prenom: (v.prenom || '').trim() || undefined, closing_offre: v.offre || undefined } })
    },
    // Cocher garde la date du PREMIER envoi (jamais écrasée) ; décocher l'efface (les écrans demandent d'abord une confirmation).
    marquer: (id, cle, val) => { const p = ref.current.find((x) => x.id === id), n = N(p); return mutate(id, { notes: { [cle]: val ? true : undefined, [cle + '_at']: val ? (n[cle + '_at'] || now()) : undefined } }) },
    // — Suivi
    setCheck: (id, champ, val) => mutate(id, { body: { [champ]: val }, notes: champ === 'interesse' && val ? { pas_interesse: undefined, pas_interesse_at: undefined } : {} }),
    pitchEnvoye: (id, val) => { const p = ref.current.find((x) => x.id === id), n = N(p); return mutate(id, { notes: val ? { pitch_envoye: true, pitch_envoye_at: n.pitch_envoye_at || now() } : { pitch_envoye: false } }) },
    // Qui a répondu au premier message : le patron (→ pitch) ou une autre personne (→ on demande à être mis en contact avec le patron).
    repondeur: (id, qui) => mutate(id, { notes: qui ? { repondeur: qui, repondeur_at: now() } : { repondeur: undefined, repondeur_at: undefined } }),
    patronDemande: (id, val) => { const p = ref.current.find((x) => x.id === id), n = N(p); return mutate(id, { notes: val ? { patron_demande: true, patron_demande_at: n.patron_demande_at || now() } : { patron_demande: undefined, patron_demande_at: undefined } }) },
    // Numéro du patron reçu : il devient LE numéro du prospect (prospects.lien_wa, lu partout : Suivi, Leads, relances, À contacter, Fiche) et tout le parcours repart de zéro,
    // comme si ce prospect n'avait jamais été contacté, SANS quitter Suivi (statut inchangé) : la carte propose « Contacter le patron » avec les accroches.
    // L'ancien numéro (celui du service client) est gardé en secours (numero_sav) avec l'ancien parcours (parcours_sav) : « Revenir au numéro du service client » les rétablit.
    numeroPatron: async (id, saisie) => {
      const p = ref.current.find((x) => x.id === id); if (!p) return false
      const num = numeroSaisi(saisie)
      if (!num) { toast('Numéro incomplet : écrivez-le avec l\'indicatif du pays, par exemple +221 77 123 45 67'); return false }
      const n = N(p), actuel = numeroWa(p)
      if (num === actuel) { toast('C\'est déjà le numéro enregistré pour ce prospect'); return false }
      const sav = n.numero_sav ? { numero_sav: n.numero_sav, lien_wa_sav: n.lien_wa_sav } : (actuel ? { numero_sav: actuel, lien_wa_sav: p.lien_wa } : {})
      // Parcours à remettre à zéro (notes) ; on garde de quoi le rétablir. Le premier parcours gardé (service client) n'est jamais écrasé.
      const cles = ['pitch_envoye', 'pitch_envoye_at', 'demo_envoye', 'demo_envoye_at', 'pas_interesse', 'pas_interesse_at', 'appel_reserve', 'appel_reserve_at', 'appel_via', 'appel_programme_at', 'appel_fait', 'appel_fait_at', 'repondeur', 'repondeur_at', 'patron_demande', 'patron_demande_at', 'patron_contacte_at']
      ;[3, 10, 21].forEach((j) => cles.push('sent_j' + j, 'sent_j' + j + '_at', 'j' + j + '_envoye', 'j' + j + '_envoye_at'))
      cles.push('j3_cas')
      const raz = {}; cles.forEach((k) => { raz[k] = undefined })
      const ancien = {}; cles.forEach((k) => { if (n[k] !== undefined) ancien[k] = n[k] })
      const snap = n.parcours_sav ? {} : { parcours_sav: { a_repondu: !!p.a_repondu, interesse: !!p.interesse, lead_qualifie: !!p.lead_qualifie, date_contact: p.date_contact || null, notes: ancien } }
      const ok = await mutate(id, {
        body: { lien_wa: 'https://wa.me/' + num, whatsapp_invalide: false, canal_contact: 'whatsapp', dernier_canal_clique: 'whatsapp', a_repondu: false, interesse: false, lead_qualifie: false, date_contact: null },
        notes: { ...raz, ...sav, ...snap, patron_numero: num, patron_numero_at: now(), patron_a_contacter: true },
      })
      if (ok) toast('Numéro du patron enregistré · parcours remis à zéro : contactez-le depuis cette carte' + (actuel ? ' (ancien numéro gardé en secours)' : '')); return ok
    },
    // Le patron a été contacté (message envoyé avec une accroche) : le suivi repart d'aujourd'hui.
    patronContacte: async (id) => { const p = ref.current.find((x) => x.id === id); if (!p) return false; const ok = await mutate(id, { body: { date_contact: now(), canal_contact: 'whatsapp' }, notes: { patron_a_contacter: undefined, patron_contacte_at: now() } }); if (ok) { toast('Patron marqué comme contacté'); } return ok },
    numeroSavRetabli: async (id) => {
      const p = ref.current.find((x) => x.id === id), n = N(p); if (!p || !n.lien_wa_sav) return false
      if (!(await confirmDlg('Revenir au numéro du service client (+' + n.numero_sav + ') pour ' + (p.nom_marque || 'ce prospect') + ' ?\nLe numéro du patron (+' + (n.patron_numero || '') + ') ne sera plus utilisé et l\'ancien suivi est rétabli.', 'Revenir au numéro SAV'))) return false
      const s0 = n.parcours_sav || {}, raz = {}
      ;['pitch_envoye', 'pitch_envoye_at', 'demo_envoye', 'demo_envoye_at', 'pas_interesse', 'pas_interesse_at', 'appel_reserve', 'appel_reserve_at', 'appel_via', 'appel_programme_at', 'appel_fait', 'appel_fait_at', 'repondeur', 'repondeur_at', 'patron_demande', 'patron_demande_at', 'patron_contacte_at', 'j3_cas'].forEach((k) => { raz[k] = undefined })
      ;[3, 10, 21].forEach((j) => ['sent_j' + j, 'sent_j' + j + '_at', 'j' + j + '_envoye', 'j' + j + '_envoye_at'].forEach((k) => { raz[k] = undefined }))
      return mutate(id, {
        body: { lien_wa: n.lien_wa_sav, a_repondu: s0.a_repondu !== undefined ? s0.a_repondu : true, interesse: !!s0.interesse, lead_qualifie: !!s0.lead_qualifie, date_contact: s0.date_contact || p.date_contact || null },
        notes: { ...raz, ...(s0.notes || {}), repondeur: (s0.notes && s0.notes.repondeur) || 'autre', patron_numero: undefined, patron_numero_at: undefined, patron_a_contacter: undefined, numero_sav: undefined, lien_wa_sav: undefined, parcours_sav: undefined },
      })
    },
    pasInteresse: async (id, val) => {
      const ok = await mutate(id, { notes: val ? { pas_interesse: true, pas_interesse_at: now(), appel_reserve: undefined, appel_reserve_at: undefined, appel_fait: undefined, appel_fait_at: undefined, appel_via: undefined, appel_programme_at: undefined } : { pas_interesse: undefined, pas_interesse_at: undefined } })
      if (ok) toast(val ? 'Pas intéressé : reste dans le Suivi' : 'Marqueur « pas intéressé » retiré'); return ok
    },
    // Passer en Lead ne coche rien : « Intéressé » reste ce que vous avez coché (les KPI d'intérêt ne sont pas faussés).
    versLead: async (id) => { const p = ref.current.find((x) => x.id === id); const ok = await mutate(id, { body: { statut: 'lead', date_lead: now() } }); if (ok) toast(p && p.interesse ? 'Passé en Lead' : 'Passé en Lead (sans « intéressé »)'); return ok },
    remettreAContacter: async (id) => {
      if (!(await confirmDlg('Remettre ce prospect dans « À contacter » ?\nLe suivi (réponse, intérêt) est effacé.', 'Remettre à contacter'))) return false
      const ok = await mutate(id, { body: { statut: 'a_contacter', date_contact: null, a_repondu: false, interesse: false, lead_qualifie: false }, notes: { appel_reserve: undefined, appel_reserve_at: undefined, appel_fait: undefined, appel_fait_at: undefined, appel_via: undefined, appel_programme_at: undefined } })
      if (ok) toast('Remis dans « À contacter »'); return ok
    },
    // — À contacter
    canal: (id, c) => mutate(id, { body: { dernier_canal_clique: c } }),
    contacte: async (id) => {
      const p = ref.current.find((x) => x.id === id); if (!p) return false
      const canal = p.dernier_canal_clique || canalPrincipal(p)
      const ok = await mutate(id, { body: { statut: 'en_suivi', date_contact: now(), canal_contact: canal } })
      if (ok) { try { localStorage.setItem('ig_last_send_at', String(Date.now())) } catch (_) {} toast('Marqué comme contacté') }
      return ok
    },
    whatsappInvalide: async (id) => { const p = ref.current.find((x) => x.id === id); if (!(await confirmDlg('Marquer le WhatsApp de ' + (p.nom_marque || 'ce prospect') + ' comme invalide ?\nLe numéro reste conservé pour le SMS.', 'Marquer invalide'))) return false; return mutate(id, { body: { whatsapp_invalide: true } }) },
    instagramInvalide: async (id) => { const p = ref.current.find((x) => x.id === id); if (!(await confirmDlg("Marquer l'Instagram de " + (p.nom_marque || 'ce prospect') + ' comme invalide ?\nIl ne sera plus proposé via ce canal.', 'Marquer invalide'))) return false; return mutate(id, { body: { lien_instagram: null } }) },
    // — Retirer / supprimer / notes (boutons « Supprimer » et « Notes » de l'ancien CRM)
    // « Supprimer » dans le pipeline retire le prospect du pipeline : il reste dans Contacts (statut archivé).
    retirer: async (id) => { const p = ref.current.find((x) => x.id === id); if (!p) return false; if (!(await confirmDlg('Retirer ' + (p.nom_marque || 'ce prospect') + ' du pipeline ?\nIl restera dans Contacts.', 'Supprimer'))) return false; const ok = await mutate(id, { body: { statut: 'archive' } }); if (ok) toast((p.nom_marque || 'Prospect') + ' retiré du pipeline'); return ok },
    retirerPlus: async (ids) => { if (!ids.length || !(await confirmDlg('Retirer ' + ids.length + ' prospect(s) du pipeline ?\nIls resteront dans Contacts.', 'Supprimer'))) return false; for (const id of ids) await mutate(id, { body: { statut: 'archive' } }); toast(ids.length + ' prospect(s) retiré(s) du pipeline'); return true },
    supprimerDefinitif: async (id) => {
      const p = ref.current.find((x) => x.id === id); if (!p) return false
      if (!(await confirmDlg('Supprimer définitivement ' + (p.nom_marque || 'ce prospect') + ' de tous les contacts ?\nCette action est irréversible.', 'Supprimer définitivement'))) return false
      try { await supprimerProspect(id); setProspects((l) => l.filter((x) => x.id !== id)); toast('Contact supprimé définitivement'); return true } catch (e) { toast('Échec, rien n\'a été supprimé : ' + e.message); return false }
    },
    contactePlus: async (ids) => { if (!ids.length || !(await confirmDlg('Déplacer ' + ids.length + ' prospect(s) vers Suivi ?', 'Déplacer vers Suivi'))) return false; for (const id of ids) { const p = ref.current.find((x) => x.id === id); if (!p) continue; await mutate(id, { body: { statut: 'en_suivi', date_contact: now(), canal_contact: p.dernier_canal_clique || canalPrincipal(p) } }) } toast(ids.length + ' prospect(s) déplacé(s) vers Suivi'); return true },
    waInvalidePlus: async (ids) => { if (!ids.length || !(await confirmDlg('Marquer le WhatsApp de ' + ids.length + ' prospect(s) comme invalide ?\nLes numéros restent disponibles pour le SMS.', 'Marquer invalide'))) return false; for (const id of ids) await mutate(id, { body: { whatsapp_invalide: true } }); toast('WhatsApp retiré pour ' + ids.length + ' prospect(s)'); return true },
    note: (id, texte) => mutate(id, { notes: { note_texte: texte } }),
    reprogrammer: async (id) => {
      const p = ref.current.find((x) => x.id === id); if (!p) return false
      if (!(await confirmDlg('Reprogrammer un nouvel appel avec ' + (p.nom_marque || 'ce prospect') + ' ?\nIl retourne dans Appels.', 'Nouvel appel'))) return false
      return mutate(id, { notes: { appel_fait: undefined, appel_fait_at: undefined, appel_programme_at: undefined, closing_etat: undefined, closing_at: undefined, appel_reserve: true, appel_reserve_at: now() } })
    },
    // — Ouverture du canal : WhatsApp (nouvel onglet) ou Instagram (texte copié)
    // Sur mobile, ouvrir WhatsApp APRÈS un await (raccourcissement du lien) est bloqué par le navigateur :
    // on ouvre l'onglet tout de suite, au clic (preOuvrir), puis on y met le message (ouvrirCanal).
    preOuvrir: (p) => (canalPrincipal(p) === 'whatsapp' && numeroWa(p) ? window.open('', '_blank') : null),
    // Bouton intelligent (05/12/2026) : chaque bouton d'envoi (accroche, pitch, relances J+3/J+10/J+21, acheteurs) passe par ici
    // et part sur le canal de la conversation. Messenger : texte copié + conversation m.me ouverte (Messenger n'accepte pas de texte pré-rempli).
    ouvrirCanal: async (p, msg, tab) => {
      if (canalPrincipal(p) === 'messenger') {
        const lien = lienMessenger(p)
        if (tab) tab.close()
        if (!lien) { toast('Pas de Page Facebook pour ce prospect'); return false }
        try { await navigator.clipboard.writeText(msg); toast('Texte copié : colle-le (Ctrl+V) dans la conversation Messenger') } catch (_) { toast('Copie automatique impossible : copie le texte à la main') }
        window.open(lien, '_blank'); return true
      }
      if (canalPrincipal(p) === 'instagram') {
        if (!p.lien_instagram) { toast('Pas de lien Instagram pour ce prospect'); return false }
        try { await navigator.clipboard.writeText(msg); toast('Texte copié : colle-le (Ctrl+V) dans la conversation Instagram') } catch (_) { toast('Copie automatique impossible : copie le texte à la main') }
        window.open(p.lien_instagram, '_blank'); return true
      }
      const num = numeroWa(p); if (!num) { if (tab) tab.close(); toast('Pas de numéro WhatsApp pour ce prospect'); return false }
      const url = 'https://wa.me/' + num + '?text=' + encodeURIComponent(msg)
      if (tab && !tab.closed) tab.location.href = url; else window.open(url, '_blank')
      return true
    },
    // Un prospect contacté sur Messenger (ou Instagram) donne son numéro WhatsApp : la conversation continue sur WhatsApp,
    // SANS remettre le parcours à zéro (réponse, pitch, relances déjà faites sont gardées).
    passerWhatsapp: async (id, texte) => {
      const num = numeroSaisi(texte); if (!num) { toast('Numéro incomplet : indicatif compris (ex. +221 77 123 45 67)'); return false }
      const p = ref.current.find((x) => x.id === id); if (!p) return false
      const ok = await mutate(id, { body: { lien_wa: 'https://wa.me/' + num, whatsapp_invalide: false, canal_contact: 'whatsapp', dernier_canal_clique: 'whatsapp' }, notes: { canal_avant_whatsapp: canalPrincipal(p), whatsapp_obtenu_at: now() } })
      if (ok) toast('La suite se fera sur WhatsApp (+' + num + ')'); return ok
    },
    shorten,
  }), [mutate])

  const value = { prospects, cfg, state, reload, mutate, saveCfg, A, fiche, ouvrirFiche: setFiche }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
