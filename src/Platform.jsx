import { useState, useEffect, useRef, useMemo, Fragment } from "react";
import { createPortal } from "react-dom";
import { WS, wsOwner, can, isMember, resolveWorkspace, captureInviteFromUrl, switchWorkspace, clearWorkspaceMemory, teamFetch, SERVER as TEAM_SERVER } from "./team.js";
import TeamPage from "./TeamPage.jsx";
import { TP_CHAMPS, nettoyerStats, aDesChiffres, scoresTopPerformer, classerTopPerformer, multiplicateurTP } from "./topPerformer.js";
import { useAvis, VotreRegard, AvisCreativeModal, BoutonAvis, PastilleAvis } from "./AvisClient.jsx"; // avis-client-v1
import { BoutonRectif } from "./Rectification.jsx"; // rectifications-v1
captureInviteFromUrl();
// ADBOARD_VERSION v8.3-oneshot (offre ONE SHOT : achat unique, 6 créatives pour 1 produit, 48h, non vendue dans AdBoard) | v8.2-4offres (4 offres TEST / PERF+ / GROWTH / SCALE, créatives accordées au mois sans logique hebdomadaire, fin du One Shot) | v8.1-offres (nouvelles offres : garantie 60 jours, PERF+ livré en 48h, Ad Copies et Données Marché pour GROWTH et SCALE, texte des offres par palier, bonus pack) | v8.0-equipe (comptes équipe : page Équipe, invitations, droits par membre, changement d espace) | v7.9-mobile (page produit : champs multi-lignes qui grandissent avec le texte, blocs facultatifs repliés sur téléphone, marges et aides compactes) | v7.8.2-kit (aspect « Kit / cadeau offert avec le produit ») | v7.8.1-multi-marche (pop-up de demande refondu, marchés compatibles, prix par pays, offre du moment) | v7.7-avis-15

// Attribution email/push — capture utm_campaign dès l'arrivée sur AdBoard, avant toute
// interaction. Reprise à l'identique de vente.html : c'est là que pointent les liens des
// séquences email/push (Discovery→Starter notamment), jamais captée avant ce changement.
(function() {
  try {
    const params = new URLSearchParams(window.location.search);
    const campagne = params.get('utm_campaign');
    const source = params.get('utm_source');
    if (campagne) {
      localStorage.setItem('adstack_attribution', JSON.stringify({
        campagne, source: source || null, capture_le: new Date().toISOString()
      }));
    }
  } catch(e) {}
})();

// ── Supabase Auth ──────────────────────────────────────────────────────────
const SUPABASE_URL = 'https://mifljhsusidgzelnswma.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1pZmxqaHN1c2lkZ3plbG5zd21hIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5MjI2MzQsImV4cCI6MjA5MzQ5ODYzNH0.AX4Xu0sP2tgjLhZSbCKhtw4Q3sd7GRMJ2aMKK3GfzUc';

// ── Web Push (notifications navigateur) ─────────────────────────────────────
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map(c => c.charCodeAt(0)));
}

// Détecte l'état actuel : 'unsupported' | 'denied' | 'default' | 'enabled'
async function getPushStatus() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission !== 'granted') return 'default';
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return 'default';
    const sub = await reg.pushManager.getSubscription();
    return sub ? 'enabled' : 'default';
  } catch(e) { return 'default'; }
}

// Identifiant anonyme persistant — permet d'activer les notifs AVANT la connexion Google.
// Relié au vrai compte automatiquement dès que la personne se connecte (voir mergeAnonPush).
function getAnonId() {
  let id = localStorage.getItem('adstack_anon_id');
  if (!id) {
    id = 'anon_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    localStorage.setItem('adstack_anon_id', id);
  }
  return id;
}

// Déclenché explicitement (toggle) — demande la permission navigateur en réponse directe au clic
async function registerPushSubscription(userId) {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
    if (Notification.permission === 'denied') return false;

    const reg = await navigator.serviceWorker.register('/sw.js');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return false;

    const keyRes = await fetch('https://adstack-server.onrender.com/push-vapid-key');
    const { key } = await keyRes.json();
    if (!key) return false;

    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });

    // Avec un compte connu, ou avec un identifiant anonyme si pas encore connecté
    const body = userId
      ? { user_id: userId, subscription: sub.toJSON() }
      : { anon_id: getAnonId(), subscription: sub.toJSON() };

    await fetch('https://adstack-server.onrender.com/push-subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return true;
  } catch(e) { return false; }
}

// Supabase Auth helpers (sans SDK — fetch natif)
// Déclenche une notif push+in-app pour une action côté client (fire-and-forget, ne bloque jamais l'action)
function notifyAction(userId, action, name) {
  if (!userId) return;
  fetch('https://adstack-server.onrender.com/notify-action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, action, name })
  }).catch(()=>{});
}

// Funnel CRM — mêmes 2 événements que la page de vente (ajout_panier / paiement_initie), même
// endpoint, même déduplication par session (sessionStorage, jamais plus d'un par type et par
// session peu importe combien de fois l'action est répétée). source:'adboard' permet de
// distinguer ces événements de ceux de la page de vente côté reporting, plutôt que de les
// mélanger sous une même étiquette qui perdrait le contexte (client déjà existant qui navigue
// dans son espace, pas un prospect anonyme qui découvre l'offre).
function adstackTrackFunnelAdboard(type, userId) {
  try {
    const flagKey = 'adstack_tracked_' + type;
    if (sessionStorage.getItem(flagKey)) return;
    sessionStorage.setItem(flagKey, '1');
    let campagne = null;
    try {
      const params = new URLSearchParams(window.location.search);
      campagne = params.get('utm_campaign');
      if (!campagne) {
        const attr = JSON.parse(localStorage.getItem('adstack_attribution') || 'null');
        if (attr) campagne = attr.campagne;
      }
    } catch(e) {}
    fetch('https://adstack-server.onrender.com/track-funnel-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, source: 'adboard', user_id: userId || null, campagne }),
      keepalive: true
    }).catch(()=>{});
  } catch(e) {}
}

const sbAuth = {
  signInWithGoogle: () => {
    const redirectTo = encodeURIComponent(window.location.origin + '/adboard');
    window.location.href = `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${redirectTo}&prompt=select_account`;
  },
  // Connexion email/mot de passe "intelligente" — un seul champ, un seul bouton, comme demandé :
  // 1ère visite = compte créé automatiquement, visites suivantes = connexion. Jamais de choix
  // "s'inscrire vs se connecter" à faire soi-même, jamais d'email de confirmation à attendre
  // (nécessite que "Confirm email" soit désactivé côté Supabase Auth settings).
  signInWithPassword: async (email, password) => {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON },
      body: JSON.stringify({ email, password })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error_description || d.msg || 'Identifiants incorrects');
    const session = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Date.now() + (d.expires_in * 1000) };
    localStorage.setItem('sb_session', JSON.stringify(session));
    localStorage.setItem('sb_user', JSON.stringify(d.user));
    return d.user;
  },
  signUp: async (email, password) => {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON },
      body: JSON.stringify({ email, password })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error_description || d.msg || d.error || 'Erreur de création de compte');
    if (!d.access_token) throw new Error('NO_SESSION'); // "Confirm email" encore actif côté Supabase
    const session = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Date.now() + (d.expires_in * 1000) };
    localStorage.setItem('sb_session', JSON.stringify(session));
    localStorage.setItem('sb_user', JSON.stringify(d.user));
    return d.user;
  },
  smartSignIn: async (email, password) => {
    try {
      return await sbAuth.signInWithPassword(email, password);
    } catch (signInErr) {
      // Échec connexion : soit le compte n'existe pas encore (1ère visite), soit mauvais mot de passe.
      try {
        return await sbAuth.signUp(email, password);
      } catch (signUpErr) {
        if (signUpErr.message === 'NO_SESSION') {
          throw new Error('Compte créé — vérifiez votre boîte mail pour confirmer votre adresse avant de vous connecter.');
        }
        const msg = (signUpErr.message || '').toLowerCase();
        if (msg.includes('already registered') || msg.includes('already exists') || msg.includes('user already')) {
          // Le compte existe déjà (confirmé par l'échec de création) → le souci est bien le mot de passe.
          throw new Error('Mot de passe incorrect.');
        }
        throw signUpErr;
      }
    }
  },
  signOut: async () => {
    const session = JSON.parse(localStorage.getItem('sb_session') || 'null');
    if (session?.access_token) {
      await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method:'POST', headers:{ Authorization:`Bearer ${session.access_token}`, apikey: SUPABASE_ANON }
      }).catch(()=>{});
    }
    localStorage.removeItem('sb_session');
    localStorage.removeItem('sb_user');
  },
  getSession: () => {
    try { return JSON.parse(localStorage.getItem('sb_session') || 'null'); } catch(e){ return null; }
  },
  getUser: () => {
    try { return JSON.parse(localStorage.getItem('sb_user') || 'null'); } catch(e){ return null; }
  },
  // Mémorise la devise détectée sur le compte — pour que les emails automatiques (sans navigateur ouvert)
  // sachent dans quelle devise s'adresser à la personne.
  updateUserMetadata: async (data) => {
    try {
      const session = JSON.parse(localStorage.getItem('sb_session') || 'null');
      if (!session?.access_token) return;
      const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, apikey: SUPABASE_ANON },
        body: JSON.stringify({ data })
      });
      if (r.ok) { const updated = await r.json(); localStorage.setItem('sb_user', JSON.stringify(updated)); }
    } catch(e) {}
  },
  // Rafraîchit le token si expiré, retourne une session valide
  refreshSession: async () => {
    try {
      const session = JSON.parse(localStorage.getItem('sb_session') || 'null');
      if (!session) return null;
      // Vérifier si le token est encore valide (marge de 60s)
      if (session.expires_at && Date.now() < session.expires_at - 60000) return session;
      // Rafraîchir via refresh_token
      const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON },
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      if (!r.ok) { localStorage.removeItem('sb_session'); localStorage.removeItem('sb_user'); return null; }
      const data = await r.json();
      const newSession = {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Date.now() + (data.expires_in * 1000),
      };
      localStorage.setItem('sb_session', JSON.stringify(newSession));
      if (data.user) localStorage.setItem('sb_user', JSON.stringify(data.user));
      return newSession;
    } catch(e) { return null; }
  },
  handleCallback: () => {
    const hash = window.location.hash;
    if (!hash.includes('access_token')) return false;
    const params = new URLSearchParams(hash.replace('#',''));
    const session = {
      access_token: params.get('access_token'),
      refresh_token: params.get('refresh_token'),
      expires_at: Date.now() + (parseInt(params.get('expires_in') || '3600') * 1000),
    };
    // Fetch user info
    fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers:{ Authorization:`Bearer ${session.access_token}`, apikey: SUPABASE_ANON }
    }).then(r=>r.json()).then(user => {
      localStorage.setItem('sb_session', JSON.stringify(session));
      localStorage.setItem('sb_user', JSON.stringify(user));
      // Événement Lead — uniquement à la toute première connexion sur cet appareil
      try {
        if (!localStorage.getItem('adstack_lead_sent')) {
          window.fbq && window.fbq('track', 'Lead', { content_name: 'Google Login' });
          window.twq && window.twq('track', 'Lead', { content_name: 'Google Login' });
          localStorage.setItem('adstack_lead_sent', '1');
        }
      } catch(e) {}
      // Email de bienvenue — uniquement pour un compte réellement nouveau (créé il y a <2min)
      try {
        const createdAt = new Date(user.created_at).getTime();
        if (Date.now() - createdAt < 2 * 60 * 1000) {
          fetch('https://adstack-server.onrender.com/send-welcome-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: user.email, name: user.user_metadata?.full_name }),
            keepalive: true, // survit à la navigation immédiate qui suit (window.location.replace)
          }).catch(()=>{});
        }
      } catch(e) {}
      // Fusion de l'identifiant anonyme (souscription push faite avant connexion) avec le vrai compte
      try {
        const anonId = localStorage.getItem('adstack_anon_id');
        if (anonId) {
          fetch('https://adstack-server.onrender.com/push-merge-anon', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ anon_id: anonId, user_id: user.id }),
            keepalive: true,
          }).catch(()=>{});
        }
      } catch(e) {}
      // Attribution CRM — attache le prospect + le message d'origine (démo/J+3/J+10/J+21) au
      // compte dès la connexion, pour qu'on sache automatiquement, au moment d'un futur achat,
      // quel prospect et quel message ont mené à la conversion — sans rien cocher manuellement.
      try {
        const attribution = JSON.parse(localStorage.getItem('crm_attribution') || 'null');
        // Avant : gardé par prospect_id, donc une campagne sans prospect identifiable (ex: statut
        // WhatsApp, campagne='statut_whatsapp') n'était jamais écrite sur le compte — cassait
        // toute attribution d'achat pour ce canal en aval côté serveur (traiterAttributionCRM).
        if (attribution?.campagne) {
          sbAuth.updateUserMetadata({
            crm_prospect_id: attribution.prospect_id || null,
            crm_last_campaign: attribution.campagne,
          });
        }
      } catch(e) {}
      window.location.replace('/adboard');
    }).catch(()=>{ window.location.replace('/adboard'); });
    return true;
  }
};

const C = {
  bg:'#0A0C11',    sidebar:'#0D1016',    card:'#12151C',
  border:'rgba(255,255,255,0.07)',        borderM:'rgba(255,255,255,0.16)',
  accent:'#5B8DEF', accentS:'rgba(91,141,239,0.11)', accentM:'rgba(91,141,239,0.22)',
  white:'#FFFFFF', whiteS:'rgba(255,255,255,0.06)',
  gray:'#8891A0',  grayS:'rgba(255,255,255,0.06)',
  text:'#F2F4F8',  sec:'#8891A0',        muted:'#626B7A',
};

const CLIENT = { name:'', brand:'', plan:'', avatar:'', total:0 };

// Offres (29 oct. 2026) : TEST et PERF+ livrés en 48h, GROWTH et SCALE en 24h ; Ad Copies et Données Marché à partir de PERF+ (pas dans TEST).
// Même principe que WS (équipe) : état module, mis à jour par Platform à chaque rendu.
const PLAN_CTX = { plan: null, active: false };
// 48h par défaut (TEST, PERF+, sans abonnement, plan inconnu) ; 24h seulement pour GROWTH et SCALE.
const delaiH = () => ((PLAN_CTX.plan === 'pro' || PLAN_CTX.plan === 'scale') ? 24 : 48);
// Fenêtre d'annulation = attente avant le lancement automatique de la production (calendrier auto-prod) :
// 6 h pour GROWTH et SCALE (livraison 24 h), 12 h pour TEST / ONE SHOT et PERF+ (livraison 48 h). Au-delà, les ressources sont engagées.
const annulH = () => ((PLAN_CTX.plan === 'pro' || PLAN_CTX.plan === 'scale') ? 6 : 12);
const accesGrowth = () => !PLAN_CTX.active || PLAN_CTX.plan === 'starter' || PLAN_CTX.plan === 'pro' || PLAN_CTX.plan === 'scale'; // Ad Copies et Données Marché : PERF+ et au-dessus (pas TEST) ; sans abonnement : on laisse l'écran habituel

const PLAN_QUANTITY = { 'TEST':6, 'PERF+':6, 'GROWTH':12, 'SCALE':24 };

const ANGLES = [];

const CREA = [];

const INITIAL_PRODUCTS = [];


const NAV = [
  {id:'produits',icon:'box',label:'Mes Produits', court:'Produits', group:'Ressources'},
  {id:'galerie',icon:'grid',label:'Galerie Créatives', court:'Galerie', group:'Ressources'},
  {id:'copies',icon:'document',label:'Ad Copies', court:'Copies', group:'Ressources'},
  {id:'marche',icon:'chart',label:'Données Marché', court:'Marché', group:'Ressources'},
  {id:'suivi',icon:'clock',label:'Suivi Demande', court:'Suivi', group:'Suivi'},
  {id:'avis',icon:'compass',label:'Votre regard', court:'Regard', group:'Suivi'},
  {id:'notifications',icon:'bell',label:'Notifications', court:'Alertes', group:'Suivi'},
  {id:'equipe',icon:'person',label:'Équipe', court:'Équipe', group:'Compte'},
  {id:'tarifs',icon:'tag',label:'Forfait', court:'Forfait', group:'Compte'},
  {id:'facturation',icon:'card',label:'Facturation', court:'Factures', group:'Compte'},
  {id:'faq',icon:'help',label:'FAQ & Aide', court:'Aide', group:'Aide'},
];

// ux-v3 — TUILE D'ICÔNE des titres de page (la même que dans le menu) : la page se reconnaît avant d'être lue.
const TuileTitre = ({icon}) => (
  <span style={{width:38,height:38,borderRadius:10,flexShrink:0,background:'rgba(45,127,249,0.08)',border:'1px solid rgba(45,127,249,0.2)',display:'inline-flex',alignItems:'center',justifyContent:'center'}}>
    <Icon name={icon} size={18} color={C.accent}/>
  </span>
);
const cs = (extra={}) => ({background:C.card, border:`1px solid ${C.border}`, borderRadius:14, boxShadow:'0 1px 2px rgba(0,0,0,0.25)', ...extra});

const MOBILE_BREAKPOINT = 768;
const useIsMobile = () => {
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth <= MOBILE_BREAKPOINT);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= MOBILE_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return isMobile;
};


const Logo = ({size=28}) => (
  <div style={{width:size,height:size,borderRadius:Math.round(size*0.25),background:'#0B0F1A',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
    <svg width={size*0.6} height={size*0.6} viewBox="0 0 100 100">
      <g transform="translate(50,50)">
        <path d="M -21 17 L -21 6 L -7.5 -12 L 6 4 L 21 -19 L 21 -8" fill="none" stroke="#5B8DEF" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M 12 -19 L 21 -19 L 21 -10" fill="none" stroke="#5B8DEF" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round"/>
      </g>
    </svg>
  </div>
);

// Marque visuelle propre à Ava (assistante) — volontairement distincte du logo AdStack (flèche
// de croissance). Cœur plein + un seul anneau ouvert, épais et net — reste lisible même en
// très petite taille (contrairement à un motif à plusieurs arcs fins, illisible une fois réduit).
// Icône portée depuis le widget de la page de vente (ex-"Amina") — identité visuelle
// unifiée entre AdBoard et la page de vente, remplace l'ancien rond abstrait jugé trop vague.
const AvaMark = ({size=20}) => (
  <svg width={size} height={size} viewBox="0 0 60 60" xmlns="http://www.w3.org/2000/svg">
    <circle cx="30" cy="30" r="30" fill="#0B5CFF"/>
    <ellipse cx="30" cy="16" rx="21" ry="19" fill="#1FB6FF"/>
    <ellipse cx="12" cy="32" rx="6" ry="11" fill="#1FB6FF"/>
    <ellipse cx="48" cy="32" rx="6" ry="11" fill="#1FB6FF"/>
    <ellipse cx="30" cy="37" rx="15" ry="17" fill="#7B4A2D"/>
    <ellipse cx="30" cy="23" rx="15" ry="8" fill="#1FB6FF"/>
    <path d="M21 33 Q24 29 27 33" stroke="#1A0800" strokeWidth="2" fill="none" strokeLinecap="round"/>
    <path d="M33 33 Q36 29 39 33" stroke="#1A0800" strokeWidth="2" fill="none" strokeLinecap="round"/>
    <path d="M29 38 Q30 40 31 38" stroke="#5C2E10" strokeWidth="1" fill="none" strokeLinecap="round"/>
    <path d="M24 43 Q30 49 36 43" stroke="#5C2E10" strokeWidth="2" fill="none" strokeLinecap="round"/>
  </svg>
);

const Icon = ({name, size=16, color='currentColor', strokeWidth=1.8}) => {
  const filled = name==='sparkle' || name==='bolt';
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
    document: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/></>,
    copy: <><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></>,
    chart: <><path d="M3 3v18h18"/><rect x="7" y="13" width="3" height="5"/><rect x="12" y="9" width="3" height="9"/><rect x="17" y="5" width="3" height="13"/></>,
    sparkle: <path d="M12 2l1.8 5.6L19.5 9.5l-5.7 1.9L12 17l-1.8-5.6L4.5 9.5l5.7-1.9z"/>,
    compass: <><circle cx="12" cy="12" r="9"/><path d="M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1z"/></>,
    tag: <><path d="M20.59 13.41L13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="6.5" cy="6.5" r="1"/></>,
    lock: <><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></>,
    search: <><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16" y2="16"/></>,
    calendar: <><rect x="3" y="4" width="18" height="17" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="9" x2="21" y2="9"/></>,
    download: <><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/></>,
    x: <><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></>,
    check: <polyline points="20 6 9 17 4 12"/>,
    bulb: <><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a6 6 0 0 0-4 10.5c.6.5 1 1.3 1 2.1V16h6v-1.4c0-.8.4-1.6 1-2.1A6 6 0 0 0 12 2z"/></>,
    person: <><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a8 8 0 0 1 16 0v1"/></>,
    play: <polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/>,
    image: <><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/></>,
    card: <><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></>,
    phone: <><rect x="6" y="2" width="12" height="20" rx="2"/><line x1="10" y1="19" x2="14" y2="19"/></>,
    arrow: <><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></>,
    bolt: <polygon points="13 2 3 14 11 14 11 22 21 10 13 10 13 2"/>,
    box: <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></>,
    plus: <><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></>,
    file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></>,
    upload: <><path d="M12 3v13"/><path d="M7 8l5-5 5 5"/><path d="M5 21h14"/></>,
    pencil: <><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></>,
    menu: <><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></>,
    eye: <><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></>,
    bell: <><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></>,
    package: <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><line x1="12" y1="22" x2="12" y2="12"/><path d="M3.27 6.96L12 12l8.73-5.04"/></>,
    camera: <><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></>,
    alerttriangle: <><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></>,
    creditcard: <><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></>,
    help: <><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 1.5-2 2-2.5 3.2"/><line x1="12" y1="17" x2="12.01" y2="17"/></>,
    chevron: <polyline points="6 9 12 15 18 9"/>,
    star: <polygon points="12 2 15.09 8.63 22 9.24 16.5 13.97 18.18 21 12 17.27 5.82 21 7.5 13.97 2 9.24 8.91 8.63 12 2"/>,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled?color:'none'} stroke={filled?'none':color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
};

const Tag = ({ch, color='red'}) => {
  const m = {
    red:{bg:C.accentS,c:C.accent,b:'rgba(45,127,249,0.2)'},
    gray:{bg:'rgba(255,255,255,0.05)',c:C.sec,b:C.border},
    white:{bg:'rgba(255,255,255,0.08)',c:C.text,b:'rgba(255,255,255,0.16)'},
  };
  const t = m[color]||m.red;
  return <span style={{padding:'2px 8px',borderRadius:4,fontSize:10,fontWeight:700,letterSpacing:'0.4px',background:t.bg,color:t.c,border:`1px solid ${t.b}`}}>{ch}</span>;
};

// Modale de confirmation stylisée AdBoard — remplace les window.confirm() natifs du navigateur,
// jugés hors identité visuelle. Réutilisable partout (déconnexion, annulation, suppression...).
const ConfirmModal = ({title, message, confirmLabel='Confirmer', cancelLabel='Annuler', danger=true, onConfirm, onCancel}) => (
  <div onClick={onCancel} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:900,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
    <div onClick={e=>e.stopPropagation()} style={{width:'100%',maxWidth:360,borderRadius:14,background:C.card,border:`1px solid ${C.borderM}`,padding:24}}>
      <div style={{width:44,height:44,borderRadius:12,background:danger?'rgba(229,80,80,0.12)':'rgba(45,127,249,0.12)',display:'flex',alignItems:'center',justifyContent:'center',marginBottom:16}}>
        <Icon name="alerttriangle" size={22} color={danger?'#E55050':C.accent}/>
      </div>
      <div style={{fontSize:15,fontWeight:700,color:C.text,marginBottom:8}}>{title}</div>
      <div style={{fontSize:12.5,color:C.sec,lineHeight:1.5,marginBottom:20}}>{message}</div>
      <div style={{display:'flex',gap:10}}>
        <button onClick={onCancel} style={{flex:1,padding:'10px',borderRadius:8,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.05)',color:C.text,fontSize:12.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{cancelLabel}</button>
        <button onClick={onConfirm} style={{flex:1,padding:'10px',borderRadius:8,border:'none',background:danger?'#E55050':C.accent,color:'#fff',fontSize:12.5,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>{confirmLabel}</button>
      </div>
    </div>
  </div>
);

const LockOverlay = () => (
  <div style={{position:'absolute',top:0,left:0,right:0,bottom:0,backdropFilter:'blur(6px)',background:'rgba(11,15,26,0.90)',borderRadius:10,zIndex:10,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:10}}>
    <Icon name="lock" size={26} color={C.sec}/>
    <div style={{fontSize:13,fontWeight:700,color:C.text}}>Réservé aux abonnés</div>
    <div style={{fontSize:11,color:C.sec,textAlign:'center',maxWidth:200,lineHeight:1.5}}>Abonnez-vous pour accéder à toutes vos données</div>
    <button style={{marginTop:6,padding:'9px 22px',borderRadius:7,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:12,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:6}}>
      Voir les offres <Icon name="arrow" size={13} color="#fff"/>
    </button>
  </div>
);

// Bandeau d'espace : indique chez qui on travaille, permet de changer d'espace et d'accepter
// une invitation reçue par email (sans avoir besoin du lien).
const WorkspaceBar = ({C, isMobile, user, getToken, notify}) => {
  const info = WS.info;
  const ms = info?.memberships || [];
  const pending = info?.pending || [];
  if (!user || (!isMember() && !ms.length && !pending.length)) return null;
  const hasOwn = !!info?.own?.hasPlan;
  const accept = async (id) => {
    const t = await getToken();
    const r = await teamFetch('/team/accept', { method:'POST', body:{ id }, token:t });
    if (r.ok) switchWorkspace(r.ownerId);
    else notify && notify(r.error === 'email_different' ? "Cette invitation est réservée à une autre adresse." : "Cette invitation n'est plus valable.", 'warning');
  };
  const box = {display:'flex',alignItems:'center',gap:10,flexWrap:'wrap',padding:'10px 14px',borderRadius:10,marginBottom:14,fontSize:12.5,border:`1px solid ${C.border}`,background:C.card,color:C.text};
  return (
    <div data-testid="workspace-bar">
      {(isMember() || ms.length > 0) && (
        <div style={box}>
          <Icon name="person" size={14} color={C.accent}/>
          <span style={{flex:1,minWidth:150}}>
            {isMember() ? <>Vous travaillez dans l'espace de <b>{WS.ownerLabel || 'votre équipe'}</b></> : <>Vous êtes dans <b>votre espace</b></>}
          </span>
          <select aria-label="Changer d'espace" value={isMember() ? WS.ownerId : 'own'} onChange={e=>switchWorkspace(e.target.value)}
            style={{padding:'6px 8px',borderRadius:8,border:`1px solid ${C.border}`,background:C.bg,color:C.text,fontSize:12,maxWidth:'100%'}}>
            {(hasOwn || !isMember()) && <option value="own">Mon espace</option>}
            {ms.map(m => <option key={m.ownerId} value={m.ownerId}>{m.ownerLabel || 'Équipe'}</option>)}
          </select>
        </div>
      )}
      {pending.map(p => (
        <div key={p.id} style={{...box,borderColor:'#F59E0B'}}>
          <Icon name="bell" size={14} color="#F59E0B"/>
          <span style={{flex:1,minWidth:150}}><b>{p.ownerLabel || 'Quelqu\'un'}</b> vous invite à rejoindre son espace.</span>
          <button onClick={()=>accept(p.id)} style={{padding:'7px 14px',borderRadius:8,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:12,cursor:'pointer',fontFamily:'inherit'}}>Accepter</button>
        </div>
      ))}
    </div>
  );
};

// Page Facturation (propriétaire) : historique des paiements faits sur AdBoard. Les montants viennent du serveur
// (jamais de commission interne) ; un membre d'équipe n'y a pas accès.
const BillingPage = ({C, isMobile, getToken, onOpenPlans, convertPrice=null}) => {
  const tarifP = useTarifProtege();   // tarif-protege-v1
  const [d, setD] = useState(null);
  const [err, setErr] = useState(false);
  const load = async () => {
    setErr(false); setD(null);
    const t = await getToken();
    const r = await teamFetch('/billing/history', { token: t, timeoutMs: 25000 });
    // ux-v3 : une réponse incomplète du serveur n'affiche plus un écran blanc
    if (r.error || !r || typeof r !== 'object') setErr(true); else setD({ ...r, transactions: Array.isArray(r.transactions) ? r.transactions : [] });
  };
  useEffect(() => { load(); }, []);
  const card = {background:C.card,border:`1px solid ${C.border}`,borderRadius:14};
  const PL = { test:'TEST', starter:'PERF+', pro:'GROWTH', scale:'SCALE', discovery:'Découverte', oneshot:'ONE SHOT', pack:'ONE SHOT' };
  const CY = { monthly:'Abonnement mensuel', quarterly:'Abonnement trimestriel' };
  const fmtD = (x) => { try { return new Date(x).toLocaleDateString('fr-FR',{day:'numeric',month:'long',year:'numeric'}); } catch(e) { return ''; } };
  const fcfaBrut = (n) => Math.round(n||0).toLocaleString('fr-FR') + ' FCFA';
  // devise-v1 : montants affichés dans la devise du visiteur (indicatif) ; le montant réellement payé en FCFA reste écrit en dessous
  const fcfa = (n) => convertPrice ? convertPrice(Math.round(n||0)) : fcfaBrut(n);
  const converti = !!convertPrice && convertPrice(100000) !== fcfaBrut(100000);
  if (err) return <div style={{...card,padding:20,color:C.sec,fontSize:13,maxWidth:640}}>Impossible de charger la facturation. <button onClick={load} style={{marginLeft:8,padding:'6px 12px',borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',color:C.text,cursor:'pointer',fontFamily:'inherit'}}>Réessayer</button></div>;
  if (!d) return <div style={{color:C.sec,fontSize:13,padding:20}}>Chargement de votre facturation…</div>;
  const sub = d.subscription;
  const total = d.transactions.reduce((x, t) => x + (t.montant_fcfa || 0), 0);
  const joursRestants = sub && sub.active && sub.expires_at ? Math.max(0, Math.ceil((new Date(sub.expires_at) - Date.now()) / 864e5)) : null;
  // ux-v4 — facturation : forfait en carte « héros », résumé des dépenses, reçus lisibles avec icône et statut
  return (
    <div style={{maxWidth:760,paddingBottom:90}} data-testid="billing-page">
      <h2 style={{fontSize:20,margin:'0 0 8px',color:C.text,display:'flex',alignItems:'center',gap:10}}><TuileTitre icon="card"/>Facturation</h2>
      <div style={{fontSize:12.5,color:C.sec,marginBottom:16}}>Votre forfait et tous vos paiements sur AdBoard.</div>
      <div style={{...card,padding:isMobile?18:22,marginBottom:12,position:'relative',overflow:'hidden',background:'linear-gradient(140deg, rgba(91,141,239,0.22), rgba(31,182,255,0.06) 55%, rgba(255,255,255,0.02))',borderColor:'rgba(91,141,239,0.35)'}}>
        <div aria-hidden="true" style={{position:'absolute',right:-40,top:-40,width:180,height:180,borderRadius:'50%',background:'radial-gradient(circle, rgba(91,141,239,0.35), transparent 70%)'}}/>
        {sub ? (
          <div style={{position:'relative',display:'flex',justifyContent:'space-between',gap:14,flexWrap:'wrap',alignItems:'flex-end'}}>
            <div style={{minWidth:0}}>
              <div style={{fontSize:10.5,color:'rgba(255,255,255,0.65)',fontWeight:700,letterSpacing:'1.4px',textTransform:'uppercase'}}>Forfait actuel</div>
              <div style={{fontSize:26,fontWeight:800,color:'#fff',marginTop:4,letterSpacing:-0.4}}>{PL[sub.plan]||sub.plan}</div>
              <div style={{display:'inline-flex',alignItems:'center',gap:6,marginTop:8,padding:'4px 10px',borderRadius:20,fontSize:11.5,fontWeight:700,background:sub.active?'rgba(34,197,94,0.14)':'rgba(229,80,80,0.14)',color:sub.active?'#22C55E':'#F87171',border:`1px solid ${sub.active?'rgba(34,197,94,0.35)':'rgba(229,80,80,0.35)'}`}}>
                <span style={{width:6,height:6,borderRadius:'50%',background:'currentColor'}}/>
                {sub.active ? (sub.expires_at ? `Actif jusqu'au ${fmtD(sub.expires_at)}` : 'Actif') : (sub.expires_at ? `Expiré le ${fmtD(sub.expires_at)}` : 'Inactif')}
              </div>
              {joursRestants !== null && <div style={{fontSize:11.5,color:'rgba(255,255,255,0.6)',marginTop:8}}>{joursRestants} jour{joursRestants>1?'s':''} avant le renouvellement</div>}
            </div>
            <button onClick={onOpenPlans} style={{padding:'11px 16px',borderRadius:10,border:'none',background:'#fff',color:'#0B0D12',fontWeight:800,fontSize:12.5,cursor:'pointer',fontFamily:'inherit',width:isMobile?'100%':undefined}}>{sub.active ? 'Changer de forfait' : 'Renouveler mon forfait'}</button>
          </div>
        ) : <div style={{position:'relative',fontSize:13,color:C.sec}}>Aucun forfait pour le moment. <button onClick={onOpenPlans} style={{background:'none',border:'none',color:C.accent,cursor:'pointer',fontWeight:700,fontFamily:'inherit',padding:0}}>Voir les forfaits</button></div>}
      </div>
      <AnnonceTarif tp={tarifP} convertPrice={convertPrice || undefined} isMobile={isMobile} onRenouveler={tarifP && tarifP.protege ? (tarifP.checkout_id ? onOpenPlans : () => renouvelerParWhatsApp(tarifP)) : null}/>
      {d.transactions.length > 0 && (
        <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:10,marginBottom:18}}>
          <div style={{...card,padding:'12px 14px'}}><div style={{fontSize:10.5,color:C.sec,fontWeight:700,letterSpacing:'1px',textTransform:'uppercase'}}>Total investi</div><div style={{fontSize:17,fontWeight:800,color:C.text,marginTop:4,fontFamily:"'DM Mono',monospace"}}>{fcfa(total)}</div></div>
          <div style={{...card,padding:'12px 14px'}}><div style={{fontSize:10.5,color:C.sec,fontWeight:700,letterSpacing:'1px',textTransform:'uppercase'}}>Paiements</div><div style={{fontSize:17,fontWeight:800,color:C.text,marginTop:4,fontFamily:"'DM Mono',monospace"}}>{d.transactions.length}</div></div>
        </div>
      )}
      <div style={{fontSize:10.5,color:C.sec,fontWeight:700,letterSpacing:'1.4px',textTransform:'uppercase',margin:'0 0 8px'}}>Historique</div>
      <div style={{...card,overflow:'hidden'}}>
        {d.transactions.length === 0 && <div style={{padding:20,color:C.sec,fontSize:13,textAlign:'center'}}>Aucun paiement enregistré pour l'instant.</div>}
        {d.transactions.map((t,i) => (
          <div key={i} style={{padding:'13px 14px',display:'flex',gap:12,alignItems:'center',borderTop:i?`1px solid ${C.border}`:'none'}}>
            <div style={{width:38,height:38,borderRadius:11,flexShrink:0,display:'flex',alignItems:'center',justifyContent:'center',background:'rgba(91,141,239,0.12)',border:'1px solid rgba(91,141,239,0.28)'}}><Icon name="card" size={16} color="#8FB3FF"/></div>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:13.5,fontWeight:700,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{PL[t.plan]||t.plan||'Paiement'}</div>
              <div style={{fontSize:11.5,color:C.sec,marginTop:2}}>{fmtD(t.date)}{(t.plan === 'oneshot' || t.plan === 'pack') ? ' · Achat unique' : (CY[t.cycle] ? ' · ' + CY[t.cycle] : '')}</div>
            </div>
            <div style={{textAlign:'right',flexShrink:0}}>
              <div style={{fontSize:14,fontWeight:800,color:C.text,fontFamily:"'DM Mono',monospace"}}>{fcfa(t.montant_fcfa)}</div>
              <div style={{fontSize:10.5,color:'#22C55E',fontWeight:700,marginTop:2}}>Payé{converti ? <span style={{color:C.muted,fontWeight:500}}> · {fcfaBrut(t.montant_fcfa)}</span> : null}</div>
            </div>
          </div>
        ))}
      </div>
      <div style={{fontSize:11.5,color:C.muted,marginTop:12,lineHeight:1.6}}>Chaque facture vous est envoyée par email au moment du paiement.</div>
    </div>
  );
};

// Fonction réservée à PERF+, GROWTH et SCALE (Ad Copies, Données Marché) : écran propre plutôt qu'une page vide ou cassée.
const BoutonRetour = ({ onClick, libelle = 'Retour' }) => (
  <button type="button" onClick={onClick} data-testid="bouton-retour"
    style={{display:'inline-flex',alignItems:'center',gap:7,padding:'8px 14px 8px 11px',marginBottom:14,borderRadius:9,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.06)',color:C.text,fontSize:12.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>
    <span style={{fontSize:16,lineHeight:1,marginTop:-1}}>‹</span> {libelle}
  </button>
);

// Aperçu flouté (exemple fictif) montré aux clients TEST derrière le verrou : il donne envie de passer à PERF+.
const ApercuVerrouille = ({ type }) => {
  const bar = (w, c='rgba(255,255,255,0.14)', h=8) => <div style={{height:h,width:w,borderRadius:4,background:c}}/>;
  const carte = {borderRadius:14,border:`1px solid ${C.border}`,background:'linear-gradient(160deg,#12151f,#0d0f16)',padding:18};
  const corps = type === 'copies' ? (
    <div style={{...carte,display:'grid',gridTemplateColumns:'minmax(0,1fr) minmax(0,1.3fr)',gap:20}}>
      <div style={{borderRadius:12,background:'#1C1D21',overflow:'hidden'}}>
        <div style={{display:'flex',gap:8,alignItems:'center',padding:'10px 12px'}}><div style={{width:30,height:30,borderRadius:'50%',background:'linear-gradient(135deg,#5B8DEF,#1FB6FF)'}}/>{bar(90,'rgba(255,255,255,0.3)',9)}</div>
        <div style={{padding:'0 12px 10px',display:'flex',flexDirection:'column',gap:6}}>{bar('95%')}{bar('80%')}{bar('60%')}</div>
        <div style={{aspectRatio:'4/5',background:'linear-gradient(160deg,#2a3358,#101114)'}}/>
      </div>
      <div>
        <div style={{fontSize:10,fontWeight:800,color:C.accent,letterSpacing:1.2}}>ANGLE 1</div>
        <div style={{fontSize:17,fontWeight:800,color:C.text,margin:'4px 0 14px'}}>Peur de rater l'occasion</div>
        {['Votre cible hésite encore ? Elle a tort.','Ils l\'ont déjà adopté. Et vous ?','Le détail qui change tout dès le premier jour','Pourquoi tout le monde en parle cette semaine','Dernière chance avant la rupture de stock'].map((t,k)=>(
          <div key={k} style={{display:'flex',justifyContent:'space-between',gap:10,padding:'10px 0',borderBottom:`1px solid ${C.border}`,fontSize:12.5,color:C.text}}><span>{k+1}. {t}</span>{bar(46,'rgba(91,141,239,0.35)',22)}</div>
        ))}
        <div style={{marginTop:14,display:'flex',flexDirection:'column',gap:7}}>{bar('100%')}{bar('92%')}{bar('70%')}</div>
      </div>
    </div>
  ) : (
    <div style={{display:'flex',flexDirection:'column',gap:14}}>
      <div style={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:12}}>
        {[['Taille du marché','2,4 M'],['Concurrents actifs','37'],['Opportunité','Élevée']].map(([l,v],k)=>(
          <div key={k} style={{...carte,padding:14}}><div style={{fontSize:10,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:.6}}>{l}</div><div style={{fontSize:24,fontWeight:800,color:C.text,marginTop:6}}>{v}</div></div>
        ))}
      </div>
      <div style={{display:'grid',gridTemplateColumns:'minmax(0,1.2fr) minmax(0,1fr)',gap:12}}>
        <div style={carte}>
          <div style={{fontSize:12,fontWeight:700,color:C.text,marginBottom:12}}>Ce que fait la concurrence</div>
          {[88,64,47,31].map((w,k)=>(<div key={k} style={{display:'flex',alignItems:'center',gap:10,marginBottom:10}}>{bar(60,'rgba(255,255,255,0.22)',8)}<div style={{flex:1,height:10,borderRadius:5,background:'rgba(255,255,255,0.06)'}}><div style={{width:`${w}%`,height:'100%',borderRadius:5,background:'linear-gradient(90deg,#5B8DEF,#1FB6FF)'}}/></div></div>))}
        </div>
        <div style={carte}>
          <div style={{fontSize:12,fontWeight:700,color:C.text,marginBottom:12}}>Votre client type</div>
          <div style={{display:'flex',gap:10,alignItems:'center',marginBottom:12}}><div style={{width:42,height:42,borderRadius:'50%',background:'linear-gradient(135deg,#A66BFF,#5B8DEF)'}}/><div style={{flex:1,display:'flex',flexDirection:'column',gap:6}}>{bar('70%','rgba(255,255,255,0.3)',9)}{bar('50%')}</div></div>
          <div style={{display:'flex',flexDirection:'column',gap:7}}>{bar('100%')}{bar('85%')}{bar('65%')}</div>
        </div>
      </div>
      <div style={carte}>
        <div style={{fontSize:12,fontWeight:700,color:C.text,marginBottom:10}}>Opportunités à saisir</div>
        {['Un angle que personne n\'exploite encore sur ce marché','Une offre plus forte que celle de vos concurrents directs','Le bon moment pour lancer votre prochaine campagne'].map((t,k)=>(<div key={k} style={{display:'flex',gap:9,fontSize:12.5,color:C.text,padding:'7px 0'}}><span style={{color:'#22C55E'}}>●</span>{t}</div>))}
      </div>
    </div>
  );
  return (
    <div aria-hidden="true" data-testid="apercu-verrouille" style={{position:'relative',height:360,overflow:'hidden',borderRadius:16,pointerEvents:'none',userSelect:'none'}}>
      <div style={{filter:'blur(3.5px)',opacity:.85,transform:'scale(.99)',transformOrigin:'top center'}}>{corps}</div>
      <div style={{position:'absolute',inset:0,background:`linear-gradient(180deg, rgba(10,12,17,0) 0%, rgba(10,12,17,0.55) 55%, ${C.bg} 100%)`}}/>
      <div style={{position:'absolute',top:12,right:12,fontSize:9.5,fontWeight:800,letterSpacing:1,color:'#fff',background:'rgba(0,0,0,0.55)',border:'1px solid rgba(255,255,255,0.18)',borderRadius:20,padding:'4px 10px'}}>EXEMPLE</div>
    </div>
  );
};

const LockedFeature = ({C, icon, titre, texte, points, owner, onUpgrade, apercu}) => (
  <div style={{maxWidth:760,margin:'8px auto 40px'}} data-testid="locked-feature">
    {apercu && <ApercuVerrouille type={apercu}/>}
    <div style={{maxWidth:560,margin:apercu?'-150px auto 0':'32px auto 0',textAlign:'center',position:'relative'}}>
    <div style={{width:56,height:56,borderRadius:16,background:C.accentS,border:`1px solid rgba(91,141,239,0.25)`,display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 16px',backdropFilter:'blur(6px)'}}>
      <Icon name={icon} size={24} color={C.accent}/>
    </div>
    <div style={{fontSize:11,color:C.accent,fontWeight:800,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:8}}>Inclus à partir de PERF+</div>
    <h1 style={{fontSize:22,fontWeight:800,color:C.text,margin:'0 0 10px'}}>{titre}</h1>
    <p style={{fontSize:13.5,color:C.sec,lineHeight:1.6,margin:'0 0 18px'}}>{texte}</p>
    <div style={{display:'inline-flex',flexDirection:'column',gap:8,textAlign:'left',marginBottom:22}}>
      {points.map((x,i)=>(<div key={i} style={{display:'flex',gap:9,alignItems:'flex-start',fontSize:12.5,color:C.text}}><Icon name="check" size={14} color={C.accent}/><span>{x}</span></div>))}
    </div>
    <div>
      {owner
        ? <button onClick={onUpgrade} style={{padding:'11px 22px',borderRadius:9,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:13,cursor:'pointer',fontFamily:'inherit'}}>Passer à PERF+</button>
        : <div style={{fontSize:12,color:C.muted}}>Demandez au propriétaire de l'espace de passer à PERF+.</div>}
    </div>
    </div>
  </div>
);

// Photo Google : sans « no-referrer » Google la refuse souvent (carré vide). En cas d'échec, l'initiale.
const AvatarGoogle = ({url, initiale, C}) => {
  const [ko, setKo] = useState(false);
  if (ko) return <div style={{width:32,height:32,borderRadius:8,flexShrink:0,background:'rgba(91,141,239,0.16)',border:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:'center',fontSize:13,color:'#9DBBFF',fontWeight:700}}>{initiale}</div>;
  return <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setKo(true)} style={{width:32,height:32,borderRadius:8,flexShrink:0,objectFit:'cover',border:`1px solid ${C.border}`}}/>;
};

// Squelette affiché le temps que le compte se charge (quelques secondes au premier affichage).
const ChargementSection = ({C}) => (
  <div aria-busy="true" aria-label="Chargement de votre espace" style={{display:'flex',flexDirection:'column',gap:18}}>
    <style>{`@keyframes adbPulse{0%,100%{opacity:.45}50%{opacity:.9}} @media (prefers-reduced-motion: reduce){.adb-sq{animation:none!important}}`}</style>
    <div className="adb-sq" style={{height:30,width:220,borderRadius:8,background:C.card,animation:'adbPulse 1.4s ease-in-out infinite'}}/>
    <div className="adb-sq" style={{height:14,width:300,maxWidth:'80%',borderRadius:6,background:C.card,animation:'adbPulse 1.4s ease-in-out infinite'}}/>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(220px,1fr))',gap:14,marginTop:6}}>
      {[0,1,2].map(i => <div key={i} className="adb-sq" style={{height:260,borderRadius:12,background:C.card,border:`1px solid ${C.border}`,animation:`adbPulse 1.4s ease-in-out ${i*0.15}s infinite`}}/>)}
    </div>
  </div>
);

const Sidebar = ({active, set, isDemo, setDemo, collapsed, setCollapsed, isMobile, mobileOpen, setMobileOpen, user, setUser, convertPrice=((f)=>f.toLocaleString('fr-FR')+' FCFA'), unreadCount=0, subscription=null, activeBriefsCount=0, onOpenPayment=null, onOpenLogin=null, sectionBadges={}, chargement=false}) => {
  const showCollapsed = collapsed && !isMobile;
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState({}); // {groupName: true} si replié — tout ouvert par défaut

  const navClick = (id) => {
    set(id);
    if (isMobile) setMobileOpen(false);
  };

  const asideStyle = isMobile
    ? {
        position:'fixed',top:0,left:0,height:'100%',zIndex:500,
        width: mobileOpen ? 'min(80vw,272px)' : 60,   // ux-v3 : rail de 60 px, chaque icône a son mot dessous
        background:'linear-gradient(180deg, #10131c 0%, #0a0c12 100%)',
        borderRight:`1px solid ${C.border}`,
        display:'flex',flexDirection:'column',overflow:'hidden',
        transition:'width 0.22s cubic-bezier(.4,0,.2,1)',
        boxShadow: mobileOpen ? '8px 0 30px rgba(0,0,0,0.5)' : '2px 0 12px rgba(0,0,0,0.3)'
      }
    : {width:showCollapsed?64:222,flexShrink:0,background:C.sidebar,borderRight:`1px solid ${C.border}`,display:'flex',flexDirection:'column',overflow:'hidden',transition:'width 0.2s ease',boxShadow:'4px 0 28px rgba(0,0,0,0.5)'};

  return (
  <aside style={asideStyle}>
    <div style={{padding:'12px',paddingTop:isMobile?'calc(12px + env(safe-area-inset-top, 0px))':'12px',borderBottom:`1px solid ${C.border}`,display:'flex',alignItems:'center',gap:9,minHeight:52}}>
      {(showCollapsed || (isMobile && !mobileOpen)) ? (
        /* Mode icônes seulement : bouton ☰ centré à la place du logo */
        <button
          onClick={() => isMobile ? setMobileOpen(true) : setCollapsed(false)}
          title="Ouvrir le menu"
          style={{width:28,height:28,borderRadius:7,border:'none',background:'rgba(255,255,255,0.07)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto'}}
        >
          <Icon name="menu" size={15} color={C.sec}/>
        </button>
      ) : (
        /* Mode étendu : logo + titre + bouton fermer */
        <>
          <div style={{position:'relative',flexShrink:0}}>
            <div style={{position:'absolute',inset:-6,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.25), transparent 70%)',pointerEvents:'none'}}/>
            <div style={{position:'relative'}}><Logo size={28}/></div>
          </div>
          <div style={{overflow:'hidden',flex:1}}>
            <div style={{fontSize:14,fontWeight:800,color:C.text,lineHeight:1,whiteSpace:'nowrap'}}>AdBoard</div>
            <div style={{fontSize:9,color:C.sec,letterSpacing:'1px',textTransform:'uppercase',whiteSpace:'nowrap'}}>AdStack</div>
          </div>
          <button
            onClick={() => isMobile ? setMobileOpen(false) : setCollapsed(true)}
            title={isMobile ? 'Fermer' : 'Réduire'}
            style={{width:28,height:28,borderRadius:7,border:'none',background:'rgba(255,255,255,0.07)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}
          >
            <Icon name={isMobile ? 'x' : 'menu'} size={13} color={C.sec}/>
          </button>
        </>
      )}
    </div>

    <div style={{padding:showCollapsed?'12px 0':'12px 16px',borderBottom:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:showCollapsed?'center':'flex-start',gap:10}}>
      {user?.user_metadata?.avatar_url
        ? <AvatarGoogle url={user.user_metadata.avatar_url} initiale={(user.user_metadata?.full_name||user.email||'?')[0].toUpperCase()} C={C}/>
        : <div style={{width:32,height:32,borderRadius:8,flexShrink:0,background:'rgba(255,255,255,0.06)',border:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:'center'}}>
            {user
              ? <span style={{fontSize:13,color:C.sec,fontWeight:700}}>{(user.user_metadata?.full_name||user.email||'?')[0].toUpperCase()}</span>
              : <svg width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
            }
          </div>
      }
      {!showCollapsed && !(isMobile && !mobileOpen) && user && (
        <div style={{overflow:'hidden',flex:1}}>
          <div style={{fontSize:12,fontWeight:600,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{user.user_metadata?.full_name || user.email}</div>
          <div style={{fontSize:10,color:C.accent}}>Connecté</div>
        </div>
      )}
      {!showCollapsed && !(isMobile && !mobileOpen) && !user && (
        <button onClick={onOpenLogin} style={{flex:1,display:'flex',alignItems:'center',gap:7,padding:'6px 8px',borderRadius:8,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.09)',cursor:'pointer',fontFamily:'inherit',textAlign:'left',transition:'background 0.15s'}}
          onMouseEnter={e=>e.currentTarget.style.background='rgba(255,255,255,0.08)'}
          onMouseLeave={e=>e.currentTarget.style.background='rgba(255,255,255,0.04)'}>
          <svg width="13" height="13" viewBox="0 0 24 24" style={{flexShrink:0}}><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
          <div>
            <div style={{fontSize:11,fontWeight:700,color:C.text,lineHeight:1.2}}>Se connecter</div>
            <div style={{fontSize:9,color:C.sec}}>optionnel</div>
          </div>
        </button>
      )}
      {!showCollapsed && !(isMobile && !mobileOpen) && user && (
        <button onClick={()=>setShowLogoutConfirm(true)} title="Se déconnecter"
          style={{width:24,height:24,borderRadius:6,border:'none',background:'rgba(255,255,255,0.07)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
          <Icon name="x" size={11} color={C.sec}/>
        </button>
      )}
      {showLogoutConfirm && (
        <ConfirmModal
          title="Se déconnecter ?"
          message="Vous devrez vous reconnecter pour retrouver vos produits et vos créatives."
          confirmLabel="Se déconnecter" cancelLabel="Rester connecté" danger={true}
          onCancel={()=>setShowLogoutConfirm(false)}
          onConfirm={()=>{ clearWorkspaceMemory(); sbAuth.signOut(); setUser(null); setShowLogoutConfirm(false); }}
        />
      )}
    </div>

    <nav style={{flex:1,padding:(showCollapsed || (isMobile && !mobileOpen))?'8px 3px':'10px',overflow:'auto'}}>
      {NAV.filter(n => !(isMember() && (n.id === 'tarifs' || n.id === 'equipe' || n.id === 'facturation'))).map((n, i, arr) => {
        const isTarifs = n.id === 'tarifs';
        const showGroupHeader = (i === 0 || arr[i-1].group !== n.group) && !(showCollapsed || (isMobile && !mobileOpen));
        const groupIsCollapsed = !!collapsedGroups[n.group];
        if (groupIsCollapsed && !showGroupHeader) return null; // items masqués si le groupe est replié
        return (
        <Fragment key={n.id}>
        {showGroupHeader && (
          <button onClick={() => setCollapsedGroups(g => ({...g, [n.group]: !g[n.group]}))}
            style={{width:'100%',display:'flex',alignItems:'center',justifyContent:'space-between',padding:'14px 10px 6px',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit'}}>
            <span style={{fontSize:10,fontWeight:700,letterSpacing:'0.6px',textTransform:'uppercase',color:C.muted}}>{n.group}</span>
            <span style={{display:'flex',transform:groupIsCollapsed?'rotate(-90deg)':'rotate(0deg)',transition:'transform 0.2s'}}>
              <Icon name="chevron" size={11} color={C.muted} strokeWidth={2.2}/>
            </span>
          </button>
        )}
        {!groupIsCollapsed && (
        <button onClick={() => navClick(n.id)} title={(showCollapsed || (isMobile && !mobileOpen)) ? n.label : undefined} style={{
          width:'100%',display:'flex',alignItems:'center',justifyContent:(showCollapsed || (isMobile && !mobileOpen))?'center':'flex-start',
          flexDirection:(showCollapsed || (isMobile && !mobileOpen))?'column':'row',
          gap:(showCollapsed || (isMobile && !mobileOpen))?4:10,padding:(showCollapsed || (isMobile && !mobileOpen))?'8px 0 7px':'9px 10px',
          borderRadius:7,border:'none',cursor:'pointer',
          // ux-v3 : en rail (téléphone, menu réduit) seule la page OUVERTE est en surbrillance ; le dégradé du Forfait reste réservé au menu ouvert
          background: isTarifs && !(showCollapsed || (isMobile && !mobileOpen))
            ? (active===n.id ? C.accentS : 'linear-gradient(90deg, rgba(45,127,249,0.06), rgba(91,143,255,0.14), rgba(45,127,249,0.06))')
            : (active===n.id?C.accentS:'transparent'),
          backgroundSize: isTarifs && active!==n.id && !(showCollapsed || (isMobile && !mobileOpen)) ? '250% auto' : undefined,
          animation: isTarifs && active!==n.id && !(showCollapsed || (isMobile && !mobileOpen)) ? 'navGradientFlow 3.5s ease infinite' : undefined,
          color:active===n.id?C.accent:(isTarifs?'#5B8DEF':C.sec),
          fontSize:12,fontWeight:isTarifs?700:600,fontFamily:'inherit',
          borderLeft:active===n.id?`2px solid ${C.accent}`:'2px solid transparent',
          boxShadow:active===n.id?'0 0 16px rgba(45,127,249,0.15), inset 0 0 0 1px rgba(45,127,249,0.1)':'none',
          transition:'all 0.15s',textAlign:'left',marginBottom:1,whiteSpace:'nowrap',
        }}>
          {isTarifs && (
            <style>{`@keyframes navGradientFlow{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}`}</style>
          )}
          <div style={{position:'relative',display:'inline-flex',alignItems:'center',justifyContent:'center'}}>
            <Icon name={n.icon} size={14} color={active===n.id?C.accent:(isTarifs?'#5B8DEF':C.sec)}/>
            {n.id==='notifications' && unreadCount>0 && (showCollapsed || (isMobile && !mobileOpen)) && (
              <span style={{position:'absolute',top:-5,right:-5,background:'#E55050',color:'#fff',borderRadius:'50%',minWidth:14,height:14,fontSize:8,fontWeight:900,display:'flex',alignItems:'center',justifyContent:'center',padding:'0 2px',lineHeight:1}}>
                {unreadCount>9?'9+':unreadCount}
              </span>
            )}
            {['galerie','copies','marche'].includes(n.id) && sectionBadges[n.id]>0 && !((n.id==='copies'||n.id==='marche') && !accesGrowth()) && (showCollapsed || (isMobile && !mobileOpen)) && (
              <span style={{position:'absolute',top:-5,right:-5,background:'#E55050',color:'#fff',borderRadius:'50%',minWidth:14,height:14,fontSize:8,fontWeight:900,display:'flex',alignItems:'center',justifyContent:'center',padding:'0 2px',lineHeight:1}}>
                {sectionBadges[n.id]>9?'9+':sectionBadges[n.id]}
              </span>
            )}
            {n.id==='suivi' && activeBriefsCount>0 && (showCollapsed || (isMobile && !mobileOpen)) && (
              <span style={{position:'absolute',top:-3,right:-3,width:8,height:8,borderRadius:'50%',background:'#22C55E',boxShadow:'0 0 6px #22C55E'}}/>
            )}
          </div>
          {!(showCollapsed || (isMobile && !mobileOpen)) && <span style={{flex:1}}>{n.label}</span>}
          {(showCollapsed || (isMobile && !mobileOpen)) && <span style={{fontSize:8.5,fontWeight:700,letterSpacing:'-0.1px',lineHeight:1,color:active===n.id?C.accent:C.sec}}>{n.court || n.label}</span>}
          {!(showCollapsed || (isMobile && !mobileOpen)) && (n.id==='copies'||n.id==='marche') && !accesGrowth() && <Icon name="lock" size={11} color={C.muted}/>}
          {!(showCollapsed || (isMobile && !mobileOpen)) && n.id==='notifications' && unreadCount>0 && (
            <span style={{background:'#E55050',color:'#fff',borderRadius:10,padding:'1px 6px',fontSize:9,fontWeight:900,minWidth:16,textAlign:'center',marginLeft:'auto'}}>
              {unreadCount>9?'9+':unreadCount}
            </span>
          )}
          {!(showCollapsed || (isMobile && !mobileOpen)) && ['galerie','copies','marche'].includes(n.id) && sectionBadges[n.id]>0 && !((n.id==='copies'||n.id==='marche') && !accesGrowth()) && (
            <span style={{background:'#E55050',color:'#fff',borderRadius:10,padding:'1px 6px',fontSize:9,fontWeight:900,minWidth:16,textAlign:'center',marginLeft:'auto'}}>
              {sectionBadges[n.id]>9?'9+':sectionBadges[n.id]}
            </span>
          )}
          {!(showCollapsed || (isMobile && !mobileOpen)) && n.id==='suivi' && activeBriefsCount>0 && (
            <span style={{display:'flex',alignItems:'center',gap:4,background:'rgba(34,197,94,0.14)',border:'1px solid rgba(34,197,94,0.35)',color:'#22C55E',borderRadius:20,padding:'2px 8px',fontSize:9,fontWeight:800,marginLeft:'auto',letterSpacing:'0.3px',boxShadow:'0 0 8px rgba(34,197,94,0.25)'}}>
              <span style={{width:5,height:5,borderRadius:'50%',background:'#22C55E'}}/> EN COURS
            </span>
          )}
        </button>
        )}
        </Fragment>
      );})}
    </nav>

    <div style={{padding:showCollapsed?'12px 0 calc(12px + env(safe-area-inset-bottom, 0px))':'12px 14px calc(12px + env(safe-area-inset-bottom, 0px))',borderTop:`1px solid ${C.border}`}}>

      {!showCollapsed && !chargement && !(isMobile && !mobileOpen) && !isMember() && subscription?.plan !== 'scale' && (() => {
        // Progression normale : Starter → Pro → Scale. Un visiteur sans abonnement actif — ou un
        // ancien compte Discovery (offre retirée de la vente) — est orienté vers Starter.
        const nextPlanId = (!subscription?.active || subscription.plan === 'discovery' || subscription.plan === 'oneshot' || subscription.plan === 'test') ? 'starter'
                          : subscription.plan === 'starter' ? 'pro' : 'scale';
        const nextPlan = PLANS.find(pl => pl.id === nextPlanId);
        if (!nextPlan) return null;
        const nextCycle = 'monthly';
        const cycleData = nextPlan[nextCycle];
        return (
          <div style={{padding:'13px',borderRadius:8,background:'rgba(45,127,249,0.08)',border:'1px solid rgba(45,127,249,0.18)',marginTop:10}}>
            {/* Un abonné voit l'offre au-dessus de la sienne : on le dit, sinon il croit que c'est son forfait. */}
            {subscription?.active && <div style={{fontSize:10,color:C.sec,marginBottom:3}}>Votre offre : {(PLANS.find(pl=>pl.id===subscription.plan)||{}).name || subscription.plan}. Pour aller plus loin :</div>}
            <div style={{fontSize:11,color:C.accent,fontWeight:700,marginBottom:2}}>{nextPlan.name}</div>
            <div style={{fontSize:10,color:C.sec,lineHeight:1.4,marginBottom:7}}>{nextPlan.creativesPerMonth} créatives / mois · {nextPlan.produitsLabel}</div>
            <div style={{fontSize:taillePrix(convertPrice(cycleData.price),15),color:C.text,fontWeight:700,marginBottom:8}}>{convertPrice(cycleData.price)}<span style={{fontSize:10,color:C.sec,fontWeight:400}}>/mois</span></div>
            <button onClick={() => {
              const productId = checkoutIdFor(nextPlan.id, nextCycle);
              if (onOpenPayment && productId) { startCheckout(productId, onOpenPayment); return; }
              const popup = window.open('', '_blank') || window;
              popup.location.href = cycleData.checkout;
            }}
              style={{display:'flex',alignItems:'center',justifyContent:'center',gap:6,width:'100%',padding:'8px',borderRadius:6,border:'none',background:C.accent,color:'#fff',fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
              {subscription?.active ? `Passer à ${nextPlan.name}` : 'Commencer'} <Icon name="arrow" size={11} color="#fff"/>
            </button>
          </div>
        );
      })()}
    </div>
  </aside>
  );
};

const EMPTY_PRODUCT = {
  nom:'', pricing:'', promo:'', lien:'', utilite:'', cible:'', pays:'', notes:'',
  couleur1:'', couleur2:'', couleur3:'', photo:null, logo:null, marque:'', deliveries:[], marche:null,
  documents:[], documents_modifies:false,
  galerie_images:[], galerie_aspects:{}, avis_captures:[], avis_textes:[],
  garantie:'', livraison_paiement:'', prix_par_pays:{},
};

// Field extrait hors du composant Produits pour éviter la perte de focus (re-mount à chaque keystroke)
// v7.9 — Détecte l'écran de téléphone (≤ 768 px) et suit le redimensionnement / la rotation.
const useEcranMobile = () => {
  const lire = () => { try { return window.matchMedia('(max-width:768px)').matches; } catch (e) { return false; } };
  const [m, setM] = useState(lire);
  useEffect(() => {
    let mq; try { mq = window.matchMedia('(max-width:768px)'); } catch (e) { return; }
    const f = () => setM(mq.matches);
    mq.addEventListener ? mq.addEventListener('change', f) : mq.addListener(f);
    return () => { mq.removeEventListener ? mq.removeEventListener('change', f) : mq.removeListener(f); };
  }, []);
  return m;
};
// Champ multi-lignes qui GRANDIT avec le texte (2 lignes au minimum, 14 au maximum) : on voit toujours ce qu'on écrit.
const AutoTextarea = ({ value, minRows = 2, maxRows = 14, style, ...rest }) => {
  const ref = useRef(null);
  const ajuster = () => {
    const el = ref.current; if (!el) return;
    el.style.height = 'auto';
    const cs = window.getComputedStyle(el);
    const lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.35;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    const min = lh * minRows + pad, max = lh * maxRows + pad;
    el.style.height = Math.min(Math.max(el.scrollHeight + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0), min), max) + 'px';
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  };
  useEffect(ajuster, [value]);
  useEffect(() => { const f = () => ajuster(); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
  return <textarea ref={ref} rows={minRows} value={value} style={{ ...style, resize: 'none', lineHeight: 1.4, overflow: 'hidden' }} {...rest}/>;
};

const Field = ({label, k, required, textarea, placeholder, hint, type='text', form, setForm, errors, C, auto=false}) => {
  const err = errors?.[k];
  const [focused, setFocused] = useState(false);
  const common = {
    value: form[k] || '',
    onChange: e => setForm(f=>({...f,[k]:e.target.value})),
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    placeholder: placeholder || '',
    style:{
      width:'100%', padding:'9px 11px', borderRadius:8,
      background: focused ? 'rgba(45,127,249,0.05)' : 'rgba(255,255,255,0.04)',
      border:`1px solid ${err?C.accent:focused?'rgba(45,127,249,0.5)':C.border}`,
      boxShadow: focused ? '0 0 0 3px rgba(45,127,249,0.1)' : 'none',
      color:C.text,
      fontSize:13,
      fontFamily:'inherit', outline:'none', resize:'vertical', boxSizing:'border-box',
      transition:'border-color 0.15s, box-shadow 0.15s, background 0.15s',
      WebkitAppearance:'none', WebkitTextSizeAdjust:'100%',
    },
  };
  return (
    <div>
      <label style={{fontSize:11,color:C.sec,fontWeight:600,marginBottom:hint?3:6,display:'block'}}>
        {label}{required && <span style={{color:C.accent}}> *</span>}
        {auto && <span style={{marginLeft:8,fontSize:9.5,fontWeight:700,color:C.accent}}>rempli automatiquement</span>}
      </label>
      {hint && <div style={{fontSize:10.5,color:C.muted,marginBottom:6,lineHeight:1.4}}>{hint}</div>}
      {textarea ? <AutoTextarea {...common}/> : <input type={type} {...common}/>}
    </div>
  );
};

// ── Marchés cibles ─────────────────────────────────────────────────────────
// Un produit peut se vendre sur plusieurs marchés. On les stocke dans le champ `pays` existant,
// séparés par des virgules ("Sénégal, Mali, Côte d'Ivoire") : aucune migration de base de données,
// et tout ce qui lisait `pays` (serveur, Factory, Ava) continue de fonctionner.
const parseMarches = (pays) => [...new Set(String(pays || '').split(/[,;/|\n]+/).map(x => x.trim()).filter(Boolean))];
const MARCHES_SUGGERES = ['Sénégal','Côte d\'Ivoire','Mali','Burkina Faso','Guinée','Bénin','Togo','Niger','Cameroun','Gabon','Congo','RDC','Maroc','Algérie','Tunisie','Mauritanie','Madagascar','France','Belgique','Ghana','Nigeria','Kenya'];

// ── Marchés : langue, apparence des personnages, devise ─────────────────────────────────
// Sert à décider si plusieurs pays peuvent être produits dans UNE seule demande. Deux pays sont compatibles
// s'ils partagent la même langue ET la même apparence des personnages montrés dans les créatives. La devise ne
// bloque rien : si le prix diffère d'un pays à l'autre, les créatives n'affichent simplement pas de prix.
// Un pays absent de cette table n'est jamais bloqué (il suit le groupe principal). Cameroun (bilingue) et
// Mauritanie (apparences très variées) sont volontairement « à part ».
// NB : cette table existe aussi côté serveur (server) — toute modification se fait aux deux endroits.
const MARCHES_LANGUES = { fr:'français', en:'anglais', ar_fr:'arabe / français', mg:'malgache / français', pt:'portugais' };
const MARCHES_APPARENCES = { afrique_noire:'Afrique subsaharienne', maghreb:'Maghreb', europe:'Europe', ocean_indien:'océan Indien' };
const MARCHES_INFOS = {
  'senegal':{n:'Sénégal',l:'fr',a:'afrique_noire',d:'XOF'}, 'mali':{n:'Mali',l:'fr',a:'afrique_noire',d:'XOF'},
  'cote d ivoire':{n:"Côte d'Ivoire",l:'fr',a:'afrique_noire',d:'XOF'}, 'burkina faso':{n:'Burkina Faso',l:'fr',a:'afrique_noire',d:'XOF'},
  'benin':{n:'Bénin',l:'fr',a:'afrique_noire',d:'XOF'}, 'togo':{n:'Togo',l:'fr',a:'afrique_noire',d:'XOF'},
  'niger':{n:'Niger',l:'fr',a:'afrique_noire',d:'XOF'}, 'guinee':{n:'Guinée',l:'fr',a:'afrique_noire',d:'GNF'},
  'gabon':{n:'Gabon',l:'fr',a:'afrique_noire',d:'XAF'}, 'congo':{n:'Congo',l:'fr',a:'afrique_noire',d:'XAF'},
  'tchad':{n:'Tchad',l:'fr',a:'afrique_noire',d:'XAF'}, 'rdc':{n:'RDC',l:'fr',a:'afrique_noire',d:'CDF'},
  'burundi':{n:'Burundi',l:'fr',a:'afrique_noire',d:'BIF'}, 'rwanda':{n:'Rwanda',l:'fr',a:'afrique_noire',d:'RWF'},
  'nigeria':{n:'Nigeria',l:'en',a:'afrique_noire',d:'NGN'}, 'ghana':{n:'Ghana',l:'en',a:'afrique_noire',d:'GHS'},
  'kenya':{n:'Kenya',l:'en',a:'afrique_noire',d:'KES'}, 'tanzanie':{n:'Tanzanie',l:'en',a:'afrique_noire',d:'TZS'},
  'ouganda':{n:'Ouganda',l:'en',a:'afrique_noire',d:'UGX'}, 'zambie':{n:'Zambie',l:'en',a:'afrique_noire',d:'ZMW'},
  'afrique du sud':{n:'Afrique du Sud',l:'en',a:'afrique_noire',d:'ZAR'},
  'maroc':{n:'Maroc',l:'ar_fr',a:'maghreb',d:'MAD'}, 'algerie':{n:'Algérie',l:'ar_fr',a:'maghreb',d:'DZD'}, 'tunisie':{n:'Tunisie',l:'ar_fr',a:'maghreb',d:'TND'},
  'madagascar':{n:'Madagascar',l:'mg',a:'ocean_indien',d:'MGA'},
  'france':{n:'France',l:'fr',a:'europe',d:'EUR'}, 'belgique':{n:'Belgique',l:'fr',a:'europe',d:'EUR'},
  'cameroun':{n:'Cameroun',mixte:'marché bilingue (français et anglais)',d:'XAF'},
  'mauritanie':{n:'Mauritanie',mixte:'apparence des personnes très variée',d:'MRU'},
};
const MARCHES_ALIAS = { 'senegal':'senegal','sn':'senegal','cote divoire':'cote d ivoire','ci':'cote d ivoire','ivory coast':'cote d ivoire','cotedivoire':'cote d ivoire','burkina':'burkina faso','bf':'burkina faso','guinee conakry':'guinee','guinea':'guinee','congo brazzaville':'congo','republique du congo':'congo','congo kinshasa':'rdc','republique democratique du congo':'rdc','drc':'rdc','cameroon':'cameroun','mauritania':'mauritanie','morocco':'maroc','algeria':'algerie','tunisia':'tunisie','tanzania':'tanzanie','uganda':'ouganda','zambia':'zambie','south africa':'afrique du sud','togo':'togo','benin':'benin','mali':'mali','niger':'niger','ml':'mali','tg':'togo','bj':'benin','ng':'nigeria','gh':'ghana','ke':'kenya','cm':'cameroun','ga':'gabon','ma':'maroc','dz':'algerie','tn':'tunisie','mg':'madagascar','fr':'france','be':'belgique' };
const _cleMarche = (s) => { const k = String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); return MARCHES_INFOS[k] ? k : (MARCHES_ALIAS[k] || k); };
const infoMarche = (nom) => MARCHES_INFOS[_cleMarche(nom)] || null;
// Une ville saisie avec son pays (« Abidjan, Côte d'Ivoire ») est UN seul marché, pas deux pays.
const VILLES_PAYS = { abidjan:'cote d ivoire', bouake:'cote d ivoire', dakar:'senegal', thies:'senegal', touba:'senegal', bamako:'mali', ouagadougou:'burkina faso', cotonou:'benin', lome:'togo', conakry:'guinee', niamey:'niger', douala:'cameroun', yaounde:'cameroun', libreville:'gabon', brazzaville:'congo' };
const fusionnerVilles = (liste) => {
  const cles = liste.map(_cleMarche);
  const villes = {};
  const garde = liste.filter((m, i) => {
    const pays = VILLES_PAYS[cles[i]];
    const j = pays ? cles.findIndex((k, jj) => jj !== i && k === pays) : -1;
    if (j >= 0) { villes[liste[j]] = m; return false; }
    return true;
  });
  return { marches: garde, villes };
};

// devise-v1 (19 nov. 2026) — LA VRAIE DEVISE DU PRODUIT. Le prix de la marque fait foi (« 100 000 GNF » reste en GNF) ;
// à défaut, la devise déclarée par l'analyste, puis celle du pays. Jamais « FCFA » par défaut sur un produit vendu ailleurs.
const DEVISE_LIBELLE = { XOF:'FCFA', XAF:'FCFA', GNF:'GNF', CDF:'FC', EUR:'€', USD:'$', NGN:'₦', GHS:'GH₵', KES:'KSh', MAD:'MAD', DZD:'DA', TND:'DT', MGA:'Ar', RWF:'RWF', BIF:'FBu', MRU:'MRU', TZS:'TSh', UGX:'USh', ZMW:'ZK', ZAR:'R' };
const DEVISE_MOTIFS = [[/\bgnf\b|francs?\s*guin|\bfg\b/i,'GNF'],[/\bxaf\b/i,'XAF'],[/\bxof\b/i,'XOF'],[/f\s?cfa|\bcfa\b/i,'CFA'],[/€|\beur(o|os)?\b/i,'EUR'],[/₦|\bngn\b|naira/i,'NGN'],[/₵|\bghs\b|cedi/i,'GHS'],[/\bmad\b|dirham|\bdhs?\b/i,'MAD'],[/\bdzd\b|dinars?\s*alg|\bda\b/i,'DZD'],[/\btnd\b|dinars?\s*tun/i,'TND'],[/\bkes\b|\bksh\b/i,'KES'],[/\bcdf\b|francs?\s*congol/i,'CDF'],[/\bmga\b|ariary/i,'MGA'],[/\brwf\b/i,'RWF'],[/\bbif\b|fbu/i,'BIF'],[/\bmru\b|ouguiya/i,'MRU'],[/\busd\b|\$/i,'USD']];
const deviseDuTexte = (t) => { const s = String(t || ''); for (const [re, d] of DEVISE_MOTIFS) if (re.test(s)) return d; return null; };
const deviseProduit = (p, m) => {
  const pays = parseMarches(p && p.pays);
  const dPays = pays.length ? (infoMarche(pays[0]) || {}).d : null;
  let d = deviseDuTexte(p && p.pricing);
  if (d === 'CFA') d = dPays === 'XAF' ? 'XAF' : 'XOF';
  if (!d) { const dm = m && ((m.positionnement && m.positionnement.prix_recommande && m.positionnement.prix_recommande.devise) || m.devise); if (dm) d = String(dm).toUpperCase(); }
  return d || dPays || 'XOF';
};
const libelleDevise = (code) => DEVISE_LIBELLE[code] || code || '';
const formaterMontant = (n, code) => (typeof n === 'number' && isFinite(n)) ? Math.round(n).toLocaleString('fr-FR') + ' ' + libelleDevise(code) : (n || '—');

// Option « voix en langue locale » RETIRÉE d'AdBoard (17 nov. 2026, langue-locale-retiree-v1) : elle reviendra quand l'agent vidéo aura été testé en back-end.
// Les voix restent dans la langue du marché (MARCHES_INFOS[..].l). La table des langues locales est conservée côté serveur (coupée par défaut).
// Classe de compatibilité : deux marchés de même classe peuvent partager une demande.
const classeMarche = (nom) => { const i = infoMarche(nom); if (!i) return 'inconnu'; return i.mixte ? 'mixte:' + _cleMarche(nom) : i.l + '|' + i.a; };
// Raison (en français, pour le client) pour laquelle `nom` ne peut pas être produit avec `ref`.
const raisonIncompatibilite = (nom, ref) => {
  const a = infoMarche(nom), b = infoMarche(ref);
  if (!a || !b) return '';
  if (a.mixte) return a.mixte + ' : il faut une demande à part pour choisir la langue et l’apparence des personnages';
  if (b.mixte) return 'le marché ' + (b.n) + ' (' + b.mixte + ') doit être produit à part';
  const dl = a.l !== b.l, da = a.a !== b.a;
  if (dl && da) return 'langue et apparence des personnages différentes (' + MARCHES_LANGUES[a.l] + ', ' + MARCHES_APPARENCES[a.a] + ' — contre ' + MARCHES_LANGUES[b.l] + ', ' + MARCHES_APPARENCES[b.a] + ')';
  if (dl) return 'langue différente (' + MARCHES_LANGUES[a.l] + ' au lieu de ' + MARCHES_LANGUES[b.l] + ')';
  return 'apparence des personnages différente (' + MARCHES_APPARENCES[a.a] + ' au lieu de ' + MARCHES_APPARENCES[b.a] + ')';
};
// Sépare une liste de marchés en { retenus, ecartes:[{nom, raison}] }. Groupe principal = le plus nombreux
// (à égalité, celui du premier de la liste), ou celui du marché `prefere` s'il est fourni. Les marchés absents
// de la table suivent le groupe principal.
const analyserMarches = (liste, prefere) => {
  const noms = [...new Set((liste || []).map(x => String(x || '').trim()).filter(Boolean))];
  const classes = new Map();
  noms.forEach(n => { const c = classeMarche(n); if (c === 'inconnu') return; if (!classes.has(c)) classes.set(c, []); classes.get(c).push(n); });
  let principale = null;
  if (prefere && classeMarche(prefere) !== 'inconnu') principale = classeMarche(prefere);
  else { let max = 0; classes.forEach((v, k) => { if (v.length > max) { max = v.length; principale = k; } }); }
  const retenus = [], ecartes = [];
  const ref = principale ? (classes.get(principale) || [])[0] : null;
  noms.forEach(n => {
    const c = classeMarche(n);
    if (c === 'inconnu' || c === principale) retenus.push(n);
    else ecartes.push({ nom: n, raison: raisonIncompatibilite(n, ref) });
  });
  return { retenus, ecartes, reference: ref };
};
// Le prix peut figurer sur une créative seulement s'il est identique sur tous les marchés retenus.
// `prixParPays` : { pays: texte du prix } ; `prixGeneral` : prix de la fiche, utilisé pour les pays non précisés.
const _normPrix = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
// Prix par pays à enregistrer : uniquement les marchés encore présents dans la fiche et réellement remplis.
const prixParPaysNettoye = (product) => {
  const marches = parseMarches(product && product.pays);
  const src = (product && product.prix_par_pays && typeof product.prix_par_pays === 'object') ? product.prix_par_pays : {};
  const out = {};
  marches.forEach(m => { const v = String(src[m] || '').trim(); if (v) out[m] = v.slice(0, 160); });
  return out;
};
const prixAffichable = (retenus, prixParPays, prixGeneral) => {
  if (!retenus || retenus.length < 2) return true;
  const vus = new Set(retenus.map(m => _normPrix((prixParPays && prixParPays[m]) || prixGeneral)));
  return vus.size === 1;
};


const MarchesField = ({ form, setForm, errors, C }) => {
  const [rows, setRows] = useState(() => { const m = parseMarches(form.pays); return m.length ? m : ['']; });
  // Resynchronise quand le champ change de l'extérieur (pré-remplissage depuis le lien, ouverture
  // d'un produit existant) — sans écraser une ligne vide que le client vient d'ajouter.
  useEffect(() => {
    const actuel = rows.map(r => r.trim()).filter(Boolean).join(', ');
    if (actuel !== (form.pays || '')) { const m = parseMarches(form.pays); setRows(m.length ? m : ['']); }
  }, [form.pays]);
  const maj = (next) => { setRows(next); setForm(f => ({ ...f, pays: next.map(r => r.trim()).filter(Boolean).join(', ') })); };
  const err = errors?.pays;
  const marchesActifs = rows.map(r => r.trim()).filter(Boolean);
  const [prixOuvert, setPrixOuvert] = useState(() => Object.keys(form.prix_par_pays || {}).length > 0);
  const majPrix = (m, v) => setForm(f => ({ ...f, prix_par_pays: { ...(f.prix_par_pays || {}), [m]: v } }));
  return (
    <div>
      <label style={{fontSize:11,color:C.sec,fontWeight:600,marginBottom:3,display:'block'}}>Marché cible<span style={{color:C.accent}}> *</span></label>
      <div style={{fontSize:10.5,color:C.muted,marginBottom:6,lineHeight:1.4}}>Le pays où vous vendez. Plusieurs pays ? Ajoutez-les avec +.</div>
      <datalist id="liste-marches">{MARCHES_SUGGERES.map(m => <option key={m} value={m}/>)}</datalist>
      <div style={{display:'flex',flexDirection:'column',gap:6}}>
        {rows.map((r, i) => (
          <div key={i} style={{display:'flex',gap:6,alignItems:'center'}}>
            <input list="liste-marches" value={r} onChange={e => maj(rows.map((x, j) => j === i ? e.target.value : x))}
              placeholder={i === 0 ? 'Ex : Sénégal' : 'Autre marché, ex : Mali'}
              style={{flex:1,minWidth:0,padding:'9px 11px',borderRadius:8,background:'rgba(255,255,255,0.04)',border:`1px solid ${err && i===0 ? C.accent : C.border}`,color:C.text,fontSize:13,fontFamily:'inherit',outline:'none',boxSizing:'border-box'}}/>
            {rows.length > 1 && (
              <button type="button" onClick={() => maj(rows.filter((_, j) => j !== i))} title="Retirer ce marché"
                style={{width:30,height:34,borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                <Icon name="x" size={11} color={C.sec}/>
              </button>
            )}
          </div>
        ))}
      </div>
      <button type="button" onClick={() => setRows([...rows, ''])}
        style={{marginTop:7,display:'inline-flex',alignItems:'center',gap:5,padding:'5px 10px',borderRadius:7,border:`1px dashed ${C.border}`,background:'transparent',cursor:'pointer',color:C.sec,fontSize:11,fontFamily:'inherit'}}>
        <Icon name="plus" size={11} color={C.sec}/> Ajouter un marché
      </button>
      {marchesActifs.length > 1 && (
        <div style={{marginTop:10}}>
          {!prixOuvert ? (
            <button type="button" onClick={() => setPrixOuvert(true)}
              style={{background:'none',border:'none',padding:0,color:C.sec,fontSize:11.5,cursor:'pointer',fontFamily:'inherit',display:'inline-flex',alignItems:'center',gap:5}}>
              <Icon name="plus" size={11} color={C.sec}/> Le prix change selon le pays ? <span style={{color:C.muted}}>(facultatif)</span>
            </button>
          ) : (
            <div style={{padding:'10px 12px',borderRadius:9,background:'rgba(255,255,255,0.035)',border:`1px solid ${C.border}`}}>
              <div style={{fontSize:11,color:C.sec,fontWeight:600,marginBottom:3}}>Prix par pays</div>
              <div style={{fontSize:10.5,color:C.muted,marginBottom:8,lineHeight:1.4}}>Remplissez seulement les pays où le prix est différent de l'offre ci-dessus. Si le prix change, il n'apparaît pas sur les visuels qui couvrent plusieurs pays.</div>
              <div style={{display:'flex',flexDirection:'column',gap:6}}>
                {marchesActifs.map(m => (
                  <div key={m} style={{display:'flex',alignItems:'center',gap:8}}>
                    <span style={{width:92,flexShrink:0,fontSize:11.5,color:C.sec,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{m}</span>
                    <input value={(form.prix_par_pays || {})[m] || ''} onChange={e => majPrix(m, e.target.value)} placeholder="Même prix"
                      style={{flex:1,minWidth:0,padding:'8px 10px',borderRadius:8,background:'rgba(255,255,255,0.04)',border:`1px solid ${C.border}`,color:C.text,fontSize:12.5,fontFamily:'inherit',outline:'none'}}/>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ── Document sur le produit (facultatif) ────────────────────────────────────────
const DOC_MAX_OCTETS = 10 * 1024 * 1024;
const DOC_EXTENSIONS = '.pdf,.md,.txt,.csv,.docx,.xlsx,.pptx';
const tailleLisible = (o) => o > 1048576 ? `${(o/1048576).toFixed(1)} Mo` : `${Math.max(1, Math.round(o/1024))} Ko`;

const DocumentsField = ({ form, setForm, C }) => {
  const ref = useRef(null);
  const [envoi, setEnvoi] = useState(false);
  const [msg, setMsg] = useState('');
  const docs = form.documents || [];
  const choisir = async (e) => {
    const fichiers = Array.from(e.target.files || []);
    e.target.value = '';
    if (!fichiers.length) return;
    setMsg(''); setEnvoi(true);
    const session = await sbAuth.refreshSession();
    const ajoutes = [];
    const refuses = [];
    for (const f of fichiers) {
      if (f.size > DOC_MAX_OCTETS) { refuses.push(`${f.name} (plus de 10 Mo)`); continue; }
      const url = session ? await sbProducts.uploadDocument(session, f) : null;
      if (url) ajoutes.push({ name: f.name, url, size: f.size }); else refuses.push(f.name);
    }
    if (ajoutes.length) setForm(fm => ({ ...fm, documents: [...(fm.documents || []), ...ajoutes], documents_modifies: true }));
    if (refuses.length) setMsg(`Non ajouté : ${refuses.join(', ')}. Vérifiez la taille (10 Mo max) et réessayez.`);
    setEnvoi(false);
  };
  return (
    <div>
      <label style={{fontSize:11,color:C.sec,fontWeight:600,marginBottom:3,display:'block'}}>Document interne sur votre produit, marché, cible, etc. (facultatif)</label>
      <div style={{fontSize:10.5,color:C.muted,marginBottom:8,lineHeight:1.4}}>
        Vous avez un document sur votre produit, votre marché ou votre cible (fiche produit, présentation, catalogue, étude, historique de ce que vous avez déjà fait) ? Envoyez-le tel quel : cela nous donne l'historique et rend nos créatives plus justes.
      </div>
      <input ref={ref} type="file" accept={DOC_EXTENSIONS} multiple style={{display:'none'}} onChange={choisir}/>
      {docs.length > 0 && (
        <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:8}}>
          {docs.map((d, i) => (
            <div key={d.url || i} style={{display:'flex',alignItems:'center',gap:8,padding:'7px 10px',borderRadius:8,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.04)'}}>
              <Icon name="file" size={13} color={C.sec}/>
              <span style={{flex:1,minWidth:0,fontSize:11.5,color:C.text,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{d.name}</span>
              {d.size ? <span style={{fontSize:10,color:C.muted,flexShrink:0}}>{tailleLisible(d.size)}</span> : null}
              <button type="button" title="Retirer" onClick={() => setForm(fm => ({ ...fm, documents: (fm.documents || []).filter((_, j) => j !== i), documents_modifies: true }))}
                style={{width:20,height:20,borderRadius:'50%',border:'none',background:'rgba(255,255,255,0.12)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,padding:0}}>
                <Icon name="x" size={9} color={C.sec}/>
              </button>
            </div>
          ))}
        </div>
      )}
      <button type="button" onClick={() => !envoi && ref.current?.click()} disabled={envoi}
        style={{display:'inline-flex',alignItems:'center',gap:6,padding:'8px 12px',borderRadius:8,border:`1px dashed ${C.border}`,background:'transparent',cursor:envoi?'default':'pointer',color:C.sec,fontSize:11.5,fontFamily:'inherit'}}>
        <Icon name="upload" size={13} color={C.sec}/> {envoi ? 'Envoi en cours…' : 'Ajouter un fichier'}
      </button>
      <div style={{fontSize:10,color:C.muted,marginTop:6}}>PDF, Word, texte, Excel ou PowerPoint · 10 Mo max par fichier</div>
      {msg && <div style={{fontSize:10.5,color:'#E55050',marginTop:6}}>{msg}</div>}
    </div>
  );
};


// Passage ligne Supabase -> produit AdBoard (et inversement). Les nouvelles infos (emballage, avis, garanties)
// vivent dans UNE colonne jsonb `perso` ; logo et notes ont leur colonne. Rien d'autre à migrer.
// Les noms d'angles arrivent parfois avec la note de l'analyste collée derrière
// (« L'Énergie Anti-Sabordage * **Moteur dominant :** … », « Le repos nocturne retrouvé 19. Porte vers le noyau : … »).
// On ne garde que le nom. Même règle partout, donc les correspondances créative ↔ angle restent justes.
const nettoyerNomAngle = (s) => {
  const t = String(s || '').split(/\s*\*|\s\d{1,2}\.\s+(?=Porte|Lecture|Chemin|Noyau)|\s+\[|\s+(?=Porte vers le noyau)/)[0]
    .replace(/^\s*angle\s*\d+\s*[:—–-]\s*/i, '').replace(/[\s:;,.·—–-]+$/, '').trim();
  return t || String(s || '').trim();
};

const depuisLigneProduit = (p) => {
  const perso = (p && p.perso && typeof p.perso === 'object') ? p.perso : {};
  return {
    ...p,
    creatives: Array.isArray(p.creatives) ? p.creatives.map(c => (c && c.angle) ? { ...c, angle: nettoyerNomAngle(c.angle) } : c) : p.creatives,
    deliveries: Array.isArray(p.deliveries) ? p.deliveries.map(d => (d && Array.isArray(d.angles)) ? { ...d, angles: d.angles.map(a => (a && a.nom) ? { ...a, nom: nettoyerNomAngle(a.nom) } : a) } : d) : p.deliveries,
    photo: p.photo_url,
    logo: p.logo_url || null,
    notes: p.notes || '',
    // v7.4 — plus de catégorie « emballage » : les anciennes photos d'emballage rejoignent la galerie (aspect « autre »).
    galerie_images: [...new Set([...(Array.isArray(p.galerie_images) ? p.galerie_images : []), ...(Array.isArray(perso.packaging_images) ? perso.packaging_images : [])])].slice(0, 10),
    galerie_aspects: (perso.galerie_aspects && typeof perso.galerie_aspects === 'object') ? perso.galerie_aspects : {},
    avis_captures: Array.isArray(perso.avis_captures) ? perso.avis_captures : [],
    avis_textes: Array.isArray(perso.avis_textes) ? perso.avis_textes : [],
    garantie: perso.garantie || '',
    livraison_paiement: perso.livraison_paiement || '',
    prix_par_pays: (perso.prix_par_pays && typeof perso.prix_par_pays === 'object') ? perso.prix_par_pays : {},
    cible_auto: !!perso.cible_auto,
    marque: perso.marque || '',
  };
};

// ── Supabase Products API ──────────────────────────────────────────────────
const sbProducts = {
  lastWarnings: [],
  async load(session) {
    if (!session?.access_token) return [];
    const r = await fetch(`${SUPABASE_URL}/rest/v1/products?select=*&user_id=eq.${wsOwner(sbAuth.getUser()?.id)}&order=created_at.asc`, {
      headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}` }
    });
    if (!r.ok) return [];
    const rows = await r.json();
    return rows.map(depuisLigneProduit);
  },
  async uploadPhoto(session, base64DataUrl) {
    if (!base64DataUrl || !base64DataUrl.startsWith('data:')) {
      console.warn('[Photo] Pas de base64 valide');
      return null;
    }
    try {
      console.log('[Photo] Conversion base64 → blob...');
      const blob = await fetch(base64DataUrl).then(r => r.blob());
      console.log(`[Photo] Blob: ${blob.type}, ${(blob.size/1024).toFixed(1)}KB`);
      const ext = blob.type.split('/')[1] || 'jpg';
      const filename = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const url = `${SUPABASE_URL}/storage/v1/object/product-photos/${filename}`;
      console.log('[Photo] Upload vers:', url);
      const r = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          apikey: SUPABASE_ANON,
          'Content-Type': blob.type,
          'x-upsert': 'true',
        },
        body: blob
      });
      const responseText = await r.text();
      console.log(`[Photo] Réponse Supabase: ${r.status}`, responseText);
      if (!r.ok) return null;
      const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/product-photos/${filename}`;
      console.log('[Photo] ✅ URL publique:', publicUrl);
      return publicUrl;
    } catch(e) {
      console.error('[Photo] Erreur:', e);
      return null;
    }
  },
  // Documents internes du client (PDF, Word, Markdown...) — même bucket que les photos, sous docs/.
  // Renvoie l'URL publique, ou null en cas d'échec (le formulaire affiche alors un message clair).
  async uploadDocument(session, file) {
    try {
      const propre = (file.name || 'document').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9._-]+/g,'_').slice(-80);
      const chemin = `docs/${Date.now()}_${propre}`;
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/product-photos/${chemin}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}`, apikey: SUPABASE_ANON, 'Content-Type': file.type || 'application/octet-stream', 'x-upsert': 'true' },
        body: file
      });
      if (!r.ok) { console.error('[Document] upload refusé', r.status, await r.text().catch(()=>'')); return null; }
      return `${SUPABASE_URL}/storage/v1/object/public/product-photos/${chemin}`;
    } catch(e) { console.error('[Document] Erreur:', e); return null; }
  },
  // Prépare le contenu à écrire : toute image encore en base64 est envoyée au stockage (jamais de gros base64
  // dans la base : risque de timeout). Retourne l'URL de la photo principale + les champs prêts à écrire.
  async preparerCorps(session, product) {
    sbProducts.lastWarnings = [];
    const cache = {};
    const perdu = () => { if (!sbProducts.lastWarnings.includes('images')) sbProducts.lastWarnings.push('images'); };
    const up = async (d) => {
      if (!d || typeof d !== 'string' || !d.startsWith('data:')) return d || null;
      if (!(d in cache)) cache[d] = await sbProducts.uploadPhoto(session, d);
      if (!cache[d]) perdu();
      return cache[d] || null;
    };
    const liste = async (l) => { const out = []; for (const u of (l || [])) { const r = await up(u); if (r) out.push(r); } return out; };
    const photoUrl = await up(product.photo);
    const logoUrl = await up(product.logo);
    const galerie = [], aspects = {};
    for (const u of (product.galerie_images || [])) { const r = await up(u); if (r) { galerie.push(r); const a = (product.galerie_aspects || {})[u]; if (a) aspects[r] = a; } }
    const avis = await liste(product.avis_captures);
    return {
      photoUrl, logoUrl,
      champs: {
        nom: product.nom, pricing: product.pricing, promo: product.promo || '',
        lien: product.lien || '', utilite: product.utilite || '', cible: product.cible || '',
        pays: product.pays, couleur1: product.couleur1 || '', couleur2: product.couleur2 || '',
        couleur3: product.couleur3 || '', photo_url: photoUrl,
        galerie_images: galerie,
        logo_url: logoUrl, notes: product.notes || '',
        perso: {
          galerie_aspects: aspects, avis_captures: avis, avis_textes: product.avis_textes || [],
          garantie: product.garantie || '', livraison_paiement: product.livraison_paiement || '',
          prix_par_pays: prixParPaysNettoye(product),
          cible_auto: !!(product.cible && product.cible_auto),
          marque: (product.marque || '').trim(),
        },
      },
      locaux: { marque: (product.marque || '').trim(), logo: logoUrl, notes: product.notes || '', galerie_images: galerie, galerie_aspects: aspects, avis_captures: avis, avis_textes: product.avis_textes || [], garantie: product.garantie || '', livraison_paiement: product.livraison_paiement || '', prix_par_pays: prixParPaysNettoye(product) },
    };
  },
  // Écrit en base. Si une colonne récente n'existe pas encore (migration SQL non faite), retente sans elle plutôt que
  // de perdre tout le produit — et le signale (lastWarnings contient 'colonnes') pour que l'écran prévienne.
  async envoyerProduit(url, method, headers, body) {
    const paliers = [[], ['logo_url', 'notes', 'perso'], ['logo_url', 'notes', 'perso', 'documents']];
    let r = null, dernier = '';
    for (let i = 0; i < paliers.length; i++) {
      const b = { ...body }; paliers[i].forEach(k => { delete b[k]; });
      const corps = JSON.stringify(b);
      if (corps === dernier) continue;
      dernier = corps;
      r = await fetch(url, { method, headers, body: corps });
      if (r.ok) { if (i > 0 && !sbProducts.lastWarnings.includes('colonnes')) sbProducts.lastWarnings.push('colonnes'); return r; }
      if (![400, 404, 422].includes(r.status)) return r;
    }
    return r;
  },
  async save(session, product) {
    if (!session?.access_token) { console.warn('[Save] Pas de session'); return null; }
    const user = sbAuth.getUser();
    const userId = user?.id;
    if (!userId) { console.warn('[Save] Pas de user_id'); return null; }
    const prep = await sbProducts.preparerCorps(session, product);
    const body = {
      user_id: wsOwner(userId),
      ...prep.champs,
      ...(product.documents?.length ? { documents: product.documents } : {}),
    };
    const r = await sbProducts.envoyerProduit(`${SUPABASE_URL}/rest/v1/products`, 'POST',
      { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body);
    if (!r || !r.ok) {
      const err = r ? await r.text() : 'pas de réponse';
      console.error('sbProducts.save error:', err);
      return null;
    }
    const rows = await r.json();
    const out = depuisLigneProduit(rows[0]);
    if (sbProducts.lastWarnings.includes('colonnes')) Object.assign(out, prep.locaux); // colonnes absentes : on garde au moins l'affichage local
    return out;
  },
  async update(session, id, product) {
    if (!session?.access_token) return false;
    const prep = await sbProducts.preparerCorps(session, product);
    const body = {
      ...prep.champs,
      ...(product.documents_modifies ? { documents: product.documents || [] } : {}),
      updated_at: new Date().toISOString(),
    };
    const r = await sbProducts.envoyerProduit(`${SUPABASE_URL}/rest/v1/products?id=eq.${id}`, 'PATCH',
      { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' }, body);
    return !!(r && r.ok);
  },
  // Retourne { ok, reason }. Prefer: return=representation permet de savoir si une ligne a VRAIMENT été
  // supprimée : sans lui, une politique RLS qui interdit le DELETE répond « OK » sans rien supprimer.
  async delete(session, id) {
    if (!session?.access_token) return { ok: false, reason: 'session' };
    const r = await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${id}`, {
      method: 'DELETE',
      headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}`, Prefer: 'return=representation' }
    });
    if (!r.ok) {
      let detail = ''; try { const e = await r.json(); detail = e.message || e.details || ''; } catch(_) {}
      console.error('[Suppression produit] refusée par Supabase', r.status, detail);
      return { ok: false, reason: r.status === 409 ? 'liens' : 'refus', status: r.status, detail };
    }
    let rows = []; try { rows = await r.json(); } catch(_) {}
    if (!Array.isArray(rows) || rows.length === 0) {
      console.error('[Suppression produit] aucune ligne supprimée (droit de suppression manquant côté base ?)');
      return { ok: false, reason: 'aucune_ligne' };
    }
    return { ok: true };
  }
};

// ── Supabase Briefs API ────────────────────────────────────────────────────
const sbBriefs = {
  async loadForProducts(session, productIds) {
    if (!session?.access_token || !productIds.length) return [];
    const ids = productIds.map(id => `"${id}"`).join(',');
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/briefs?product_id=in.(${ids})&status=neq.cancelled&order=created_at.desc`,
      { headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}` } }
    );
    return r.ok ? r.json() : [];
  },
  async create(session, productId, quantity=9, marchesChoisis=null) {
    if (!session?.access_token) return null;
    const user = sbAuth.getUser();
    if (!user?.id) return null;
    // Passe désormais par le serveur (voir /briefs/create) qui revérifie les crédits avec des
    // données fraîches au moment exact de la création — l'ancienne insertion directe vers
    // Supabase faisait confiance à l'état local du client, qui pouvait être temporairement
    // faux juste après le chargement de la page (allBriefs pas encore rafraîchi), laissant
    // passer des demandes que le client n'avait plus les crédits pour couvrir.
    const r = await fetch('https://adstack-server.onrender.com/briefs/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(isMember() ? { Authorization: `Bearer ${session.access_token}` } : {}) },
      body: JSON.stringify({ userId: user.id, ...(isMember() ? { ownerId: WS.ownerId } : {}), productId, quantity, ...(marchesChoisis?.length ? { marchesChoisis } : {}) })
    });
    if (!r.ok) return { error: 'reseau' };
    const data = await r.json();
    if (data.error) return data; // { error: 'credits_insuffisants'|'plafond_production'|'abonnement_inactif', ... }
    return data.brief || null;
  },
  async cancel(session, briefId) {
    if (!session?.access_token) return false;
    if (isMember()) { // un membre n'annule que SA demande, via le serveur qui le vérifie
      const r = await teamFetch('/briefs/cancel', { method: 'POST', body: { briefId }, token: session.access_token });
      return !!r.ok;
    }
    const r = await fetch(`${SUPABASE_URL}/rest/v1/briefs?id=eq.${briefId}`, {
      method: 'PATCH',
      headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'cancelled', cancelled_at: new Date().toISOString() })
    });
    return r.ok;
  }
};

// ── Supabase Subscription API ──────────────────────────────────────────────
// Créatives accordées par période d'abonnement (30 jours) : TEST 12 · PERF+ 24 · GROWTH 48 · SCALE 96.
// Elles sont toutes disponibles dès le paiement : plus aucun rechargement hebdomadaire. Un lot = 6 créatives.
const PLAN_CREDITS_MOIS = { test: 12, starter: 24, pro: 48, scale: 96 };
const creditsDuForfait = (sub) => {
  const base = PLAN_CREDITS_MOIS[sub?.plan] ?? ((sub?.credits_per_week || 0) * 4);
  return sub?.cycle === 'quarterly' ? base * 3 : base;
};

const sbSub = {
  async load(session) {
    if (!session?.access_token) return null;
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/subscriptions?select=*&user_id=eq.${wsOwner(sbAuth.getUser()?.id)}&active=eq.true&limit=1`,
      { headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}` } }
    );
    if (!r.ok) return null;
    const rows = await r.json();
    return rows[0] || null;
  }
};

// ── Deux notions de statut de brief, utilisées PARTOUT dans le fichier de façon cohérente —
// cause profonde d'une bonne partie du chaos remonté : 5 variantes légèrement différentes de ces
// mêmes filtres existaient éparpillées (certaines oubliaient probleme_agence, d'autres oubliaient
// done), donnant des réponses différentes à "cette commande compte-t-elle encore ?" selon
// l'endroit du code qui posait la question — d'où des popups qui se contredisaient, une jauge qui
// ne se mettait pas à jour, une demande "fantôme" qui bloquait alors que Factory l'avait supprimée.
//
// briefCompteCredits — le brief a consommé un crédit d'abonnement et continue de compter dans le
// total utilisé, MÊME une fois livré (normal : l'image a été produite). Seuls "annulé" (client ou
// agence) libèrent le crédit.
function briefCompteCredits(b) { return !!b && b.status !== 'cancelled' && b.status !== 'probleme_agence'; }
// briefEstActif — le brief est RÉELLEMENT en cours de traitement, ni terminé ni annulé sous
// aucune forme. La SEULE notion à utiliser pour bloquer un doublon, occuper la capacité de
// production 24h, ou afficher "en production" sur une carte produit.
function briefEstActif(b) { return !!b && (b.status === 'pending' || b.status === 'in_production'); }

// Calcule les créatives disponibles dynamiquement
function computeCredits(sub, allBriefs) {
  if (!sub || !sub.active) return { total: 0, used: 0, available: 0, nextCreditDate: null };
  const consommes = allBriefs.filter(briefCompteCredits);
  // Pack (Discovery, ancienne offre retirée de la vente) : total fixe, jamais de rechargement.
  if (sub.type === 'pack') {
    const used = consommes.reduce((sum, b) => sum + (b.credits_used || 9), 0);
    const total = sub.total_credits || 0;
    return { total, used, available: Math.max(0, total - used), nextCreditDate: null };
  }
  // Abonnement : le volume du mois est disponible immédiatement. Seules les demandes faites depuis le dernier
  // paiement (début de la période) comptent ; chaque renouvellement remet la jauge à plein.
  const debut = sub.started_at ? new Date(sub.started_at).getTime() : 0;
  const used = consommes
    .filter(b => !debut || new Date(b.created_at).getTime() >= debut - 60000)
    .reduce((sum, b) => sum + (b.credits_used || 9), 0);
  const total = creditsDuForfait(sub);
  const nextCreditDate = sub.expires_at ? new Date(sub.expires_at) : null;
  return { total, used, available: Math.max(0, total - used), nextCreditDate };
}

// ── Plafond de charge : 36 images max en production simultanée (tous produits confondus)
// sur une fenêtre glissante de 24h depuis la création de chaque demande — protège la capacité
// de production réelle, indépendant des crédits d'abonnement (accordés au mois). 36 images = 6 lots par jour.
const PLAFOND_PRODUCTION_24H = 36;
// Volumes de production : 6 / 12 / 18 / 24 visuels (2 / 4 / 6 / 8 angles), par paliers de 6.
const QTE_PALIER = 6;
const QTE_MAX_DEMANDE = 24;
const MS_24H = 24 * 60 * 60 * 1000;

// Consommation inhabituelle — on demande confirmation (jamais de blocage) quand :
//  · c'est la toute première demande de la période et elle prend à elle seule la moitié du mois ou plus ;
//  · ou c'est la 4e demande (ou plus) en 24 h.
// Une montée progressive (6, puis 6, puis 12…) ne déclenche rien.
function consommationSuspecte(sub, allBriefs, qty) {
  if (!sub || !sub.active || sub.type === 'pack') return null;
  const cr = computeCredits(sub, allBriefs);
  if (!cr.total) return null;
  const debut = sub.started_at ? new Date(sub.started_at).getTime() : 0;
  const periode = allBriefs.filter(b => briefCompteCredits(b) && (!debut || new Date(b.created_at).getTime() >= debut - 60000));
  const seuil24 = Date.now() - MS_24H;
  const recents = periode.filter(b => new Date(b.created_at).getTime() >= seuil24);
  const premiere = periode.length === 0 && qty >= cr.total / 2;
  const rafale = recents.length + 1 >= 4;
  if (!premiere && !rafale) return null;
  const en24h = recents.reduce((s, b) => s + (b.credits_used || b.quantity || 0), 0) + qty;
  return {
    raison: premiere ? 'premiere' : 'rafale',
    qty, total: cr.total, en24h, nbDemandes24h: recents.length + 1,
    restant: Math.max(0, cr.available - qty),
    finPeriode: cr.nextCreditDate,
  };
}

function briefsActifsDans24h(allBriefs) {
  const seuil = Date.now() - MS_24H;
  return allBriefs
    .filter(b => briefEstActif(b) && new Date(b.created_at).getTime() >= seuil)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at)); // plus ancien en premier — expire le plus tôt
}

// Vérifie si une nouvelle demande de `qty` images passe sous le plafond. Si non : calcule la
// première heure précise à laquelle assez de demandes en cours seront sorties de la fenêtre de
// 24h pour que la nouvelle demande passe, ET la liste des demandes en cours qu'on pourrait
// annuler à la place pour la faire passer immédiatement.
function verifierPlafondProduction(allBriefs, qty) {
  const actifs = briefsActifsDans24h(allBriefs);
  const totalActuel = actifs.reduce((s, b) => s + (b.credits_used || b.quantity || 9), 0);
  if (totalActuel + qty <= PLAFOND_PRODUCTION_24H) return { autorise: true };

  // Simule la sortie progressive des demandes les plus anciennes de la fenêtre de 24h
  let restant = totalActuel;
  let prochaineDateLibre = null;
  for (const b of actifs) {
    restant -= (b.credits_used || b.quantity || 9);
    if (restant + qty <= PLAFOND_PRODUCTION_24H) {
      prochaineDateLibre = new Date(new Date(b.created_at).getTime() + MS_24H);
      break;
    }
  }
  return { autorise: false, totalActuel, actifs, prochaineDateLibre };
}

// ── Supabase Subscription & Credits ───────────────────────────────────────
const sbSubs = {
  async load(session) {
    if (!session?.access_token) return null;
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/subscriptions?select=*&user_id=eq.${wsOwner(sbAuth.getUser()?.id)}&order=started_at.desc&limit=1`,
      { headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}` } }
    );
    if (!r.ok) return null;
    const rows = await r.json();
    const sub = rows[0] || null;
    if (!sub) return null;
    // Sécurité : même si la DB dit active=true, on vérifie l'expiration réelle côté client
    if (sub.expires_at && new Date(sub.expires_at) < new Date()) {
      return { ...sub, active: false, expired: true };
    }
    return sub;
  }
};

const PLAN_LABELS = { oneshot: 'ONE SHOT', test: 'TEST', starter: 'PERF+', pro: 'GROWTH', scale: 'SCALE' };
const PLAN_COLORS = { test: '#6B7280', starter: '#8A90B2', pro: '#5B8DEF', scale: '#22C55E' };

// ── Modal de paiement — widget Chariow Snap intégré, sans quitter la plateforme ──
const PREPURCHASE_QUESTIONS = [
  "Aujourd'hui, qu'est-ce qui vous frustre le plus avec vos pubs ou vos créatives ?",
  "Si tout se passait bien pour votre business dans 6 mois, à quoi ça ressemblerait ?",
  "Qu'avez-vous déjà essayé pour améliorer vos ventes, et qu'est-ce qui n'a pas marché ?",
  "D'après vous, qu'est-ce qui ferait vraiment la différence pour vous en ce moment ?",
  "Si une solution vous faisait gagner plusieurs heures chaque semaine, qu'est-ce que ça changerait pour vous concrètement ?",
  "Qu'est-ce qui vous ferait hésiter à essayer une nouvelle solution pour vos créatives ?",
  "Comment décririez-vous, avec vos mots, ce qui bloque vraiment vos ventes ?",
  "T'as déjà entendu parler d'autres solutions ou agences pour ce genre de besoin ? T'en penses quoi ?",
  "Qu'est-ce que vous seriez prêt à changer pour vraiment débloquer vos ventes ?",
  "Pourquoi est-ce important pour vous de régler ça maintenant ?",
];

// Exemples de réponses "voix ICP" affichés en placeholder gris — jamais annoncés comme
// "exemple", juste une réponse plausible pour guider quelqu'un qui bloque devant un champ
// vide face à une question assez précise. Terminés par "…" pour signaler qu'il peut développer.
const PREPURCHASE_PLACEHOLDERS = [
  "Je perds trop de temps sur mes créatives…",
  "Vendre dans plusieurs pays sans y penser…",
  "Canva, freelances… rien n'a vraiment marché…",
  "Des créatives fraîches chaque semaine, sans effort…",
  "Plus de temps pour mes clients, enfin…",
  "Peur que ça colle pas à mon marché…",
  "Mes pubs s'essoufflent trop vite…",
  "Les agences, trop cher ou trop lentes…",
  "Investir dans la qualité, pas mon temps…",
  "Chaque jour sans pub, c'est des ventes perdues…",
];

const POSTPURCHASE_QUESTIONS = [
  "Avant qu'on vous contacte, connaissiez-vous déjà des solutions comme la nôtre ?",
  "Qu'est-ce qui a fait la différence pour vous, ce qui vous a décidé à vous lancer ?",
  "Y a-t-il eu un moment où t'as failli ne pas continuer ?",
  "Qu'est-ce qui t'a rassuré si jamais t'avais un doute avant de valider ?",
  "Qu'est-ce que t'aimerais voir en plus sur la plateforme, même si ça n'existe pas encore ?",
  "Où en êtes-vous avec votre business : vous débutez, ou vous vendez depuis un moment ?",
  "Qu'est-ce qui vous a fait passer à l'action maintenant plutôt que dans un mois ?",
  "Qu'est-ce qui vous ferait dire, dans quelques semaines, que c'était le bon choix ?",
  "Le prix, ça t'a semblé juste, cher, ou une bonne affaire vu ce que t'en attends ?",
  "Connaissez-vous d'autres vendeurs qui ont le même souci que vous ?",
];

// Formulaire partagé — pré-achat (obligatoire, code promo) et post-achat (facultatif, dismissible)
const InsightForm = ({ mode, user, onClose, C }) => {
  const isPre = mode === 'prepurchase';
  const questions = isPre ? PREPURCHASE_QUESTIONS : POSTPURCHASE_QUESTIONS;
  const [step, setStep] = useState('teaser'); // 'teaser' → 'form' → (promoCode affiché si pré-achat)
  const [answers, setAnswers] = useState(Array(10).fill(''));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [promoCode, setPromoCode] = useState(null);
  const [copied, setCopied] = useState(false);

  const submit = async () => {
    if (isPre && answers.some(a => !a.trim())) {
      setError('Réponds à toutes les questions pour valider — ça ne prend que quelques minutes.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const filled = questions.map((q, i) => ({ question: q, answer: answers[i] })).filter(a => a.answer.trim());
      const r = await fetch('https://adstack-server.onrender.com/save-form-response', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: user?.id || null,
          email: user?.email || null,
          source: isPre ? 'prepurchase_form' : 'postpurchase_form',
          answers: filled,
        })
      });
      const data = await r.json();
      if (!r.ok) {
        if (data.error === 'low_effort') { setError(data.message); setSubmitting(false); return; }
        throw new Error(data.error || 'unknown');
      }
      try { localStorage.setItem(isPre ? 'adstack_prepurchase_form_done' : 'adstack_postpurchase_form_done', '1'); } catch(e) {}
      if (isPre && data.promo_code) { setPromoCode(data.promo_code); }
      else { onClose(); }
    } catch(e) {
      setError("Un souci technique est survenu — réessaie dans un instant.");
    }
    setSubmitting(false);
  };

  const copyCode = () => {
    navigator.clipboard?.writeText(promoCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Champs anti-zoom mobile : iOS Safari zoome automatiquement sur tout champ dont la taille
  // de police calculée est sous 16px — donc jamais en dessous, peu importe le design voulu.
  const inputStyle = {width:'100%',padding:'10px 12px',borderRadius:8,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.04)',color:C.text,fontSize:13.5,fontFamily:'inherit',resize:'vertical',outline:'none'};

  const closeBtn = (
    <button onClick={onClose} style={{width:30,height:30,borderRadius:8,border:'none',background:'rgba(255,255,255,0.07)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
      <Icon name="x" size={14}/>
    </button>
  );

  return createPortal(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:700,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>

      {step === 'teaser' ? (
        <div style={{width:'100%',maxWidth:420,borderRadius:16,overflow:'hidden',position:'relative',
          background:'linear-gradient(115deg, #0B1E3D, #1FB6FF, #0B1E3D, #123A6B)',backgroundSize:'300% 300%',
          animation:'adstackGradientMove 6s ease infinite',border:`1px solid ${C.borderM}`}}>
          <style>{`@keyframes adstackGradientMove {0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}`}</style>
          <div style={{position:'absolute',top:12,right:12,zIndex:2}}>{closeBtn}</div>
          <div style={{padding:'40px 28px',textAlign:'center',position:'relative',zIndex:1}}>
            {isPre ? (
              <>
                <p style={{fontSize:13,fontWeight:700,color:'rgba(255,255,255,0.85)',letterSpacing:'1px',textTransform:'uppercase',margin:'0 0 8px'}}>Offre exclusive</p>
                <p style={{fontSize:52,fontWeight:900,color:'#fff',margin:'0 0 8px',lineHeight:1}}>-10%</p>
                <p style={{fontSize:14,color:'rgba(255,255,255,0.9)',margin:'0 0 26px',lineHeight:1.5}}>sur votre premier abonnement, en répondant à un rapide formulaire qui nous aide à améliorer AdStack.</p>
                <button onClick={() => setStep('form')} style={{padding:'13px 28px',borderRadius:9,border:'none',background:'#fff',color:'#0B1E3D',fontWeight:800,fontSize:14,cursor:'pointer',fontFamily:'inherit'}}>
                  Obtenir mon code -10%
                </button>
              </>
            ) : (
              <>
                <p style={{fontSize:13,fontWeight:700,color:'rgba(255,255,255,0.85)',letterSpacing:'1px',textTransform:'uppercase',margin:'0 0 8px'}}>Aidez-nous à mieux vous servir</p>
                <p style={{fontSize:22,fontWeight:800,color:'#fff',margin:'0 0 10px',lineHeight:1.3}}>2 minutes pour améliorer vos prochaines créatives</p>
                <p style={{fontSize:14,color:'rgba(255,255,255,0.9)',margin:'0 0 26px',lineHeight:1.5}}>Quelques questions rapides, entièrement facultatives.</p>
                <button onClick={() => setStep('form')} style={{padding:'13px 28px',borderRadius:9,border:'none',background:'#fff',color:'#0B1E3D',fontWeight:800,fontSize:14,cursor:'pointer',fontFamily:'inherit'}}>
                  Répondre au formulaire
                </button>
              </>
            )}
          </div>
        </div>
      ) : (

      <div style={{width:'100%',maxWidth:520,maxHeight:'88vh',overflow:'auto',borderRadius:16,background:C.card,border:`1px solid ${C.borderM}`,padding:'26px'}}>

        {promoCode ? (
          <div style={{textAlign:'center',padding:'10px 0'}}>
            <div style={{width:52,height:52,borderRadius:14,background:'rgba(34,197,94,0.14)',display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 16px'}}>
              <Icon name="check" size={24} color="#22C55E"/>
            </div>
            <h2 style={{fontSize:17,fontWeight:700,color:C.text,margin:'0 0 8px'}}>Merci pour vos réponses !</h2>
            <p style={{fontSize:13,color:C.sec,marginBottom:20}}>Voici votre code pour -10 % sur votre premier abonnement :</p>
            <div onClick={copyCode} style={{display:'inline-flex',alignItems:'center',gap:10,padding:'12px 20px',borderRadius:10,border:`1.5px dashed ${C.accent}`,background:C.accentS,cursor:'pointer'}}>
              <span style={{fontSize:18,fontWeight:800,letterSpacing:'1px',color:C.accent,fontFamily:"'DM Mono',monospace"}}>{promoCode}</span>
              <Icon name={copied ? 'check' : 'document'} size={15} color={C.accent}/>
            </div>
            <p style={{fontSize:11,color:C.muted,marginTop:10}}>{copied ? 'Copié !' : 'Touchez pour copier'} — à saisir au moment du paiement.</p>
            <button onClick={onClose} style={{marginTop:20,padding:'10px 24px',borderRadius:8,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:13,cursor:'pointer',fontFamily:'inherit'}}>
              Continuer
            </button>
          </div>
        ) : (
          <>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:6}}>
              <div>
                <h2 style={{fontSize:17,fontWeight:700,color:C.text,margin:0}}>
                  {isPre ? 'Répondez à 10 questions, obtenez -10 %' : 'Aidez-nous à mieux vous servir'}
                </h2>
                <p style={{fontSize:12.5,color:C.sec,marginTop:6,lineHeight:1.5}}>
                  {isPre
                    ? "Terminez ces 10 questions pour obtenir votre code de réduction."
                    : "10 questions facultatives : répondez à celles que vous voulez, cela nous aide à mieux vous servir. Vous pouvez fermer à tout moment."}
                </p>
              </div>
              {closeBtn}
            </div>

            {isPre && (() => {
              const answered = answers.slice(0, questions.length).filter(a => a.trim()).length;
              const pct = Math.round((answered / questions.length) * 100);
              return (
                <div style={{position:'sticky',top:0,zIndex:5,background:C.card,margin:'0 -26px',padding:'16px 26px 10px',borderBottom:`1px solid ${C.border}`}}>
                  <div style={{position:'relative',height:8,borderRadius:99,background:'rgba(255,255,255,0.08)',overflow:'visible'}}>
                    <div style={{position:'absolute',left:0,top:0,bottom:0,width:pct+'%',borderRadius:99,background:`linear-gradient(90deg, ${C.accent}, #7B4AE0)`,transition:'width .3s ease'}}/>
                    <div style={{position:'absolute',right:-2,top:'50%',transform:'translate(50%,-50%)',width:26,height:26,borderRadius:'50%',background: pct>=100 ? 'linear-gradient(135deg,#F5C518,#F59E0B)' : C.card,border:`2px solid ${pct>=100?'#F5C518':C.borderM}`,display:'flex',alignItems:'center',justifyContent:'center',fontSize:13,transition:'all .3s ease',boxShadow: pct>=100 ? '0 0 12px rgba(245,197,24,0.6)' : 'none'}}>🎁</div>
                  </div>
                  <div style={{fontSize:10.5,color:C.muted,marginTop:8,textAlign:'right'}}>{answered}/{questions.length} — plus que {questions.length-answered} pour débloquer votre code</div>
                </div>
              );
            })()}

            <div style={{display:'flex',flexDirection:'column',gap:14,marginTop:14}}>
              {questions.map((q, i) => (
                <div key={i}>
                  <label style={{fontSize:13.5,fontWeight:600,color:C.text,marginBottom:6,display:'block',lineHeight:1.4}}>
                    {i+1}. {q}{isPre && <span style={{color:'#E55050'}}> *</span>}
                  </label>
                  <textarea
                    value={answers[i]}
                    onChange={e => { const a=[...answers]; a[i]=e.target.value; setAnswers(a); }}
                    placeholder={isPre ? PREPURCHASE_PLACEHOLDERS[i] : ''}
                    rows={2}
                    style={inputStyle}
                  />
                </div>
              ))}
            </div>

            {error && <div style={{marginTop:14,padding:'10px 14px',borderRadius:8,background:'rgba(229,80,80,0.1)',border:'1px solid rgba(229,80,80,0.3)',color:'#E55050',fontSize:12}}>{error}</div>}

            <button onClick={submit} disabled={submitting} style={{width:'100%',marginTop:18,padding:'13px',borderRadius:9,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:13.5,cursor:submitting?'default':'pointer',fontFamily:'inherit',opacity:submitting?0.6:1}}>
              {submitting ? 'Envoi...' : isPre ? 'Valider et obtenir mon code' : 'Envoyer mes réponses'}
            </button>
            {!isPre && (
              <button onClick={onClose} style={{width:'100%',marginTop:8,padding:'10px',borderRadius:9,border:'none',background:'transparent',color:C.muted,fontWeight:600,fontSize:12,cursor:'pointer',fontFamily:'inherit'}}>
                Plus tard
              </button>
            )}
          </>
        )}
      </div>
      )}
    </div>,
    document.body
  );
};

const PaymentModal = ({ productId, userEmail, onClose }) => {
  const containerRef = useRef(null);

  useEffect(() => {
    if (!productId) return;
    // On recharge le script à chaque ouverture pour garantir qu'il détecte
    // bien le nouveau data-product-id (pas de doublon de script accumulé).
    document.querySelectorAll('script[src*="chariowcdn"]').forEach(s => s.remove());
    const script = document.createElement('script');
    script.src = 'https://js.chariowcdn.com/v1/widget.min.js';
    script.async = true;
    document.head.appendChild(script);

    if (!document.querySelector('link[href*="chariowcdn"]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'https://js.chariowcdn.com/v1/widget.min.css';
      document.head.appendChild(link);
    }

    return () => { script.remove(); };
  }, [productId]);

  return (
    <div onClick={onClose} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:600,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      {/* Anti-zoom iOS : un champ avec une police < 16px déclenche un zoom auto au focus sur Safari mobile */}
      <style>{`#chariow-widget input, #chariow-widget textarea, #chariow-widget select { font-size:16px !important; }`}</style>
      <div onClick={e=>e.stopPropagation()} style={{width:'100%',maxWidth:460,maxHeight:'90vh',overflow:'auto',borderRadius:16,background:'#fff',padding:'20px',position:'relative'}}>
        <button onClick={onClose} style={{position:'absolute',top:12,right:12,width:30,height:30,borderRadius:8,border:'none',background:'rgba(0,0,0,0.06)',color:'#333',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',zIndex:2}}>
          <Icon name="x" size={14} color="#333"/>
        </button>
        <div
          key={productId}
          ref={containerRef}
          id="chariow-widget"
          data-product-id={productId}
          data-store-domain="shop.adstackofficial.com"
          data-style="frame"
          data-border-style="rounded"
          data-cta-width="xs"
          data-cta-animation="none"
          data-locale="fr"
          data-background-color="#FFFFFF"
          data-email={userEmail || undefined}
        />
      </div>
    </div>
  );
};

// ── Créatives VIDÉO (9:16) ─────────────────────────────────────────────────
// Une créative est une vidéo si elle porte type:'video' ou une videoUrl. Les champs d'une vidéo :
//   videoUrl  = fichier vidéo (MP4 H.264 + AAC, 9:16, moov atom en tête = "faststart")
//   thumbUrl  = affiche (poster) légère ~15-40 Ko, utilisée dans la grille ET comme image de
//               chargement du lecteur — c'est ce qui rend l'ouverture instantanée
//   imageUrl  = (facultatif) affiche pleine résolution, repli si thumbUrl absente
// Les créatives image existantes n'ont aucun de ces champs : rien ne change pour elles.
const estVideo = (c) => !!c && (c.type === 'video' || !!c.videoUrl);
const urlFichierCreative = (c) => (estVideo(c) ? c.videoUrl : c.imageUrl);
// v11-telechargement — nom lisible et reconnaissable : PRODUIT_Angle_LotN_Video.mp4 / PRODUIT_Angle_LotN_Image-2.jpg
const nettoyerNomFichier = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const nomFichierCreative = (c, nomProduit) => {
  const ext = estVideo(c) ? 'mp4' : 'jpg';
  const lot = nettoyerNomFichier(String(c.week || '').replace(/^[SB]/, ''));
  const m = String(c.id || '').match(/_(\d+)$/);
  const parties = [
    nettoyerNomFichier(nomProduit).slice(0, 30) || 'Adstack',
    nettoyerNomFichier(String(c.angle || '').split('*')[0]).slice(0, 40) || 'Angle',
    lot ? 'Lot' + lot : '',
    estVideo(c) ? 'Video' : 'Image' + (m ? '-' + (Number(m[1]) + 1) : ''),
  ].filter(Boolean);
  return parties.join('_') + '.' + ext;
};

// Lecteur plein écran : cadre 9:16 qui tient toujours dans l'écran (jamais plus haut que la fenêtre),
// affiche immédiatement l'affiche déjà en cache, lecture avec son. Si le navigateur refuse la lecture
// automatique avec son, la vidéo reste simplement en pause avec ses commandes — un tap lance le son.
const LecteurVideo = ({ c }) => {
  const ref = useRef(null);
  const [ko, setKo] = useState(false);
  const [enLecture, setEnLecture] = useState(false);
  const [charge, setCharge] = useState(0);       // part déjà chargée, de 0 à 1
  const [prog, setProg] = useState(0);           // position de lecture, de 0 à 1
  const [attente, setAttente] = useState(true);  // la vidéo n'a pas encore de quoi démarrer
  const [duree, setDuree] = useState(0);
  const [muet, setMuet] = useState(false);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    setEnLecture(false); setCharge(0); setProg(0); setAttente(true);
    const p = v.play();
    if (p && p.catch) p.catch(() => {});
  }, [c.id]);
  const affiche = c.thumbUrl || c.imageUrl || undefined;
  const majCharge = () => {
    const v = ref.current;
    if (!v || !v.duration || !v.buffered || !v.buffered.length) return;
    setCharge(Math.min(1, v.buffered.end(v.buffered.length - 1) / v.duration));
  };
  const basculer = () => { const v = ref.current; if (!v) return; if (v.paused) { const p = v.play(); if (p && p.catch) p.catch(() => {}); } else v.pause(); };
  const aller = (e) => {
    const v = ref.current; if (!v || !v.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    v.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * v.duration;
  };
  const temps = (t) => { const n = Math.max(0, Math.floor(t || 0)); return `${Math.floor(n/60)}:${String(n%60).padStart(2,'0')}`; };
  return (
    <div style={{aspectRatio:'9/16',width:'100%',background:'#000',position:'relative'}} data-testid="lecteur-video">
      <style>{`@keyframes lvShimmer{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}`}</style>
      {ko ? (
        <div style={{position:'absolute',inset:0,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:6,color:'#8A8D95',fontSize:11,textAlign:'center',padding:20}}>
          <Icon name="play" size={22} color="#8A8D95"/>
          <span>Vidéo indisponible pour le moment</span>
        </div>
      ) : (
        <>
          <video ref={ref} key={c.id} src={c.videoUrl} poster={affiche} playsInline preload="metadata" loop
            onClick={basculer}
            onLoadedMetadata={e=>setDuree(e.currentTarget.duration||0)}
            onProgress={majCharge}
            onTimeUpdate={e=>{ const v=e.currentTarget; setProg(v.duration ? v.currentTime / v.duration : 0); majCharge(); }}
            onWaiting={()=>setAttente(true)}
            onCanPlay={()=>setAttente(false)}
            onPlaying={()=>{ setAttente(false); setEnLecture(true); }}
            onPlay={()=>setEnLecture(true)}
            onPause={()=>setEnLecture(false)}
            onError={()=>setKo(true)}
            style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover',background:'#000',cursor:'pointer'}}/>
          {!enLecture && !attente && (
            <button onClick={basculer} aria-label="Lire la vidéo"
              style={{position:'absolute',left:'50%',top:'50%',transform:'translate(-50%,-50%)',width:64,height:64,borderRadius:'50%',border:'1px solid rgba(255,255,255,0.35)',background:'rgba(0,0,0,0.45)',backdropFilter:'blur(6px)',display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer'}}>
              <Icon name="play" size={24} color="#fff"/>
            </button>
          )}
          {attente && (
            <div style={{position:'absolute',left:'50%',top:'50%',transform:'translate(-50%,-50%)',display:'flex',flexDirection:'column',alignItems:'center',gap:10,pointerEvents:'none'}}>
              <div style={{fontSize:11,color:'rgba(255,255,255,0.85)',fontWeight:600,letterSpacing:.3,textShadow:'0 1px 6px rgba(0,0,0,0.6)'}}>Chargement de la vidéo…</div>
              <div style={{width:140,height:4,borderRadius:4,background:'rgba(255,255,255,0.18)',overflow:'hidden',position:'relative'}}>
                <div style={{position:'absolute',left:0,top:0,bottom:0,width:`${Math.max(6, Math.round(charge*100))}%`,borderRadius:4,background:'linear-gradient(90deg,#5B8DEF,#1FB6FF)',transition:'width .3s'}}/>
                <div style={{position:'absolute',top:0,bottom:0,width:'40%',background:'linear-gradient(90deg,transparent,rgba(255,255,255,0.35),transparent)',animation:'lvShimmer 1.2s linear infinite'}}/>
              </div>
            </div>
          )}
          <div style={{position:'absolute',left:0,right:0,bottom:0,padding:'26px 14px 10px',background:'linear-gradient(transparent,rgba(0,0,0,0.65))'}}>
            <div onClick={aller} style={{height:18,display:'flex',alignItems:'center',cursor:'pointer'}} aria-label="Position dans la vidéo" role="slider">
              <div style={{position:'relative',width:'100%',height:4,borderRadius:4,background:'rgba(255,255,255,0.18)',overflow:'hidden'}}>
                <div style={{position:'absolute',left:0,top:0,bottom:0,width:`${charge*100}%`,background:'rgba(255,255,255,0.28)',transition:'width .3s'}}/>
                <div data-testid="jauge-video" style={{position:'absolute',left:0,top:0,bottom:0,width:`${prog*100}%`,borderRadius:4,background:'linear-gradient(90deg,#5B8DEF,#1FB6FF)'}}/>
              </div>
            </div>
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginTop:2}}>
              <span style={{fontSize:10.5,color:'rgba(255,255,255,0.8)',fontFamily:"'DM Mono',monospace"}}>{temps(prog*duree)} / {temps(duree)}</span>
              <button onClick={()=>{ const v=ref.current; if(!v) return; v.muted=!v.muted; setMuet(v.muted); }} aria-label={muet?'Activer le son':'Couper le son'}
                style={{background:'none',border:'none',color:'rgba(255,255,255,0.85)',fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit',padding:'2px 4px'}}>
                {muet ? 'Son coupé' : 'Son activé'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

// ── Modal demande de créatives ─────────────────────────────────────────────
// Vignette de galerie : si le fichier image n'existe plus (projet de stockage supprimé, fichier perdu),
// on affiche un état « Image indisponible » lisible au lieu d'un cadre vide ou d'une icône cassée.
const ImageGalerie = ({ src, alt, style }) => {
  const [ko, setKo] = useState(false);
  if (ko) {
    return (
      <div style={{...style,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:6,background:'repeating-linear-gradient(135deg,#171B24,#171B24 10px,#14161D 10px,#14161D 20px)',color:'#8A8D95',fontSize:10,textAlign:'center',padding:8}}>
        <Icon name="image" size={20} color="#8A8D95"/>
        <span>Image indisponible</span>
      </div>
    );
  }
  return <img src={src} alt={alt} loading="lazy" decoding="async" draggable={false} onError={()=>setKo(true)} style={style}/>;
};

// Points de la fiche produit (mêmes critères que la page produit) — sert au résumé de complétude du pop-up de demande.
const pointsFicheProduit = (p) => [
  { k:'photo', label:'photo du produit', ok:!!(p.photo || p.photo_url), essentiel:true },
  { k:'nom', label:'nom du produit', ok:!!p.nom, essentiel:true },
  { k:'pricing', label:'offre actuelle', ok:!!p.pricing, essentiel:true },
  { k:'pays', label:'marché cible', ok:!!p.pays, essentiel:true },
  { k:'lien', label:'lien de la page produit', ok:!!p.lien },
  { k:'angles', label:'3 aspects du produit en photo', ok:(p.galerie_images||[]).length > 2 },
  { k:'garantie', label:'garantie ou livraison', ok:!!(p.garantie || p.livraison_paiement) },
  { k:'cible', label:'votre client', ok:!!(p.cible && p.utilite) },
  { k:'marque', label:'nom de la marque', ok:!!(p.marque||'').trim() },
  { k:'logo', label:'logo', ok:!!p.logo },
  { k:'couleurs', label:'couleurs de la marque', ok:!!(p.couleur1 && p.couleur2) },
  { k:'avis', label:'avis clients', ok:(p.avis_captures||[]).length > 0 || (p.avis_textes||[]).length > 0 },
];

const CreativesModal = ({product, credits, subscription, onOpenPayment, onConfirm, onClose, onEditProduct, verifierPlafond, C, repriseInitiale = null}) => {
  // reprise-angle-v1 — le client peut demander de refaire une créative qu'il a aimée : même angle, même CT, avec des textes et des scènes nouveaux.
  const livrees = (Array.isArray(product.creatives) ? product.creatives : []).filter(c => c && c.id && c.ct && (c.thumbUrl || c.imageUrl)).slice().reverse().slice(0, 18);
  const [reprise, setReprise] = useState(() => (repriseInitiale && repriseInitiale.id) ? repriseInitiale : null);
  const [repriseOuverte, setRepriseOuverte] = useState(!!(repriseInitiale && repriseInitiale.id));
  // Palier de commande = 6 visuels (2 angles × 3) : les forfaits donnent 12 / 24 / 48 / 96 créatives par mois, disponibles dès le paiement.
  const [qty, setQty] = useState(6);
  // Marchés du produit : le client choisit pour quels marchés cette demande est produite. Par défaut, le plus gros
  // groupe de marchés compatibles (même langue, même apparence des personnages) ; les autres sont proposés à part.
  const { marches: marchesProduit, villes: villesMarche } = fusionnerVilles(parseMarches(product.pays));
  const [marchesCoches, setMarchesCoches] = useState(() => analyserMarches(marchesProduit).retenus);
  const [offreOuverte, setOffreOuverte] = useState(false);
  const [offre, setOffre] = useState(product.promo || '');
  const plusieursMarches = marchesProduit.length > 1;
  const max = Math.min(credits.available, QTE_MAX_DEMANDE); // 24 visuels (8 angles) max par demande
  const canIncrease = qty + 6 <= max;
  const canDecrease = qty > 6;
  const isPack = subscription?.type === 'pack';
  const angles = Math.round(qty / 3);

  // Compatibilité : tout marché dont le groupe diffère de la sélection est signalé en rouge, avec la raison.
  const refSel = marchesCoches.find(m => classeMarche(m) !== 'inconnu') || marchesCoches[0] || null;
  const classeSel = refSel ? classeMarche(refSel) : null;
  const incompatibles = marchesProduit.filter(m => !marchesCoches.includes(m) && classeMarche(m) !== 'inconnu' && classeSel && classeMarche(m) !== classeSel);
  const estIncompat = (m) => incompatibles.includes(m);
  const basculer = (m) => {
    if (estIncompat(m)) { setMarchesCoches(analyserMarches(marchesProduit, m).retenus); return; }
    setMarchesCoches(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m]);
  };
  const prixParPays = product.prix_par_pays || {};
  const prixOk = prixAffichable(marchesCoches, prixParPays, product.pricing);

  const points = pointsFicheProduit(product);
  const manquants = points.filter(x => !x.ok);
  const nbOk = points.length - manquants.length;
  const verif = verifierPlafond ? verifierPlafond(qty) : { autorise: true };
  const peutConfirmer = max > 0 && (!plusieursMarches || marchesCoches.length > 0);

  return (
    <div onClick={onClose} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.82)',zIndex:500,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div onClick={e=>e.stopPropagation()} style={{position:'relative',overflowX:'hidden',overflowY:'auto',maxHeight:'92vh',background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',borderRadius:16,padding:'24px 22px',maxWidth:400,width:'100%',border:`1px solid ${C.borderM}`,boxShadow:'0 24px 60px rgba(0,0,0,0.5)'}}>
        <div style={{position:'absolute',top:-50,right:-30,width:170,height:170,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.16), transparent 70%)',pointerEvents:'none'}}/>

        {/* Bouton fermer */}
        <button onClick={onClose} style={{position:'absolute',top:14,right:14,width:28,height:28,borderRadius:7,border:'none',background:'rgba(255,255,255,0.07)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name="x" size={13} color={C.sec}/></button>

        {/* En-tête : la miniature évite de se tromper de produit */}
        <div style={{position:'relative',display:'flex',alignItems:'center',gap:12,marginBottom:18,paddingRight:32}}>
          {(product.photo || product.photo_url) && <img src={product.photo || product.photo_url} alt="" style={{width:44,height:44,borderRadius:9,objectFit:'cover',flexShrink:0,border:`1px solid ${C.border}`,background:'#0f1120'}}/>}
          <div style={{minWidth:0}}>
            <h3 style={{fontSize:16,fontWeight:800,color:C.text,margin:'0 0 2px'}}>Demander des créatives</h3>
            <p style={{fontSize:12,color:C.sec,margin:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>Pour <strong style={{color:C.text}}>{product.nom}</strong></p>
          </div>
        </div>

        {/* Crédits : une seule ligne claire, la barre montre ce qu'il restera après la demande */}
        <div style={{position:'relative',borderLeft:`2px solid ${C.accent}`,paddingLeft:14,marginBottom:isPack?12:20}}>
          <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:5}}>{isPack ? 'Créatives disponibles' : 'Disponibles ce mois-ci'}</div>
          <div style={{display:'flex',alignItems:'baseline',gap:8}}>
            <span style={{fontFamily:"'DM Mono',monospace",fontSize:26,fontWeight:800,color:max>0?C.text:C.muted,lineHeight:1}}>{credits.available}</span>
            <span style={{fontSize:11,color:C.muted}}>{Math.max(0,credits.available-qty)} restantes après cette demande</span>
          </div>
          <div style={{marginTop:9,height:3,borderRadius:2,background:'rgba(255,255,255,0.06)',overflow:'hidden',maxWidth:220}}>
            <div style={{height:'100%',borderRadius:2,transition:'width .3s',background:`linear-gradient(90deg,${C.accent},#5B8DEF)`,width:credits.available>0?`${Math.max(0,Math.min(100,((credits.available-qty)/credits.available)*100))}%`:'0%'}}/>
          </div>
        </div>

        {/* Ancien pack (Discovery, offre retirée de la vente) épuisé : on oriente vers un abonnement TEST. */}
        {isPack && (
          <button onClick={() => {
            const productId = checkoutIdFor('starter','monthly');
            if (onOpenPayment && productId) startCheckout(productId, onOpenPayment);
          }} style={{position:'relative',display:'flex',alignItems:'center',gap:6,background:'none',border:'none',color:C.accent,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit',padding:0,marginBottom:20}}>
            <Icon name="plus" size={12} color={C.accent}/> Continuez avec PERF+
          </button>
        )}

        {/* Compteur */}
        <div style={{position:'relative',marginBottom:20}}>
          <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:12,textAlign:'center'}}>Nombre de créatives à recevoir</div>
          <div style={{display:'flex',alignItems:'center',justifyContent:'center',gap:26}}>
            <button onClick={()=>canDecrease&&setQty(q=>q-6)} style={{width:42,height:42,borderRadius:'50%',border:`1px solid ${canDecrease?'rgba(255,255,255,0.14)':'rgba(255,255,255,0.05)'}`,background:canDecrease?'rgba(255,255,255,0.05)':'rgba(255,255,255,0.02)',color:canDecrease?C.text:C.muted,fontSize:20,cursor:canDecrease?'pointer':'not-allowed',display:'flex',alignItems:'center',justifyContent:'center',transition:'all 0.15s'}}>−</button>
            <div style={{textAlign:'center',minWidth:76}}>
              <div style={{fontFamily:"'DM Mono',monospace",fontSize:42,fontWeight:800,lineHeight:1,
                background:'linear-gradient(90deg, #ffffff 0%, #9fbcff 100%)',WebkitBackgroundClip:'text',WebkitTextFillColor:'transparent',backgroundClip:'text'}}>{qty}</div>
              <div style={{fontSize:11,color:C.sec,marginTop:5}}>créatives</div>
            </div>
            <button onClick={()=>canIncrease&&setQty(q=>q+6)} style={{width:42,height:42,borderRadius:'50%',border:'none',background:canIncrease?`linear-gradient(135deg, ${C.accent}, #2D6FE0)`:'rgba(255,255,255,0.02)',color:canIncrease?'#fff':C.muted,fontSize:20,cursor:canIncrease?'pointer':'not-allowed',display:'flex',alignItems:'center',justifyContent:'center',boxShadow:canIncrease?'0 4px 14px rgba(45,127,249,0.3)':'none',transition:'all 0.15s'}}>+</button>
          </div>
          <div style={{textAlign:'center',fontSize:11,color:C.muted,marginTop:10,lineHeight:1.5}}>
            {angles} angles · {angles} vidéo{angles>1?'s':''} + {angles*2} images · livrées sous {delaiH()}h
          </div>
        </div>

        {plusieursMarches && (
          <div style={{position:'relative',marginBottom:18}}>
            <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:8,textAlign:'center'}}>Pour quel marché ?</div>
            <div style={{display:'flex',flexWrap:'wrap',gap:6,justifyContent:'center'}}>
              {marchesProduit.map(m => {
                const on = marchesCoches.includes(m);
                const rouge = estIncompat(m);
                return (
                  <button key={m} type="button" onClick={() => basculer(m)}
                    style={{display:'inline-flex',alignItems:'center',gap:5,padding:'6px 12px',borderRadius:20,border:`1px ${rouge?'dashed':'solid'} ${rouge?'rgba(229,80,80,0.7)':on?C.accent:C.border}`,background:on?'rgba(91,141,239,0.14)':rouge?'rgba(229,80,80,0.07)':'transparent',color:on?C.text:rouge?'#E88A8A':C.sec,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>
                    {on && <Icon name="check" size={11} color={C.accent}/>} {villesMarche[m] ? `${villesMarche[m]} · ${m}` : m}
                  </button>
                );
              })}
            </div>
            {incompatibles.length > 0 && (
              <div title={incompatibles.map(m => m + ' : ' + raisonIncompatibilite(m, refSel)).join('\n')} style={{marginTop:10,padding:'7px 10px',borderRadius:8,background:'rgba(229,80,80,0.07)',border:'1px solid rgba(229,80,80,0.28)',fontSize:11,color:'#E8A0A0',lineHeight:1.5,textAlign:'center'}}>
                <strong style={{color:'#F0A8A8'}}>{incompatibles.join(', ')}</strong> : langue ou apparence différente, à demander séparément. Touchez pour le choisir.
              </div>
            )}
            {marchesCoches.length === 0 && <div style={{fontSize:10.5,color:'#E55050',textAlign:'center',marginTop:6}}>Choisissez au moins un marché.</div>}
            {marchesCoches.length > 1 && !prixOk && (
              <div style={{marginTop:8,fontSize:10.5,color:C.muted,lineHeight:1.5,textAlign:'center'}}>Le prix est différent selon les pays : il ne sera pas affiché sur les visuels de cette demande.</div>
            )}
            {marchesCoches.length > 1 && (
              <div style={{marginTop:6,fontSize:10.5,color:C.muted,lineHeight:1.5,textAlign:'center'}}>Plusieurs pays : les visuels ne citeront aucun pays ni aucune ville, pour convenir à tous vos marchés.</div>
            )}
          </div>
        )}

        {/* Reprendre une créative aimée — facultatif, replié par défaut sauf si on vient de « Refaire dans ce style » */}
        {livrees.length > 0 && (
          <div style={{position:'relative',marginBottom:16}}>
            {!repriseOuverte ? (
              <button type="button" onClick={()=>setRepriseOuverte(true)} style={{background:'none',border:'none',color:C.sec,fontSize:11.5,cursor:'pointer',fontFamily:'inherit',padding:0,display:'inline-flex',alignItems:'center',gap:5}}>
                <Icon name="plus" size={11} color={C.sec}/> Un angle vous a plu ? Continuez dessus <span style={{color:C.muted}}>(facultatif)</span>
              </button>
            ) : (
              <div>
                <div style={{fontSize:11,color:C.sec,fontWeight:600,marginBottom:8}}>Continuer sur l'angle de :</div>
                <div style={{display:'flex',gap:8,overflowX:'auto',paddingBottom:6,WebkitOverflowScrolling:'touch'}}>
                  {livrees.map(c => {
                    const on = reprise && reprise.id === c.id;
                    return (
                      <button key={c.id} type="button" onClick={()=>setReprise(on ? null : c)} title={c.angle || ''}
                        style={{position:'relative',flex:'0 0 auto',width:64,height:80,padding:0,borderRadius:9,overflow:'hidden',cursor:'pointer',border:`2px solid ${on?C.accent:'transparent'}`,background:'#0f1120',outline:'none',boxShadow:on?'0 0 0 3px rgba(45,127,249,0.25)':'none'}}>
                        <img src={c.thumbUrl || c.imageUrl} alt="" loading="lazy" style={{width:'100%',height:'100%',objectFit:'cover',display:'block',opacity:reprise && !on ? 0.55 : 1}}/>
                        {c.type === 'video' && <span style={{position:'absolute',left:4,bottom:4,fontSize:9,fontWeight:700,color:'#fff',background:'rgba(0,0,0,0.6)',borderRadius:4,padding:'1px 4px'}}>Vidéo</span>}
                        {on && <span style={{position:'absolute',top:4,right:4,width:18,height:18,borderRadius:9,background:C.accent,display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name="check" size={11} color="#fff"/></span>}
                      </button>
                    );
                  })}
                </div>
                <div style={{fontSize:10.5,color:C.muted,marginTop:4,lineHeight:1.5}}>
                  {reprise ? <>Dans cette demande, de <strong style={{color:C.text}}>nouvelles créatives</strong> reprennent <strong style={{color:C.text}}>l'angle{reprise.angle ? ` « ${String(reprise.angle).slice(0, 60)} »` : ''}</strong> et son style. Les autres angles restent nouveaux.</> : 'Touchez la créative dont vous aimez l\'angle.'}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Offre du moment — repliée par défaut, aucune saisie obligatoire */}
        <div style={{position:'relative',marginBottom:16}}>
          {!offreOuverte ? (
            <button type="button" onClick={()=>setOffreOuverte(true)} style={{background:'none',border:'none',color:C.sec,fontSize:11.5,cursor:'pointer',fontFamily:'inherit',padding:0,display:'inline-flex',alignItems:'center',gap:5}}>
              <Icon name="plus" size={11} color={C.sec}/> Une offre spéciale cette fois ? <span style={{color:C.muted}}>(facultatif)</span>
            </button>
          ) : (
            <div>
              <label style={{fontSize:11,color:C.sec,fontWeight:600,display:'block',marginBottom:4}}>Offre à mettre en avant pour cette demande</label>
              <input value={offre} onChange={e=>setOffre(e.target.value)} placeholder="Ex : 2 achetés = 1 offert jusqu'à dimanche"
                style={{width:'100%',boxSizing:'border-box',padding:'9px 11px',borderRadius:8,background:'rgba(255,255,255,0.04)',border:`1px solid ${C.border}`,color:C.text,fontSize:12.5,fontFamily:'inherit',outline:'none'}}/>
              <div style={{fontSize:10,color:C.muted,marginTop:4}}>Valable pour cette demande seulement, votre fiche produit ne change pas.</div>
            </div>
          )}
        </div>

        {/* Résumé de la fiche : informatif, jamais bloquant */}
        {manquants.length > 0 && (
          <div style={{position:'relative',marginBottom:16,padding:'10px 12px',borderRadius:9,background:'rgba(255,255,255,0.035)',border:`1px solid ${C.border}`}}>
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10}}>
              <div style={{fontSize:11,color:C.sec}}>Fiche produit : <strong style={{color:C.text}}>{nbOk}/{points.length}</strong> renseignés</div>
              {onEditProduct && <button type="button" onClick={()=>onEditProduct(product)} style={{background:'none',border:'none',color:C.accent,fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:'inherit',padding:0}}>Compléter</button>}
            </div>
            <div style={{marginTop:7,height:3,borderRadius:2,background:'rgba(255,255,255,0.06)',overflow:'hidden'}}>
              <div style={{height:'100%',borderRadius:2,background:C.accent,width:`${Math.round((nbOk/points.length)*100)}%`}}/>
            </div>
            <div style={{marginTop:7,fontSize:10.5,color:C.muted,lineHeight:1.5}}>Plus la fiche est complète, plus vos visuels sont précis. Il manque : {manquants.slice(0,3).map(x=>x.label).join(', ')}{manquants.length>3?` et ${manquants.length-3} autre${manquants.length-3>1?'s':''}`:''}.</div>
          </div>
        )}

        {/* Plafond de production prévenu AVANT la confirmation */}
        {!verif.autorise && (
          <div style={{position:'relative',marginBottom:14,padding:'9px 11px',borderRadius:8,background:'rgba(240,170,60,0.08)',border:'1px solid rgba(240,170,60,0.35)',fontSize:11,color:'#E8C27A',lineHeight:1.55}}>
            Beaucoup de créatives sont déjà en production (limite de {PLAFOND_PRODUCTION_24H} sur 24h). Vous pouvez confirmer : nous vous indiquerons à quelle heure la production de cette demande peut démarrer.
          </div>
        )}

        {/* Boutons */}
        <div style={{position:'relative',display:'flex',gap:10}}>
          <button onClick={onClose} style={{flex:1,padding:'12px',borderRadius:9,border:`1px solid ${C.border}`,background:'transparent',color:C.sec,fontSize:13,cursor:'pointer',fontFamily:'inherit'}}>Annuler</button>
          <button onClick={()=>peutConfirmer&&onConfirm(qty, plusieursMarches ? marchesCoches : null, (offreOuverte && offre.trim() && offre.trim() !== (product.promo||'').trim()) ? offre.trim() : null, reprise)} disabled={!peutConfirmer} style={{flex:2,padding:'12px',borderRadius:9,border:'none',background:peutConfirmer?`linear-gradient(135deg, ${C.accent}, #2D6FE0)`:'rgba(255,255,255,0.06)',color:peutConfirmer?'#fff':C.muted,fontWeight:700,fontSize:13,cursor:peutConfirmer?'pointer':'not-allowed',fontFamily:'inherit',boxShadow:peutConfirmer?'0 4px 16px rgba(45,127,249,0.3)':'none'}}>
            {max===0 ? 'Aucune créative disponible' : `Confirmer · ${qty} créatives`}
          </button>
        </div>
      </div>
    </div>
  );
};



// ── Supabase Notifications API ─────────────────────────────────────────────
const sbNotifications = {
  async load(session) {
    if (!session?.access_token) return [];
    const r = await fetch(`${SUPABASE_URL}/rest/v1/notifications?select=*&order=created_at.desc&limit=50`, {
      headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}` }
    });
    return r.ok ? r.json() : [];
  },
  async create(session, message, type='info') {
    if (!session?.access_token) return;
    const user = sbAuth.getUser();
    if (!user?.id) return;
    await fetch(`${SUPABASE_URL}/rest/v1/notifications`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: user.id, message, type })
    });
  },
  async markAllRead(session) {
    if (!session?.access_token) return;
    await fetch(`${SUPABASE_URL}/rest/v1/notifications?read=eq.false`, {
      method: 'PATCH',
      headers: { apikey: SUPABASE_ANON, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ read: true })
    });
  }
};

// ── Modal de connexion Google ──────────────────────────────────────────────
const LoginModal = ({onClose, C, autoPrompt=false}) => {
  const font = "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";

  return (
    <div onClick={onClose} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.82)',zIndex:500,display:'flex',alignItems:'center',justifyContent:'center',padding:24,fontFamily:font}}>
      <style>{`
        @keyframes loginShine { 0%{ background-position:0% center; } 100%{ background-position:200% center; } }
        @keyframes loginFloat1 { 0%,100%{ transform:translate(0,0); } 50%{ transform:translate(14px,10px); } }
        @keyframes loginFloat2 { 0%,100%{ transform:translate(0,0); } 50%{ transform:translate(-12px,-8px); } }
      `}</style>
      <div onClick={e=>e.stopPropagation()} style={{position:'relative',overflow:'hidden',background:C.card,borderRadius:18,padding:'36px 30px 28px',maxWidth:380,width:'100%',textAlign:'center',border:`1px solid ${C.borderM}`,boxShadow:'0 32px 90px rgba(0,0,0,0.7)',fontFamily:font}}>
        <div style={{position:'absolute',top:-90,left:-60,width:220,height:220,borderRadius:'50%',pointerEvents:'none',filter:'blur(2px)',background:'radial-gradient(circle, rgba(91,141,239,0.30), transparent 70%)',animation:'loginFloat1 7s ease-in-out infinite'}}/>
        <div style={{position:'absolute',bottom:-80,right:-50,width:200,height:200,borderRadius:'50%',pointerEvents:'none',filter:'blur(2px)',background:'radial-gradient(circle, rgba(139,92,246,0.22), transparent 70%)',animation:'loginFloat2 8s ease-in-out infinite'}}/>

        <button onClick={onClose} style={{position:'absolute',top:14,right:14,width:28,height:28,borderRadius:8,border:'none',background:'rgba(255,255,255,0.07)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',zIndex:1}}><Icon name="x" size={14}/></button>

        <div style={{position:'relative'}}>
          <div style={{margin:'0 auto 20px',width:'fit-content'}}><Logo size={52}/></div>
          <h2 style={{fontSize:21,fontWeight:800,lineHeight:1.25,margin:'0 0 10px',letterSpacing:'-0.01em',fontFamily:font,
            background:'linear-gradient(90deg,#5B8DEF,#8B5CF6,#5B8DEF)',backgroundSize:'200% auto',
            WebkitBackgroundClip:'text',backgroundClip:'text',WebkitTextFillColor:'transparent',
            animation:'loginShine 4s linear infinite'}}>
            Premier Pas Vers La Performance Publicitaire
          </h2>
          <p style={{fontSize:13.5,color:C.sec,lineHeight:1.55,margin:'0 0 26px',maxWidth:300,marginLeft:'auto',marginRight:'auto',fontFamily:font}}>
            Demande et accède facilement à tout ce que notre équipe aura produit pour toi.
          </p>

          <button onClick={sbAuth.signInWithGoogle} style={{width:'100%',padding:'14px 16px',borderRadius:11,border:'1px solid rgba(255,255,255,0.14)',background:'#fff',color:'#1a1a1a',fontSize:14,fontWeight:700,cursor:'pointer',fontFamily:font,display:'flex',alignItems:'center',justifyContent:'center',gap:10,marginBottom:12,transition:'transform .15s ease, box-shadow .15s ease'}}
            onMouseEnter={e=>{e.currentTarget.style.transform='translateY(-1px)';e.currentTarget.style.boxShadow='0 8px 24px rgba(255,255,255,0.15)';}}
            onMouseLeave={e=>{e.currentTarget.style.transform='none';e.currentTarget.style.boxShadow='none';}}>
            <svg width="19" height="19" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
            Se Connecter Avec Google
          </button>
          <button onClick={onClose} style={{width:'100%',padding:10,borderRadius:10,border:'none',background:'transparent',color:C.muted,fontSize:12,cursor:'pointer',fontFamily:font}}>Pas maintenant</button>
        </div>
      </div>
    </div>
  );
};


// ── Toast notification ─────────────────────────────────────────────────────
const NOTIF_ICONS = { success:'check', error:'x', info:'bell', warning:'alerttriangle', payment:'creditcard', brief:'package', product:'camera' };

const Toast = ({toasts}) => (
  <div style={{position:'fixed',bottom:100,right:20,zIndex:8000,display:'flex',flexDirection:'column',gap:8,pointerEvents:'none'}}>
    {toasts.map(t => (
      <div key={t.id} style={{
        background:'rgba(15,17,28,0.97)',border:'1px solid rgba(255,255,255,0.12)',
        borderRadius:10,padding:'12px 16px',maxWidth:320,
        display:'flex',alignItems:'flex-start',gap:10,
        boxShadow:'0 8px 32px rgba(0,0,0,0.5)',
        animation:'toastIn .3s cubic-bezier(.34,1.56,.64,1)',
        fontFamily:"'Inter',sans-serif",
        borderLeft:`3px solid ${t.type==='success'?'#22C55E':t.type==='error'?'#E55050':t.type==='payment'?'#5B8DEF':'#F59E0B'}`,
      }}>
        <div style={{flexShrink:0,display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name={NOTIF_ICONS[t.type]||'bell'} size={15} color={t.type==='success'?'#22C55E':t.type==='error'?'#E55050':t.type==='payment'?'#5B8DEF':'#F59E0B'}/></div>
        <span style={{fontSize:12,color:'#E8EAF0',lineHeight:1.4}}>{t.message}</span>
      </div>
    ))}
    <style>{`@keyframes toastIn{from{opacity:0;transform:translateX(40px)}to{opacity:1;transform:none}}`}</style>
  </div>
);

// ── Section Notifications ──────────────────────────────────────────────────
const Notifications = ({notifications, onMarkRead, onDeleteAll=()=>{}, onDeleteOne=()=>{}, onMarkOne=()=>{}, C, user, notify=()=>{}}) => {
  const isMobile = useIsMobile();
  useEffect(() => { onMarkRead(); }, []);
  const COLORS = { success:'#22C55E', error:'#E55050', info:'#5B8DEF', payment:'#5B8DEF', brief:'#F59E0B', product:'#8B5CF6', warning:'#F59E0B' };

  const [pushStatus, setPushStatus] = useState('checking'); // checking | unsupported | denied | default | enabled
  const [pushLoading, setPushLoading] = useState(false);

  useEffect(() => {
    getPushStatus().then(setPushStatus);
  }, []);

  const togglePush = async () => {
    if (pushLoading || pushStatus === 'denied' || pushStatus === 'unsupported') return;
    if (pushStatus === 'enabled') {
      // Désactivation : on désabonne côté navigateur (le serveur nettoiera automatiquement l'entrée invalide au prochain envoi)
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = await reg?.pushManager.getSubscription();
        if (sub) await sub.unsubscribe();
      } catch(e) {}
      setPushStatus('default');
      return;
    }
    setPushLoading(true);
    const ok = await registerPushSubscription(user?.id);
    setPushStatus(await getPushStatus());
    setPushLoading(false);
    if (ok) notify('Notifications activées', 'success');
  };

  const sendTestPush = async () => {
    try {
      await fetch('https://adstack-server.onrender.com/push-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: user?.id })
      });
      notify('Notification de test envoyée', 'info');
    } catch(e) {}
  };

  return (
    <div>
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:16,flexWrap:'wrap',gap:10}}>
        <div style={{display:'flex',alignItems:'center',gap:10}}>
          <div style={{width:40,height:40,borderRadius:10,background:C.accentS,border:`1px solid rgba(45,127,249,0.2)`,display:'flex',alignItems:'center',justifyContent:'center'}}>
            <Icon name="bell" size={18} color={C.accent}/>
          </div>
          <div>
            <h1 style={{fontSize:20,fontWeight:700,color:C.text,margin:'0 0 2px'}}>Notifications</h1>
            <p style={{fontSize:12,color:C.sec,margin:0}}>{notifications.filter(n=>!n.read).length > 0 ? `${notifications.filter(n=>!n.read).length} non lue(s)` : 'Tout est lu'}</p>
          </div>
        </div>
        {notifications.length > 0 && (
          <div style={{display:'flex',gap:8}}>
            <button onClick={onMarkRead} style={{display:'flex',alignItems:'center',gap:6,padding:'6px 12px',borderRadius:7,border:`1px solid ${C.border}`,background:'transparent',color:C.sec,fontSize:11,cursor:'pointer',fontFamily:'inherit'}}>
              <Icon name="check" size={12} color={C.sec}/> Tout marquer lu
            </button>
            <button onClick={onDeleteAll} style={{display:'flex',alignItems:'center',gap:6,padding:'6px 12px',borderRadius:7,border:'1px solid rgba(229,80,80,0.3)',background:'transparent',color:'#E55050',fontSize:11,cursor:'pointer',fontFamily:'inherit'}}>
              <Icon name="x" size={12} color="#E55050"/> Tout supprimer
            </button>
          </div>
        )}
      </div>

      {/* Toggle notifications push */}
      {pushStatus !== 'unsupported' && (
        <div style={{position:'relative',overflow:'hidden',display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,padding:'16px 18px',borderRadius:14,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',border:`1px solid ${C.border}`,marginBottom:20,flexWrap:'wrap'}}>
          <div style={{position:'absolute',top:-40,right:-20,width:130,height:130,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.12), transparent 70%)',pointerEvents:'none'}}/>
          <div style={{position:'relative',display:'flex',alignItems:'center',gap:12,minWidth:0}}>
            <div style={{width:34,height:34,borderRadius:10,background:pushStatus==='enabled'?C.accentS:'rgba(255,255,255,0.05)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
              <Icon name="bell" size={15} color={pushStatus==='enabled'?C.accent:C.sec}/>
            </div>
            <div>
              <div style={{fontSize:12.5,fontWeight:700,color:C.text}}>Notifications push</div>
              <div style={{fontSize:10.5,color:C.muted,marginTop:1}}>
                {pushStatus==='denied' ? 'Bloquées dans les réglages de votre navigateur' :
                 pushStatus==='enabled' ? 'Activées sur cet appareil' :
                 pushStatus==='checking' ? 'Vérification...' :
                 'Soyez prévenu dès que vos créatives sont prêtes'}
              </div>
            </div>
          </div>
          <div style={{position:'relative',display:'flex',alignItems:'center',gap:10,flexShrink:0}}>
            <button
              onClick={togglePush}
              disabled={pushLoading || pushStatus==='denied' || pushStatus==='checking'}
              style={{
                width:42,height:24,borderRadius:12,border:'none',position:'relative',
                background: pushStatus==='enabled' ? `linear-gradient(135deg, ${C.accent}, #2D6FE0)` : 'rgba(255,255,255,0.15)',
                cursor: (pushStatus==='denied'||pushStatus==='checking') ? 'not-allowed' : 'pointer',
                opacity: pushStatus==='denied' ? 0.5 : 1,
                transition:'background 0.2s', flexShrink:0,
              }}>
              <div style={{
                width:18,height:18,borderRadius:'50%',background:'#fff',position:'absolute',top:3,
                left: pushStatus==='enabled' ? 21 : 3, transition:'left 0.2s',
                boxShadow:'0 1px 3px rgba(0,0,0,0.3)',
              }}/>
            </button>
          </div>
        </div>
      )}

      {!notifications.length ? (
        <div style={{position:'relative',overflow:'hidden',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'60px 24px',gap:14,textAlign:'center',border:`1px solid ${C.border}`,borderRadius:16,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)'}}>
          <div style={{position:'absolute',top:-60,left:'50%',transform:'translateX(-50%)',width:200,height:200,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.1), transparent 70%)',pointerEvents:'none'}}/>
          <div style={{position:'relative',width:44,height:44,borderRadius:12,background:C.accentS,border:`1px solid ${C.borderM}`,display:'flex',alignItems:'center',justifyContent:'center',color:C.accent}}>
            <Icon name="bell" size={20}/>
          </div>
          <div style={{position:'relative',fontSize:15,fontWeight:700,color:C.text}}>Aucune notification</div>
          <div style={{position:'relative',fontSize:12,color:C.sec}}>Vos notifications apparaîtront ici</div>
        </div>
      ) : (
        <div style={{display:'flex',flexDirection:'column',gap:8}}>
          {notifications.map(n => (
            <div key={n.id} style={{position:'relative',display:'flex',alignItems:'flex-start',gap:12,padding:'14px 16px',borderRadius:12,background:n.read?'rgba(255,255,255,0.02)':'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',border:`1px solid ${n.read?C.border:'rgba(45,127,249,0.25)'}`,borderLeft:`2px solid ${n.read?C.border:(COLORS[n.type]||C.accent)}`,transition:'background .2s'}}>
              <div style={{flexShrink:0,marginTop:1,color:COLORS[n.type]||C.accent}}>
                <Icon name={NOTIF_ICONS[n.type]||'bell'} size={15}/>
              </div>
              <div style={{flex:1}}>
                <div style={{fontSize:13,color:C.text,lineHeight:1.4,marginBottom:3}}>{n.message}</div>
                <div style={{fontSize:10,color:C.muted}}>{new Date(n.created_at).toLocaleString('fr-FR')}</div>
              </div>
              <button onClick={()=>onDeleteOne(n.id)} title="Supprimer" style={{width:22,height:22,borderRadius:6,border:'none',background:'transparent',color:C.muted,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}><Icon name="x" size={10}/></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ── Section Suivi Demande ──────────────────────────────────────────────────
// Annuler : le propriétaire toujours ; un membre seulement une demande qu'il a lui-même faite.
const peutAnnulerBrief = (b) => can('delete') || (isMember() && can('request_production') && !!b && !!b.requested_by && b.requested_by === sbAuth.getUser()?.id);

// Étapes affichées au client : illustratives, réparties à égale distance sur le délai de livraison
// (24h ou 48h selon l'offre), une seule visible à la fois, selon l'heure écoulée. « Livré » n'est affiché
// que lorsque la demande est réellement livrée : si la durée est dépassée sans livraison, la dernière
// étape en cours reste affichée.
const ETAPES_SUIVI = [
  { titre:'Nous démarrons votre demande', detail:'Votre équipe prend en charge votre produit.' },
  { titre:'Recherche marketing', detail:'Analyse du marché, des concurrents et de votre cible.' },
  { titre:'Production créative', detail:'Vos images et vidéos sont en cours de création.' },
  { titre:'Contrôle qualité', detail:'Dernières vérifications avant la livraison.' },
  { titre:'Livré', detail:'Vos créatives sont dans votre galerie.' },
];
const etapeSuivi = (ecouleMs, delaiMs) => Math.max(0, Math.min(3, Math.floor(ecouleMs / (delaiMs / ETAPES_SUIVI.length))));

const SuiviDemande = ({allBriefs, products, briefs, cancelCreatives, C, onRefresh, setSection}) => {
  const isMobile = useIsMobile();
  const [tick, setTick] = useState(0);
  const [onglet, setOnglet] = useState('cours'); // 'cours' | 'historique'
  const [cancelConfirm, setCancelConfirm] = useState(null); // {id, nom} du produit à annuler
  useEffect(() => {
    const t = setInterval(() => setTick(n => n+1), 1000);
    return () => clearInterval(t);
  }, []);

  // Cause profonde corrigée : les données (statuts, minuteurs) n'étaient rafraîchies qu'à la
  // connexion ou via le tire-pour-rafraîchir manuel — jamais automatiquement. Un minuteur pouvait
  // donc continuer de tourner à l'écran bien après que le statut réel soit passé à "livré" côté
  // serveur, tant que le client ne rechargeait pas la page lui-même. Rafraîchit maintenant en
  // arrière-plan toutes les 25s tant qu'il y a une demande active à surveiller.
  //
  // Cause profonde corrigée (le minuteur semblait ne jamais s'arrêter même une fois livré) :
  // onRefresh (une fonction recréée à CHAQUE rendu du composant parent, jamais mémoïsée) était
  // dans le tableau de dépendances de cet effet — n'importe quel rendu non lié (chat, notifs,
  // autre état ailleurs dans l'app) détruisait et recréait l'intervalle avant qu'il n'atteigne
  // jamais 25 secondes. Le cycle ne se terminait donc quasiment jamais en pratique. On utilise
  // maintenant des refs pour lire la valeur la plus récente sans jamais redéclencher l'effet.
  const onRefreshRef = useRef(onRefresh);
  const hasActiveRef = useRef(false);
  onRefreshRef.current = onRefresh;
  hasActiveRef.current = (allBriefs || []).some(briefEstActif);
  useEffect(() => {
    const p = setInterval(() => {
      if (hasActiveRef.current && onRefreshRef.current) onRefreshRef.current();
    }, 10000);
    return () => clearInterval(p);
  }, []); // tableau vide intentionnel — l'intervalle est créé UNE FOIS, lit toujours l'état le plus récent via les refs

  const CANCEL_WIN = annulH()*60*60*1000;
  const DELIVERY_WIN = delaiH()*60*60*1000; // délai de livraison client : 24h, ou 48h pour PERF+

  const formatCountdown = (ms) => {
    if (ms <= 0) return null;
    const h = Math.floor(ms/3600000);
    const m = Math.floor((ms%3600000)/60000);
    const s = Math.floor((ms%60000)/1000);
    return `${h}h ${m.toString().padStart(2,'0')}m ${s.toString().padStart(2,'0')}s`;
  };

  // Une seule couleur d'accent cohérente avec AdBoard pour le badge de statut — plus de
  // multicolore par statut (jaune/rouge/vert/gris), juste le texte qui change.
  const STATUS_LABELS = { pending:'En attente', in_production:'En production' };

  // Cause profonde corrigée : les demandes déjà terminées (livrées, annulées, problème) restaient
  // affichées indéfiniment dans cette liste, mélangées aux demandes actives. "Tout disparaît" une
  // fois la demande satisfaite — seules les demandes réellement en cours restent visibles ici.
  const sorted = [...allBriefs]
    .filter(briefEstActif)
    .sort((a,b) => new Date(b.created_at)-new Date(a.created_at));
  // Historique : demandes livrées ou annulées, de la plus récente à la plus ancienne.
  const historique = [...allBriefs]
    .filter(b => b && (b.status === 'done' || b.status === 'cancelled'))
    .sort((a,b) => new Date(b.created_at)-new Date(a.created_at));

  const enTete = (
    <div style={{marginBottom:20}}>
      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:14}}>
        <div style={{width:40,height:40,borderRadius:10,background:'rgba(45,127,249,0.08)',border:'1px solid rgba(45,127,249,0.2)',display:'flex',alignItems:'center',justifyContent:'center'}}>
          <Icon name="clock" size={18} color={C.accent}/>
        </div>
        <div>
          <h1 style={{fontSize:20,fontWeight:700,color:C.text,margin:0}}>Suivi Demande</h1>
          <p style={{fontSize:12,color:C.sec,margin:0}}>{onglet==='cours' ? (sorted.length ? `${sorted.length} demande${sorted.length>1?'s':''} en cours` : 'Suivez vos demandes de production') : `${historique.length} demande${historique.length>1?'s':''} passée${historique.length>1?'s':''}`}</p>
        </div>
      </div>
      <div style={{display:'flex',gap:6}} role="tablist">
        {[['cours','En cours',sorted.length],['historique','Historique',historique.length]].map(([k,l,n]) => (
          <button key={k} role="tab" aria-selected={onglet===k} onClick={()=>setOnglet(k)} data-testid={`onglet-${k}`}
            style={{padding:'7px 15px',borderRadius:20,border:`1px solid ${onglet===k?C.accent:C.border}`,background:onglet===k?'rgba(91,141,239,0.12)':'transparent',color:onglet===k?C.text:C.sec,fontSize:12,fontWeight:700,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:7}}>
            {l}{n>0 && <span style={{fontSize:10,fontWeight:800,color:onglet===k?C.accent:C.muted}}>{n}</span>}
          </button>
        ))}
      </div>
    </div>
  );

  if (onglet === 'historique') return (
    <div>
      {enTete}
      {historique.length === 0 ? (
        <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'60px 24px',gap:10,textAlign:'center',border:`1px dashed ${C.border}`,borderRadius:12}}>
          <div style={{fontSize:15,fontWeight:700,color:C.text}}>Aucune demande passée</div>
          <div style={{fontSize:12,color:C.sec,maxWidth:300}}>Vos demandes livrées apparaîtront ici, avec un accès direct à leurs créatives.</div>
        </div>
      ) : (
        <div style={{display:'flex',flexDirection:'column',gap:10}}>
          {historique.map(b => {
            const prod = products.find(p=>p.id===b.product_id);
            const livre = b.status === 'done';
            return (
              <div key={b.id} data-testid="ligne-historique" style={{display:'flex',alignItems:'center',gap:13,padding:'14px 16px',borderRadius:14,border:`1px solid ${C.border}`,background:'linear-gradient(160deg,#12151f,#0d0f16)',flexWrap:isMobile?'wrap':'nowrap'}}>
                <div style={{width:44,height:44,borderRadius:10,overflow:'hidden',flexShrink:0,background:'rgba(255,255,255,0.06)'}}>
                  {prod?.photo && <img src={prod.photo} alt="" style={{width:'100%',height:'100%',objectFit:'cover'}}/>}
                </div>
                <div style={{flex:1,minWidth:isMobile?'calc(100% - 60px)':0}}>
                  <div style={{fontSize:13.5,fontWeight:700,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{prod?.nom||'Produit supprimé'}</div>
                  <div style={{fontSize:11,color:C.muted,marginTop:2}}>
                    <span style={{color:livre?C.accent:C.muted,fontWeight:700}}>{b.quantity||9} créatives</span>
                    {' · '}{new Date(b.created_at).toLocaleDateString('fr-FR',{day:'2-digit',month:'short',year:'numeric'})}
                  </div>
                </div>
                <span style={{padding:'3px 10px',borderRadius:20,fontSize:10,fontWeight:700,flexShrink:0,background:livre?'rgba(34,197,94,0.12)':'rgba(255,255,255,0.06)',color:livre?'#22C55E':C.sec,border:`1px solid ${livre?'rgba(34,197,94,0.3)':C.border}`}}>{livre?'Livrée':'Annulée'}</span>
                {livre && prod && setSection && (
                  <button onClick={()=>{ window.__galerieFocus = { productId: prod.id }; setSection('galerie'); }}
                    style={{flexShrink:0,flex:isMobile?1:undefined,padding:'8px 13px',borderRadius:9,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.06)',color:C.text,fontSize:11.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'inline-flex',alignItems:'center',justifyContent:'center',gap:6}}><Icon name="grid" size={12} color={C.text}/>Voir les créatives</button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  if (!sorted.length) return (
    <div>
      {enTete}
      <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'60px 24px',gap:14,textAlign:'center',border:`1px dashed ${C.border}`,borderRadius:12}}>
        <div style={{width:56,height:56,borderRadius:14,background:C.accentS,border:`1px solid rgba(45,127,249,0.2)`,display:'flex',alignItems:'center',justifyContent:'center'}}>
          <Icon name="clock" size={24} color={C.accent}/>
        </div>
        <div style={{fontSize:16,fontWeight:700,color:C.text}}>Aucune demande en cours</div>
        <div style={{fontSize:12,color:C.sec,maxWidth:300}}>Vos demandes de créatives apparaîtront ici avec leur étape et le temps restant avant livraison.</div>
      </div>
    </div>
  );

  return (
    <div>
      {enTete}

      <div style={{display:'flex',flexDirection:'column',gap:12}}>
        {sorted.map(b => {
          const prod = products.find(p=>p.id===b.product_id);
          const now = Date.now();
          const created = new Date(b.created_at).getTime();
          const sinceCreated = now - created;
          const cancelRemaining = CANCEL_WIN - sinceCreated;
          const canCancel = b.status==='pending' && cancelRemaining > 0;
          const deliveryStart = new Date(b.started_at || b.created_at).getTime();
          const deliveryRemaining = DELIVERY_WIN - (now - deliveryStart);
          const pctElapsed = Math.min(100, Math.max(0, ((now - deliveryStart) / DELIVERY_WIN) * 100));

          return (
            <div key={b.id} style={{
              position:'relative', overflow:'hidden',
              background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',
              border:`1px solid ${C.border}`, borderRadius:16, padding:'22px 22px 20px',
            }}>
              {/* Lueur d'ambiance — remplace le fond plat, une seule fois, jamais un encart */}
              <div style={{position:'absolute',top:-50,right:-40,width:180,height:180,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.16), transparent 70%)',pointerEvents:'none'}}/>

              {/* En-tête — photo + nom intégrés, pas de boîte séparée */}
              <div style={{display:'flex',alignItems:'center',gap:11,marginBottom:22,position:'relative'}}>
                {prod?.photo && (
                  <div style={{width:38,height:38,borderRadius:10,overflow:'hidden',flexShrink:0,background:'rgba(255,255,255,0.06)'}}>
                    <img src={prod.photo} style={{width:'100%',height:'100%',objectFit:'contain'}} alt=""/>
                  </div>
                )}
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontSize:14.5,fontWeight:800,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{prod?.nom||'Produit inconnu'}</div>
                  <div style={{fontSize:11,color:C.muted}}>
                    <span style={{color:C.accent,fontWeight:700}}>{b.quantity||9} créatives</span>
                    {' · '}{new Date(b.created_at).toLocaleDateString('fr-FR',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'})}
                  </div>
                </div>
              </div>

              {/* Étape en cours — une seule à la fois, illustrative (voir ETAPES_SUIVI) */}
              {(() => {
                const e = etapeSuivi(now - deliveryStart, DELIVERY_WIN);
                const et = ETAPES_SUIVI[e];
                return (
                  <div key={e} data-testid="etape-suivi" style={{display:'flex',alignItems:'center',gap:11,marginBottom:20,position:'relative',animation:'etapeIn .5s ease'}}>
                    <style>{`@keyframes etapeIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}} @keyframes etapePulse{0%,100%{box-shadow:0 0 0 0 rgba(91,141,239,0.5)}50%{box-shadow:0 0 0 7px rgba(91,141,239,0)}}`}</style>
                    <span style={{width:9,height:9,borderRadius:'50%',background:'#5B8DEF',flexShrink:0,animation:'etapePulse 1.8s ease-in-out infinite'}}/>
                    <div style={{minWidth:0}}>
                      <div style={{fontSize:13.5,fontWeight:700,color:C.text}}>{et.titre}</div>
                      <div style={{fontSize:11.5,color:C.sec,marginTop:1}}>{et.detail}</div>
                    </div>
                    <span style={{marginLeft:'auto',fontSize:10,color:C.muted,fontFamily:"'DM Mono',monospace",flexShrink:0}}>Étape {e+1}/{ETAPES_SUIVI.length}</span>
                  </div>
                );
              })()}

              {/* Décompte — élément hero, aucune boîte autour, la typographie porte tout */}
              {(b.status==='pending' || b.status==='in_production') && deliveryRemaining > 0 && (
                <div style={{position:'relative'}}>
                  <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.6px',textTransform:'uppercase',marginBottom:8}}>Livraison estimée dans</div>
                  <div style={{
                    fontFamily:"'DM Mono',monospace",fontSize:36,fontWeight:800,letterSpacing:'-0.5px',lineHeight:1,
                    background:'linear-gradient(90deg, #ffffff 0%, #9fbcff 100%)',
                    WebkitBackgroundClip:'text',WebkitTextFillColor:'transparent',backgroundClip:'text',
                  }}>
                    {formatCountdown(deliveryRemaining)}
                  </div>

                  {/* Ligne de progression fine — remplace l'encart, jamais un rectangle */}
                  <div style={{marginTop:16,height:3,borderRadius:2,background:'rgba(255,255,255,0.06)',overflow:'hidden'}}>
                    <div style={{height:'100%',width:`${100-pctElapsed}%`,borderRadius:2,background:'linear-gradient(90deg, #5B8DFF, #2D7FF9)',transition:'width 1s linear'}}/>
                  </div>
                </div>
              )}

              {/* Annulation — lien discret, plus un bloc rouge alarmant */}
              {canCancel && peutAnnulerBrief(b) && (
                <div style={{marginTop:18,display:'flex',justifyContent:'flex-end'}}>
                  <button onClick={() => { if (prod) setCancelConfirm(prod); }}
                    style={{background:'none',border:'none',color:'#E88',fontSize:11.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:5,padding:'6px 2px',opacity:0.85}}>
                    <Icon name="x" size={11} color="#E88"/> Annuler la commande
                  </button>
                </div>
              )}
              {b.status==='pending' && !canCancel && (
                <div style={{marginTop:18,fontSize:11,color:C.muted,textAlign:'right'}}>
                  Annulation non disponible — en cours de traitement
                </div>
              )}
            </div>
          );
        })}
      </div>
      {cancelConfirm && (
        <ConfirmModal
          title="Annuler cette commande ?"
          message={`Votre demande pour "${cancelConfirm.nom}" sera annulée. Cette action est définitive.`}
          confirmLabel="Annuler la commande" cancelLabel="Garder ma commande" danger={true}
          onCancel={()=>setCancelConfirm(null)}
          onConfirm={()=>{ cancelCreatives(cancelConfirm); setCancelConfirm(null); }}
        />
      )}
    </div>
  );
};

const BriefButton = ({p, briefs, subscription, allBriefs, creditsDataReady, user, onNeedLogin, onAskCreatives, cancelCreatives, onOpenPayment, C}) => {
  if (!can('request_production')) {
    return <div style={{textAlign:'center',padding:'10px',borderRadius:7,border:`1px solid ${C.border}`,color:C.muted,fontSize:11.5}}>Demande de production non autorisée pour votre rôle</div>;
  }
  const brief = briefs[p.id];
  const hasActiveBrief = briefEstActif(brief);
  const credits = computeCredits(subscription, allBriefs);
  const nextCreditDate = credits.nextCreditDate
    ? credits.nextCreditDate.toLocaleDateString('fr-FR', { day:'numeric', month:'long' })
    : null;
  // Tant que les vraies données ne sont pas arrivées, ne JAMAIS rendre le bouton actif — même
  // si credits.available calcule (à tort, sur des données pas encore chargées) un nombre
  // suffisant. Voir la note sur creditsDataReady plus haut dans ce fichier pour la cause exacte
  // du bug que ça corrige.
  if (!creditsDataReady) {
    return (
      <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:7,padding:"10px",borderRadius:7,border:`1px solid ${C.border}`,background:"rgba(255,255,255,0.04)",color:C.muted,fontSize:11}}>
        <div style={{width:12,height:12,borderRadius:'50%',border:`2px solid ${C.border}`,borderTopColor:C.muted,animation:'spin 0.7s linear infinite'}}/>
        Vérification de vos créatives...
      </div>
    );
  }
  if (subscription?.active && credits.available < 6) {
    // Ancien pack (Discovery, offre retirée de la vente) épuisé : on oriente vers un abonnement TEST.
    if (subscription?.type === 'pack') {
      return (
        <button onClick={() => {
          const productId = checkoutIdFor('starter','monthly');
          if (onOpenPayment && productId) startCheckout(productId, onOpenPayment);
        }} style={{display:"flex",alignItems:"center",justifyContent:"center",gap:7,width:'100%',padding:"10px",borderRadius:7,border:'none',background:C.accent,color:'#fff',fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
          <Icon name="plus" size={13} color="#fff"/> Continuez avec PERF+
        </button>
      );
    }
    return (
      <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:7,padding:"10px",borderRadius:7,border:`1px solid ${C.border}`,background:"rgba(255,255,255,0.04)",color:C.muted,fontSize:11,textAlign:"center"}}>
        <Icon name="clock" size={13} color={C.muted}/> {nextCreditDate ? `Renouvellement le ${nextCreditDate}` : 'Plus de créatives disponibles ce mois-ci'}
        {subscription?.plan && subscription.plan !== 'scale' && onOpenPayment && (() => {
          const iPl = PLANS.findIndex(pl => pl.id === subscription.plan), suivant = PLANS[iPl < 0 ? 0 : iPl + 1];
          const idSuivant = suivant && checkoutIdFor(suivant.id, 'monthly');
          return idSuivant ? <button onClick={() => startCheckout(idSuivant, onOpenPayment)} style={{marginLeft:6,background:'none',border:'none',color:C.accent,fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:'inherit',padding:0,textDecoration:'underline'}}>Passer à {suivant.name}</button> : null;
        })()}
      </div>
    );
  }
  return (
    <div style={{display:'flex',flexDirection:'column',gap:6}}>
      {hasActiveBrief && (
        <div style={{display:'flex',alignItems:'center',justifyContent:'center',gap:6,fontSize:10.5,color:C.sec}}>
          <Icon name="check" size={11} color="#22C55E"/> Demande déjà envoyée pour ce produit
        </div>
      )}
      <button onClick={() => onAskCreatives && onAskCreatives(p)} style={{width:"100%",display:"flex",alignItems:"center",justifyContent:"center",gap:7,padding:"11px",borderRadius:8,border:"none",background:`linear-gradient(135deg,${C.accent},#0B3D91)`,color:"#fff",fontWeight:700,fontSize:12.5,cursor:"pointer",fontFamily:"inherit",boxShadow:`0 4px 18px rgba(45,127,249,0.4)`,transition:"all 0.2s",letterSpacing:"0.3px"}}>
        <Icon name="sparkle" size={13} color="#fff"/> Demander une production
      </button>
    </div>
  );
};

const ProductCard = ({p, briefs, subscription, allBriefs, creditsDataReady, user, onNeedLogin, onAskCreatives, cancelCreatives, notify, setProducts, openEdit, onOpenPayment, C}) => {
  const [hovered, setHovered] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [photoCassee, setPhotoCassee] = useState(false); // l'image du produit n'a pas pu être chargée
  const brief = briefs[p.id];
  const hasActiveBrief = briefEstActif(brief);

  const doDelete = async () => {
    const session = await sbAuth.refreshSession();
    const res = session ? await sbProducts.delete(session, p.id) : { ok: false, reason: 'session' };
    setConfirmDelete(false);
    // Plus de faux « supprimé » : le produit ne quitte la liste que si la base l'a vraiment supprimé.
    if (!res.ok) {
      const msg = res.reason === 'session' ? 'Session expirée — reconnectez-vous puis réessayez.'
        : res.reason === 'liens' ? `Impossible de supprimer "${p.nom}" : des données liées empêchent la suppression. Contactez le support.`
        : `Impossible de supprimer "${p.nom}" pour le moment. Contactez le support.`;
      notify(msg, 'error');
      return;
    }
    setProducts(prev => prev.filter(x => x.id !== p.id));
    notify(`Produit "${p.nom}" supprimé`, 'info');
    notifyAction(sbAuth.getUser()?.id, 'product_deleted', p.nom);
  };

  return (
    <>
    <div
      style={{position:'relative',overflow:'hidden',display:'flex',flexDirection:'column',borderRadius:14,border:`1px solid ${C.border}`,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',transition:'border-color 0.2s, transform 0.2s, box-shadow 0.2s'}}
      onMouseEnter={e=>{setHovered(true); e.currentTarget.style.borderColor='rgba(45,127,249,0.35)'; e.currentTarget.style.transform='translateY(-3px)'; e.currentTarget.style.boxShadow='0 12px 32px rgba(45,127,249,0.12)';}}
      onMouseLeave={e=>{setHovered(false); e.currentTarget.style.borderColor=C.border; e.currentTarget.style.transform='translateY(0)'; e.currentTarget.style.boxShadow='none';}}
    >
      <div style={{aspectRatio:'4/3',position:'relative',overflow:'hidden',background:'repeating-linear-gradient(135deg,#171B24,#171B24 10px,#14161D 10px,#14161D 20px)',display:'flex',alignItems:'center',justifyContent:'center'}}>
        {/* <img> et non un fond CSS : referrerPolicy="no-referrer" contourne les CDN qui bloquent les images
            appelées depuis un autre site, et onError remplace une image cassée par l'icône au lieu d'un vide noir. */}
        {p.photo && !photoCassee && (
          <img src={p.photo} alt="" referrerPolicy="no-referrer" loading="lazy" onError={()=>setPhotoCassee(true)}
            style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover'}}/>
        )}
        {(!p.photo || photoCassee) && (
          <div style={{display:'flex',flexDirection:'column',alignItems:'center',gap:6}}>
            <Icon name="box" size={26} color={C.muted}/>
            {photoCassee && <span style={{fontSize:10,color:C.muted}}>Photo indisponible — modifiez le produit pour la remplacer</span>}
          </div>
        )}
        {/* Voile dégradé bas — meilleure lisibilité du badge de statut, plus tech qu'un fond plat */}
        <div style={{position:'absolute',bottom:0,left:0,right:0,height:'45%',background:'linear-gradient(transparent, rgba(0,0,0,0.55))',pointerEvents:'none'}}/>
        {p.logo && (
          <div style={{position:'absolute',bottom:7,left:7,width:26,height:26,borderRadius:7,background:'rgba(255,255,255,0.92)',border:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden',padding:3}}>
            <img src={p.logo} alt="" style={{width:'100%',height:'100%',objectFit:'contain'}}/>
          </div>
        )}
        <div style={{position:'absolute',top:7,right:7,display:'flex',gap:5,opacity:hovered?1:0,transition:'opacity 0.15s',zIndex:3}}>
          {can('edit_products') && (<button onClick={() => openEdit(p)} style={{width:22,height:22,borderRadius:6,border:'none',background:'rgba(10,12,17,0.7)',backdropFilter:'blur(4px)',color:'#E4E7EC',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',transition:'background 0.15s'}}
            onMouseEnter={e=>e.currentTarget.style.background='rgba(91,141,239,0.85)'}
            onMouseLeave={e=>e.currentTarget.style.background='rgba(10,12,17,0.7)'}
          >
            <Icon name="pencil" size={11} color="#E4E7EC"/>
          </button>)}
          {can('delete') && (<button onClick={() => setConfirmDelete(true)} style={{width:22,height:22,borderRadius:6,border:'none',background:'rgba(10,12,17,0.7)',backdropFilter:'blur(4px)',color:'#E4E7EC',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',transition:'background 0.15s'}}
            onMouseEnter={e=>e.currentTarget.style.background='rgba(239,107,91,0.85)'}
            onMouseLeave={e=>e.currentTarget.style.background='rgba(10,12,17,0.7)'}
          >
            <Icon name="x" size={11} color="#E4E7EC"/>
          </button>)}
        </div>
        {/* Cause du bug bloquant (produit ni supprimable ni modifiable) : ce badge n'avait aucune
            contrainte de largeur — une promo au texte un peu long grossissait librement et
            venait recouvrir les boutons modifier/supprimer ci-dessus, les rendant inatteignables
            au clic. Largeur maintenant plafonnée avec troncature, et z-index explicite en
            dessous des boutons pour qu'ils restent TOUJOURS cliquables, même dans un cas imprévu. */}
        <div style={{position:'absolute',top:7,left:7,right:hovered?62:7,display:'flex',gap:5,zIndex:2,overflow:'hidden'}}>
          {p.promo && <span style={{padding:'3px 9px',borderRadius:6,fontSize:10.5,fontWeight:700,letterSpacing:'0.2px',background:'rgba(10,12,17,0.78)',backdropFilter:'blur(6px)',color:'#9DBBFF',border:'1px solid rgba(91,141,239,0.3)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:'100%'}} title={p.promo}>{p.promo}</span>}
        </div>
        <div style={{position:'absolute',bottom:7,left:7}}>
          <span style={{fontSize:11,fontWeight:700,letterSpacing:'0.02em',padding:'5px 11px',borderRadius:99,backdropFilter:'blur(6px)',background: hasActiveBrief ? 'rgba(20,34,66,0.82)' : 'rgba(10,12,17,0.72)', color: hasActiveBrief ? '#9DBBFF' : '#C9CDD6', border:`1px solid ${hasActiveBrief ? 'rgba(91,141,239,0.3)' : C.border}`}}>
            {hasActiveBrief ? 'En production' : 'Prêt à commander'}
          </span>
        </div>
      </div>
      <div style={{padding:'14px 16px',flex:1,display:'flex',flexDirection:'column',gap:6}}>
        <div style={{fontSize:15.5,fontWeight:700,letterSpacing:'-0.005em',color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{p.nom}</div>
        <div style={{fontSize:12.5,color:C.sec,fontFamily:"'DM Mono',monospace",whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}} title={p.pricing}>{p.pricing}</div>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginTop:3}}>
          {p.pays ? <span style={{fontSize:11,fontWeight:600,color:C.gray,background:'rgba(255,255,255,0.06)',border:`1px solid ${C.border}`,padding:'4px 10px',borderRadius:99,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',maxWidth:150}} title={p.pays}>{p.pays}</span> : <span/>}
          <div style={{display:'flex',gap:5}}>
            {[p.couleur1,p.couleur2,p.couleur3].filter(Boolean).map((col,i)=>(
              <span key={i} style={{width:13,height:13,borderRadius:'50%',background:col,border:'1.5px solid rgba(255,255,255,0.18)'}}/>
            ))}
          </div>
        </div>
      </div>
      <div style={{padding:'0 16px 16px'}}>
        <BriefButton p={p} briefs={briefs} subscription={subscription} allBriefs={allBriefs} creditsDataReady={creditsDataReady} user={user} onNeedLogin={onNeedLogin} onAskCreatives={onAskCreatives} cancelCreatives={cancelCreatives} onOpenPayment={onOpenPayment} C={C}/>
      </div>
    </div>

    {confirmDelete && createPortal(
      <ConfirmModal
        title={`Supprimer "${p.nom}" ?`}
        message="Cette action est irréversible. La fiche produit sera définitivement supprimée. Les images, données marché et copies déjà générées pour ce produit resteront disponibles dans vos sections."
        confirmLabel="Supprimer" cancelLabel="Annuler" danger={true}
        onCancel={()=>setConfirmDelete(false)}
        onConfirm={doDelete}
      />,
      document.body
    )}
    </>
  );
};

// ═══════════════════════════════════════════════════════════════════════════
// PAGE PRODUIT — ajout / modification (remplace l'ancien pop-up)
// v7.0 : page complète, brouillon enregistré automatiquement (rien ne saute si le client quitte,
// change d'onglet, ferme le navigateur ou perd la connexion), images envoyées au stockage dès
// l'import (jamais de gros base64 en base), sections guidées avec mini-descriptions.
// ═══════════════════════════════════════════════════════════════════════════
const BROUILLON_PREFIX = 'adstack_brouillon_produit_';
const cleBrouillon = (userId, produitId) => `${BROUILLON_PREFIX}${userId || 'anon'}_${produitId || 'new'}`;
const CHAMPS_FICHE = ['marque','nom','pricing','promo','lien','utilite','cible','pays','notes','couleur1','couleur2','couleur3','photo','logo','garantie','livraison_paiement','galerie_images','galerie_aspects','avis_captures','avis_textes','prix_par_pays','documents'];
// Empreinte du contenu utile de la fiche : sert à savoir si le client a vraiment saisi / modifié quelque chose
// (pas de brouillon enregistré pour une page ouverte puis refermée sans toucher à rien).
const signatureFiche = (f) => {
  try {
    return JSON.stringify(CHAMPS_FICHE.map(k => {
      const v = f ? f[k] : null;
      if (v === undefined || v === null || v === '') return null;
      if (Array.isArray(v) && !v.length) return null;
      return v;
    }));
  } catch(e) { return ''; }
};
const lireBrouillon = (key) => { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch(e) { return null; } };
const effacerBrouillon = (key) => { try { localStorage.removeItem(key); } catch(e) {} };
// Écrit le brouillon ; si le stockage du navigateur est plein (images locales lourdes), retente sans les images locales
// plutôt que de tout perdre. Retourne 'ok' | 'partiel' | 'echec'.
const ecrireBrouillon = (key, data) => {
  try { localStorage.setItem(key, JSON.stringify(data)); return 'ok'; }
  catch(e) {
    try {
      const f = { ...data.form };
      Object.keys(f).forEach(k => {
        if (Array.isArray(f[k])) f[k] = f[k].filter(x => !(typeof x === 'string' && x.startsWith('data:')));
        else if (typeof f[k] === 'string' && f[k].startsWith('data:')) f[k] = null;
      });
      localStorage.setItem(key, JSON.stringify({ ...data, form: f }));
      return 'partiel';
    } catch(e2) { return 'echec'; }
  }
};

// Compression côté navigateur avant envoi. JPEG fond blanc pour les photos ; PNG pour le logo (transparence conservée).
const compresserImage = (file, { max = 1000, type = 'image/jpeg', qualite = 0.85 } = {}) => new Promise((resolve) => {
  const objUrl = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    try {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (type === 'image/jpeg') { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL(type, qualite));
    } catch(e) { resolve(null); }
    URL.revokeObjectURL(objUrl);
  };
  img.onerror = () => { URL.revokeObjectURL(objUrl); resolve(null); };
  img.src = objUrl;
});

const LIMITES_IMAGES = { galerie_images: 10, avis_captures: 8 };

// Carte de section : numéro, titre, mini-description qui guide le client, contenu.
const CartePage = ({ id, numero, titre, description, optionnel, rempli, repliable = true, children }) => {
  const mob = useEcranMobile();
  const peutReplier = mob && optionnel && repliable;
  const [ouvert, setOuvert] = useState(() => !(peutReplier && !rempli));
  const visible = !peutReplier || ouvert;
  return (
  <section id={id} style={{scrollMarginTop:84,borderRadius:16,border:`1px solid ${C.border}`,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',padding:mob?(visible?'14px 14px 16px':'12px 14px'):'20px 20px 22px'}}>
    <div role={peutReplier?'button':undefined} tabIndex={peutReplier?0:undefined} onClick={peutReplier?() => setOuvert(o => !o):undefined}
      onKeyDown={peutReplier?(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOuvert(o => !o); } }:undefined}
      style={{display:'flex',alignItems:'flex-start',gap:mob?10:12,marginBottom:visible?(mob?12:18):0,cursor:peutReplier?'pointer':'default'}}>
      <div style={{width:mob?22:26,height:mob?22:26,borderRadius:8,background:C.accentS,color:C.accent,fontSize:12,fontWeight:800,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,marginTop:1}}>{numero}</div>
      <div style={{flex:1,minWidth:0}}>
        <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
          <h2 style={{fontSize:mob?14.5:15,fontWeight:800,color:C.text,margin:0}}>{titre}</h2>
          {optionnel && <span style={{fontSize:9.5,fontWeight:700,letterSpacing:'0.06em',textTransform:'uppercase',color:C.muted,border:`1px solid ${C.border}`,borderRadius:20,padding:'2px 8px'}}>facultatif</span>}
          {peutReplier && rempli && !visible && <span style={{fontSize:9.5,fontWeight:700,letterSpacing:'0.06em',textTransform:'uppercase',color:'#5BD6A0',border:'1px solid rgba(91,214,160,0.35)',borderRadius:20,padding:'2px 8px'}}>rempli</span>}
        </div>
        {description && visible && <p style={{fontSize:mob?11.5:12,color:C.sec,lineHeight:mob?1.45:1.55,margin:'4px 0 0'}}>{description}</p>}
      </div>
      {peutReplier && <span aria-hidden="true" style={{color:C.muted,fontSize:18,lineHeight:'22px',transform:visible?'rotate(180deg)':'none',transition:'transform 0.15s',flexShrink:0}}>⌄</span>}
    </div>
    {visible && <div style={{display:'flex',flexDirection:'column',gap:mob?16:20}}>{children}</div>}
  </section>
  );
};

// v7.4 — Photos par « aspect » (angle / forme / état) au lieu d'une catégorie « emballage » : un pot reste un pot.
const ASPECTS_PHOTO = [
  // Libellés courts : la liste fermée ne fait que 88 px de large sous chaque photo.
  ['face','Face'], ['cote','Côté'], ['dos','Dos'], ['forme','Produit seul'],
  ['prepare','En usage'], ['en_main','En main'], ['detail','Détail'], ['kit','Kit offert'], ['autre','Autre'],
];
const guideAspects = (nom, utilite) => {
  const t = `${nom || ''} ${utilite || ''}`.toLowerCase();
  const types = [
    [/caf[ée]|th[ée]|matcha|tisane|infusion|poudre|boisson|shake|prot[ée]ine|mushroom|coffee|tea\b|powder|drink|sachet/, 'une boisson ou une poudre en sachet', 'le sachet de face, de côté et de dos, la poudre, puis la tasse prête à boire'],
    [/g[ée]lule|capsule|compl[ée]ment|vitamine|comprim[ée]|gummies|probiotique|supplement|vitamin|collag[èe]ne/, 'un complément alimentaire', 'le pot de face, une gélule ou capsule, puis le pot de dos avec l\'étiquette'],
    [/s[ée]rum|cr[èe]me|huile|soin|shampo|lotion|masque|cosm[ée]tique|savon|parfum|skin|serum|cream|oil\b/, 'un produit de soin', 'le flacon de face, la texture sur la main ou la peau, puis le flacon de dos'],
    [/robe|t-?shirt|chemise|pantalon|chaussure|sac\b|montre|bijou|collier|bague|veste|sneaker|dress|shirt|bag\b|watch/, 'un vêtement ou un accessoire', 'le produit de face, de dos, porté, puis un gros plan sur la matière ou un détail'],
  ];
  const trouve = types.find(([re]) => re.test(t));
  if (trouve) return `Pour ${trouve[1]} : ${trouve[2]}.`;
  return 'Photographiez chaque aspect de votre produit : de face, de côté, de dos, le produit lui-même (poudre, gélule, texture…) et en usage (tasse préparée, porté, en main).';
};

// Champ images (plusieurs fichiers) : miniatures toujours avec bouton retirer visible, envoi en cours affiché.
const ImagesField = ({ titre, aide, liste, max, onAdd, onRemove, principale, onPick, enCours = 0, erreur, labelAjout = 'Ajouter', requis, aspects, onAspect }) => {
  const ref = useRef(null);
  const plein = liste.length + enCours >= max;
  return (
    <div>
      <div style={{display:'flex',alignItems:'baseline',justifyContent:'space-between',gap:8,marginBottom:3}}>
        <div style={{fontSize:12.5,fontWeight:700,color:C.text}}>{titre}{requis && <span style={{color:C.accent}}> *</span>}</div>
        <div style={{fontSize:10.5,color:C.muted}}>{liste.length}/{max}</div>
      </div>
      {aide && <div style={{fontSize:11,color:C.muted,marginBottom:10,lineHeight:1.5}}>{aide}</div>}
      <input ref={ref} type="file" accept="image/*" multiple style={{display:'none'}} onChange={e => { onAdd(e.target.files); e.target.value = ''; }}/>
      <div style={{display:'flex',gap:12,flexWrap:'wrap'}}>
        {liste.map((url, i) => {
          const sel = principale && url === principale;
          return (
            <div key={i} style={{width:88,flexShrink:0}}>
            <div onClick={onPick ? () => onPick(url) : undefined}
              style={{position:'relative',width:88,height:88,flexShrink:0,borderRadius:13,border:`2px solid ${sel?C.accent:'rgba(255,255,255,0.08)'}`,background:`#0a0c11 url(${url}) center/cover no-repeat`,cursor:onPick?'pointer':'default',boxShadow:sel?'0 0 0 3px rgba(91,141,239,0.2)':'none'}}>
              {sel && <div style={{position:'absolute',left:4,bottom:4,fontSize:9,fontWeight:800,color:'#fff',background:C.accent,borderRadius:5,padding:'2px 6px'}}>Principale</div>}
              <button type="button" onClick={(e) => { e.stopPropagation(); onRemove(i); }} title="Retirer cette image"
                style={{position:'absolute',top:-8,right:-8,width:26,height:26,borderRadius:'50%',background:'#EF6B5B',border:'2px solid #0a0c11',color:'#fff',display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer',padding:0,boxShadow:'0 1px 5px rgba(0,0,0,0.5)'}}>
                <Icon name="x" size={12} color="#fff"/>
              </button>
            </div>
            {aspects && (
              <select value={aspects[url] || ''} onChange={e => onAspect(url, e.target.value)} aria-label="Aspect de cette photo"
                style={{width:88,marginTop:6,boxSizing:'border-box',padding:'5px 4px',fontSize:10.5,fontFamily:'inherit',color:aspects[url]?C.text:C.muted,background:'rgba(255,255,255,0.05)',border:`1px solid ${C.border}`,borderRadius:7,outline:'none'}}>
                <option value="">Quel aspect ?</option>
                {ASPECTS_PHOTO.map(([k, l]) => <option key={k} value={k} disabled={k !== 'autre' && liste.some(u2 => u2 !== url && aspects[u2] === k)}>{l}{k !== 'autre' && liste.some(u2 => u2 !== url && aspects[u2] === k) ? ' (déjà pris)' : ''}</option>)}
              </select>
            )}
            </div>
          );
        })}
        {Array.from({ length: enCours }).map((_, i) => (
          <div key={'e'+i} style={{width:88,height:88,flexShrink:0,borderRadius:13,border:`1px dashed ${C.border}`,background:'rgba(255,255,255,0.03)',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:6}}>
            <div style={{width:18,height:18,borderRadius:'50%',border:`2px solid ${C.border}`,borderTopColor:C.accent,animation:'spin 0.7s linear infinite'}}/>
            <span style={{fontSize:9.5,color:C.muted}}>Envoi…</span>
          </div>
        ))}
        {!plein && (
          <button type="button" onClick={() => ref.current?.click()}
            style={{width:88,height:88,flexShrink:0,borderRadius:13,border:`1.5px dashed ${erreur?C.accent:'rgba(255,255,255,0.22)'}`,background:'rgba(255,255,255,0.03)',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',cursor:'pointer',gap:5,fontFamily:'inherit'}}>
            <Icon name="upload" size={18} color={C.sec}/>
            <span style={{fontSize:10,fontWeight:700,color:C.sec}}>{labelAjout}</span>
          </button>
        )}
      </div>
      {erreur && <div style={{fontSize:11,color:'#EF6B5B',marginTop:8}}>{erreur}</div>}
    </div>
  );
};

const LogoField = ({ logo, onSet, onRemove, enCours, logoAuto }) => {
  const ref = useRef(null);
  return (
    <div>
      <div style={{fontSize:12.5,fontWeight:700,color:C.text,marginBottom:3}}>Logo de la marque{logoAuto && <span style={{marginLeft:8,fontSize:9.5,fontWeight:700,color:C.accent}}>rempli automatiquement</span>}</div>
      <div style={{fontSize:11,color:C.muted,marginBottom:10,lineHeight:1.5}}>Idéalement un PNG à fond transparent. Remplacez celui trouvé sur votre page si besoin.</div>
      <input ref={ref} type="file" accept="image/*" style={{display:'none'}} onChange={e => { onSet(e.target.files?.[0]); e.target.value = ''; }}/>
      <div style={{display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
        <div style={{width:88,height:88,borderRadius:13,border:`1px solid ${C.border}`,backgroundColor:'#e8eaef',backgroundImage:logo?`url(${logo})`:'none',backgroundSize:'contain',backgroundPosition:'center',backgroundRepeat:'no-repeat',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
          {!logo && !enCours && <Icon name="image" size={24} color="#9aa1ae"/>}
          {enCours && <div style={{width:18,height:18,borderRadius:'50%',border:'2px solid #c5c9d3',borderTopColor:C.accent,animation:'spin 0.7s linear infinite'}}/>}
        </div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
          <button type="button" onClick={() => ref.current?.click()} style={{display:'inline-flex',alignItems:'center',gap:6,padding:'9px 13px',borderRadius:8,border:`1px dashed ${C.border}`,background:'transparent',cursor:'pointer',color:C.sec,fontSize:12,fontFamily:'inherit'}}>
            <Icon name="upload" size={13} color={C.sec}/> {logo ? 'Remplacer' : 'Ajouter le logo'}
          </button>
          {logo && <button type="button" onClick={onRemove} style={{padding:'9px 13px',borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',cursor:'pointer',color:C.sec,fontSize:12,fontFamily:'inherit'}}>Retirer</button>}
        </div>
      </div>
    </div>
  );
};

const ProduitPage = ({ produit, user, isMobile, onClose, onSubmit, C }) => {
  // ux-v3 : sur téléphone, la bulle de l'assistant ne recouvre plus le bouton « Créer le produit » collé en bas de cette page
  useEffect(() => { try { document.documentElement.style.setProperty('--ava-bas', '92px'); } catch (_) {} return () => { try { document.documentElement.style.removeProperty('--ava-bas'); } catch (_) {} }; }, []);
  const editingId = produit?.id || null;
  const draftKey = cleBrouillon(user?.id, editingId);

  // Fiche de départ (produit existant, ou vierge) + brouillon éventuel plus récent.
  const base = useMemo(() => {
    const b = { ...EMPTY_PRODUCT, ...(produit || {}) };
    const g = Array.isArray(b.galerie_images) ? b.galerie_images : [];
    const anciens = Array.isArray(b.packaging_images) ? b.packaging_images : []; // ancien champ « emballage » (brouillons d'avant v7.4)
    b.galerie_images = [...new Set([...(g.length ? g : (b.photo ? [b.photo] : [])), ...anciens])].slice(0, 10);
    delete b.packaging_images;
    if (!b.galerie_aspects || typeof b.galerie_aspects !== 'object') b.galerie_aspects = {};
    ['avis_captures','avis_textes'].forEach(k => { if (!Array.isArray(b[k])) b[k] = []; });
    ['garantie','livraison_paiement','notes'].forEach(k => { if (typeof b[k] !== 'string') b[k] = b[k] || ''; });
    return b;
  }, []);
  const baseSig = useMemo(() => signatureFiche(base), []);
  const [init] = useState(() => {
    const d = lireBrouillon(draftKey);
    const plusRecent = d && d.form && (!produit?.updated_at || (d.savedAt || 0) > new Date(produit.updated_at).getTime());
    if (plusRecent && signatureFiche(d.form) !== baseSig) return { form: { ...base, ...d.form }, repris: true, savedAt: d.savedAt || null };
    return { form: base, repris: false, savedAt: null };
  });

  const [form, setForm] = useState(init.form);
  const [repris, setRepris] = useState(init.repris);
  const [savedAt, setSavedAt] = useState(init.savedAt);
  const [errors, setErrors] = useState({});
  const [envois, setEnvois] = useState({});
  const [logoEnvoi, setLogoEnvoi] = useState(false);
  const [msgImages, setMsgImages] = useState('');
  const [saving, setSaving] = useState(false);
  const [erreurGlobale, setErreurGlobale] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [fetchingLien, setFetchingLien] = useState(false);
  const [lienMessage, setLienMessage] = useState('');
  const [alerteMarche, setAlerteMarche] = useState('');
  const [avisProposes, setAvisProposes] = useState([]);
  const lienFetchedRef = useRef(produit?.lien || '');
  // Valeurs remplies automatiquement depuis la page produit : tant qu'un champ vaut encore sa valeur automatique, il est
  // marqué « rempli automatiquement » et peut être remplacé si le client change de lien ; dès qu'il le modifie, il lui appartient.
  const autoDepart = (produit && produit.cible_auto && produit.cible) ? { cible: produit.cible } : {};
  const autoRef = useRef(autoDepart);
  const [autoValeurs, setAutoValeurs] = useState(autoDepart);
  const ctrlRef = useRef(null);
  const estAuto = (k) => !!form[k] && autoValeurs[k] === form[k];
  const dernierRef = useRef(form);
  dernierRef.current = form;
  const termineRef = useRef(false);

  // ── Brouillon : écrit après chaque pause de frappe, et aussi quand la page se ferme / se cache / se démonte.
  const sauverBrouillon = (silencieux) => {
    if (termineRef.current) return;
    const f = dernierRef.current;
    if (signatureFiche(f) === baseSig) { effacerBrouillon(draftKey); return; }
    const t = Date.now();
    const res = ecrireBrouillon(draftKey, { form: f, savedAt: t });
    if (!silencieux && res !== 'echec') setSavedAt(t);
  };
  useEffect(() => {
    const t = setTimeout(() => sauverBrouillon(false), 500);
    return () => clearTimeout(t);
  }, [form]);
  useEffect(() => {
    const h = () => sauverBrouillon(true);
    window.addEventListener('pagehide', h);
    document.addEventListener('visibilitychange', h);
    return () => {
      window.removeEventListener('pagehide', h);
      document.removeEventListener('visibilitychange', h);
      sauverBrouillon(true); // sortie de la page (bouton retour, menu latéral...) : rien n'est perdu
    };
  }, []);

  // ── Images : compressées puis envoyées au stockage tout de suite → le brouillon ne contient que des adresses.
  const ajouterImages = async (fichiers, cible) => {
    let liste = Array.from(fichiers || []);
    if (!liste.length) return;
    const place = LIMITES_IMAGES[cible] - (dernierRef.current[cible] || []).length - (envois[cible] || 0);
    if (place <= 0) return;
    if (liste.length > place) { liste = liste.slice(0, place); setMsgImages(`Maximum atteint : seules ${place} image${place>1?'s':''} ont été ajoutées.`); } else setMsgImages('');
    setEnvois(e => ({ ...e, [cible]: (e[cible] || 0) + liste.length }));
    const session = await sbAuth.refreshSession();
    await Promise.all(liste.map(async (file) => {
      try {
        const data = await compresserImage(file, { max: cible === 'avis_captures' ? 1400 : 1000 });
        if (!data) { setMsgImages('Une image n\'a pas pu être lue — essayez un autre fichier (JPG ou PNG).'); return; }
        let url = data;
        if (session) { const u = await sbProducts.uploadPhoto(session, data); if (u) url = u; }
        setForm(f => {
          const next = { ...f, [cible]: [...(f[cible] || []), url] };
          if (cible === 'galerie_images' && !f.photo) next.photo = url;
          return next;
        });
      } finally {
        setEnvois(e => ({ ...e, [cible]: Math.max(0, (e[cible] || 1) - 1) }));
      }
    }));
  };
  const retirerImage = (cible, i) => setForm(f => {
    const liste = (f[cible] || []).filter((_, j) => j !== i);
    const next = { ...f, [cible]: liste };
    if (cible === 'galerie_images') { const url = (f[cible] || [])[i]; const ga = { ...(f.galerie_aspects || {}) }; delete ga[url]; next.galerie_aspects = ga; }
    if (cible === 'galerie_images' && f.photo === (f[cible] || [])[i]) next.photo = liste[0] || '';
    return next;
  });
  const changerLogo = async (file) => {
    if (!file) return;
    setLogoEnvoi(true);
    try {
      const data = await compresserImage(file, { max: 600, type: 'image/png' });
      if (!data) { setMsgImages('Le logo n\'a pas pu être lu — essayez un fichier PNG ou JPG.'); return; }
      let url = data;
      const session = await sbAuth.refreshSession();
      if (session) { const u = await sbProducts.uploadPhoto(session, data); if (u) url = u; }
      setForm(f => ({ ...f, logo: url }));
    } finally { setLogoEnvoi(false); }
  };

  // ── Remplissage automatique depuis le lien : lancé tout seul dès qu'un lien valide est collé (aucun bouton).
  // Gemini (côté serveur) lit la page, trie les images et remplit la fiche ; le client n'a qu'à vérifier.
  // Jamais écrasant : un champ déjà saisi par le client n'est jamais remplacé.
  const lienOk = (u) => /^https?:\/\/[^\s/]+\.[^\s/]{2,}/i.test((u || '').trim());
  const analyserLien = async (forcer) => {
    const url = (dernierRef.current.lien || '').trim();
    if (!lienOk(url)) { if (url) setLienMessage('invalide'); return; }
    if (!forcer && lienFetchedRef.current === url) return;
    lienFetchedRef.current = url;
    if (ctrlRef.current) { try { ctrlRef.current.abort(); } catch(e) {} }
    setFetchingLien(true); setLienMessage('');
    const controller = new AbortController();
    ctrlRef.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), 90000); // le serveur peut légitimement dépasser 40 s (page + images + réessais IA)
    try {
      const r = await fetch('https://adstack-server.onrender.com/fetch-product-info', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }), signal: controller.signal,
      });
      const j = await r.json();
      if ((dernierRef.current.lien || '').trim() !== url) return; // le client a changé de lien entre-temps : réponse périmée
      const d = (j && j.data) || {};
      const snap = autoRef.current;
      const auto = {};
      const textes = { nom: d.nom, pricing: d.prix, pays: d.pays, utilite: d.utilite, promo: d.promo, cible: d.cible, garantie: d.garantie, livraison_paiement: d.livraison_paiement };
      Object.keys(textes).forEach(k => { if (typeof textes[k] === 'string' && textes[k].trim()) auto[k] = textes[k].trim(); });
      if (Array.isArray(d.couleurs) && d.couleurs.length >= 2) d.couleurs.slice(0, 3).forEach((c, i) => { if (typeof c === 'string') auto['couleur' + (i + 1)] = c; });
      if (typeof d.logo === 'string' && /^https?:\/\//.test(d.logo)) auto.logo = d.logo;
      const imgsProduit = Array.isArray(j.images) ? j.images.filter(u => typeof u === 'string') : [];
      setAlerteMarche(j && typeof j.redirection_locale === 'string' ? j.redirection_locale : '');
      const aspectsAuto = (j && j.aspects && typeof j.aspects === 'object') ? j.aspects : {};
      const avis = Array.isArray(d.avis) ? d.avis.filter(a => typeof a === 'string' && a.trim()).slice(0, 15) : [];
      const dejaImgs = new Set(snap.__imgs || []);
      setForm(f => {
        const next = { ...f };
        Object.keys(auto).forEach(k => { if (!f[k] || f[k] === snap[k]) next[k] = auto[k]; });
        // Valeurs automatiques d'un lien précédent, jamais touchées par le client et non remplacées par cette analyse : retirées
        // (elles décrivaient un autre produit).
        Object.keys(snap).forEach(k => { if (k.startsWith('__') || k in auto) return; if (f[k] && f[k] === snap[k]) next[k] = (k === 'logo') ? null : ''; });
        if (j.ok) {
          const gardees = (f.galerie_images || []).filter(u => !dejaImgs.has(u));
          next.galerie_images = [...gardees, ...imgsProduit.filter(u => !gardees.includes(u))].slice(0, LIMITES_IMAGES.galerie_images);
          if (!f.photo || dejaImgs.has(f.photo) || !next.galerie_images.includes(f.photo)) next.photo = next.galerie_images.find(u => imgsProduit.includes(u)) || next.galerie_images[0] || '';
          // aspects : ceux que le client a choisis lui-même sont conservés ; les nôtres s'ajoutent pour les photos qui n'en ont pas.
          const ga = {};
          next.galerie_images.forEach(u => { const a = (f.galerie_aspects || {})[u] || aspectsAuto[u]; if (a && (!dejaImgs.has(u) || aspectsAuto[u] || (f.galerie_aspects || {})[u])) ga[u] = (f.galerie_aspects || {})[u] || aspectsAuto[u]; });
          next.galerie_aspects = ga;
          const avisAvant = snap.__avis || [];
          const intacts = !(f.avis_textes || []).length || ((f.avis_textes || []).length === avisAvant.length && (f.avis_textes || []).every((a, i) => a === avisAvant[i]));
          if (intacts) next.avis_textes = avis; // vrais avis de la page du client, déjà vérifiés mot pour mot côté serveur
        }
        return next;
      });
      const nouvelAuto = { ...snap, ...auto, __imgs: [...new Set([...(snap.__imgs || []), ...imgsProduit])], __avis: avis };
      autoRef.current = nouvelAuto; setAutoValeurs(nouvelAuto);
      setAvisProposes(avis);
      const rempli = Object.keys(auto).length + (imgsProduit.length ? 1 : 0) + (avis.length ? 1 : 0);
      setLienMessage(j.ok && rempli ? 'success' : 'manuel');
    } catch(e) {
      if (e && e.name === 'AbortError' && lienFetchedRef.current !== url) return; // remplacée par une analyse plus récente
      console.warn('[analyserLien] échec silencieux:', e.name === 'AbortError' ? 'timeout 90s dépassé' : e.message);
      setLienMessage('manuel');
    } finally { clearTimeout(timeoutId); if (ctrlRef.current === controller) { ctrlRef.current = null; setFetchingLien(false); } }
  };
  useEffect(() => {
    const u = (form.lien || '').trim();
    if (!lienOk(u) || lienFetchedRef.current === u) return;
    const t = setTimeout(() => analyserLien(false), 700);
    return () => clearTimeout(t);
  }, [form.lien]);

  // ── Validation + enregistrement
  const manques = () => {
    const e = {};
    ['nom','pricing','pays','photo'].forEach(k => { if (!form[k]) e[k] = true; });
    const nbCouleurs = [form.couleur1, form.couleur2, form.couleur3].filter(Boolean).length;
    if (nbCouleurs === 1) e.couleurs = true;
    return e;
  };
  const enCoursEnvoi = Object.values(envois).some(n => n > 0) || logoEnvoi;
  const enregistrer = async () => {
    if (saving) return;
    setErreurGlobale('');
    const e = manques();
    if (Object.keys(e).length) {
      setErrors(e);
      const cible = (e.photo && !e.nom && !e.pricing && !e.pays) ? 'pp-photos' : (e.couleurs && !e.nom && !e.pricing && !e.pays && !e.photo) ? 'pp-marque' : 'pp-essentiel';
      document.getElementById(cible)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (enCoursEnvoi) { setErreurGlobale('Vos images sont encore en cours d\'envoi — quelques secondes et c\'est bon.'); return; }
    setErrors({});
    setSaving(true);
    let res;
    try { res = await onSubmit({ ...form, cible_auto: !!form.cible && autoValeurs.cible === form.cible }); } catch(err) { res = { ok: false, raison: 'serveur' }; }
    setSaving(false);
    if (res && res.ok) {
      termineRef.current = true;
      effacerBrouillon(draftKey);
      onClose(true);
    } else {
      // Rien n'est perdu : tout ce qui a été saisi reste là (et dans le brouillon).
      setErreurGlobale(res?.raison === 'session'
        ? 'Votre session a expiré. Reconnectez-vous : tout ce que vous avez saisi est conservé.'
        : 'L\'enregistrement n\'a pas abouti (connexion ?). Tout ce que vous avez saisi est conservé — réessayez dans un instant.');
    }
  };

  const repartirDeZero = () => {
    effacerBrouillon(draftKey);
    termineRef.current = false;
    setForm(base); setRepris(false); setSavedAt(null); setErrors({}); setConfirmReset(false);
    lienFetchedRef.current = produit?.lien || ''; setLienMessage(''); setAvisProposes([]); autoRef.current = autoDepart; setAutoValeurs(autoDepart);
  };

  // ── Complétude
  const items = [
    { k:'photo', label:'Photo du produit', ok:!!form.photo, essentiel:true, cible:'pp-photos' },
    { k:'nom', label:'Nom du produit', ok:!!form.nom, essentiel:true, cible:'pp-essentiel' },
    { k:'pricing', label:'Offre actuelle', ok:!!form.pricing, essentiel:true, cible:'pp-essentiel' },
    { k:'pays', label:'Marché cible', ok:!!form.pays, essentiel:true, cible:'pp-essentiel' },
    { k:'lien', label:'Lien de la page produit', ok:!!form.lien, cible:'pp-lien' },
    { k:'angles', label:'Au moins 3 aspects du produit (face, dos, forme, en usage…)', ok:(form.galerie_images||[]).length > 2, cible:'pp-photos' },
    { k:'garantie', label:'Garantie et livraison', ok:!!(form.garantie || form.livraison_paiement), cible:'pp-offre' },
    { k:'cible', label:'Votre client', ok:!!(form.cible && form.utilite), cible:'pp-client' },
    { k:'marque', label:'Nom de la marque ou de la boutique', ok:!!(form.marque||'').trim(), cible:'pp-marque' },
    { k:'logo', label:'Logo', ok:!!form.logo, cible:'pp-marque' },
    { k:'couleurs', label:'Couleurs de la marque', ok:!!(form.couleur1 && form.couleur2), cible:'pp-marque' },
    { k:'avis', label:'Avis clients', ok:(form.avis_captures||[]).length > 0 || (form.avis_textes||[]).length > 0, cible:'pp-preuves' },
  ];
  const pct = Math.round((items.filter(i => i.ok).length / items.length) * 100);
  const essentielsOk = items.filter(i => i.essentiel).every(i => i.ok);
  const aller = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const heureBrouillon = savedAt ? new Date(savedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : null;
  const dateBrouillon = savedAt ? new Date(savedAt).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
  const boutonLabel = saving ? 'Enregistrement…' : (editingId ? 'Enregistrer les modifications' : 'Créer le produit');
  const BoutonPrincipal = ({ pleineLargeur }) => (
    <button type="button" onClick={enregistrer} disabled={saving}
      style={{width:pleineLargeur?'100%':'auto',padding:pleineLargeur?'14px':'10px 20px',borderRadius:9,border:'none',background:`linear-gradient(135deg, ${C.accent}, #2D6FE0)`,color:'#fff',fontWeight:700,fontSize:13,cursor:saving?'default':'pointer',opacity:saving?0.7:1,fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:7,boxShadow:'0 4px 16px rgba(45,127,249,0.3)',whiteSpace:'nowrap'}}>
      <Icon name="check" size={14} color="#fff"/> {boutonLabel}
    </button>
  );

  const nomsManquants = [errors.photo&&'la photo',errors.nom&&'le nom',errors.pricing&&'l\'offre actuelle',errors.pays&&'le marché cible',errors.couleurs&&'2-3 couleurs (ou aucune)'].filter(Boolean);

  return (
    <div className="pp-page">
      <style>{`
        @keyframes spin { to{ transform:rotate(360deg); } }
        @media (max-width:768px){ .pp-page input:not([type=file]):not([type=color]), .pp-page textarea { font-size:16px !important; } }
      `}</style>

      {/* ── Barre du haut — reste visible pendant le défilement ── */}
      <div style={{position:'sticky',top:isMobile?'calc(-16px - env(safe-area-inset-top, 0px))':-28,zIndex:20,margin:isMobile?'calc(-16px - env(safe-area-inset-top, 0px)) -16px 18px':'-28px -30px 22px',padding:isMobile?'calc(10px + env(safe-area-inset-top, 0px)) 16px 10px':'14px 30px',background:'rgba(10,12,17,0.94)',backdropFilter:'blur(10px)',WebkitBackdropFilter:'blur(10px)',borderBottom:`1px solid ${C.border}`}}>
        <div style={{maxWidth:1100,margin:'0 auto',display:'flex',alignItems:'center',gap:12}}>
          <button type="button" onClick={() => onClose(false)} title="Retour à mes produits"
            style={{display:'flex',alignItems:'center',gap:7,padding:'8px 12px',borderRadius:8,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.04)',color:C.text,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',flexShrink:0}}>
            <span style={{display:'inline-flex',transform:'rotate(180deg)'}}><Icon name="arrow" size={13} color={C.text}/></span>
            {isMobile ? 'Retour' : 'Mes produits'}
          </button>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontSize:isMobile?14:15.5,fontWeight:800,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>
              {editingId ? (form.nom || 'Modifier le produit') : (form.nom || 'Nouveau produit')}
            </div>
            <div style={{fontSize:10.5,color:C.muted,marginTop:2}}>
              {heureBrouillon ? `Brouillon enregistré automatiquement · ${heureBrouillon}` : 'Vos saisies sont enregistrées automatiquement'}
            </div>
          </div>
          {!isMobile && <BoutonPrincipal/>}
        </div>
      </div>

      <div style={{maxWidth:1100,margin:'0 auto'}}>

        {repris && (
          <div style={{marginBottom:16,padding:'11px 14px',borderRadius:11,background:'rgba(234,179,8,0.09)',border:'1px solid rgba(234,179,8,0.3)',display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
            <Icon name="clock" size={15} color="#EAB308"/>
            <div style={{flex:1,minWidth:200,fontSize:12,color:C.text,lineHeight:1.5}}>
              {editingId ? 'Vos modifications non enregistrées ont été retrouvées' : 'Votre brouillon a été retrouvé'}{dateBrouillon ? ` (${dateBrouillon})` : ''}.
            </div>
            <button type="button" onClick={() => setConfirmReset(true)} style={{padding:'6px 12px',borderRadius:7,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.05)',color:C.sec,fontSize:11.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>
              {editingId ? 'Annuler ces modifications' : 'Repartir de zéro'}
            </button>
          </div>
        )}

        <div style={{display:'grid',gridTemplateColumns:isMobile?'minmax(0,1fr)':'minmax(0,1fr) 270px',gap:24,alignItems:'start'}}>

          {/* ═════════ Colonne principale ═════════ */}
          <div style={{display:'flex',flexDirection:'column',gap:18,minWidth:0}}>

            {isMobile && (
              <div style={{padding:'12px 14px',borderRadius:12,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.03)'}}>
                <div style={{height:5,borderRadius:3,background:'rgba(255,255,255,0.08)',overflow:'hidden'}}>
                  <div style={{height:'100%',width:pct+'%',borderRadius:3,background:`linear-gradient(90deg, ${C.accent}, #8B5CF6)`,transition:'width 0.4s'}}/>
                </div>
                <div style={{fontSize:10.5,color:C.muted,marginTop:7}}>
                  {essentielsOk ? `Fiche ${pct}% complète. Chaque détail affine vos créatives.` : 'Il suffit de 4 informations : photo, nom, offre, marché.'}
                </div>
              </div>
            )}

            {/* 1 — Lien */}
            <CartePage id="pp-lien" numero="1" titre="Votre page produit" optionnel repliable={false}
              description="Collez le lien de votre page produit : nous remplissons la fiche pour vous. Vous n'aurez plus qu'à vérifier.">
              <div>
                <div style={{position:'relative'}}>
                  <input value={form.lien || ''} onChange={e => setForm(f => ({ ...f, lien: e.target.value }))} onBlur={() => analyserLien(false)}
                    inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="https://votre-boutique.com/produit"
                    style={{width:'100%',boxSizing:'border-box',padding:'11px 40px 11px 12px',background:'rgba(255,255,255,0.05)',border:`1px solid ${fetchingLien?'rgba(91,141,239,0.5)':C.border}`,borderRadius:8,color:C.text,fontSize:13,fontFamily:'inherit',outline:'none'}}/>
                  {fetchingLien && <div style={{position:'absolute',right:13,top:'50%',marginTop:-8,width:16,height:16,borderRadius:'50%',border:`2px solid ${C.border}`,borderTopColor:C.accent,animation:'spin 0.7s linear infinite'}}/>}
                </div>
                {(() => {
                  const noms = { nom:'nom', pricing:'offre', pays:'marché', utilite:'usage', promo:'promotion', cible:'cible', garantie:'garantie', livraison_paiement:'livraison', couleur1:'couleurs', logo:'logo' };
                  const vus = [];
                  Object.keys(noms).forEach(k => { if (estAuto(k) && !vus.includes(noms[k])) vus.push(noms[k]); });
                  if ((form.galerie_images || []).some(u => (autoValeurs.__imgs || []).includes(u))) vus.push('photos');
                  if ((form.avis_textes || []).length && avisProposes.length) vus.push('avis');
                  const couleurTexte = fetchingLien ? C.muted : (lienMessage === 'manuel' || lienMessage === 'invalide') ? '#EAB308' : lienMessage === 'success' ? C.accent : C.muted;
                  return (
                    <div style={{fontSize:11.5,marginTop:9,lineHeight:1.55,color:couleurTexte}}>
                      {fetchingLien
                        ? 'Lecture de votre page en cours, jusqu\'à 1 minute. Vous pouvez déjà continuer.'
                        : lienMessage === 'success'
                          ? <>C'est rempli : <b>{vus.join(', ') || 'plusieurs champs'}</b>. Vérifiez ci-dessous et corrigez si besoin.</>
                          : lienMessage === 'manuel'
                            ? <>Cette page n'a pas pu être lue en entier. Complétez les champs ci-dessous. <button type="button" onClick={() => analyserLien(true)} style={{border:'none',background:'none',color:C.accent,cursor:'pointer',fontFamily:'inherit',fontSize:11.5,padding:0,textDecoration:'underline'}}>Réessayer</button></>
                            : lienMessage === 'invalide'
                              ? 'Le lien doit commencer par https://'
                              : 'Facultatif, mais ça vous fait gagner du temps.'}
                    </div>
                  );
                })()}
                {alerteMarche && !fetchingLien && (
                  <div style={{fontSize:11.5,marginTop:8,lineHeight:1.55,color:'#EAB308'}}>
                    Votre boutique nous a redirigés automatiquement vers sa version « {alerteMarche} ». Vérifiez le marché et la langue ci-dessous : ils peuvent différer de ceux de vos clients.
                  </div>
                )}
              </div>
            </CartePage>

            {/* 2 — Essentiel */}
            <CartePage id="pp-essentiel" numero="2" titre="L'essentiel"
              description="Ces informations et une photo suffisent pour commencer.">
              <Field label="Nom du produit" k="nom" required auto={estAuto('nom')} placeholder="Ex : Sérum Éclat Intense" form={form} setForm={setForm} errors={errors} C={C}/>
              <Field label="Offre actuelle" k="pricing" required auto={estAuto('pricing')} hint="Votre prix de vente, et l'ancien prix barré si vous en avez un." placeholder="Ex : 20 000 FCFA au lieu de 35 000 FCFA" form={form} setForm={setForm} errors={errors} C={C}/>
              <MarchesField form={form} setForm={setForm} errors={errors} C={C}/>
            </CartePage>

            {/* 3 — Photos */}
            <CartePage id="pp-photos" numero="3" titre="Photos de votre produit"
              description="Des photos nettes où le produit se voit bien.">
              <div style={{fontSize:isMobile?11.5:12,color:C.sec,lineHeight:isMobile?1.5:1.6,background:'rgba(255,255,255,0.04)',border:`1px solid ${C.border}`,borderRadius:10,padding:isMobile?'8px 10px':'10px 12px'}}>
                <strong style={{color:C.text}}>Un aspect = une photo.</strong> {guideAspects(form.nom, form.utilite)}
              </div>
              <ImagesField titre="Photos du produit" requis
                aide="Cliquez sur une photo pour en faire la principale, puis indiquez l'aspect de chacune sous sa vignette. Pas besoin de photo d'emballage à part : un pot ou un sachet est déjà votre produit."
                liste={form.galerie_images || []} max={LIMITES_IMAGES.galerie_images}
                enCours={envois.galerie_images || 0}
                principale={form.photo} onPick={(url) => setForm(f => ({ ...f, photo: url }))}
                aspects={form.galerie_aspects || {}} onAspect={(url, a) => setForm(f => ({ ...f, galerie_aspects: { ...(f.galerie_aspects || {}), [url]: a } }))}
                onAdd={(fs) => ajouterImages(fs, 'galerie_images')} onRemove={(i) => retirerImage('galerie_images', i)}
                erreur={errors.photo && !(form.galerie_images || []).length ? 'Ajoutez au moins une photo du produit.' : ''}/>
              {msgImages && <div style={{fontSize:11,color:'#EAB308'}}>{msgImages}</div>}
            </CartePage>

            {/* 4 — Offre et garanties */}
            <CartePage id="pp-offre" numero="4" titre="Votre offre et vos garanties" optionnel rempli={!!(form.promo || form.garantie || form.livraison_paiement)}
              description="Ce qui rassure avant d'acheter. Écrivez uniquement ce qui est vrai.">
              <Field label="Promotion en cours" k="promo" auto={estAuto('promo')} placeholder="Ex : -20% jusqu'au 30 juin" form={form} setForm={setForm} errors={errors} C={C}/>
              <Field label="Garantie" k="garantie" textarea auto={estAuto('garantie')} placeholder="Ex : Satisfait ou remboursé pendant 30 jours" hint="Remboursement, échange, durée." form={form} setForm={setForm} errors={errors} C={C}/>
              <Field label="Livraison et paiement" k="livraison_paiement" textarea auto={estAuto('livraison_paiement')} placeholder="Ex : Paiement à la livraison. Livraison en 48 h à Dakar." hint="Paiement, délais, zones livrées." form={form} setForm={setForm} errors={errors} C={C}/>
            </CartePage>

            {/* 5 — Client */}
            <CartePage id="pp-client" numero="5" titre="Votre client" optionnel rempli={!!(form.cible || form.utilite)}
              description="Pas de client précis en tête ? Gardez la proposition ou laissez vide : nous trouvons le bon client pour vous.">
              <Field label="À qui s'adresse ce produit ?" k="cible" textarea auto={estAuto('cible')} hint="Une phrase. Modifiez-la si elle ne vous ressemble pas." placeholder="Ex : Des personnes qui cachent leur peau sous du maquillage avant de sortir" form={form} setForm={setForm} errors={errors} C={C}/>
              <Field label="À quoi sert ce produit ?" k="utilite" textarea auto={estAuto('utilite')} placeholder="Le problème qu'il résout, en une phrase" form={form} setForm={setForm} errors={errors} C={C}/>
            </CartePage>

            {/* 6 — Marque */}
            <CartePage id="pp-marque" numero="6" titre="Votre marque" optionnel repliable={false} rempli={!!((form.marque||'').trim() || form.logo || [form.couleur1, form.couleur2, form.couleur3].some(Boolean))}
              description="Pour que vos créatives et vos publicités portent le nom de votre marque.">
              <div>
                <label htmlFor="champ-marque" style={{fontSize:12.5,fontWeight:700,color:C.text,marginBottom:3,display:'block'}}>Nom de votre marque ou de votre boutique en ligne</label>
                <div style={{fontSize:11,color:C.muted,marginBottom:8,lineHeight:1.5}}>Le nom sous lequel vos clients vous connaissent. Il apparaîtra dans l'aperçu de vos publicités.</div>
                <input id="champ-marque" data-testid="champ-marque" value={form.marque || ''} maxLength={60} onChange={e => setForm(f => ({ ...f, marque: e.target.value }))} placeholder="Ex. : Maison Aïssa, Dakar Beauty Shop…"
                  style={{width:'100%',padding:'11px 13px',borderRadius:9,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:13,fontFamily:'inherit',outline:'none',boxSizing:'border-box'}}/>
              </div>
              <LogoField logo={form.logo} logoAuto={estAuto('logo')} enCours={logoEnvoi} onSet={changerLogo} onRemove={() => setForm(f => ({ ...f, logo: null }))}/>
              <div>
                <label style={{fontSize:12.5,fontWeight:700,color:C.text,marginBottom:3,display:'block'}}>Couleurs de la marque{estAuto('couleur1') && <span style={{marginLeft:8,fontSize:9.5,fontWeight:700,color:C.accent}}>rempli automatiquement</span>}</label>
                <div style={{fontSize:11,color:C.muted,marginBottom:10,lineHeight:1.5}}>2 ou 3 couleurs de votre marque.</div>
                <div style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}>
                  {[1,2,3].map(n => {
                    const key = `couleur${n}`;
                    return form[key]
                      ? <div key={n} style={{display:'flex',alignItems:'center',gap:6,padding:'4px 8px 4px 4px',borderRadius:8,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.06)'}}>
                          <input type="color" value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} style={{width:32,height:32,borderRadius:5,border:'none',cursor:'pointer',padding:0,background:'none'}}/>
                          <span style={{fontSize:10.5,color:C.sec,fontFamily:'monospace'}}>{form[key].toUpperCase()}</span>
                          <button type="button" onClick={() => setForm(f => ({ ...f, [key]: '' }))} style={{width:18,height:18,borderRadius:'50%',border:'none',background:'rgba(255,255,255,0.15)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,padding:0}}><Icon name="x" size={9} color={C.sec}/></button>
                        </div>
                      : <button key={n} type="button" onClick={() => setForm(f => ({ ...f, [key]: '#1E3A8A' }))} style={{display:'flex',alignItems:'center',gap:5,padding:'8px 12px',borderRadius:8,border:`1px dashed ${C.border}`,background:'transparent',cursor:'pointer',color:C.sec,fontSize:11.5,fontFamily:'inherit'}}>
                          <Icon name="plus" size={11} color={C.sec}/> Couleur
                        </button>;
                  })}
                </div>
                {errors.couleurs && <div style={{fontSize:11,color:'#E55050',marginTop:8}}>Ajoutez au moins 2 couleurs, ou aucune.</div>}
              </div>
            </CartePage>

            {/* 7 — Preuves clients */}
            <CartePage id="pp-preuves" numero="7" titre="Preuves de vos clients" optionnel rempli={!!((form.avis_captures || []).length || (form.avis_textes || []).length)}
              description="De vrais avis rendent la publicité plus crédible. Nous n'inventons jamais d'avis.">
              <ImagesField titre="Captures d'avis ou de messages clients"
                aide="Captures d'écran WhatsApp, Facebook, Instagram ou Google. Le texte doit rester lisible."
                liste={form.avis_captures || []} max={LIMITES_IMAGES.avis_captures}
                enCours={envois.avis_captures || 0}
                onAdd={(fs) => ajouterImages(fs, 'avis_captures')} onRemove={(i) => retirerImage('avis_captures', i)}/>
              {(avisProposes.length > 0 || (form.avis_textes || []).length > 0) && (
                <div>
                  <div style={{fontSize:12.5,fontWeight:700,color:C.text,marginBottom:3}}>Avis trouvés sur votre page</div>
                  <div style={{fontSize:11,color:C.muted,marginBottom:10,lineHeight:1.5}}>Cochez ceux que nous pouvons utiliser.</div>
                  <div style={{display:'flex',flexDirection:'column',gap:8}}>
                    {[...new Set([...(form.avis_textes || []), ...avisProposes])].map((a, i) => {
                      const coche = (form.avis_textes || []).includes(a);
                      return (
                        <label key={i} style={{display:'flex',alignItems:'flex-start',gap:10,padding:'10px 12px',borderRadius:9,border:`1px solid ${coche?'rgba(91,141,239,0.4)':C.border}`,background:coche?C.accentS:'rgba(255,255,255,0.03)',cursor:'pointer',fontSize:12,color:C.text,lineHeight:1.5}}>
                          <input type="checkbox" checked={coche} onChange={() => setForm(f => ({ ...f, avis_textes: coche ? (f.avis_textes || []).filter(x => x !== a) : [...(f.avis_textes || []), a] }))} style={{marginTop:3,flexShrink:0}}/>
                          <span>{a}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </CartePage>

            {/* 8 — Aller plus loin */}
            <CartePage id="pp-plus" numero="8" titre="Pour aller plus loin" optionnel rempli={!!((form.documents || []).length || form.notes)}
              description="Tout ce qui nous aide à mieux connaître votre produit.">
              <DocumentsField form={form} setForm={setForm} C={C}/>
              <Field label="Autre chose à nous dire ?" k="notes" textarea hint="Une consigne ou un détail important." placeholder="Ex : Ne jamais montrer le produit à côté d'un téléphone." form={form} setForm={setForm} errors={errors} C={C}/>
            </CartePage>

            {nomsManquants.length > 0 && (
              <div style={{padding:'10px 14px',borderRadius:8,background:'rgba(239,107,91,0.12)',border:'1px solid rgba(239,107,91,0.3)',fontSize:12,color:'#EF6B5B'}}>
                Il manque : {nomsManquants.join(', ')}
              </div>
            )}
            {erreurGlobale && (
              <div style={{padding:'10px 14px',borderRadius:8,background:'rgba(239,107,91,0.12)',border:'1px solid rgba(239,107,91,0.3)',fontSize:12,color:'#EF6B5B',lineHeight:1.5}}>{erreurGlobale}</div>
            )}
          </div>

          {/* ═════════ Colonne de droite (ordinateur) ═════════ */}
          {!isMobile && (
            <aside style={{position:'sticky',top:56,display:'flex',flexDirection:'column',gap:14}}>
              <div style={{padding:'16px 16px 14px',borderRadius:14,border:`1px solid ${C.border}`,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)'}}>
                <div style={{fontSize:10,fontWeight:700,letterSpacing:'0.08em',color:C.muted,textTransform:'uppercase',marginBottom:10}}>Votre fiche produit</div>
                <div style={{display:'flex',alignItems:'baseline',gap:6,marginBottom:8}}>
                  <span style={{fontFamily:"'DM Mono',monospace",fontSize:28,fontWeight:800,color:C.text}}>{pct}%</span>
                  <span style={{fontSize:11,color:C.muted}}>complète</span>
                </div>
                <div style={{height:5,borderRadius:3,background:'rgba(255,255,255,0.08)',overflow:'hidden',marginBottom:12}}>
                  <div style={{height:'100%',width:pct+'%',borderRadius:3,background:`linear-gradient(90deg, ${C.accent}, #8B5CF6)`,transition:'width 0.4s'}}/>
                </div>
                <div style={{fontSize:11,color:C.sec,lineHeight:1.5,marginBottom:12}}>
                  {essentielsOk ? 'Le minimum est là. Chaque détail en plus affine vos créatives.' : 'Il suffit de 4 informations pour créer le produit.'}
                </div>
                <div style={{display:'flex',flexDirection:'column',gap:2}}>
                  {items.map(it => (
                    <button key={it.k} type="button" onClick={() => aller(it.cible)}
                      style={{display:'flex',alignItems:'center',gap:9,padding:'6px 4px',border:'none',background:'transparent',cursor:'pointer',fontFamily:'inherit',textAlign:'left',borderRadius:6}}>
                      <span style={{width:16,height:16,borderRadius:'50%',flexShrink:0,display:'flex',alignItems:'center',justifyContent:'center',background:it.ok?C.accent:'transparent',border:`1.5px solid ${it.ok?C.accent:'rgba(255,255,255,0.2)'}`}}>
                        {it.ok && <Icon name="check" size={9} color="#fff" strokeWidth={3}/>}
                      </span>
                      <span style={{fontSize:11.5,color:it.ok?C.text:C.sec,flex:1}}>{it.label}</span>
                      {it.essentiel && !it.ok && <span style={{fontSize:9,fontWeight:700,color:C.accent}}>requis</span>}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{fontSize:11,color:C.muted,lineHeight:1.55,padding:'0 4px'}}>
                Vous pouvez quitter cette page ou fermer l'onglet : vos saisies sont gardées sur cet appareil.
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* ── Barre du bas (mobile) — toujours à portée de pouce ── */}
      {isMobile && (
        <div style={{position:'sticky',bottom:'calc(-16px - env(safe-area-inset-bottom, 0px))',zIndex:20,margin:'22px -16px calc(-16px - env(safe-area-inset-bottom, 0px))',padding:'12px 16px calc(12px + env(safe-area-inset-bottom, 0px))',background:'rgba(10,12,17,0.96)',backdropFilter:'blur(10px)',WebkitBackdropFilter:'blur(10px)',borderTop:`1px solid ${C.border}`}}>
          <BoutonPrincipal pleineLargeur/>
        </div>
      )}

      {confirmReset && (
        <ConfirmModal
          title={editingId ? 'Annuler vos modifications ?' : 'Repartir de zéro ?'}
          message={editingId ? 'Les modifications non enregistrées seront supprimées et la fiche reviendra à son dernier état enregistré.' : 'Tout ce que vous avez saisi dans ce brouillon sera supprimé.'}
          confirmLabel={editingId ? 'Annuler les modifications' : 'Repartir de zéro'} cancelLabel="Garder mon brouillon"
          onConfirm={repartirDeZero} onCancel={() => setConfirmReset(false)}/>
      )}
    </div>
  );
};

const Produits = ({products, setProducts, user, onNeedLogin, briefs={}, setBriefs, allBriefs=[], setAllBriefs, creditsDataReady=false, subscription, credits:_credits={available:0,used:0,earned:0}, onAskCreatives, notify=()=>{}, cancelCreatives=()=>{}, setSection, onOpenPayment}) => {
  // Recalculer les crédits en temps réel depuis allBriefs
  const credits = computeCredits(subscription, allBriefs);
  const nextCreditDate = credits.nextCreditDate
    ? credits.nextCreditDate.toLocaleDateString('fr-FR', { weekday:'long', day:'numeric', month:'long' })
    : null;
  const isMobile = useIsMobile();
  const [showForm, setShowForm] = useState(false);
  const [requestModal, setRequestModal] = useState(null); // { product }
  const [requestQty, setRequestQty] = useState(6);
  const [produitEdite, setProduitEdite] = useState(null); // null = nouveau produit
  const [brief, setBrief] = useState(null);
  const [briefCopied, setBriefCopied] = useState(false);
  const [brouillonTick, setBrouillonTick] = useState(0);
  const [rechercheProduit, setRechercheProduit] = useState('');
  const produitsFiltres = (() => { const q = rechercheProduit.trim().toLowerCase(); return q ? products.filter(p => `${p.nom||''} ${p.marque||''}`.toLowerCase().includes(q)) : products; })();
  const showFormRef = useRef(false);
  showFormRef.current = showForm;

  // La page produit s'ouvre à la place de la liste (plus de pop-up). Une entrée d'historique est ajoutée
  // (sans changer l'adresse) : le bouton Retour du téléphone / du navigateur ramène à la liste, brouillon conservé.
  const ouvrirPage = (p) => {
    setProduitEdite(p || null);
    setShowForm(true);
    try { window.history.pushState({ adProduitPage: true }, ''); } catch(e) {}
    setTimeout(() => { try { document.querySelector('main')?.scrollTo({ top: 0 }); } catch(e) {} }, 0);
  };
  const fermerPage = () => {
    setShowForm(false);
    setBrouillonTick(t => t + 1);
    try { if (window.history.state && window.history.state.adProduitPage) window.history.back(); } catch(e) {}
    setTimeout(() => { try { document.querySelector('main')?.scrollTo({ top: 0 }); } catch(e) {} }, 0);
  };
  const openNew = () => { if (!user) { onNeedLogin(); return; } if (!can('edit_products')) return; ouvrirPage(null); };
  const openEdit = (p) => { ouvrirPage(p); };
  // Ouverture de la fiche depuis le pop-up de demande (« Compléter ») : demande en attente au montage + évènement si déjà affiché.
  const produitsRef = useRef(products);
  produitsRef.current = products;
  useEffect(() => {
    const ouvrir = (id) => { const p = (produitsRef.current || []).find(x => x.id === id); if (p) { try { window.__adOuvrirFiche = null; } catch(e) {} ouvrirPage(p); } };
    try { if (window.__adOuvrirFiche) ouvrir(window.__adOuvrirFiche); } catch(e) {}
    const h = (e) => ouvrir(e.detail);
    window.addEventListener('adboard:ouvrir-fiche', h);
    return () => window.removeEventListener('adboard:ouvrir-fiche', h);
  }, []);

  useEffect(() => {
    const h = () => { if (showFormRef.current) { setShowForm(false); setBrouillonTick(t => t + 1); } };
    window.addEventListener('popstate', h);
    return () => window.removeEventListener('popstate', h);
  }, []);

  // Cause profonde corrigée (le bouton "Créer mon produit maintenant" du chatbot ne faisait
  // jamais rien de visible à part changer de section) : ce window event était dispatché à deux
  // endroits (chatbot + ouverture automatique post-connexion) mais jamais écouté nulle part —
  // aucun listener n'existait pour réagir et réellement ouvrir le formulaire.
  useEffect(() => {
    const handler = () => openNew();
    window.addEventListener('openProductForm', handler);
    return () => window.removeEventListener('openProductForm', handler);
  }, [user]);

  // Enregistrement appelé par la page produit. Ne renvoie ok:true que si la base a VRAIMENT enregistré :
  // sinon la page garde tout ce que le client a saisi (jamais de produit fantôme visible mais non sauvegardé).
  const enregistrerProduit = async (formData) => {
    const session = await sbAuth.refreshSession();
    if (!session) return { ok: false, raison: 'session' };
    const editingId = produitEdite?.id || null;
    if (editingId) {
      const ok = await sbProducts.update(session, editingId, formData);
      if (!ok) return { ok: false, raison: 'serveur' };
      setProducts(prev => prev.map(p => p.id === editingId ? { ...p, ...formData, id: editingId } : p));
      notify(`"${formData.nom}" mis à jour`, 'product');
    } else {
      const saved = await sbProducts.save(session, formData);
      if (!saved) return { ok: false, raison: 'serveur' };
      setProducts(prev => [...prev, saved]);
      notify(`Produit "${saved.nom}" créé avec succès`, 'product');
      notifyAction(sbAuth.getUser()?.id, 'product_created', saved.nom);
    }
    if (sbProducts.lastWarnings.includes('colonnes')) notify('Produit enregistré, mais le logo, l\'emballage, les avis et les garanties n\'ont pas pu être sauvegardés (mise à jour de la base à faire).', 'error');
    else if (sbProducts.lastWarnings.includes('images')) notify('Produit enregistré, mais certaines images n\'ont pas pu être envoyées — rouvrez la fiche pour les ajouter à nouveau.', 'error');
    return { ok: true };
  };

  const requestCreatives = (p) => {
    if (!user) { onNeedLogin(); return; }
    if (!subscription?.active) return; // pas d'abonnement
    const credits = computeCredits(subscription, allBriefs);
    if (credits.available < 6) return; // pas assez
    setRequestQty(6);
    setRequestModal({ product: p });
  };

  const [requestSubmitting, setRequestSubmitting] = useState(false);
  const confirmRequest = async () => {
    const p = requestModal?.product;
    if (!p) return;
    setRequestSubmitting(true);
    const session = sbAuth.getSession();
    const brief = await sbBriefs.create(session, p.id, requestQty);
    setRequestSubmitting(false);

    if (!brief || brief.error) {
      // Le serveur a revérifié avec des données fraîches et a refusé — jamais un succès
      // silencieux ni un faux brief local dans ce cas. Message honnête selon la vraie raison.
      const messages = {
        credits_insuffisants: `Vous n'avez plus assez de créatives disponibles pour cette demande (${brief?.available ?? 0} restantes). La page va se rafraîchir.`,
        plafond_production: 'Notre capacité de production est temporairement au maximum — réessayez dans quelques heures.',
        abonnement_inactif: 'Votre abonnement ne semble plus actif — vérifiez votre statut avant de réessayer.',
        reseau: 'Connexion au serveur impossible — vérifiez votre connexion et réessayez.',
      };
      notify && notify(messages[brief?.error] || 'La demande n\'a pas pu être créée — réessayez.', 'error');
      setRequestModal(null);
      // Les chiffres affichés étaient visiblement désynchronisés de la réalité serveur —
      // on force un rechargement complet plutôt que de laisser l'utilisateur face à un
      // écran dont il sait maintenant qu'il ne peut plus lui faire confiance.
      const freshSession = await sbAuth.refreshSession();
      if (freshSession) {
        sbBriefs.loadForProducts(freshSession, products.map(x=>x.id)).then(bs => {
          setAllBriefs(bs);
          const map = {};
          bs.forEach(b => { if (!map[b.product_id]) map[b.product_id] = b; });
          setBriefs(map);
        });
      }
      return;
    }

    brief.credits_used = requestQty;
    setBriefs(prev => ({...prev, [p.id]: brief}));
    setAllBriefs(prev => [...prev, brief]);
    setRequestModal(null);
    // Afficher le brief local aussi (ancien comportement)
    const qty = requestQty;
    setBrief({
      client: "",
      plan: "",
      quantite_demandee: qty,
      date_demande: new Date().toISOString().slice(0,10),
      produit: {
        nom: p.nom,
        pricing: p.pricing,
        offre_promo: p.promo || null,
        lien_page_produit: p.lien || null,
        utilite_principale: p.utilite,
        cible_principale: p.cible,
        pays_de_vente: p.pays,
        couleurs_principales: [p.couleur1, p.couleur2, p.couleur3].filter(Boolean),
        photo: p.photo ? '[fichier image joint]' : null,
        logo: p.logo ? '[fichier logo joint]' : null,
        garantie: p.garantie || null,
        livraison_et_paiement: p.livraison_paiement || null,
        aspects_photos: Object.values(p.galerie_aspects || {}).filter(Boolean).length || null,
        captures_avis_clients: (p.avis_captures || []).length || null,
        contexte_additionnel: p.notes || null,
      },
    });
    setBriefCopied(false);
  };


  // cancelCreatives vient de Platform via prop

  const copyBrief = () => {
    navigator.clipboard?.writeText(JSON.stringify(brief, null, 2)).then(() => {
      setBriefCopied(true);
      setTimeout(() => setBriefCopied(false), 2200);
    });
  };

  // Field est défini au niveau module (au-dessus de Produits)

  if (showForm) {
    return (
      <ProduitPage key={produitEdite?.id || 'nouveau'} produit={produitEdite} user={user} isMobile={isMobile}
        onClose={fermerPage} onSubmit={enregistrerProduit} C={C}/>
    );
  }

  return (
    <div>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      {/* ── Jauge créatives ── */}
      {subscription?.active ? (
        <div style={{position:'relative',overflow:'hidden',marginBottom:18,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',border:`1px solid ${C.border}`,borderRadius:14,padding:'14px 20px'}}>
          <div style={{position:'absolute',top:-50,right:-30,width:170,height:170,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.16), transparent 70%)',pointerEvents:'none'}}/>
          <div style={{position:'relative',display:'flex',alignItems:'flex-end',justifyContent:'space-between',gap:16,flexWrap:'wrap'}}>
            <div style={{flex:1,minWidth:180}}>
              <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.5px',textTransform:'uppercase',marginBottom:5}}>Créatives disponibles</div>
              <div style={{display:'flex',alignItems:'baseline',gap:8}}>
                <span style={{
                  fontFamily:"'DM Mono',monospace",fontSize:26,fontWeight:800,letterSpacing:'-0.5px',lineHeight:1,
                  background: credits.available>0 ? 'linear-gradient(90deg, #ffffff 0%, #9fbcff 100%)' : 'none',
                  WebkitBackgroundClip: credits.available>0 ? 'text' : undefined,
                  WebkitTextFillColor: credits.available>0 ? 'transparent' : undefined,
                  backgroundClip: credits.available>0 ? 'text' : undefined,
                  color: credits.available>0 ? undefined : C.muted,
                }}>{credits.available}</span>
                <span style={{fontSize:12,color:C.muted}}>/ {credits.total} {subscription?.type==='pack'?'au total':'ce mois-ci'}</span>
              </div>
              <div style={{marginTop:9,height:3,borderRadius:2,background:'rgba(255,255,255,0.06)',overflow:'hidden',maxWidth:280}}>
                <div style={{height:'100%',borderRadius:2,background:credits.available>0?`linear-gradient(90deg,${C.accent},#5B8DEF)`:'rgba(255,255,255,0.12)',width:!credits.total?'0%':`${Math.min(100,(credits.available/credits.total)*100)}%`,transition:'width .4s ease'}}/>
              </div>
              <div style={{fontSize:10.5,color:C.muted,marginTop:6}}>{credits.used} déjà utilisées</div>
              {subscription?.plan === 'oneshot' && (
                <div style={{fontSize:10.5,color:C.sec,marginTop:8,lineHeight:1.5}}>ONE SHOT · 6 créatives (2 vidéos + 4 images) pour 1 produit · livrées sous 48h maximum</div>
              )}
            </div>
            {credits.available === 0 && (
              subscription?.type === 'pack' ? (
                <button onClick={() => {
                  const productId = checkoutIdFor('starter','monthly');
                  if (onOpenPayment && productId) startCheckout(productId, onOpenPayment);
                }} style={{display:'flex',alignItems:'center',gap:6,fontSize:11,fontWeight:700,color:'#fff',padding:'8px 14px',borderRadius:8,background:C.accent,border:'none',cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>
                  <Icon name="plus" size={12} color="#fff"/> Continuez avec PERF+
                </button>
              ) : (
                <div style={{fontSize:11,color:C.sec,padding:'8px 14px',borderRadius:8,background:'rgba(255,255,255,0.05)',border:`1px solid ${C.border}`,whiteSpace:'nowrap'}}>
                  {nextCreditDate ? `Renouvellement le ${nextCreditDate}` : 'Prochaines créatives au renouvellement'}
                </div>
              )
            )}
          </div>
        </div>
      ) : (
        <div style={{position:'relative',overflow:'hidden',marginBottom:18,background:'linear-gradient(160deg, #141b2e 0%, #0d0f16 100%)',border:'1px solid rgba(91,141,239,0.3)',borderRadius:16,padding:'20px 24px',display:'flex',alignItems:'center',gap:16,flexWrap:'wrap'}}>
          <div style={{position:'absolute',top:-50,right:-30,width:170,height:170,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.22), transparent 70%)',pointerEvents:'none'}}/>
          <div style={{position:'relative',flex:1,minWidth:180,display:'flex',alignItems:'center',gap:12}}>
            <div style={{width:36,height:36,borderRadius:10,background:'rgba(91,141,239,0.18)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
              <Icon name="bolt" size={16} color={C.accent}/>
            </div>
            <div>
              <div style={{fontSize:14,fontWeight:800,color:C.text}}>Créatives publicitaires</div>
              <div style={{fontSize:11.5,color:C.sec,marginTop:2}}>Abonnez-vous pour recevoir vos créatives chaque mois</div>
            </div>
          </div>
          <button onClick={()=>setSection && setSection('tarifs')} style={{position:'relative',padding:'10px 20px',borderRadius:9,border:'none',background:`linear-gradient(135deg, ${C.accent}, #2D6FE0)`,color:'#fff',fontWeight:700,fontSize:12,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap',boxShadow:'0 4px 16px rgba(45,127,249,0.35)'}}>
            Voir les offres
          </button>
        </div>
      )}

      <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:18,flexWrap:'wrap',gap:10}}>
        <div>
          <h1 style={{fontSize:20,fontWeight:700,color:C.text,margin:0,display:'flex',alignItems:'center',gap:10}}><TuileTitre icon="box"/>Mes Produits</h1>
          <p style={{fontSize:13,color:C.sec,marginTop:3,marginBottom:0}}>{products.length} produit{products.length>1?'s':''} dans votre catalogue</p>
          <p style={{fontSize:11.5,color:C.muted,marginTop:6,marginBottom:0}}>Créez votre produit, puis demandez vos créatives — livrées en {delaiH()}h.</p>
        </div>
        {can('edit_products') && products.length > 0 && (<button onClick={openNew} style={{display:'flex',alignItems:'center',gap:7,padding:'10px 18px',borderRadius:9,border:'none',background:`linear-gradient(135deg, ${C.accent}, #2D6FE0)`,color:'#fff',fontWeight:700,fontSize:12,cursor:'pointer',fontFamily:'inherit',boxShadow:'0 4px 14px rgba(45,127,249,0.3)'}}>
          <Icon name="plus" size={14} color="#fff"/> Ajouter un produit
        </button>)}
      </div>

      {(() => {
        void brouillonTick;
        if (!user) return null;
        const d = lireBrouillon(cleBrouillon(user.id, null));
        if (!d || !d.form || !(d.form.nom || d.form.lien || d.form.pricing || d.form.photo)) return null;
        const quand = d.savedAt ? new Date(d.savedAt).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
        return (
          <div style={{marginBottom:16,padding:'12px 16px',borderRadius:12,background:'rgba(234,179,8,0.09)',border:'1px solid rgba(234,179,8,0.3)',display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
            <Icon name="clock" size={16} color="#EAB308"/>
            <div style={{flex:1,minWidth:200,fontSize:12.5,color:C.text,lineHeight:1.5}}>
              <b>Produit en cours de création</b>{d.form.nom ? ` : « ${d.form.nom} »` : ''}{quand ? ` — enregistré le ${quand}` : ''}
            </div>
            <button onClick={openNew} style={{padding:'8px 14px',borderRadius:8,border:'none',background:C.accent,color:'#fff',fontSize:12,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>Reprendre</button>
            <button onClick={() => { effacerBrouillon(cleBrouillon(user.id, null)); setBrouillonTick(t => t + 1); }} style={{padding:'8px 12px',borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',color:C.sec,fontSize:12,cursor:'pointer',fontFamily:'inherit'}}>Supprimer</button>
          </div>
        );
      })()}

      {products.length === 0 && (
        <div style={{position:'relative',overflow:'hidden',borderRadius:16,border:`1px solid ${subscription?.active ? C.accent+'55' : C.border}`,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',padding:'60px 24px',display:'flex',flexDirection:'column',alignItems:'center',gap:12,textAlign:'center',marginBottom:14}}>
          <div style={{position:'absolute',top:-60,left:'50%',transform:'translateX(-50%)',width:220,height:220,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.12), transparent 70%)',pointerEvents:'none'}}/>
          {subscription?.active && (
            <div style={{position:'relative',fontSize:11,fontWeight:700,color:'#22C55E',background:'rgba(34,197,94,0.1)',border:'1px solid rgba(34,197,94,0.3)',borderRadius:20,padding:'4px 12px',display:'flex',alignItems:'center',gap:5}}>
              <Icon name="check" size={11} color="#22C55E"/> Paiement confirmé
            </div>
          )}
          <div style={{position:'relative',width:44,height:44,borderRadius:12,background:C.accentS,border:`1px solid ${C.borderM}`,display:'flex',alignItems:'center',justifyContent:'center',color:C.accent}}>
            <Icon name="box" size={20}/>
          </div>
          <div style={{position:'relative',fontSize:17,fontWeight:700,color:C.text}}>
            {subscription?.active ? 'Plus qu\'une étape avant vos premières créatives' : 'Aucun produit pour l\'instant'}
          </div>
          <div style={{position:'relative',fontSize:13.5,color:C.sec,maxWidth:340,lineHeight:1.6}}>
            {subscription?.active
              ? 'Ajoutez les infos de votre produit (5 minutes suffisent), puis demandez vos créatives. Livraison sous ' + delaiH() + 'h max.'
              : 'Ajoutez votre premier produit — nom, prix, pays et une photo suffisent pour démarrer. Vous pourrez ensuite demander vos créatives publicitaires, livrées sous ' + delaiH() + 'h.'}
          </div>
          <button onClick={openNew} style={{position:'relative',marginTop:6,padding:'10px 20px',borderRadius:9,border:'none',background:`linear-gradient(135deg, ${C.accent}, #2D6FE0)`,color:'#fff',fontWeight:700,fontSize:12.5,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:7,boxShadow:'0 4px 14px rgba(45,127,249,0.3)'}}>
            <Icon name="plus" size={14} color="#fff"/> {subscription?.active ? 'Ajouter mon produit' : 'Ajouter mon premier produit'}
          </button>
        </div>
      )}

      {products.length >= 4 && (
        <div style={{position:'relative',maxWidth:460,marginBottom:18}}>
          <div style={{position:'absolute',left:13,top:0,bottom:0,display:'flex',alignItems:'center',pointerEvents:'none'}}><Icon name="search" size={15} color={C.sec}/></div>
          <input data-testid="recherche-produit" value={rechercheProduit} onChange={e => setRechercheProduit(e.target.value)} placeholder="Rechercher un produit ou une marque…"
            style={{width:'100%',padding:'11px 36px 11px 38px',borderRadius:9,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:13,fontFamily:'inherit',outline:'none',boxSizing:'border-box'}}/>
          {rechercheProduit && <button onClick={() => setRechercheProduit('')} aria-label="Effacer la recherche" style={{position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',width:24,height:24,borderRadius:'50%',border:'none',background:'rgba(255,255,255,0.1)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name="x" size={10} color={C.sec}/></button>}
        </div>
      )}
      {products.length >= 4 && rechercheProduit.trim() && produitsFiltres.length === 0 && (
        <div data-testid="aucun-produit-trouve" style={{padding:'28px 16px',textAlign:'center',color:C.sec,fontSize:13,border:`1px dashed ${C.border}`,borderRadius:12,marginBottom:18}}>Aucun produit ne correspond à « {rechercheProduit.trim()} ».</div>
      )}
      <div style={{display:'grid',gridTemplateColumns:isMobile?'1fr':'repeat(auto-fill,minmax(290px,1fr))',gap:isMobile?14:20}}>
        {produitsFiltres.map(p => (
          <ProductCard key={p.id} p={p} briefs={briefs} subscription={subscription} allBriefs={allBriefs} creditsDataReady={creditsDataReady} user={user} onNeedLogin={onNeedLogin} onAskCreatives={onAskCreatives} cancelCreatives={cancelCreatives} notify={notify} setProducts={setProducts} openEdit={openEdit} onOpenPayment={onOpenPayment} C={C}/>
        ))}

        {can('edit_products') && (<button onClick={openNew} style={{aspectRatio:'4/5',minHeight:260,borderRadius:14,border:`1.5px dashed ${C.border}`,background:'transparent',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:10,cursor:'pointer',color:C.muted,fontFamily:'inherit',transition:'border-color 0.15s, color 0.15s, background 0.15s'}}
          onMouseEnter={e=>{e.currentTarget.style.borderColor=C.accent; e.currentTarget.style.color=C.accent; e.currentTarget.style.background='rgba(91,141,239,0.05)';}}
          onMouseLeave={e=>{e.currentTarget.style.borderColor=C.border; e.currentTarget.style.color=C.muted; e.currentTarget.style.background='transparent';}}
        >
          <div style={{width:38,height:38,borderRadius:'50%',border:'1.5px solid currentColor',display:'flex',alignItems:'center',justifyContent:'center'}}>
            <Icon name="plus" size={16}/>
          </div>
          <span style={{fontSize:13.5,fontWeight:600}}>Ajouter un produit</span>
        </button>)}
      </div>

      {brief && (
        <div onClick={() => setBrief(null)} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.8)',zIndex:300,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
          <div onClick={e=>e.stopPropagation()} style={{width:'100%',maxWidth:480,maxHeight:'85vh',overflow:'auto',borderRadius:14,background:C.card,border:`1px solid ${C.borderM}`,padding:'22px'}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:18}}>
              <div style={{display:'flex',alignItems:'center',gap:12}}>
                <div style={{width:38,height:38,borderRadius:10,background:C.accentS,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                  <Icon name="check" size={17} color={C.accent}/>
                </div>
                <div>
                  <h2 style={{fontSize:15,fontWeight:700,color:C.text,margin:0}}>Demande envoyée</h2>
                  <p style={{fontSize:11,color:C.sec,marginTop:2}}>Livraison sous {delaiH()}h</p>
                </div>
              </div>
              <button onClick={() => setBrief(null)} style={{width:30,height:30,borderRadius:8,border:'none',background:'rgba(255,255,255,0.10)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                <Icon name="x" size={14}/>
              </button>
            </div>

            <div style={{display:'flex',flexDirection:'column',gap:0,borderRadius:10,border:`1px solid ${C.border}`,overflow:'hidden'}}>
              {[
                ['Produit', brief.produit?.nom],
                ['Quantité', `${brief.quantite_demandee} créatives`],
                ['Marché cible', brief.produit?.pays_de_vente || '—'],
                ['Date de la demande', brief.date_demande],
              ].map(([label, value], i) => (
                <div key={i} style={{display:'flex',justifyContent:'space-between',padding:'11px 14px',borderTop:i>0?`1px solid ${C.border}`:'none',fontSize:12.5}}>
                  <span style={{color:C.sec}}>{label}</span>
                  <span style={{color:C.text,fontWeight:600}}>{value}</span>
                </div>
              ))}
            </div>

            <details style={{marginTop:14}}>
              <summary style={{fontSize:11.5,color:C.sec,cursor:'pointer',fontWeight:600,userSelect:'none'}}>Voir les détails techniques</summary>
              <pre style={{marginTop:8,fontSize:10.5,color:C.sec,background:'rgba(255,255,255,0.055)',border:`1px solid ${C.border}`,borderRadius:8,padding:'12px',overflow:'auto',lineHeight:1.6,whiteSpace:'pre-wrap',fontFamily:"'DM Mono',monospace"}}>
                {JSON.stringify(brief, null, 2)}
              </pre>
            </details>

            <button onClick={copyBrief} style={{width:'100%',marginTop:14,padding:'10px',borderRadius:8,border:`1px solid ${briefCopied?'rgba(91,141,239,0.3)':C.borderM}`,background:briefCopied?C.accentS:'rgba(255,255,255,0.05)',color:briefCopied?C.accent:C.text,fontWeight:700,fontSize:12,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:7,transition:'all 0.2s'}}>
              {briefCopied ? (<><Icon name="check" size={13}/> Brief copié</>) : 'Copier le brief'}
            </button>
          </div>
        </div>
      )}

    </div>
  );
};

// Téléchargement direct — contourne la limitation navigateur qui ignore l'attribut "download"
// sur un lien cross-origin (Supabase Storage ≠ domaine AdBoard). Récupère l'image en mémoire
// (blob), puis déclenche le téléchargement depuis cette copie locale (même origine, donc jamais
// bloqué).
// v11-telechargement — le serveur relaie le fichier avec « Content-Disposition: attachment » et le nom demandé : le navigateur l'enregistre directement
// (ordinateur comme mobile), sans ouvrir de lien, sans charger la vidéo en mémoire, sans CORS.
function downloadImageDirect(url, filename) {
  const nom = filename || 'creative.jpg';
  const a = document.createElement('a');
  a.href = 'https://adstack-server.onrender.com/dl?u=' + encodeURIComponent(url) + '&n=' + encodeURIComponent(nom);
  a.download = nom; a.rel = 'noopener'; a.style.display = 'none';
  document.body.appendChild(a); a.click();
  setTimeout(() => { try { document.body.removeChild(a); } catch(e) {} }, 3000);
}

// Mobile : ouvre le menu de partage natif (inclut "Enregistrer dans Photos" sur iOS/Android)
// quand le navigateur le supporte. Sinon, retombe sur le téléchargement direct classique.
async function shareOrDownloadImage(url, filename, isMobile) {
  if (isMobile && navigator.share && navigator.canShare && !/\.mp4$/i.test(filename || '')) {   // v11 : une vidéo (12 à 40 Mo) ne passe jamais par la mémoire du téléphone
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const file = new File([blob], filename || 'creative.jpg', { type: blob.type || (/\.mp4$/i.test(filename||'') ? 'video/mp4' : 'image/jpeg') });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
    } catch(e) { /* utilisateur a annulé le partage, ou navigateur incompatible — on retombe ci-dessous */ }
  }
  await downloadImageDirect(url, filename);
}

// Version groupée — sur mobile, tente UN SEUL partage natif avec toutes les images sélectionnées
// (le menu natif "Enregistrer dans Photos" les prend alors toutes en une fois), au lieu de
// forcer des téléchargements de fichiers isolés dans le navigateur.
async function shareOrDownloadMultiple(items, isMobile, onProgress, nomDe) {
  const nomDuFichier = (it) => nomFichierCreative(it, nomDe ? nomDe(it) : undefined);
  if (isMobile && navigator.share && navigator.canShare && !items.some(estVideo)) {   // v11 : partage groupé natif seulement pour des images ; sinon un téléchargement par fichier, jamais de zip
    try {
      const files = await Promise.all(items.map(async (item) => {
        const response = await fetch(urlFichierCreative(item));
        const blob = await response.blob();
        return new File([blob], nomDuFichier(item), { type: blob.type || (estVideo(item) ? 'video/mp4' : 'image/jpeg') });
      }));
      if (navigator.canShare({ files })) {
        await navigator.share({ files });
        return;
      }
    } catch(e) { /* utilisateur a annulé, ou partage multi-fichiers non supporté — on retombe ci-dessous */ }
  }
  // Retombe sur un partage/téléchargement image par image (natif si possible sur mobile,
  // téléchargement direct sur desktop)
  let fait = 0;
  for (const item of items) {
    await shareOrDownloadImage(urlFichierCreative(item), nomDuFichier(item), isMobile);
    fait += 1; if (onProgress) onProgress(fait, items.length);
    await new Promise(r => setTimeout(r, 900));   // v11 : les navigateurs refusent des téléchargements trop rapprochés
  }
}

// ── Ordre de la galerie : chaque angle marketing donne 3 créatives (2 statiques + 1 vidéo). Elles
// s'affichent côte à côte dans l'ordre statique · vidéo · statique, la vidéo au milieu. Les
// vignettes restent toutes en 4:5.
const ticketDeCreative = (c) => c.id
  ? (c.id.match(/_g\d+_\d+$/) ? c.id.replace(/_g\d+_\d+$/, '') : c.id.replace(/_\d+$/, ''))
  : '';
// Retourne la liste à plat dans l'ordre voulu ; `completer[id]` = nombre de cases vides à ajouter
// après la dernière créative d'un angle pour que l'angle suivant démarre sur une nouvelle ligne de 3.
function ordonnerParAngle(liste) {
  const groupes = new Map();
  liste.forEach(c => {
    const k = `${c.productId}|${ticketDeCreative(c)}|${c.angle}`;
    if (!groupes.has(k)) groupes.set(k, []);
    groupes.get(k).push(c);
  });
  const plat = []; const completer = {};
  groupes.forEach(g => {
    const vids = g.filter(estVideo), imgs = g.filter(c => !estVideo(c));
    const milieu = Math.floor(imgs.length / 2);
    const ordre = vids.length ? [...imgs.slice(0, milieu), ...vids, ...imgs.slice(milieu)] : g;
    plat.push(...ordre);
    const reste = ordre.length % 3;
    if (reste) completer[ordre[ordre.length - 1].id] = 3 - reste;
  });
  return { plat, completer };
}

// ── Top Performer : formulaire des chiffres + résumé du classement ─────────────────────────────
const fmtTP = (n) => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 2 });

function FormulaireTopPerformer({ form, setForm, onSave, onRemove, busy, isMobile }) {
  const { creative, vals, edition } = form;
  const maj = (k, v) => setForm(f => ({ ...f, vals: { ...f.vals, [k]: v } }));
  const aDesValeurs = !!nettoyerStats(vals);
  const champ = { width:'100%', boxSizing:'border-box', padding:'10px 34px 10px 12px', borderRadius:9, background:'rgba(255,255,255,0.05)', border:`1px solid ${C.border}`, color:C.text, fontSize:14, fontFamily:'inherit', outline:'none' };
  return (
    <div data-testid="tp-form" onClick={() => !busy && setForm(null)} style={{position:'fixed',inset:0,zIndex:100100,background:'rgba(0,0,0,0.72)',display:'flex',alignItems:isMobile?'flex-end':'center',justifyContent:'center',padding:isMobile?0:20}}>
      <div onClick={e => e.stopPropagation()} style={{width:'100%',maxWidth:440,maxHeight:'92vh',overflowY:'auto',background:C.card,border:`1px solid ${C.borderM}`,borderRadius:isMobile?'16px 16px 0 0':16,padding:'20px 18px 18px'}}>
        <div style={{display:'flex',alignItems:'center',gap:8}}>
          <Icon name="star" size={16} color="#FFC107"/>
          <div style={{fontSize:16,fontWeight:800,color:C.text}}>{/* tp-v2-donnees */}Données de cette créative</div>
        </div>
        <div style={{fontSize:11.5,color:C.sec,marginTop:4}}>{creative.angle} · Lot {String(creative.week || '').replace(/^[SB]/, '')}</div>
        <div style={{fontSize:12,color:C.sec,lineHeight:1.5,margin:'12px 0 14px'}}>Ventes, dépenses, jours de diffusion… donnez ce que vous avez : <b style={{color:C.text}}>plus il y a de chiffres, plus le classement de vos créatives est juste.</b></div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10}}>
          {TP_CHAMPS.map(ch => (
            <label key={ch.k} style={{display:'block'}}>
              <span style={{display:'block',fontSize:11,fontWeight:700,color:C.sec,marginBottom:4}}>{ch.label}{(ch.k === 'cpa' || ch.k === 'depenses') ? ' ($ ou €)' : ''}</span>
              <span style={{position:'relative',display:'block'}}>
                <input data-testid={`tp-${ch.k}`} inputMode="decimal" autoComplete="off" value={vals[ch.k]} placeholder={ch.aide}
                  onChange={e => maj(ch.k, e.target.value)} style={champ}/>
                {ch.unite && <span style={{position:'absolute',right:12,top:'50%',transform:'translateY(-50%)',fontSize:12,color:C.muted,pointerEvents:'none'}}>{ch.unite}</span>}
              </span>
            </label>
          ))}
        </div>
        <div style={{fontSize:10.5,color:C.muted,marginTop:8}}>CPA et dépenses : de préférence en dollars ou en euros, comme dans votre compte publicitaire.</div>
        <div style={{display:'flex',gap:8,marginTop:16}}>
          <button onClick={() => !busy && setForm(null)} style={{flex:'0 0 auto',padding:'11px 16px',borderRadius:9,border:`1px solid ${C.border}`,background:'transparent',color:C.sec,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Annuler</button>
          <button data-testid="tp-enregistrer" disabled={busy || !aDesValeurs} onClick={onSave} style={{$1cursor:(busy||!aDesValeurs)?'default':'pointer',fontFamily:'inherit',opacity:(busy||!aDesValeurs)?0.5:1}}>
            {busy ? 'Enregistrement…' : 'Enregistrer les données'}
          </button>
        </div>
        {edition && (
          <button data-testid="tp-retirer" disabled={busy} onClick={onRemove} style={{display:'block',width:'100%',marginTop:10,padding:'9px',background:'transparent',border:'none',color:'#F87171',fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Retirer cette créative du classement</button>
        )}
      </div>
    </div>
  );
}


// ── APERÇUS FLOUTÉS (galerie, ad copies, données marché) — ce que voit un compte qui n'a encore rien reçu.
// Chaque aperçu reprend le vrai rendu de sa section « remplie » (mêmes cartes, même grille, mêmes couleurs : pour Ad Copies c'est
// le vrai composant CarteAngleCopies), le tout recouvert d'un flou sur TOUTE la section, avec le texte et le bouton par-dessus.
// Exemples non téléchargeables : miniatures en fond d'image (pas de balise <img>), clic droit et glisser bloqués.
const TeaserVerrou = ({children, titre, texte, cta, onCta, hauteur=620}) => (
  <div style={{position:'relative',overflow:'hidden',borderRadius:12,height:hauteur,border:`1px solid ${C.border}`}} onContextMenu={e=>e.preventDefault()} data-testid="teaser-verrou">
    <div aria-hidden="true" style={{position:'relative',zIndex:0,isolation:'isolate',pointerEvents:'none',userSelect:'none',WebkitUserSelect:'none'}}>{children}</div>
    <div style={{position:'absolute',inset:0,zIndex:5,backdropFilter:'blur(7px)',WebkitBackdropFilter:'blur(7px)',background:'rgba(10,12,17,0.34)'}}/>
    <div style={{position:'absolute',top:10,left:10,zIndex:7,padding:'3px 9px',borderRadius:20,background:'rgba(0,0,0,0.55)',fontSize:9.5,fontWeight:700,letterSpacing:'0.06em',color:'#fff'}}>EXEMPLE</div>
    <div style={{position:'absolute',inset:0,zIndex:6,display:'flex',alignItems:'center',justifyContent:'center',padding:'0 16px'}}>
    <div style={{display:'flex',flexDirection:'column',alignItems:'center',textAlign:'center',gap:10,padding:'26px 28px',maxWidth:520,borderRadius:16,background:'rgba(10,12,17,0.78)',border:`1px solid ${C.borderM}`,backdropFilter:'blur(10px)',WebkitBackdropFilter:'blur(10px)',boxShadow:'0 18px 50px rgba(0,0,0,0.5)'}}>
      <div style={{width:48,height:48,borderRadius:14,background:'rgba(91,141,239,0.18)',border:`1px solid ${C.accentM}`,display:'flex',alignItems:'center',justifyContent:'center'}}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={C.accent} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>
      </div>
      <div style={{fontSize:18,fontWeight:800,color:C.text,maxWidth:460}}>{titre}</div>
      <div style={{fontSize:13,color:C.sec,lineHeight:1.55,maxWidth:460}}>{texte}</div>
      {cta && <button onClick={onCta} style={{marginTop:6,padding:'11px 24px',borderRadius:8,border:'none',background:C.accent,color:'#fff',fontSize:13,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>{cta}</button>}
    </div>
    </div>
  </div>
);
const TEASER_ANGLES = ['Douleur sociale','Transformation rapide','Preuve sociale','Urgence et rareté','Comparaison produits','Crédibilité'];
const TeaserGalerie = ({setSection}) => {
  const isMobile = useIsMobile();
  const nb = isMobile ? 18 : 30;
  return (
    <TeaserVerrou titre="Vous aurez accès à vos créatives ici" texte="Chaque angle livre 3 créatives (2 images et 1 vidéo), classées par lot et prêtes à télécharger et à publier. Cette galerie se remplit dès votre première production." cta="Découvrir nos offres" onCta={()=>setSection && setSection('tarifs')} hauteur={isMobile?560:640}>
      <div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:10}}>
        {['Tous les produits','Cible','Lot','Angle','Date'].map((l,k)=>(<span key={k} style={{padding:'6px 14px',borderRadius:20,border:`1px solid ${C.border}`,color:C.sec,fontSize:11.5,fontWeight:600}}>{l}</span>))}
      </div>
      <div style={{padding:'11px 14px',borderRadius:9,background:C.card,border:`1px solid ${C.border}`,color:C.sec,fontSize:12,marginBottom:12}}>Rechercher par produit, angle, lot...</div>
      <div style={{display:'grid',gridTemplateColumns:`repeat(${isMobile?3:6},1fr)`,gap:isMobile?4:6}}>
        {Array.from({length:nb}).map((_,i) => {
          const angle = TEASER_ANGLES[Math.floor(i/3) % TEASER_ANGLES.length];
          const video = i % 3 === 1;
          const lot = Math.floor(i/9) + 1;
          return (
            <div key={i} style={{position:'relative',aspectRatio:'4/5',borderRadius:6,overflow:'hidden',background:`#14161D url(${video ? `/assets/teaser/v${(Math.floor(i/3)%4)+1}.jpg` : `/assets/teaser/g${((i*5+Math.floor(i/3))%6)+1}.jpg`}) center/cover no-repeat`}}>
              {video && <div style={{position:'absolute',left:6,bottom:6,width:22,height:22,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',background:'rgba(0,0,0,0.55)',zIndex:2}}><Icon name="play" size={10} color="#fff"/></div>}
              <div style={{position:'absolute',bottom:0,left:0,right:0,padding:'18px 8px 6px',background:'linear-gradient(transparent,rgba(0,0,0,0.7))',zIndex:2}}>
                <div style={{fontSize:9,color:'#fff',fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',paddingLeft:video?26:0}}>{angle}</div>
                <div style={{fontSize:8,color:'rgba(255,255,255,0.6)',paddingLeft:video?26:0}}>{video?'Vidéo · ':''}Lot {lot}</div>
              </div>
            </div>
          );
        })}
      </div>
    </TeaserVerrou>
  );
};
const TEASER_PRODUIT = {
  nom:'Sérum Éclat', photo:null, pricing:'12 900 FCFA', pays:'Sénégal',
  creatives:[1,2,3,4,5,6].map(i => ({id:`T1_${i}`, productId:'ex', week:'S1', angle: i<=3?'Douleur sociale':'Preuve sociale', thumbUrl:(i===2||i===5)?`/assets/teaser/v${i===2?1:4}.jpg`:`/assets/teaser/g${i}.jpg`, type: (i===2||i===5)?'video':'image'})),
};
const TEASER_ANGLES_COPIES = [
  {numero:1, nom:'Douleur sociale', hooks:["Votre teint fatigué se remarque avant vous.","Vous brillez pour les autres, jamais pour vous ?","Le geste du matin qui change votre miroir.","Pourquoi vos amies ont meilleure mine ?","21 jours pour un teint que vous aimez."], description:"Vous croisez votre reflet dans une vitrine et vous voyez un teint fatigué.\n\nCe sérum unifie le teint et redonne de l'éclat en 21 jours. Un geste simple, matin et soir.\n\nPaiement à la livraison. Commandez aujourd'hui."},
  {numero:2, nom:'Preuve sociale', hooks:["« Je ne mets plus de fond de teint » — Fatou.","Plus de 800 femmes l'ont déjà adopté.","Avant et après, sans aucun filtre.","Le sérum dont tout le monde parle à Dakar.","Elles ont essayé. Elles recommandent."], description:"Quand Aminata a reçu son premier flacon, elle doutait.\n\nTrois semaines plus tard, son entourage lui demandait son secret.\n\nLivraison rapide, paiement à la réception."},
];
const TeaserCopies = ({setSection}) => {
  const isMobile = useIsMobile();
  return (
    <TeaserVerrou titre="Vous aurez accès à vos ad copies ici" texte="Pour chaque angle : des titres et un texte principal prêts à copier-coller dans votre gestionnaire de publicités Meta, avec l'aperçu de la pub." cta="Découvrir nos offres" onCta={()=>setSection && setSection('tarifs')} hauteur={isMobile?640:700}>
      <div style={{display:'flex',alignItems:'center',gap:14,padding:'14px 16px',borderRadius:10,background:'rgba(45,127,249,0.10)',border:'1px solid rgba(45,127,249,0.28)',marginBottom:16}}>
        <div style={{width:48,height:48,borderRadius:8,flexShrink:0,background:'rgba(255,255,255,0.06)',border:`1px solid ${C.border}`}}/>
        <div><div style={{fontSize:14,fontWeight:700,color:C.text}}>{TEASER_PRODUIT.nom}</div><div style={{fontSize:11,color:C.sec,marginTop:2}}>{TEASER_PRODUIT.pricing} · {TEASER_PRODUIT.pays} · 6 angles livrés</div></div>
      </div>
      <div style={{display:'flex',flexDirection:'column',gap:16}}>
        {TEASER_ANGLES_COPIES.map(a => (
          <CarteAngleCopies key={a.numero} angle={a} delivery={{semaine:'S1'}} produit={TEASER_PRODUIT} estGagnant={a.numero===1} repriseDe={null}
            copied={null} copy={()=>{}} dejaCopie={new Set()} isMobile={isMobile} refEl={null}/>
        ))}
      </div>
    </TeaserVerrou>
  );
};
const TeaserMarche = ({setSection}) => {
  const isMobile = useIsMobile();
  return (
    <TeaserVerrou titre="Vous aurez accès à vos données marché ici" texte="Taille du marché, concurrence, client type, angles gagnants et ciblage Meta Ads pour chacun de vos produits." cta="Découvrir nos offres" onCta={()=>setSection && setSection('tarifs')} hauteur={isMobile?560:680}>
      <div style={{width:'100%',aspectRatio:'1100 / 756',backgroundImage:'url(/assets/teaser/marche.jpg)',backgroundSize:'cover',backgroundPosition:'top center'}}/>
    </TeaserVerrou>
  );
};

const Galerie = ({products, setProducts, isDemo, setSection, isMobile, notify, subscription, onOpenPayment, user, avisStore, onRefaire}) => {
  const [query, setQuery] = useState('');
  const [filterMode, setFilterMode] = useState('tous');
  const [activeChip, setActiveChip] = useState(null); // reste utilisé tel quel pour Top Performer (cible unique — un classement mélangeant plusieurs cibles n'a pas de sens)
  // Filtres multi-sélection du mode normal — chacun un Set de valeurs actives. Vide = pas de
  // restriction sur cette dimension. Combinés en ET entre dimensions (Cible ET Batch ET Angle),
  // en OU à l'intérieur d'une même dimension (Cible A OU Cible B).
  const [filtreCibles, setFiltreCibles] = useState(() => new Set());
  const [filtreBatches, setFiltreBatches] = useState(() => new Set());
  const [filtreAngles, setFiltreAngles] = useState(() => new Set());
  const toggleFiltre = (setter) => (valeur) => setter(prev => {
    const next = new Set(prev);
    next.has(valeur) ? next.delete(valeur) : next.add(valeur);
    return next;
  });
  const nbFiltresActifs = filtreCibles.size + filtreBatches.size + filtreAngles.size;
  // Sections de filtre repliées par défaut — un clic sur le bouton du filtre affiche ses puces,
  // reclic les cache. Plusieurs sections peuvent rester ouvertes en même temps (pour combiner).
  const [sectionsOuvertes, setSectionsOuvertes] = useState(() => new Set());
  // Fermer la section vide aussi sa sélection — sinon le filtre restait actif en arrière-plan
  // (résultats toujours filtrés) alors que l'utilisateur pense l'avoir désélectionné en
  // refermant le bouton.
  const toggleSection = (nom) => {
    setSectionsOuvertes(prev => {
      // Un seul groupe de filtres ouvert à la fois : sinon les listes s'empilent et cachent la galerie.
      const estOuvert = prev.has(nom);
      const next = new Set();
      if (!estOuvert) next.add(nom);
      if (estOuvert) {
        if (nom === 'cible') setFiltreCibles(new Set());
        if (nom === 'batch') setFiltreBatches(new Set());
        if (nom === 'angle') setFiltreAngles(new Set());
        if (nom === 'date') { setDateDebut(''); setDateFin(''); }
      }
      return next;
    });
  };
  const [dateDebut, setDateDebut] = useState('');
  const [dateFin, setDateFin] = useState('');
  const [selected, setSelected] = useState(null);
  const [filtreFormat, setFiltreFormat] = useState('tous'); // 'tous' | 'video' | 'image'
  const [avisOuvert, setAvisOuvert] = useState(null); // créative dont le client donne l'avis
  const [selectedProduct, setSelectedProduct] = useState(null);
  // Arrivée depuis Suivi Demande (« Voir les créatives ») : on filtre directement sur le produit.
  useEffect(() => { const f = window.__galerieFocus; if (f) { window.__galerieFocus = null; setSelectedProduct(f.productId); } }, []);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkDownloading, setBulkDownloading] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Classement des créatives Top Performer — préférence du client, une des 3 métriques (avec
  // fraîcheur et volume) qui déterminent l'angle gagnant utilisé en interne pour les prochains
  // batches. Jamais montré au client comme "métrique" — juste "vous pouvez réordonner", le
  // score qui en découle reste invisible côté client.
  //
  // Système "tap pour échanger" (façon sélection de carte à jouer) plutôt qu'un drag continu :
  // le drag par Pointer Events s'est révélé peu fiable sur mobile en usage réel (retours
  // directs). Taper une créative la sélectionne (surbrillance), taper une deuxième échange
  // leurs deux positions, taper la même deux fois annule la sélection. Fonctionne à l'identique
  // à la souris et au doigt — un seul système à maintenir au lieu de deux.
  const [selectedForSwap, setSelectedForSwap] = useState(null); // id de la créative sélectionnée en attente d'échange
  const [justRanked, setJustRanked] = useState([]); // ids des créatives concernées par le dernier échange — pour le flash de confirmation
  const [savingRank, setSavingRank] = useState(false);
  // Filtre produit — dropdown recherchable, remplace l'ancienne bande de pills à défilement
  // horizontal (difficile à parcourir avec beaucoup de produits, cf retour direct).
  const [productDropdownOpen, setProductDropdownOpen] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const productDropdownRef = useRef(null);
  useEffect(() => {
    const onClickOutside = (e) => { if (productDropdownRef.current && !productDropdownRef.current.contains(e.target)) setProductDropdownOpen(false); };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  // Cause profonde corrigée : CREA était une constante vide codée en dur (jamais remplie) —
  // la galerie affichait des rectangles de dégradé factices, jamais les vraies créatives déjà
  // livrées par Factory. Dérivé maintenant depuis products (real Supabase products.creatives).
  // Date réelle de livraison par créative (via son batch), pas juste l'ordre d'ajout au
  // tableau — sinon le batch le plus récent d'un produit reste coincé après les anciens du
  // MÊME produit, alors qu'un batch plus ancien d'un AUTRE produit passait devant par hasard
  // d'ordre. Construit une correspondance ticketId (préfixe de l'id créative) → date du batch.
  const dateParTicket = {};
  products.forEach(p => (p.deliveries||[]).forEach(d => {
    if (d.ticketId) dateParTicket[d.ticketId] = d.created_at || 0;
  }));
  const dateCreative = (c) => {
    // Cause profonde corrigée (créative fraîchement livrée immédiatement marquable Top
    // Performer, sans attendre les 7 jours prévus) : le nouveau format d'id des créatives
    // (ticketId_g{version}_{i}, ajouté pour éviter les collisions lors d'une relance) a deux
    // segments finaux au lieu d'un seul — retirer seulement le dernier laissait "ticketId_g{N}",
    // qui ne matche plus jamais dateParTicket (toujours 0 en retour), rendant la créative
    // éligible immédiatement par la clause de repli. Gère maintenant les deux formats.
    const ticketId = c.id
      ? (c.id.match(/_g\d+_\d+$/) ? c.id.replace(/_g\d+_\d+$/, '') : c.id.replace(/_\d+$/, ''))
      : null;
    return (ticketId && dateParTicket[ticketId]) ? new Date(dateParTicket[ticketId]).getTime() : 0;
  };
  const realCreatives = products.flatMap(p => p.creatives || []).sort((a,b) => dateCreative(b) - dateCreative(a));
  // Cause profonde corrigée (filtres batch/angle/cible affichant TOUS les produits même après
  // avoir sélectionné un produit précis) : angleSet/batchSet/cibleSet étaient calculés depuis
  // realCreatives (tous produits confondus) au lieu des créatives du produit sélectionné. La
  // hiérarchie voulue est Tous → Produit → Cible → Batch → Angle (Date se cumule avec n'importe
  // laquelle) — chaque niveau doit filtrer réellement ce que le niveau suivant propose.
  const creativesDuProduit = selectedProduct ? realCreatives.filter(c => c.productId === selectedProduct) : realCreatives;
  // "Batch" — anciennement affiché sous le nom "Date", ce qui prêtait à confusion avec la vraie
  // date de livraison (voir le nouveau filtre "Date" en dessous).
  // Cause profonde corrigée (collision "Batch 1" entre deux produits différents) : le numéro de
  // batch est attribué PAR PRODUIT côté serveur (B1, B2... recommence à 1 pour chaque nouveau
  // produit) — dans cette vue qui mélange TOUS les produits, deux "B1" de produits différents
  // fusionnaient en un seul filtre, mélangeant leurs créatives. La clé de filtrage est
  // maintenant qualifiée par produit ; seul le LIBELLÉ affiché reste "Batch 1", accompagné du
  // nom du produit pour lever toute ambiguïté visuelle.
  const nomProduitParId = {};
  products.forEach(p => { nomProduitParId[p.id] = nomAffiche(p); });
  const batchKey = (c) => `${c.productId}::${c.week}`;
  // Nouveau filtre Cible — chaque créative porte maintenant sa cible d'origine (voir serveur).
  // Les créatives livrées avant ce fix n'ont pas ce champ — regroupées sous un intitulé honnête
  // plutôt que d'être silencieusement exclues du filtre.
  const CIBLE_INCONNUE = 'Cible non identifiée (livrée avant ce fix)';

  // Filtrage à facettes — chaque dimension calcule ses options possibles en tenant compte des
  // AUTRES filtres déjà actifs (jamais d'elle-même, pour rester multi-sélection dans sa propre
  // dimension). Ex : choisir une cible précise ne laisse apparaître, dans Batch et Angle, que
  // ce qui existe réellement pour cette cible — plus d'options qui mèneraient à zéro résultat.
  const creativesFiltreesSauf = (dimensionExclue) => creativesDuProduit.filter(c => {
    if (dimensionExclue !== 'cible' && filtreCibles.size && !filtreCibles.has(c.cible||CIBLE_INCONNUE)) return false;
    if (dimensionExclue !== 'batch' && filtreBatches.size && !filtreBatches.has(batchKey(c))) return false;
    if (dimensionExclue !== 'angle' && filtreAngles.size && !filtreAngles.has(c.angle)) return false;
    if (dimensionExclue !== 'date' && (dateDebut || dateFin)) {
      const t = dateCreative(c);
      if (dateDebut && t < new Date(dateDebut).getTime()) return false;
      if (dateFin && t > new Date(dateFin).getTime() + 86400000) return false;
    }
    return true;
  });

  const angleSet = [...new Set(creativesFiltreesSauf('angle').map(c => c.angle))];
  const batchLabelParKey = {};
  creativesFiltreesSauf('batch').forEach(c => {
    if (c.week) batchLabelParKey[batchKey(c)] = `Lot ${c.week.replace(/^[SB]/,'')} · ${nomProduitParId[c.productId] || '?'}`;
  });
  const batchSet = Object.keys(batchLabelParKey)
    .sort((a,b) => batchLabelParKey[a].localeCompare(batchLabelParKey[b], undefined, {numeric:true}));
  const cibleSet = [...new Set(creativesFiltreesSauf('cible').map(c => c.cible || CIBLE_INCONNUE))];
  // Libellé court d'une cible : prénom + métier (« Aïssatou · Professeure d'EPS en lycée public »).
  // Deux cibles qui se ressemblent reçoivent un repère (2), (3)… ; le texte complet reste au survol.
  const libelleCible = (() => {
    const vus = {}, out = {};
    cibleSet.forEach(ch => {
      const parts = String(ch).split(',').map(x => x.trim()).filter(Boolean);
      let court = parts.length > 1 ? `${parts[0]} · ${parts[1]}` : String(ch);
      if (court.length > 46) court = court.slice(0, 44).trim() + '…';
      vus[court] = (vus[court] || 0) + 1;
      out[ch] = vus[court] > 1 ? `${court} (${vus[court]})` : court;
    });
    return out;
  })();
  // Top Performer : les cibles qui ont au moins une créative marquée, pour le produit choisi.
  // Une même cible peut avoir été écrite de trois façons légèrement différentes d'un lot à l'autre : on
  // regroupe par la signature stable de la livraison du lot (cible_signature), pas par le texte affiché.
  const cleCibleTP = (c) => {
    const p = products.find(x => x.id === c.productId);
    const d = (p?.deliveries || []).find(x => x.semaine === c.week);
    return (d && (d.cible_signature || d.cible)) || c.cible || CIBLE_INCONNUE;
  };
  const libelleCibleTP = {};
  creativesDuProduit.filter(c => c.topPerformer).forEach(c => {
    const k = cleCibleTP(c); const p = products.find(x => x.id === c.productId);
    const d = (p?.deliveries || []).find(x => x.semaine === c.week);
    const t = new Date(d?.created_at || 0).getTime();
    if (!libelleCibleTP[k] || t >= libelleCibleTP[k].t) libelleCibleTP[k] = { t, texte: (d && d.cible) || c.cible || CIBLE_INCONNUE };
  });
  const cibleSetTP = [...new Set(creativesDuProduit.filter(c => c.topPerformer).map(cleCibleTP))];
  const cibleTP = filterMode==='topPerformer' ? (cibleSetTP.includes(activeChip) ? activeChip : (cibleSetTP.length===1 ? cibleSetTP[0] : null)) : null;

  // Si une valeur déjà sélectionnée disparaît des options possibles (devenue incompatible avec
  // un autre filtre choisi entre-temps), la retirer automatiquement — sinon elle reste active
  // mais invisible, et peut vider les résultats sans qu'on comprenne pourquoi.
  useEffect(() => {
    setFiltreCibles(prev => { const next = new Set([...prev].filter(v => cibleSet.includes(v))); return next.size===prev.size ? prev : next; });
  }, [cibleSet.join('|')]);
  useEffect(() => {
    setFiltreBatches(prev => { const next = new Set([...prev].filter(v => batchSet.includes(v))); return next.size===prev.size ? prev : next; });
  }, [batchSet.join('|')]);
  useEffect(() => {
    setFiltreAngles(prev => { const next = new Set([...prev].filter(v => angleSet.includes(v))); return next.size===prev.size ? prev : next; });
  }, [angleSet.join('|')]);

  // Le sélecteur de format n'existe QUE s'il y a au moins une vidéo : sans vidéo, la galerie reste
  // exactement comme avant (aucun contrôle en plus, aucun changement de mise en page).
  const aDesVideos = realCreatives.some(estVideo);
  const formatActif = aDesVideos ? filtreFormat : 'tous';
  const filteredBrut = realCreatives.filter(c => {
    if (selectedProduct && c.productId !== selectedProduct) return false;
    if (formatActif==='video' && !estVideo(c)) return false;
    if (formatActif==='image' && estVideo(c)) return false;
    const q = query.trim().toLowerCase();
    if (q && !c.angle.toLowerCase().includes(q) && !c.week.toLowerCase().includes(q) && !(c.cible||'').toLowerCase().includes(q) && !(nomProduitParId[c.productId]||'').toLowerCase().includes(q)) return false;
    // Les 4 dimensions se combinent en ET, chacune en OU à l'intérieur d'elle-même (sauf Date,
    // une seule plage). Un Set vide/une date vide = aucune restriction sur cette dimension.
    if (filterMode==='tous') {
      if (filtreCibles.size && !filtreCibles.has(c.cible||CIBLE_INCONNUE)) return false;
      if (filtreBatches.size && !filtreBatches.has(batchKey(c))) return false;
      if (filtreAngles.size && !filtreAngles.has(c.angle)) return false;
      if (dateDebut || dateFin) {
        const t = dateCreative(c);
        if (dateDebut && t < new Date(dateDebut).getTime()) return false;
        if (dateFin && t > new Date(dateFin).getTime() + 86400000) return false; // inclut toute la journée de fin
      }
    }
    // Top Performer exige un produit ET une cible précis — un angle marketing joue sur les
    // émotions d'UNE cible, mélanger plusieurs produits/cibles dans le même classement n'aurait
    // aucun sens (voir garde-fou plus bas qui bloque tant que ces deux choix ne sont pas faits).
    if (filterMode==='topPerformer') {
      if (!c.topPerformer) return false;
      if (!selectedProduct) return false;
      // Un classement = UN produit + UNE cible. Jamais deux cibles mélangées.
      if (!cibleTP || cleCibleTP(c)!==cibleTP) return false;
    }
    return true;
  }).sort((a, b) => {
    // En mode Top Performer, respecter le classement manuel du client (drag-and-drop) —
    // rang 1 en premier, non classées à la fin, dans leur ordre habituel entre elles.
    if (filterMode !== 'topPerformer') return 0;
    const ra = a.topPerformerRank ?? Infinity;
    const rb = b.topPerformerRank ?? Infinity;
    return ra - rb;
  });

  // Chaque angle reste groupé en 3 (statique · vidéo · statique) sauf en mode Top Performer (classement
  // manuel) et quand on ne montre que les vidéos ou que les images (les groupes seraient incomplets).
  const regroupe = filterMode !== 'topPerformer' && formatActif === 'tous';
  const ordreAngles = regroupe ? ordonnerParAngle(filteredBrut) : { plat: filteredBrut, completer: {} };
  // Classement Top Performer : AUTOMATIQUE d'après les chiffres donnés (comparés aux autres créatives de la
  // même cible), et manuel (tap pour échanger) pour celles qui n'ont pas de chiffres. Calculé sur TOUT le
  // groupe produit + cible, pas seulement sur ce que la recherche laisse visible.
  const groupeTP = (filterMode==='topPerformer' && selectedProduct && cibleTP)
    ? classerTopPerformer(creativesDuProduit.filter(c => c.topPerformer && cleCibleTP(c)===cibleTP)) : [];
  const rangTP = {}; groupeTP.forEach((c, i) => { rangTP[c.id] = i; });
  const scoresTP = scoresTopPerformer(groupeTP);
  const modeAuto = groupeTP.some(aDesChiffres);
  const filtered = filterMode==='topPerformer' ? groupeTP.filter(c => ordreAngles.plat.some(x => x.id === c.id)) : ordreAngles.plat;
  const filteredRef = useRef(filtered); filteredRef.current = filtered;
  // Visionneuse : flèches du clavier, Échap, et préchargement des deux voisines.
  useEffect(() => {
    if (!selected) return;
    const aller = (d) => { const l = filteredRef.current; const i = l.findIndex(x => x.id === selected.id); if (i >= 0 && l[i + d]) setSelected(l[i + d]); };
    const h = (e) => {
      if (e.key === 'Escape') setSelected(null);
      else if (e.key === 'ArrowRight') aller(1);
      else if (e.key === 'ArrowLeft') aller(-1);
    };
    window.addEventListener('keydown', h);
    const l = filteredRef.current; const i = l.findIndex(x => x.id === selected.id);
    [l[i-1], l[i+1]].forEach(n => { if (n && !estVideo(n) && (n.imageUrl || n.thumbUrl)) { const im = new Image(); im.src = n.imageUrl || n.thumbUrl; } });
    return () => window.removeEventListener('keydown', h);
  }, [selected && selected.id]);
  const [progressionDl, setProgressionDl] = useState(null);

  const chips = filterMode==='topPerformer' ? cibleSetTP : []; // mode normal : les 3 groupes (cibleSet/batchSet/angleSet) s'affichent directement, plus besoin de ce sélecteur unique

  const [togglingTopPerformer, setTogglingTopPerformer] = useState(false);
  const [tpCiblesOuvert, setTpCiblesOuvert] = useState(false);
  // Formulaire « chiffres » : s'ouvre quand on marque une créative Top Performer (ou qu'on corrige ses chiffres).
  // Tous les champs sont facultatifs.
  const [tpForm, setTpForm] = useState(null); // { creative, vals, edition }
  const SERVEUR_TP = 'https://adstack-server.onrender.com';
  const majCreativeLocale = (creative, patch) => {
    setProducts(prev => prev.map(p => p.id !== creative.productId ? p : { ...p, creatives: (p.creatives||[]).map(c => c.id === creative.id ? {...c, ...patch} : c) }));
    setSelected(s => s && s.id === creative.id ? {...s, ...patch} : s);
  };
  const ouvrirFormTP = (creative) => {
    const st = creative.tpStats || {};
    const vals = {};
    TP_CHAMPS.forEach(ch => { vals[ch.k] = st[ch.k] != null ? String(st[ch.k]).replace('.', ',') : ''; });
    setTpForm({ creative, vals, edition: !!creative.topPerformer });
  };
  const enregistrerTP = async () => {
    if (!tpForm) return;
    const { creative, vals, edition } = tpForm;
    const stats = nettoyerStats(vals);
    setTogglingTopPerformer(true);
    try {
      const r = await fetch(`${SERVEUR_TP}/products/${creative.productId}/${edition ? 'top-performer-stats' : 'mark-top-performer'}`, {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify(edition ? { creativeId: creative.id, stats: vals } : { creativeId: creative.id, value: true, stats: vals })
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      majCreativeLocale(creative, edition ? { tpStats: stats || undefined } : { topPerformer: true, tpStats: stats || undefined, tpAt: new Date().toISOString() });
      setTpForm(null);
      notify && notify('Données enregistrées — classement mis à jour', 'success');
    } catch(e) {
      console.error('Marquage Top Performer échoué :', e.message);
      notify && notify('Enregistrement impossible — vérifiez votre connexion', 'error');
    } finally {
      setTogglingTopPerformer(false);
    }
  };
  const retirerTP = async () => {
    if (!tpForm) return;
    const { creative } = tpForm;
    setTogglingTopPerformer(true);
    try {
      const r = await fetch(`${SERVEUR_TP}/products/${creative.productId}/mark-top-performer`, {
        method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ creativeId: creative.id, value: false })
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      majCreativeLocale(creative, { topPerformer: false, tpStats: undefined, topPerformerRank: undefined });
      setTpForm(null);
      notify && notify('Retirée du classement', 'success');
    } catch(e) {
      notify && notify('Impossible de retirer — vérifiez votre connexion', 'error');
    } finally {
      setTogglingTopPerformer(false);
    }
  };
  // Cible par défaut en mode Top Performer : si le produit a plusieurs cibles marquées, on prend la plus récente.
  useEffect(() => {
    if (filterMode !== 'topPerformer' || !selectedProduct || cibleSetTP.length < 2) return;
    if (activeChip && cibleSetTP.includes(activeChip)) return;
    const prod = products.find(p => p.id === selectedProduct);
    const dernieres = [...(prod?.deliveries || [])].reverse().map(d => d.cible_signature || d.cible).filter(Boolean);
    setActiveChip(dernieres.find(c => cibleSetTP.includes(c)) || cibleSetTP[0]);
  }, [filterMode, selectedProduct, cibleSetTP.join('|')]);

  // Ordre affiché : celui du drag en cours si un drag est actif, sinon l'ordre trié par rang.
  // Recalculé à chaque rendu — jamais de désync possible entre ce qui s'affiche et filtered.
  const persistTopPerformerOrder = async (orderedIds) => {
    setSavingRank(true);
    const productIdRef = filtered.find(c => c.id === orderedIds[0])?.productId
      || (filtered[0] && filtered[0].productId);
    try {
      await fetch(`https://adstack-server.onrender.com/products/${productIdRef}/reorder-top-performers`, {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ order: orderedIds })
      });
      setProducts(prev => prev.map(p => ({
        ...p,
        creatives: (p.creatives||[]).map(c => {
          const idx = orderedIds.indexOf(c.id);
          return idx === -1 ? c : {...c, topPerformerRank: idx + 1};
        })
      })));
    } catch(e) {
      console.error('Sauvegarde du classement échouée :', e.message);
      notify && notify('Classement non sauvegardé — vérifiez votre connexion', 'error');
    } finally {
      setSavingRank(false);
    }
  };

  // Défaut intelligent quand on clique sur l'onglet Top Performer : filtre directement sur le
  // produit le plus récemment livré PARMI ceux qui ont au moins une créative marquée, et sa
  // cible la plus récente — sinon l'utilisateur atterrit sur un écran vide lui demandant de
  // choisir, alors qu'un défaut sensé existe presque toujours (le cas courant : un seul
  // produit, une seule cible → il voit directement ses créatives à classer, sans rien choisir).
  // Il reste libre de changer via les filtres juste en dessous, comme d'habitude.
  const handleFilterModeClick = (id) => {
    setFilterMode(id);
    // Réinitialise les filtres multi-sélection en changeant de mode — un filtre "Cible=X" actif
    // en mode normal n'a pas de sens à conserver caché en passant sur Top Performer ou Date.
    setFiltreCibles(new Set()); setFiltreBatches(new Set()); setFiltreAngles(new Set());
    if (id === 'topPerformer') {
      const produitsAvecTopPerformer = products.filter(p => (p.creatives||[]).some(c => c.topPerformer));
      if (produitsAvecTopPerformer.length) {
        const dateLivraisonRecente = (p) => {
          const ds = (p.deliveries||[]).map(d => new Date(d.created_at||0).getTime());
          return ds.length ? Math.max(...ds) : 0;
        };
        const produitDefaut = produitsAvecTopPerformer.reduce((best, p) =>
          dateLivraisonRecente(p) > dateLivraisonRecente(best) ? p : best
        );
        setSelectedProduct(produitDefaut.id);
        const deliveries = produitDefaut.deliveries || [];
        const derniereLivraison = deliveries.length ? deliveries[deliveries.length-1] : null;
        setActiveChip((derniereLivraison && (derniereLivraison.cible_signature || derniereLivraison.cible)) || null);
        return;
      }
    }
    setActiveChip(null);
  };

  // Tap pour échanger — tape une créative pour la sélectionner (surbrillance), tape une
  // deuxième pour échanger leurs deux positions, retape la même pour annuler la sélection.
  // `filtered` est déjà trié par rang (voir plus haut) — l'ordre affiché se met à jour tout
  // seul dès que `products` change, pas besoin d'état local séparé à faire vivre pendant
  // l'interaction.
  const handleTapSwap = (creativeId) => {
    if (!selectedForSwap) { setSelectedForSwap(creativeId); return; }
    if (selectedForSwap === creativeId) { setSelectedForSwap(null); return; } // retap = annuler

    const currentOrder = filtered.map(c => c.id);
    const idxA = currentOrder.indexOf(selectedForSwap);
    const idxB = currentOrder.indexOf(creativeId);
    setSelectedForSwap(null);
    if (idxA === -1 || idxB === -1) return;

    const newOrder = [...currentOrder];
    [newOrder[idxA], newOrder[idxB]] = [newOrder[idxB], newOrder[idxA]];
    persistTopPerformerOrder(newOrder);

    const swappedIds = [selectedForSwap, creativeId];
    setJustRanked(swappedIds);
    setTimeout(() => setJustRanked(r => (r[0]===swappedIds[0] && r[1]===swappedIds[1]) ? [] : r), 1400);
  };


  const confirmDeleteSelected = async () => {
    setDeleting(true);
    try {
      // Grouper par produit — chaque appel serveur ne touche qu'un seul produit à la fois
      const byProduct = {};
      filtered.filter(c => selectedIds.includes(c.id)).forEach(c => {
        (byProduct[c.productId] = byProduct[c.productId] || []).push(c.id);
      });
      for (const [productId, ids] of Object.entries(byProduct)) {
        await fetch(`https://adstack-server.onrender.com/products/${productId}/delete-creatives`, {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ creativeIds: ids })
        });
      }
      // Mise à jour locale immédiate — pas besoin d'attendre un refetch complet
      setProducts(prev => prev.map(p => ({
        ...p,
        creatives: (p.creatives||[]).filter(c => !selectedIds.includes(c.id))
      })));
      setSelectedIds([]);
      setSelectMode(false);
    } catch(e) {
      console.error('Suppression créatives échouée :', e.message);
    } finally {
      setDeleting(false);
      setDeleteConfirm(false);
    }
  };

  return (
    <div>
      <div style={{marginBottom:14}}>
        <h1 style={{fontSize:20,fontWeight:700,color:C.text,margin:0,display:'flex',alignItems:'center',gap:10}}><TuileTitre icon="grid"/>Galerie Créatives</h1>
        <p style={{fontSize:13,color:C.sec,marginTop:3,marginBottom:0}}>{filtered.length} créative{filtered.length!==1?'s':''} livrée{filtered.length!==1?'s':''}, prête{filtered.length!==1?'s':''} à lancer</p>
      </div>

      {/* ═══ Barre d'action STICKY — reste visible en scrollant, bascule selon le mode ═══
          Corrige le retour direct : "je dois remonter jusqu'en haut pour Télécharger/Supprimer". */}
      <div style={{position:'sticky',top:0,zIndex:20,background:C.bg,margin:'0 -16px',padding:'8px 16px',marginBottom:selectMode?10:0}}>
        {!selectMode ? (
          <div style={{display:'flex',alignItems:'center',gap:8}}>
            {/* Dropdown produit recherchable — remplace l'ancienne bande de pills horizontale */}
            <div ref={productDropdownRef} style={{position:'relative',flex:1,minWidth:0}}>
              <button onClick={()=>setProductDropdownOpen(o=>!o)}
                style={{display:'flex',alignItems:'center',gap:8,width:'100%',padding:'8px 12px',borderRadius:9,border:`1px solid ${selectedProduct?C.accent:C.border}`,background:selectedProduct?'rgba(91,141,239,0.08)':C.card,color:selectedProduct?C.text:C.sec,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',textAlign:'left'}}>
                {selectedProduct ? (
                  <div style={{width:20,height:20,borderRadius:5,flexShrink:0,background:products.find(p=>p.id===selectedProduct)?.photo?`url(${products.find(p=>p.id===selectedProduct).photo}) center/cover no-repeat`:'rgba(255,255,255,0.08)'}}/>
                ) : <Icon name="grid" size={13} color={C.sec}/>}
                <span style={{flex:1,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{selectedProduct ? products.find(p=>p.id===selectedProduct)?.nom : 'Tous les produits'}</span>
                <Icon name="chevron" size={13} color={C.muted}/>
              </button>
              {productDropdownOpen && (
                <div style={{position:'absolute',top:'calc(100% + 6px)',left:0,right:0,maxWidth:340,borderRadius:10,border:`1px solid ${C.borderM}`,background:C.card,boxShadow:'0 12px 32px rgba(0,0,0,0.4)',zIndex:30,overflow:'hidden'}}>
                  <div style={{padding:8,borderBottom:`1px solid ${C.border}`}}>
                    <input autoFocus value={productSearch} onChange={e=>setProductSearch(e.target.value)} placeholder="Rechercher un produit..."
                      style={{width:'100%',padding:'8px 10px',borderRadius:7,background:C.bg,border:`1px solid ${C.border}`,color:C.text,fontSize:12,fontFamily:'inherit',outline:'none'}}/>
                  </div>
                  <div style={{maxHeight:280,overflowY:'auto'}}>
                    <button onClick={()=>{setSelectedProduct(null);setActiveChip(null);setProductDropdownOpen(false);setProductSearch('');}}
                      style={{display:'flex',alignItems:'center',gap:8,width:'100%',padding:'9px 12px',border:'none',background:!selectedProduct?'rgba(91,141,239,0.08)':'transparent',color:!selectedProduct?C.text:C.sec,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',textAlign:'left'}}>
                      <Icon name="grid" size={13} color={C.sec}/> Tous les produits
                    </button>
                    {products.filter(p=>p.nom.toLowerCase().includes(productSearch.toLowerCase())).map(p => (
                      <button key={p.id} onClick={()=>{setSelectedProduct(p.id);setActiveChip(null);setProductDropdownOpen(false);setProductSearch('');}}
                        style={{display:'flex',alignItems:'center',gap:8,width:'100%',padding:'9px 12px',border:'none',background:selectedProduct===p.id?'rgba(91,141,239,0.08)':'transparent',color:selectedProduct===p.id?C.text:C.sec,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',textAlign:'left'}}>
                        <div style={{width:20,height:20,borderRadius:5,flexShrink:0,background:p.photo?`url(${p.photo}) center/cover no-repeat`:'rgba(255,255,255,0.08)'}}/>
                        <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{p.nom}</span>
                      </button>
                    ))}
                    {products.filter(p=>p.nom.toLowerCase().includes(productSearch.toLowerCase())).length===0 && (
                      <div style={{padding:'14px 12px',fontSize:11.5,color:C.muted,textAlign:'center'}}>Aucun produit trouvé</div>
                    )}
                  </div>
                </div>
              )}
            </div>
            {realCreatives.length > 0 && (
              <button onClick={() => { setSelectMode(true); setSelectedIds([]); }}
                style={{flexShrink:0,padding:'8px 14px',borderRadius:9,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.05)',color:C.sec,fontSize:11.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>
                Sélectionner
              </button>
            )}
          </div>
        ) : (
          <div style={{display:'flex',flexDirection:isMobile?'column':'row',alignItems:isMobile?'stretch':'center',justifyContent:'space-between',gap:10,padding:'10px 12px',borderRadius:9,background:C.card,border:`1px solid ${C.borderM}`,boxShadow:'0 8px 24px rgba(0,0,0,0.3)'}}>
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10}}>
              <button onClick={() => { setSelectMode(false); setSelectedIds([]); }}
                style={{display:'flex',alignItems:'center',gap:6,padding:'7px 13px',borderRadius:7,border:`1.5px solid ${C.borderM}`,background:'rgba(255,255,255,0.06)',color:C.text,fontSize:11.5,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
                <Icon name="x" size={12} color={C.text}/> Annuler
              </button>
              <button onClick={() => setSelectedIds(selectedIds.length === filtered.length ? [] : filtered.map(c=>c.id))}
                style={{fontSize:11.5,fontWeight:600,color:C.accent,background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',padding:0}}>
                {selectedIds.length === filtered.length ? 'Tout désélectionner' : 'Tout sélectionner'}
              </button>
              {isMobile && <span style={{fontSize:11.5,color:C.sec}}>{selectedIds.length} sélectionnée{selectedIds.length>1?'s':''}</span>}
            </div>
            <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
              {!isMobile && <span style={{fontSize:11.5,color:C.sec,flexShrink:0}}>{selectedIds.length} sélectionnée{selectedIds.length>1?'s':''}</span>}
              {can('download') && (<button disabled={!selectedIds.length || bulkDownloading}
                onClick={async () => {
                  setBulkDownloading(true);
                  const items = filtered.filter(c => selectedIds.includes(c.id));
                  const nb = items.length;
                  setProgressionDl({ fait: 0, total: nb });
                  await shareOrDownloadMultiple(items, isMobile, (fait, total) => setProgressionDl({ fait, total }), (cr) => (products.find(p => p.id === cr.productId) || {}).nom);
                  setProgressionDl(null);
                  setBulkDownloading(false);
                  // Retour visible demandé : sans ça, aucun moyen de savoir si le téléchargement
                  // a réellement fonctionné. Désélection automatique aussi — l'action est faite,
                  // garder les cases cochées n'a plus de sens et invite à re-cliquer par erreur.
                  notify && notify(`${nb} créative${nb>1?'s':''} téléchargée${nb>1?'s':''} avec succès`, 'brief');
                  setSelectedIds([]);
                  setSelectMode(false);
                }}
                style={{flex:isMobile?1:'none',display:'flex',alignItems:'center',justifyContent:'center',gap:6,padding:'8px 14px',borderRadius:7,border:'none',background:selectedIds.length?C.accent:'rgba(255,255,255,0.08)',color:selectedIds.length?'#fff':C.muted,fontSize:11.5,fontWeight:700,cursor:selectedIds.length?'pointer':'default',fontFamily:'inherit',whiteSpace:'nowrap'}}>
                <Icon name="download" size={13} color={selectedIds.length?'#fff':C.muted}/> {bulkDownloading ? (progressionDl ? `${progressionDl.fait} / ${progressionDl.total} téléchargées` : '…') : `Télécharger (${selectedIds.length})`}
              </button>)}
              {can('delete') && (<button disabled={!selectedIds.length || deleting}
                onClick={() => setDeleteConfirm(true)}
                style={{flex:isMobile?1:'none',display:'flex',alignItems:'center',justifyContent:'center',gap:6,padding:'8px 14px',borderRadius:7,border:`1px solid ${selectedIds.length?'rgba(229,80,80,0.3)':C.border}`,background:selectedIds.length?'rgba(229,80,80,0.08)':'rgba(255,255,255,0.04)',color:selectedIds.length?'#E55050':C.muted,fontSize:11.5,fontWeight:700,cursor:selectedIds.length?'pointer':'default',fontFamily:'inherit',whiteSpace:'nowrap'}}>
                <Icon name="x" size={13} color={selectedIds.length?'#E55050':C.muted}/> Supprimer
              </button>)}
            </div>
          </div>
        )}
      </div>

      <div style={{position:'relative',marginBottom:14,marginTop:selectMode?0:12}}>
        <div style={{position:'absolute',left:13,top:0,bottom:0,display:'flex',alignItems:'center',color:C.sec,pointerEvents:'none'}}>
          <Icon name="search" size={15}/>
        </div>
        <input
          value={query} onChange={e=>setQuery(e.target.value)}
          placeholder="Rechercher par produit, angle, lot..."
          style={{width:'100%',padding:'11px 14px 11px 38px',borderRadius:9,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:12,fontFamily:'inherit',outline:'none',transition:'border-color 0.15s'}}
          onFocus={e=>e.target.style.borderColor=C.borderM}
          onBlur={e=>e.target.style.borderColor=C.border}
        />
      </div>

      {/* Cible/Batch/Angle/Date sont combinables entre eux (comme demandé), mais chacun garde
          ses puces cachées tant qu'on n'a pas cliqué sur son bouton — reclic = referme. */}
      <div style={{display:'flex',gap:6,marginBottom:14,flexWrap:'wrap',alignItems:'center'}}>
        {[['tous','Toutes','grid'],['topPerformer','Top Performer','star']].map(([id,label,icon]) => (
          <button key={id} onClick={() => handleFilterModeClick(id)}
            style={{display:'flex',alignItems:'center',gap:6,padding:'7px 14px',borderRadius:7,border:'none',cursor:'pointer',background:filterMode===id?C.accent:'rgba(255,255,255,0.05)',color:filterMode===id?'#fff':C.sec,fontSize:12,fontWeight:600,fontFamily:'inherit',transition:'all 0.15s'}}>
            <Icon name={icon} size={13}/> {label}
          </button>
        ))}
        {filterMode==='tous' && <span style={{fontSize:10.5,fontWeight:700,letterSpacing:'0.6px',textTransform:'uppercase',color:C.muted,marginLeft:6}}>Filtrer</span>}
        {filterMode==='tous' && [
          ['Cible', 'cible', cibleSet.length, filtreCibles.size],
          ['Lot', 'batch', batchSet.length, filtreBatches.size],
          ['Angle', 'angle', angleSet.length, filtreAngles.size],
          ['Date', 'date', 1, (dateDebut||dateFin) ? 1 : 0],
        ].filter(([,,nbOptions]) => nbOptions > 0).map(([label, id, , nbActifs]) => (
          <button key={id} onClick={() => toggleSection(id)}
            style={{display:'flex',alignItems:'center',gap:6,padding:'7px 14px',borderRadius:7,border:`1px solid ${sectionsOuvertes.has(id)?C.accent:C.border}`,cursor:'pointer',background:sectionsOuvertes.has(id)?'rgba(91,141,239,0.1)':'transparent',color:sectionsOuvertes.has(id)?C.text:C.sec,fontSize:12,fontWeight:600,fontFamily:'inherit',transition:'all 0.15s'}}>
            {label}
            {nbActifs > 0 && <span style={{fontSize:10,fontWeight:700,color:C.accent,background:'rgba(91,141,239,0.15)',borderRadius:20,padding:'1px 6px'}}>{nbActifs}</span>}
          </button>
        ))}
        {filterMode==='tous' && (nbFiltresActifs > 0 || dateDebut || dateFin) && (
          <button onClick={() => { setFiltreCibles(new Set()); setFiltreBatches(new Set()); setFiltreAngles(new Set()); setDateDebut(''); setDateFin(''); setSectionsOuvertes(new Set()); }}
            style={{display:'flex',alignItems:'center',gap:5,padding:'7px 12px',borderRadius:7,border:`1px solid ${C.border}`,background:'transparent',color:C.sec,fontSize:11.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>
            <Icon name="x" size={11}/> Effacer les filtres
          </button>
        )}
      </div>

      {filterMode==='tous' && (
        <div style={{display:'flex',flexDirection:'column',gap:10,marginBottom:16}}>
          {sectionsOuvertes.has('cible') && cibleSet.length > 0 && (
            <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
              {cibleSet.map(ch => (
                <button key={ch} onClick={() => toggleFiltre(setFiltreCibles)(ch)}
                  style={{padding:'5px 14px',borderRadius:20,border:`1px solid ${filtreCibles.has(ch)?C.accent:C.border}`,cursor:'pointer',background:filtreCibles.has(ch)?'rgba(91,141,239,0.14)':'transparent',color:filtreCibles.has(ch)?C.text:C.sec,fontSize:11,fontWeight:600,fontFamily:'inherit',transition:'all 0.15s',maxWidth:280,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',display:'flex',alignItems:'center',gap:5}}
                  title={ch}>
                  {filtreCibles.has(ch) && <Icon name="check" size={10}/>}
                  {libelleCible[ch] || ch}
                </button>
              ))}
            </div>
          )}
          {sectionsOuvertes.has('batch') && batchSet.length > 0 && (
            <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
              {batchSet.map(ch => (
                <button key={ch} onClick={() => toggleFiltre(setFiltreBatches)(ch)}
                  style={{padding:'5px 14px',borderRadius:20,border:`1px solid ${filtreBatches.has(ch)?C.accent:C.border}`,cursor:'pointer',background:filtreBatches.has(ch)?'rgba(91,141,239,0.14)':'transparent',color:filtreBatches.has(ch)?C.text:C.sec,fontSize:11,fontWeight:600,fontFamily:'inherit',transition:'all 0.15s',maxWidth:280,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',display:'flex',alignItems:'center',gap:5}}
                  title={batchLabelParKey[ch]}>
                  {filtreBatches.has(ch) && <Icon name="check" size={10}/>}
                  {batchLabelParKey[ch]}
                </button>
              ))}
            </div>
          )}
          {sectionsOuvertes.has('angle') && angleSet.length > 0 && (
            <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
              {angleSet.map(ch => (
                <button key={ch} onClick={() => toggleFiltre(setFiltreAngles)(ch)}
                  style={{padding:'5px 14px',borderRadius:20,border:`1px solid ${filtreAngles.has(ch)?C.accent:C.border}`,cursor:'pointer',background:filtreAngles.has(ch)?'rgba(91,141,239,0.14)':'transparent',color:filtreAngles.has(ch)?C.text:C.sec,fontSize:11,fontWeight:600,fontFamily:'inherit',transition:'all 0.15s',maxWidth:280,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',display:'flex',alignItems:'center',gap:5}}
                  title={ch}>
                  {filtreAngles.has(ch) && <Icon name="check" size={10}/>}
                  {ch}
                </button>
              ))}
            </div>
          )}
          {sectionsOuvertes.has('date') && (
            <div style={{display:'flex',gap:10,alignItems:'center',flexWrap:'wrap'}}>
              <div style={{display:'flex',flexDirection:'column',gap:3}}>
                <span style={{fontSize:9,color:C.muted}}>Du</span>
                <input type="date" value={dateDebut} onChange={e=>setDateDebut(e.target.value)}
                  style={{padding:'6px 9px',borderRadius:7,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:11.5,fontFamily:'inherit',outline:'none'}}/>
              </div>
              <div style={{display:'flex',flexDirection:'column',gap:3}}>
                <span style={{fontSize:9,color:C.muted}}>Au</span>
                <input type="date" value={dateFin} onChange={e=>setDateFin(e.target.value)}
                  style={{padding:'6px 9px',borderRadius:7,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:11.5,fontFamily:'inherit',outline:'none'}}/>
              </div>
            </div>
          )}
        </div>
      )}

      {filterMode==='topPerformer' && selectedProduct && chips.length > 1 && (
        <div style={{position:'relative',marginBottom:14,display:'inline-block',maxWidth:'100%'}} data-testid="tp-cibles">
          <button onClick={() => setTpCiblesOuvert(o => !o)} aria-expanded={tpCiblesOuvert}
            style={{display:'flex',alignItems:'center',gap:8,padding:'7px 12px',borderRadius:9,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.04)',color:C.text,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',maxWidth:'100%'}}>
            <span style={{color:C.muted,fontWeight:600}}>Cible</span>
            <span style={{minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} data-testid="tp-cible-active">{(libelleCibleTP[cibleTP] || {}).texte || ''}</span>
            <span style={{color:C.muted,fontSize:10}}>{tpCiblesOuvert ? '▴' : '▾'}</span>
          </button>
          {tpCiblesOuvert && (
            <div style={{position:'absolute',top:'100%',left:0,marginTop:4,zIndex:20,minWidth:240,maxWidth:'min(92vw,420px)',padding:6,borderRadius:10,background:C.card,border:`1px solid ${C.borderM}`,boxShadow:'0 10px 30px rgba(0,0,0,0.45)'}}>
              {chips.filter(ch => ch !== cibleTP).map(ch => (
                <button key={ch} data-testid="tp-cible-option" onClick={() => { setActiveChip(ch); setTpCiblesOuvert(false); }}
                  style={{display:'block',width:'100%',textAlign:'left',padding:'8px 10px',borderRadius:7,border:'none',background:'transparent',color:C.sec,fontSize:12,cursor:'pointer',fontFamily:'inherit'}}>
                  {(libelleCibleTP[ch] || {}).texte || ch}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {filterMode==='topPerformer' && !selectedProduct && (
        <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:14,padding:'10px 12px',borderRadius:8,background:'rgba(255,255,255,0.04)',border:`1px solid ${C.border}`}}>
          <Icon name="grid" size={13} color={C.sec}/>
          <span style={{fontSize:11,color:C.sec}}>Choisissez d'abord un produit ci-dessus — un classement mélangeant plusieurs produits n'aurait pas de sens.</span>
        </div>
      )}

      {filterMode==='topPerformer' && selectedProduct && cibleSetTP.length > 1 && !cibleTP && (
        <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:14,padding:'10px 12px',borderRadius:8,background:'rgba(255,255,255,0.04)',border:`1px solid ${C.border}`}}>
          <Icon name="person" size={13} color={C.sec}/>
          <span style={{fontSize:11,color:C.sec}}>Ce produit a eu plusieurs cibles différentes — choisissez celle à classer ci-dessus (un angle qui marche sur une cible ne dit rien sur une autre).</span>
        </div>
      )}

      {filterMode==='topPerformer' && selectedProduct && cibleSetTP.length === 0 && (
        <div style={{padding:'28px 18px',textAlign:'center',borderRadius:12,border:`1px dashed ${C.border}`,marginBottom:14}} data-testid="tp-vide">
          <Icon name="star" size={22} color="#FFC107"/>
          <div style={{fontSize:14,fontWeight:700,color:C.text,marginTop:8}}>Aucune créative classée pour ce produit</div>
          <div style={{fontSize:12,color:C.sec,lineHeight:1.5,maxWidth:440,margin:'6px auto 0'}}>Ouvrez une créative dans « Tous » et touchez « Ajouter les données » : ventes, dépenses, jours de diffusion. Elle est classée automatiquement avec les autres créatives de la même cible.</div>
        </div>
      )}

      {aDesVideos && (
        <div style={{display:'flex',gap:6,marginBottom:10}}>
          {[['tous','Vidéos + images'],['video','Vidéos'],['image','Images']].map(([k,l]) => (
            <button key={k} onClick={()=>setFiltreFormat(k)}
              style={{padding:'6px 12px',borderRadius:20,border:`1px solid ${formatActif===k?C.accent:C.border}`,background:formatActif===k?'rgba(91,141,239,0.12)':'transparent',color:formatActif===k?C.text:C.sec,fontSize:11.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>
              {l}
            </button>
          ))}
        </div>
      )}

      <div style={{display:'grid',gridTemplateColumns:`repeat(${isMobile?3:6},1fr)`,gap:isMobile?4:6}} data-testid="grille-galerie">
        {filtered.map((c, i) => {
          const isTpMode = filterMode==='topPerformer';
          const isSelectedForSwap = selectedForSwap === c.id;
          const isJustRanked = justRanked.includes(c.id);

          return (
          <Fragment key={c.id}>
          <div className="gallery-item"
            onClick={() => {
              if (isTpMode) { if (modeAuto || filtered.length < 2) setSelected(c); else handleTapSwap(c.id); return; }
              if (selectMode) setSelectedIds(ids => ids.includes(c.id) ? ids.filter(i=>i!==c.id) : [...ids, c.id]);
              else setSelected(c);
            }}
            style={{
              aspectRatio:'4/5',borderRadius:6,overflow:'hidden',
              cursor:isTpMode?'pointer':'pointer',
              position:'relative',
              background:(c.imageUrl||c.thumbUrl||estVideo(c))?'#14161D':`linear-gradient(160deg,${c.g1||'#333'},${c.g2||'#111'})`,
              transform:isSelectedForSwap?'scale(1.06)':(selectMode&&selectedIds.includes(c.id)?'scale(0.94)':(isJustRanked?'scale(1.05)':'scale(1)')),
              transition: 'transform 0.2s cubic-bezier(0.34,1.56,0.64,1), box-shadow 0.2s',
              boxShadow: isSelectedForSwap ? `0 0 0 2px ${C.accent}, 0 6px 20px rgba(45,127,249,0.35)` : (isJustRanked ? '0 0 0 2px #FFC107' : (selectMode&&selectedIds.includes(c.id)?`0 0 0 2px ${C.accent}`:'none')),
              zIndex: isSelectedForSwap ? 5 : 1,
            }}
          >
            {/* Préfère thumbUrl (vraie miniature ~15-40 Ko générée côté serveur) à imageUrl
                (original, potentiellement 500 Ko-2 Mo) pour la grille — repli sur imageUrl pour
                les créatives livrées avant ce fix, qui n'ont pas de thumbUrl. */}
            {(c.thumbUrl || c.imageUrl) && (
              <ImageGalerie src={c.thumbUrl || c.imageUrl} alt={c.angle}
                style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover',pointerEvents:'none'}}/>
            )}
            {/* Vidéo SANS affiche : on montre la 1re image via les seules métadonnées (léger, rien de lu
                tant qu'on ne clique pas). Cadre toujours 4:5 comme les images, jamais déformé. */}
            {estVideo(c) && !c.thumbUrl && !c.imageUrl && c.videoUrl && (
              <video src={c.videoUrl + '#t=0.1'} preload="metadata" muted playsInline tabIndex={-1}
                style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover',pointerEvents:'none',background:'#14161D'}}/>
            )}
            {estVideo(c) && (
              <div style={{position:'absolute',left:6,bottom:6,width:22,height:22,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',background:'rgba(0,0,0,0.55)',backdropFilter:'blur(2px)',zIndex:2,pointerEvents:'none',color:'#fff'}}>
                <Icon name="play" size={10} color="#fff"/>
              </div>
            )}
            {selectMode && !isTpMode && (
              <div style={{position:'absolute',top:6,right:6,width:20,height:20,borderRadius:6,display:'flex',alignItems:'center',justifyContent:'center',background:selectedIds.includes(c.id)?C.accent:'rgba(0,0,0,0.45)',border:`1.5px solid ${selectedIds.includes(c.id)?C.accent:'rgba(255,255,255,0.6)'}`,backdropFilter:'blur(2px)',zIndex:2}}>
                {selectedIds.includes(c.id) && <Icon name="check" size={12} color="#fff"/>}
              </div>
            )}
            {avisStore && !isDemo && avisStore.parCreative[c.id] && <PastilleAvis avis={avisStore.parCreative[c.id]}/>}
            {!selectMode && !isTpMode && c.topPerformer && (
              <div style={{position:'absolute',top:6,right:6,width:20,height:20,borderRadius:6,display:'flex',alignItems:'center',justifyContent:'center',background:'rgba(0,0,0,0.5)',backdropFilter:'blur(2px)',zIndex:2}}>
                <Icon name="star" size={11} color="#FFC107"/>
              </div>
            )}
            {isTpMode && (
              <div style={{position:'absolute',top:6,left:6,minWidth:20,height:20,padding:'0 6px',borderRadius:6,display:'flex',alignItems:'center',justifyContent:'center',background:rangTP[c.id]===0?'#FFC107':'rgba(0,0,0,0.55)',border:rangTP[c.id]===0?'none':'1px solid rgba(255,255,255,0.25)',backdropFilter:'blur(2px)',zIndex:2}}>
                <span style={{fontSize:10,fontWeight:800,color:rangTP[c.id]===0?'#1a1a1a':'#fff'}}>#{(rangTP[c.id] ?? i)+1}</span>
              </div>
            )}
            {isTpMode && (
              <button onClick={e => { e.stopPropagation(); setSelected(c); }} aria-label="Voir et modifier les chiffres" data-testid="tp-details"
                style={{position:'absolute',top:6,right:6,width:22,height:22,borderRadius:6,border:'1px solid rgba(255,255,255,0.25)',background:'rgba(0,0,0,0.55)',color:'#fff',fontSize:11,fontWeight:800,cursor:'pointer',zIndex:4,display:'flex',alignItems:'center',justifyContent:'center',padding:0}}>i</button>
            )}
            {isTpMode && (
              <div style={{position:'absolute',left:4,bottom:34,right:4,display:'flex',gap:3,flexWrap:'wrap',zIndex:2,pointerEvents:'none'}}>
                {aDesChiffres(c)
                  ? <>
                      {c.tpStats.roas != null && <span style={{fontSize:9,fontWeight:800,color:'#1a1a1a',background:'#FFC107',borderRadius:4,padding:'1px 5px'}}>ROAS {fmtTP(c.tpStats.roas)}×</span>}
                      $1
                      {c.tpStats.achats != null && <span style={{fontSize:9,fontWeight:700,color:'#fff',background:'rgba(0,0,0,0.65)',borderRadius:4,padding:'1px 5px'}}>{fmtTP(c.tpStats.achats)} vente{c.tpStats.achats > 1 ? 's' : ''}</span>}
                    </>
                  : null}
              </div>
            )}
            {isSelectedForSwap && (
              <div style={{position:'absolute',inset:0,border:`2px solid ${C.accent}`,borderRadius:6,zIndex:3,pointerEvents:'none'}}/>
            )}
            {isJustRanked && (
              <div style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',background:'rgba(0,0,0,0.35)',zIndex:3,pointerEvents:'none'}}>
                <span style={{fontSize:11,fontWeight:800,color:'#FFC107',background:'rgba(0,0,0,0.6)',padding:'4px 10px',borderRadius:20}}>✓ Classée #{i+1}</span>
              </div>
            )}
            <div className="gallery-overlay" style={{position:'absolute',bottom:0,left:0,right:0,padding:'18px 8px 6px',background:'linear-gradient(transparent,rgba(0,0,0,0.7))',zIndex:2}}>
              <div style={{fontSize:9,color:'#fff',fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',paddingLeft:estVideo(c)?26:0}}>{c.angle}</div>
              <div style={{fontSize:8,color:'rgba(255,255,255,0.6)',paddingLeft:estVideo(c)?26:0}}>{estVideo(c)?'Vidéo · ':''}Lot {c.week.replace(/^[SB]/,'')}</div>
            </div>
          </div>
          {Array.from({length: ordreAngles.completer[c.id] || 0}).map((_, k) => <div key={'vide'+k} aria-hidden="true" style={{aspectRatio:'4/5'}}/>)}
          </Fragment>
          );
        })}
      </div>

      {filtered.length===0 && query && (
        <div style={{textAlign:'center',padding:'60px 0',color:C.sec,fontSize:12}}>Aucune créative trouvée pour cette recherche</div>
      )}

      {realCreatives.length===0 && !query && (
        <TeaserGalerie setSection={setSection}/>
      )}



      {selected && (() => {
        const idx = filtered.findIndex(x => x.id === selected.id);
        const total = filtered.length;
        const aller = (d) => { if (idx >= 0 && filtered[idx + d]) setSelected(filtered[idx + d]); };
        const video = estVideo(selected);
        const ratio = video ? 9 / 16 : 4 / 5;
        const aChiffres = aDesChiffres(selected);
        const nomProd = nomProduitParId[selected.productId] || '';
        // ux-v4 — visionneuse : en-tête et barre d'actions TOUJOURS visibles (aucun bouton sous la ligne de flottaison), média dimensionné par l'espace restant.
        const tuile = (actif, teinte) => ({minHeight:56,padding:'8px 6px',borderRadius:14,border:`1px solid ${actif?(teinte||'rgba(255,255,255,0.3)'):'rgba(255,255,255,0.12)'}`,background:actif?'rgba(255,255,255,0.1)':'rgba(255,255,255,0.05)',color:'#fff',fontSize:11,fontWeight:700,cursor:'pointer',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:5,fontFamily:'inherit',lineHeight:1.15,textAlign:'center'});
        const rond = {width:44,height:44,borderRadius:'50%',border:'1px solid rgba(255,255,255,0.16)',background:'rgba(255,255,255,0.09)',color:'#fff',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,backdropFilter:'blur(8px)',fontFamily:'inherit'};
        let x0 = null;
        return (
        <div data-testid="visionneuse" onClick={() => setSelected(null)}
          onKeyDown={e => { if (e.key === 'Escape') setSelected(null); if (e.key === 'ArrowRight') aller(1); if (e.key === 'ArrowLeft') aller(-1); }} tabIndex={-1} ref={el => { if (el && document.activeElement !== el && !el.contains(document.activeElement)) el.focus({preventScroll:true}); }}
          onTouchStart={e => { x0 = e.touches[0].clientX; }}
          onTouchEnd={e => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 60) aller(dx < 0 ? 1 : -1); }}
          style={{position:'fixed',inset:0,zIndex:100000,outline:'none',background:'radial-gradient(ellipse at 50% 20%, #1D2640, #040508 72%)',display:'flex',flexDirection:'column',height:'100dvh',maxHeight:'100dvh',overflow:'hidden'}}>
          {/* En-tête : position, titre, FERMER (toujours à portée du pouce) */}
          <div onClick={e => e.stopPropagation()} style={{flexShrink:0,display:'flex',alignItems:'center',gap:10,padding:`calc(10px + env(safe-area-inset-top, 0px)) ${isMobile?12:24}px 8px`}}>
            <span style={{fontSize:12,fontWeight:700,color:'#fff',padding:'7px 12px',borderRadius:20,background:'rgba(255,255,255,0.09)',border:'1px solid rgba(255,255,255,0.12)',fontFamily:"'DM Mono',monospace",flexShrink:0}}>{idx >= 0 ? idx + 1 : '–'} / {total}</span>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:13.5,fontWeight:800,color:'#fff',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',letterSpacing:-0.1}}>{selected.angle}</div>
              <div style={{fontSize:11,color:'rgba(255,255,255,0.55)',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{video ? 'Vidéo' : 'Image'} · Lot {selected.week.replace(/^[SB]/,'')}{nomProd ? ` · ${nomProd}` : ''}</div>
            </div>
            <button onClick={() => setSelected(null)} aria-label="Fermer" data-testid="visionneuse-fermer" style={{...rond,width:46,height:46,background:'rgba(255,255,255,0.16)'}}>
              <Icon name="x" size={18} color="#fff"/>
            </button>
          </div>

          {/* Média : prend tout l'espace restant, toujours entier (jamais coupé, jamais plus grand que l'écran) */}
          <div style={{flex:'1 1 0',minHeight:0,position:'relative',containerType:'size',display:'flex',alignItems:'center',justifyContent:'center',padding:isMobile?'0 12px':'0 90px'}}>
            <button onClick={e => { e.stopPropagation(); aller(-1); }} aria-label="Précédente" disabled={idx <= 0} style={{...rond,position:'absolute',left:isMobile?6:24,top:'50%',transform:'translateY(-50%)',zIndex:2,opacity:idx>0?1:0.25,width:isMobile?38:48,height:isMobile?38:48}}><span style={{fontSize:22,lineHeight:1,transform:'translateX(-1px)'}}>‹</span></button>
            <button onClick={e => { e.stopPropagation(); aller(1); }} aria-label="Suivante" disabled={idx < 0 || idx >= total - 1} style={{...rond,position:'absolute',right:isMobile?6:24,top:'50%',transform:'translateY(-50%)',zIndex:2,opacity:(idx>=0&&idx<total-1)?1:0.25,width:isMobile?38:48,height:isMobile?38:48}}><span style={{fontSize:22,lineHeight:1,transform:'translateX(1px)'}}>›</span></button>
            <div onClick={e => e.stopPropagation()} style={{width:`min(100cqw, calc(100cqh * ${ratio}))`,borderRadius:16,overflow:'hidden',background:'#0B0D12',boxShadow:'0 30px 90px rgba(0,0,0,0.65), 0 0 0 1px rgba(255,255,255,0.08)'}}>
              {video
                ? <LecteurVideo c={selected}/>
                : <div key={selected.id} style={{aspectRatio:'4/5',position:'relative',background:`linear-gradient(160deg,${selected.g1||'#222'},${selected.g2||'#0B0D12'})`}}>
                    {(selected.imageUrl || selected.thumbUrl) && <ImageGalerie src={selected.imageUrl || selected.thumbUrl} alt={selected.angle} style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover'}}/>}
                  </div>}
            </div>
          </div>

          {/* Barre d'actions : icônes d'abord, texte court dessous ; défile si besoin, jamais coupée */}
          <div onClick={e => e.stopPropagation()} style={{flexShrink:0,maxHeight:isMobile?'38dvh':'34dvh',overflowY:'auto',padding:`10px ${isMobile?12:24}px calc(12px + env(safe-area-inset-bottom, 0px))`,display:'flex',flexDirection:'column',gap:8,width:'100%',maxWidth:560,margin:'0 auto',boxSizing:'border-box'}}>
            {filterMode==='topPerformer' && scoresTP[selected.id] && scoresTP[selected.id].chiffre && groupeTP.length > 1 && (
              <div data-testid="viewer-rang" style={{fontSize:12,color:C.sec,lineHeight:1.5}}>
                <b style={{color:'#FFC107'}}>Classée n°{groupeTP.findIndex(x => x.id === selected.id) + 1} sur {groupeTP.length}</b>
                {scoresTP[selected.id].comparable ? <> · indice {scoresTP[selected.id].indice} <span style={{color:C.muted}}>(100 = moyenne de la cible)</span></> : null}
              </div>
            )}
            {selected.topPerformer && aChiffres && (
              <div style={{display:'flex',gap:6,flexWrap:'wrap'}} data-testid="viewer-chiffres">
                {TP_CHAMPS.filter(ch => selected.tpStats[ch.k] != null).map(ch => (
                  <span key={ch.k} style={{fontSize:11,fontWeight:700,color:'#FFC107',background:'rgba(255,193,7,0.12)',border:'1px solid rgba(255,193,7,0.3)',borderRadius:8,padding:'3px 9px'}}>{ch.label} {fmtTP(selected.tpStats[ch.k])}{ch.unite ? (ch.unite==='j' ? ' j' : ch.unite) : ''}</span>
                ))}
              </div>
            )}
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(84px, 1fr))',gap:8}}>
              {can('download') && (
                <button onClick={() => shareOrDownloadImage(urlFichierCreative(selected), nomFichierCreative(selected, (products.find(p => p.id === selected.productId) || {}).nom), isMobile)} style={{...tuile(true,'rgba(91,141,239,0.7)'),background:'linear-gradient(160deg,rgba(91,141,239,0.38),rgba(31,182,255,0.18))'}} aria-label="Télécharger">
                  <Icon name="download" size={19} color="#fff"/>Télécharger
                </button>
              )}
              <button onClick={() => ouvrirFormTP(selected)} data-testid="btn-top-performer" aria-label="Données de la créative"
                style={{...tuile(aChiffres,'rgba(255,193,7,0.55)'),color:aChiffres?'#FFC107':'#fff'}}>
                <Icon name="chart" size={19} color={aChiffres?'#FFC107':'#fff'}/>{aChiffres ? 'Mes résultats' : 'Ajouter résultats'}
              </button>
              {avisStore && !isDemo && <BoutonAvis compact existing={avisStore.parCreative[selected.id]} onClick={() => setAvisOuvert(selected)}/>}
              {video && !isDemo && <BoutonRectif creative={selected} tuile={tuile} notify={(m) => notify && notify(m, 'success')} getToken={async () => { const ss = await sbAuth.refreshSession(); return ss?.access_token || null; }}/>}
              {accesGrowth() && (
                <button onClick={() => { window.__copiesFocus = { productId: selected.productId, angle: selected.angle, week: selected.week, ticket: ticketDeCreative(selected) }; setSelected(null); setSection && setSection('copies'); }} style={tuile(false)} aria-label="Voir le texte de cet angle">
                  <Icon name="document" size={19} color="#9DBBFF"/>Texte de l'angle
                </button>
              )}
            </div>
            {/* reprise-angle-v1 — refaire dans ce style : même angle, textes et scènes nouveaux (ouvre la demande de production) */}
            {onRefaire && !isDemo && selected.ct && products.some(p => p.id === selected.productId) && (
              <button onClick={() => { const pr = products.find(p => p.id === selected.productId); setSelected(null); onRefaire(pr, selected); }} data-testid="btn-refaire"
                style={{height:46,borderRadius:13,border:'1px solid rgba(91,141,239,0.55)',background:'linear-gradient(135deg,rgba(91,141,239,0.3),rgba(31,182,255,0.14))',color:'#fff',fontSize:13,fontWeight:700,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',gap:8,fontFamily:'inherit',flexShrink:0}} aria-label="Nouvelle production sur cet angle">
                <Icon name="sparkle" size={16} color="#8FB3FF"/>Nouvelle production sur cet angle
              </button>
            )}
          </div>
        </div>
        );
      })()}
      {tpForm && <FormulaireTopPerformer form={tpForm} setForm={setTpForm} onSave={enregistrerTP} onRemove={retirerTP} busy={togglingTopPerformer} isMobile={isMobile}/>}
      {avisOuvert && avisStore && <AvisCreativeModal creative={avisOuvert} produitNom={nomProduitParId[avisOuvert.productId] || ''} existing={avisStore.parCreative[avisOuvert.id]} isMobile={isMobile} onSave={avisStore.enregistrer} onRetirer={avisStore.retirer} onClose={() => setAvisOuvert(null)}/>}
      {deleteConfirm && (
        <ConfirmModal
          title="Supprimer ces créatives ?"
          message={`${selectedIds.length} créative${selectedIds.length>1?'s':''} ${selectedIds.length>1?'seront supprimées':'sera supprimée'} définitivement de votre galerie. Cette action est irréversible.`}
          confirmLabel={deleting ? 'Suppression…' : 'Supprimer'} cancelLabel="Annuler" danger={true}
          onCancel={()=>!deleting && setDeleteConfirm(false)}
          onConfirm={confirmDeleteSelected}
        />
      )}
    </div>
  );
};

// ── Angle gagnant ACTUEL d'un produit, POUR UNE CIBLE PRÉCISE — même logique que
// /products/:id/renewal-context côté serveur (celle qui alimente l'Analyste), répliquée ici
// pour un badge instantané sans appel réseau. LES DEUX DOIVENT RESTER STRICTEMENT IDENTIQUES —
// sinon le badge affiché au client contredirait l'angle réellement transmis à l'Analyste.
//
// SCOPÉ PAR CIBLE, PAS SEULEMENT PAR PRODUIT : un angle marketing joue sur les émotions d'UNE
// cible précise — un angle gagnant pour "mères actives 35-45 ans" n'a aucune raison de
// fonctionner pour "étudiants 18-22 ans" même sur le même produit. Mélanger les cibles
// fausserait le signal. `cible` doit correspondre exactement au champ `cible` des livraisons
// (voir deliveries[].cible côté serveur) — pas de correspondance floue.
//
// Score combiné, pas un simple "dernier marqué gagne" : pour chaque créative marquée Top
// Performer, on ajoute à son angle un poids de fraîcheur (position du batch DE CETTE CIBLE —
// plus récent = poids plus fort). Un angle avec PLUSIEURS marquages, même un peu plus anciens,
// peut donc l'emporter sur un marquage unique très récent : ni le volume ni la fraîcheur seule
// ne dominent, les deux se combinent dans UN seul score par angle.
// Première apparition chronologique d'un nom d'angle donné, dans les livraisons DE CETTE
// CIBLE — sert à afficher "repris depuis B3" à côté du badge Top Performer, sans rien stocker
// de nouveau côté serveur : purement dérivé des livraisons déjà là.
function getBatchOrigineAngle(product, cible, nomAngle) {
  if (!nomAngle) return null;
  const deliveries = (product?.deliveries || []).filter(d => ((d.cible_signature || d.cible) || null) === (cible || null));
  const premiereApparition = deliveries.find(d => (d.angles || []).some(a => a.nom === nomAngle));
  return premiereApparition?.semaine || null;
}

function getAngleGagnantActuel(product, cible) {
  // Comparaison alignée sur cible_signature (stable, sans le prénom généré par l'IA) quand
  // disponible — voir buildCiblesDepuisDeliveries pour le même correctif appliqué au
  // regroupement d'affichage. Repli sur l'ancien texte pour les commandes déjà en base.
  const deliveries = (product?.deliveries || []).filter(d => ((d.cible_signature || d.cible) || null) === (cible || null));
  const creativesTopPerformer = (product?.creatives || []).filter(c => c.topPerformer);
  if (!creativesTopPerformer.length || !deliveries.length) return null;

  const scores = {}; // nom d'angle -> score cumulé
  // Score chiffré (ROAS, CPA, dépenses…) comparé aux autres créatives de LA MÊME cible ; sans chiffres : rang manuel.
  const semainesCible = new Set(deliveries.map(d => d.semaine));
  const scoresTP = scoresTopPerformer(creativesTopPerformer.filter(c => semainesCible.has(c.week)));
  deliveries.forEach((d, i) => {
    const poidsRecence = i + 1; // livraison la plus ancienne DE CETTE CIBLE = 1, chaque suivante pèse plus
    creativesTopPerformer.filter(c => c.week === d.semaine).forEach(c => {
      // Rang manuel (drag-and-drop client) — 3e métrique, en plus de fraîcheur et volume.
      // Rang 1 = ×2, rang 2 = ×1.5, rang 3 = ×1.33... décroît vers 1 (neutre) pour les rangs
      // élevés ou les créatives non classées. Volontairement pas dominant à lui seul : c'est
      // un avis client, précieux mais pas aussi fiable qu'une vraie donnée de performance
      // (spend, ventes) — voir note dans COMPETENCE_ANALYSTE.md.
      const rankMultiplier = multiplicateurTP(c, scoresTP);
      if (!c.angle) return;
      scores[c.angle] = (scores[c.angle] || 0) + poidsRecence * rankMultiplier;
    });
  });

  const entries = Object.entries(scores);
  if (!entries.length) return null;
  entries.sort((a, b) => b[1] - a[1]);
  return entries[0][0];
}

// ── Carte d'un angle dans Ad Copies : aperçu de la pub + les 5 titres + le texte principal.
// Meta n'a que deux champs à remplir côté texte : « Titre » et « Texte principal ». Chaque angle a 5 titres
// et 1 texte, et 3 visuels (statique · vidéo · statique) qui s'affichent dans l'aperçu.
// Nom montré au client final dans les aperçus : la marque / boutique si elle est renseignée, sinon le nom du produit.
const nomAffiche = (p) => ((p && p.marque) || '').trim() || (p && p.nom) || '';

const CarteAngleCopies = ({ angle, delivery, produit, estGagnant, repriseDe, copied, copy, dejaCopie, isMobile, refEl, numero }) => {
  const [iTitre, setITitre] = useState(0);
  const [iVisuel, setIVisuel] = useState(0);
  const [texteOuvert, setTexteOuvert] = useState(false);
  const visuels = useMemo(() => {
    const doAngle = (produit.creatives || []).filter(c => c.angle === angle.nom && ticketDeCreative(c) === (delivery.ticketId || ticketDeCreative(c)));
    return ordonnerParAngle(doAngle).plat.slice(0, 3);
  }, [produit.creatives, angle.nom, delivery.ticketId]);
  const titres = angle.hooks || [];
  const titre = titres[iTitre] || titres[0] || '';
  const visuel = visuels[iVisuel] || visuels[0] || null;
  const affiche = visuel ? (visuel.thumbUrl || visuel.imageUrl) : (produit.photo || null);
  const cleTitre = (i) => `h-${delivery.semaine}-${angle.numero}-${i}`;
  const cleTexte = `body-${delivery.semaine}-${angle.numero}`;
  const bouton = (actif) => ({flexShrink:0,height:30,padding:'0 10px',borderRadius:8,border:`1px solid ${actif?'rgba(91,141,239,0.5)':C.border}`,background:actif?C.accentS:'rgba(255,255,255,0.05)',color:actif?C.accent:C.sec,display:'flex',alignItems:'center',gap:5,fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:'inherit'});
  return (
    <div ref={refEl} data-testid="carte-angle" style={{position:'relative',overflow:'hidden',scrollMarginTop:70,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',border:`1px solid ${estGagnant?'rgba(234,179,8,0.35)':C.border}`,borderRadius:18,padding:isMobile?'18px 16px':'24px'}}>
      <div style={{position:'absolute',top:-18,right:10,fontSize:96,fontWeight:900,color:'rgba(255,255,255,0.025)',lineHeight:1,fontFamily:"'DM Mono',monospace",pointerEvents:'none'}}>{String(angle.numero).padStart(2,'0')}</div>
      <div style={{position:'relative'}}>
        <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:6,flexWrap:'wrap'}}>
          <div style={{fontSize:9.5,color:C.accent,fontWeight:700,letterSpacing:'1.5px',textTransform:'uppercase'}}>Angle {angle.numero}</div>
          {estGagnant && <span className="tp-badge">⚡ Angle Top Performer actuel</span>}
          {repriseDe && <span style={{fontSize:9.5,color:C.muted,fontWeight:600}}>🏆 Repris depuis le lot {repriseDe}</span>}
        </div>
        <div style={{fontSize:17,fontWeight:800,color:C.text,marginBottom:20}}>{angle.nom}</div>

        <div style={{display:'grid',gridTemplateColumns:isMobile?'minmax(0,1fr)':'minmax(0,330px) minmax(0,1fr)',gap:isMobile?22:30,alignItems:'start'}}>
          {/* Aperçu de la pub */}
          <div>
            <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:8}}>Aperçu de votre pub</div>
            <div style={{borderRadius:14,overflow:'hidden',background:'#1C1D21',border:'1px solid rgba(255,255,255,0.08)',boxShadow:'0 14px 40px rgba(0,0,0,0.35)'}} data-testid="apercu-pub">
              <div style={{display:'flex',alignItems:'center',gap:9,padding:'11px 12px 8px'}}>
                <div style={{width:34,height:34,borderRadius:'50%',background:(produit.logo||produit.photo)?`#fff url("${produit.logo||produit.photo}") center/${produit.logo?'contain':'cover'} no-repeat`:'linear-gradient(135deg,#5B8DEF,#1FB6FF)',display:'flex',alignItems:'center',justifyContent:'center',fontSize:13,fontWeight:800,color:'#fff',flexShrink:0}}>{!(produit.logo||produit.photo) && (nomAffiche(produit)||'?').slice(0,1).toUpperCase()}</div>
                <div style={{minWidth:0}}>
                  <div style={{fontSize:12.5,fontWeight:700,color:'#E4E6EB',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}} data-testid="apercu-nom">{nomAffiche(produit)}</div>
                  <div style={{fontSize:10.5,color:'#9A9DA3'}}>Sponsorisé</div>
                </div>
              </div>
              <div style={{padding:'0 12px 9px',fontSize:12,color:'#E4E6EB',lineHeight:1.45,whiteSpace:'pre-wrap',...(texteOuvert?{}:{display:'-webkit-box',WebkitLineClamp:3,WebkitBoxOrient:'vertical',overflow:'hidden'})}}>{angle.description}</div>
              {!texteOuvert && <button onClick={()=>setTexteOuvert(true)} style={{background:'none',border:'none',color:'#8FB4FF',fontSize:11.5,fontWeight:600,padding:'0 12px 9px',cursor:'pointer',fontFamily:'inherit'}}>… Voir plus</button>}
              <div style={{position:'relative',aspectRatio:'4/5',background:affiche?`#101114 url(${affiche}) center/cover no-repeat`:'linear-gradient(160deg,#1c2030,#101114)'}}>
                {visuel && estVideo(visuel) && (
                  <div style={{position:'absolute',left:'50%',top:'50%',transform:'translate(-50%,-50%)',width:48,height:48,borderRadius:'50%',background:'rgba(0,0,0,0.5)',border:'1px solid rgba(255,255,255,0.4)',display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name="play" size={18} color="#fff"/></div>
                )}
              </div>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,padding:'10px 12px',background:'#25272C'}}>
                <div style={{minWidth:0,fontSize:12.5,fontWeight:700,color:'#E4E6EB',lineHeight:1.3,display:'-webkit-box',WebkitLineClamp:2,WebkitBoxOrient:'vertical',overflow:'hidden'}} data-testid="apercu-titre">{titre}</div>
                <div style={{flexShrink:0,padding:'7px 12px',borderRadius:7,background:'#3A3B40',color:'#E4E6EB',fontSize:11.5,fontWeight:700}}>En savoir plus</div>
              </div>
            </div>
            {visuels.length > 0 && (
              <div style={{display:'flex',gap:8,marginTop:10}} data-testid="visuels-angle">
                {visuels.map((v, i) => (
                  <button key={v.id} onClick={()=>setIVisuel(i)} aria-label={estVideo(v)?'Voir la vidéo dans l’aperçu':'Voir l’image dans l’aperçu'}
                    style={{position:'relative',flex:1,aspectRatio:'4/5',borderRadius:9,overflow:'hidden',padding:0,cursor:'pointer',border:`2px solid ${i===iVisuel?C.accent:'transparent'}`,background:'#14161D',opacity:i===iVisuel?1:0.7}}>
                    {(v.thumbUrl || v.imageUrl) && <img src={v.thumbUrl || v.imageUrl} alt="" draggable={false} style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover'}}/>}
                    {estVideo(v) && <div style={{position:'absolute',left:5,bottom:5,width:18,height:18,borderRadius:'50%',background:'rgba(0,0,0,0.6)',display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name="play" size={8} color="#fff"/></div>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Les deux champs Meta */}
          <div style={{minWidth:0}}>
            <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase',marginBottom:4}}>Titre · {titres.length} propositions</div>
            <div style={{fontSize:11,color:C.muted,marginBottom:6}}>Touchez un titre pour le voir dans l'aperçu.</div>
            {titres.map((t, i) => (
              <div key={i} onClick={()=>setITitre(i)} data-testid="titre-option"
                style={{display:'flex',alignItems:'center',gap:10,padding:'10px 10px',margin:'0 -10px',borderRadius:10,cursor:'pointer',background:i===iTitre?'rgba(91,141,239,0.10)':'transparent',borderBottom:i<titres.length-1?'1px solid rgba(255,255,255,0.05)':'none'}}>
                <span style={{fontSize:10,color:i===iTitre?C.accent:C.muted,fontFamily:"'DM Mono',monospace",flexShrink:0,width:14}}>{i+1}</span>
                <span style={{flex:1,fontSize:12.5,color:C.text,lineHeight:1.5}}>{t}</span>
                {dejaCopie.has(cleTitre(i)) && copied!==cleTitre(i) && <span title="Déjà copié" style={{fontSize:9.5,color:C.muted,flexShrink:0}}>déjà copié</span>}
                <button onClick={e=>{e.stopPropagation(); copy(t, cleTitre(i));}} style={{...bouton(copied===cleTitre(i)),...(isMobile?{width:38,height:36,padding:0,justifyContent:'center',borderRadius:10}:{})}} aria-label="Copier ce titre">
                  <Icon name={copied===cleTitre(i)?'check':'copy'} size={isMobile?15:12}/>{!isMobile && (copied===cleTitre(i)?'Copié':'Copier')}
                </button>
              </div>
            ))}

            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',margin:'22px 0 10px'}}>
              <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1.2px',textTransform:'uppercase'}}>Texte principal</div>
              <button onClick={()=>copy(angle.description, cleTexte)} style={bouton(copied===cleTexte)} aria-label="Copier le texte principal">
                {copied===cleTexte ? <><Icon name="check" size={12}/> Copié</> : <><Icon name="document" size={12}/> Copier le texte</>}
              </button>
            </div>
            <div style={{borderLeft:`2px solid ${C.accent}`,paddingLeft:14}}>
              <pre style={{fontSize:12.5,color:C.sec,lineHeight:1.7,whiteSpace:'pre-wrap',fontFamily:'inherit',margin:0}}>{angle.description}</pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const Copies = ({products, setSection}) => {
  const isMobile = useIsMobile();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [copied, setCopied] = useState(null);
  const angleRefs = useRef({});
  // Filtres cible/angle une fois un produit sélectionné — isolent les angles correspondants
  // au lieu de juste y faire défiler (retour direct : "il faut que l'ad copy remonte, pas
  // que je descende vers lui").
  const [cibleFilter, setCibleFilter] = useState(null);
  const [batchFilterCopies, setBatchFilterCopies] = useState(null);
  const [angleQuery, setAngleQuery] = useState('');

  // Mémoire locale (cet appareil) de ce qui a déjà été copié, pour s'y retrouver quand on monte plusieurs pubs.
  const [dejaCopie, setDejaCopie] = useState(() => { try { return new Set(JSON.parse(localStorage.getItem('adstack_copies_faites') || '[]')); } catch(e) { return new Set(); } });
  const copy = (text, id) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(id); setTimeout(() => setCopied(null), 2200);
      setDejaCopie(prev => { const n = new Set(prev); n.add(id); try { localStorage.setItem('adstack_copies_faites', JSON.stringify([...n].slice(-400))); } catch(e) {} return n; });
    });
  };
  // Arrivée depuis la visionneuse de la galerie (« Voir le texte de cet angle ») : on ouvre le bon produit, le bon lot, et on descend à l'angle.
  useEffect(() => {
    const f = window.__copiesFocus; if (!f) return;
    window.__copiesFocus = null;
    const prod = products.find(p => p.id === f.productId); if (!prod) return;
    const liv = (prod.deliveries || []).find(d => (f.ticket && d.ticketId === f.ticket) || d.semaine === f.week);
    const ang = liv && liv.angles.find(a => a.nom === f.angle);
    setSelected(prod); if (liv) setBatchFilterCopies(liv.semaine);
    if (liv && ang) setTimeout(() => angleRefs.current[`${liv.semaine}-${ang.numero}`]?.scrollIntoView({behavior:'smooth', block:'start'}), 450);
  }, []);

  const allAngles = selected
    ? (selected.deliveries || []).flatMap(d => d.angles.map(a => ({...a, semaine:d.semaine, date:d.date, cible:d.cible, idUnique:`${d.semaine}-${a.numero}`})))
    : [];
  // Un produit peut avoir eu plusieurs cibles différentes dans le temps — l'angle gagnant
  // doit être calculé PAR CIBLE, jamais un seul gagnant "global" mélangeant tout. On construit
  // donc une correspondance cible → angle gagnant, calculée une fois par cible distincte
  // présente dans les angles de ce produit.
  // Cause profonde corrigée (la même cible apparaît listée plusieurs fois — un batch = une
  // entrée distincte au lieu d'un seul regroupement) : comparaisons faites sur le texte affiché
  // (cible), qui inclut le prénom généré par l'IA, susceptible de varier légèrement même pour
  // la même cible logique. Tout ce qui suit compare maintenant sur cible_signature (stable)
  // quand disponible, avec repli sur l'ancien texte pour les commandes déjà en base. Le
  // libellé affiché (avec le prénom) reste séparé, uniquement pour l'affichage.
  const cibleSig = (x) => (x?.cible_signature || x?.cible || null);
  const cibleSetPourGagnant = selected ? [...new Set((selected.deliveries||[]).map(cibleSig))] : [];
  const angleGagnantParCible = {};
  cibleSetPourGagnant.forEach(cible => { angleGagnantParCible[cible] = getAngleGagnantActuel(selected, cible); });
  const cibleSetCopies = [...new Map(allAngles.map(a => [cibleSig(a), a.cible])).entries()].filter(([k]) => k);
  const batchSetCopies = [...new Set(allAngles.map(a => a.semaine).filter(Boolean))];

  const filtered = products.filter(p => p.nom.toLowerCase().includes(query.toLowerCase()));

  const pick = (p) => { setSelected(p); setQuery(''); setCibleFilter(null); setAngleQuery(''); };

  const scrollTo = (num) => { angleRefs.current[num]?.scrollIntoView({behavior:'smooth', block:'start'}); };

  return (
    <div>
      <style>{`
        @keyframes tpGlow { 0%,100%{box-shadow:0 0 0 1px rgba(234,179,8,0.4), 0 0 12px rgba(234,179,8,0.35);} 50%{box-shadow:0 0 0 1px rgba(234,179,8,0.7), 0 0 22px rgba(234,179,8,0.65);} }
        .tp-badge{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:20px;background:rgba(234,179,8,0.14);border:1px solid rgba(234,179,8,0.4);color:#EAB308;font-size:9.5px;font-weight:800;letter-spacing:.3px;white-space:nowrap;animation:tpGlow 2.4s ease-in-out infinite;flex-shrink:0;}
      `}</style>
      <div style={{marginBottom:18}}>
        <h1 style={{fontSize:20,fontWeight:700,color:C.text,margin:0,display:'flex',alignItems:'center',gap:10}}><TuileTitre icon="document"/>Ad Copies</h1>
        <p style={{fontSize:13,color:C.sec,marginTop:3,marginBottom:0}}>Titres et textes classés par angle · Copiez directement dans Meta Ads Manager</p>
      </div>

      {!selected ? (
        <>
          {/* Search */}
          <div style={{position:'relative',maxWidth:480,marginBottom:20}}>
            <div style={{position:'absolute',left:13,top:0,bottom:0,display:'flex',alignItems:'center',pointerEvents:'none'}}>
              <Icon name="search" size={15} color={C.sec}/>
            </div>
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Rechercher un produit..."
              style={{width:'100%',padding:'12px 14px 12px 38px',borderRadius:9,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:13,fontFamily:'inherit',outline:'none',transition:'border-color 0.15s'}}
            />
          </div>

          {/* Product card grid */}
          {products.length === 0
            ? <TeaserCopies setSection={setSection}/>
            : filtered.length === 0 && query
            ? <div style={{textAlign:'center',padding:'32px 0'}}>
                <Icon name="search" size={26} color={C.muted}/>
                <div style={{fontSize:12,color:C.sec,marginTop:10}}>Aucun résultat pour "{query}"</div>
              </div>
            : <div style={{display:'grid',gridTemplateColumns:isMobile?'minmax(0,1fr)':'repeat(2,minmax(0,1fr))',gap:10}}>
                {filtered.map(p => {
                  const total = (p.deliveries||[]).reduce((n,d)=>n+d.angles.length,0);
                  return (
                    <button key={p.id} onClick={()=>pick(p)}
                      style={{position:'relative',overflow:'hidden',display:'flex',alignItems:'center',gap:14,padding:'14px 16px',borderRadius:12,border:`1px solid ${C.border}`,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',cursor:'pointer',textAlign:'left',fontFamily:'inherit',transition:'all 0.2s',width:'100%'}}
                      onMouseEnter={e=>{e.currentTarget.style.borderColor='rgba(45,127,249,0.35)';e.currentTarget.style.boxShadow='0 8px 24px rgba(45,127,249,0.1)';}}
                      onMouseLeave={e=>{e.currentTarget.style.borderColor=C.border;e.currentTarget.style.boxShadow='none';}}
                    >
                      <div style={{width:48,height:48,borderRadius:10,flexShrink:0,background:p.photo?`url(${p.photo}) center/cover no-repeat`:'rgba(255,255,255,0.06)',display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden'}}>
                        {!p.photo && <Icon name="box" size={20} color={C.sec}/>}
                      </div>
                      <div style={{flex:1,overflow:'hidden'}}>
                        <div style={{fontSize:13,fontWeight:700,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{p.nom}</div>
                        <div style={{display:'flex',alignItems:'center',gap:6,marginTop:4}}>
                          <span style={{width:5,height:5,borderRadius:'50%',background:total>0?'#22C55E':C.muted,flexShrink:0}}/>
                          <span style={{fontSize:11,color:C.sec}}>{p.pays||'—'} · {total>0 ? `${total} angle${total!==1?'s':''} livré${total!==1?'s':''}` : 'En attente'}</span>
                        </div>
                      </div>
                      {total>0 && (
                        <div style={{textAlign:'center',flexShrink:0}}>
                          <div style={{fontFamily:"'DM Mono',monospace",fontSize:17,fontWeight:800,color:C.accent,lineHeight:1}}>{total}</div>
                          <div style={{fontSize:8.5,color:C.muted,textTransform:'uppercase',letterSpacing:'0.4px',marginTop:2}}>angles</div>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
          }
        </>
      ) : (
        <div>
          <BoutonRetour onClick={() => setSelected(null)} libelle="Retour aux produits"/>
          {/* Product banner */}
          <div style={{display:'flex',alignItems:'center',gap:14,padding:'14px 16px',borderRadius:10,background:'rgba(45,127,249,0.10)',border:'1px solid rgba(45,127,249,0.28)',marginBottom:20}}>
            <div style={{width:48,height:48,borderRadius:8,flexShrink:0,background:selected.photo?`url(${selected.photo}) center/cover`:'rgba(255,255,255,0.06)',border:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden'}}>
              {!selected.photo && <Icon name="box" size={20} color={C.sec}/>}
            </div>
            <div style={{flex:1,overflow:'hidden'}}>
              <div style={{fontSize:14,fontWeight:700,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{selected.nom}</div>
              <div style={{fontSize:11,color:C.sec,marginTop:2,display:'flex',gap:8,flexWrap:'wrap'}}>
                <span>{selected.pricing}</span><span>·</span>
                <span>{selected.pays||'—'}</span><span>·</span>
                <span>{allAngles.length} angle{allAngles.length!==1?'s':''} livré{allAngles.length!==1?'s':''}</span>
              </div>
            </div>
            <button onClick={()=>setSelected(null)}
              style={{width:30,height:30,borderRadius:7,border:'none',background:'rgba(255,255,255,0.10)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,transition:'background 0.15s'}}
              onMouseEnter={e=>e.currentTarget.style.background='rgba(255,255,255,0.1)'}
              onMouseLeave={e=>e.currentTarget.style.background='rgba(255,255,255,0.05)'}
            ><Icon name="x" size={13}/></button>
          </div>

          {allAngles.length === 0 ? (
            <div style={{textAlign:'center',padding:'40px',color:C.sec}}>
              <Icon name="clock" size={28} color={C.muted}/>
              <div style={{fontSize:13,fontWeight:600,color:C.text,marginTop:12}}>Aucun Ad Copy livré pour le moment</div>
              <div style={{fontSize:11,marginTop:6}}>Dès que votre agence aura livré vos copies, elles apparaîtront ici</div>
            </div>
          ) : (
            <>
              {/* Barre de filtres STICKY — recherche + cible + angle. Cliquer un filtre isole
                  les angles correspondants (les autres disparaissent) au lieu d'y faire
                  défiler — retour direct pris en compte. */}
              {/* Barre de recherche seule STICKY — cause profonde corrigée (tout le bloc
                  recherche+cible+batch+angles restait collé en haut, mangeant énormément
                  d'espace visible pendant le défilement) : seule la recherche reste collante
                  maintenant, le reste défile normalement comme demandé. */}
              <div style={{position:'sticky',top:0,zIndex:20,background:C.bg,margin:'0 -16px',padding:'10px 16px',borderBottom:`1px solid ${C.border}`}}>
                <div style={{position:'relative'}}>
                  <div style={{position:'absolute',left:11,top:0,bottom:0,display:'flex',alignItems:'center',color:C.sec,pointerEvents:'none'}}>
                    <Icon name="search" size={13}/>
                  </div>
                  <input value={angleQuery} onChange={e=>setAngleQuery(e.target.value)} placeholder="Rechercher un angle, un titre..."
                    style={{width:'100%',padding:'8px 12px 8px 32px',borderRadius:8,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:11.5,fontFamily:'inherit',outline:'none'}}/>
                </div>
              </div>
              <div style={{margin:'10px -16px 18px',padding:'0 16px'}}>
                {cibleSetCopies.length > 1 && (
                  <div style={{marginBottom:10}}>
                    <div style={{fontSize:9,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:.6,marginBottom:6}}>Cible</div>
                    <div style={{display:'flex',gap:7,flexWrap:'wrap'}}>
                      <button onClick={()=>setCibleFilter(null)} style={{padding:'8px 16px',borderRadius:20,border:`1.5px solid ${!cibleFilter?C.accent:C.border}`,background:!cibleFilter?'rgba(91,141,239,0.12)':'transparent',color:!cibleFilter?C.text:C.sec,fontSize:13,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>Toutes</button>
                      {cibleSetCopies.map(([sig, label], iC) => (
                        <button key={sig} onClick={()=>setCibleFilter(cibleFilter===sig?null:sig)} title={label}
                          style={{padding:'8px 16px',borderRadius:20,border:`1.5px solid ${cibleFilter===sig?C.accent:C.border}`,background:cibleFilter===sig?'rgba(91,141,239,0.12)':'transparent',color:cibleFilter===sig?C.text:C.sec,fontSize:13,fontWeight:700,cursor:'pointer',fontFamily:'inherit',maxWidth:300,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
                          {(() => { // prénom + métier ; même prénom deux fois → repère (2), (3)
                            const court = l => { const pa = String(l||'').split(',').map(x=>x.trim()).filter(Boolean); return pa.length > 1 ? `${pa[0]} · ${pa[1]}` : (pa[0] || 'Cible'); };
                            const c = court(label); const rang = cibleSetCopies.slice(0, iC + 1).filter(([,l]) => court(l) === c).length;
                            return rang > 1 ? `${c} (${rang})` : c;
                          })()}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {batchSetCopies.length > 1 && (
                  <div style={{marginBottom:8}}>
                    <div style={{fontSize:9,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:.6,marginBottom:6}}>Lot</div>
                    <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
                      <button onClick={()=>setBatchFilterCopies(null)} style={{padding:'6px 13px',borderRadius:20,border:`1px solid ${!batchFilterCopies?C.accent:C.border}`,background:!batchFilterCopies?'rgba(91,141,239,0.1)':'transparent',color:!batchFilterCopies?C.text:C.sec,fontSize:11.5,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>Tous</button>
                      {batchSetCopies.map(s => (
                        <button key={s} onClick={()=>setBatchFilterCopies(batchFilterCopies===s?null:s)}
                          style={{padding:'6px 13px',borderRadius:20,border:`1px solid ${batchFilterCopies===s?C.accent:C.border}`,background:batchFilterCopies===s?'rgba(91,141,239,0.1)':'transparent',color:batchFilterCopies===s?C.text:C.sec,fontSize:11.5,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
                          Lot {s.replace(/^[SB]/,'')}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {/* Cause profonde corrigée (toutes les balises d'angle, de tous les batches,
                    apparaissaient à plat en permanence — illisible dès que plusieurs batches
                    existent) : les angles n'apparaissent maintenant que si un batch précis est
                    sélectionné ci-dessus, jamais tous en même temps. */}
                {(batchFilterCopies || batchSetCopies.length === 1) ? (
                  <div>
                    <div style={{fontSize:9,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:.6,marginBottom:6}}>Angle</div>
                    <div style={{display:'flex',gap:5,flexWrap:'wrap'}}>
                      {allAngles.filter(a => a.semaine === (batchFilterCopies || batchSetCopies[0])).map(a => (
                        <button key={a.idUnique} onClick={()=>scrollTo(a.idUnique)} title={`Angle ${a.numero} · ${a.nom}${a.cible ? ` · Cible : ${a.cible}` : ''}${a.nom===angleGagnantParCible[cibleSig(a)] ? ' · Angle Top Performer actuel' : ''}`}
                            style={{padding:'4px 10px',borderRadius:20,border:`1px solid ${a.nom===angleGagnantParCible[cibleSig(a)] ? 'rgba(234,179,8,0.5)' : C.border}`,background:a.nom===angleGagnantParCible[cibleSig(a)] ? 'rgba(234,179,8,0.1)' : 'rgba(255,255,255,0.07)',color:a.nom===angleGagnantParCible[cibleSig(a)] ? '#EAB308' : C.sec,fontSize:10,fontWeight:700,cursor:'pointer',fontFamily:'inherit',transition:'all 0.15s',animation:a.nom===angleGagnantParCible[cibleSig(a)] ? 'tpGlow 2.4s ease-in-out infinite' : 'none'}}
                            onMouseEnter={e=>{e.currentTarget.style.borderColor=C.accent;e.currentTarget.style.background=C.accentS;e.currentTarget.style.color=C.accent;}}
                            onMouseLeave={e=>{e.currentTarget.style.borderColor=a.nom===angleGagnantParCible[cibleSig(a)] ? 'rgba(234,179,8,0.5)' : C.border;e.currentTarget.style.background=a.nom===angleGagnantParCible[cibleSig(a)] ? 'rgba(234,179,8,0.1)' : 'rgba(255,255,255,0.07)';e.currentTarget.style.color=a.nom===angleGagnantParCible[cibleSig(a)] ? '#EAB308' : C.sec;}}
                          >{a.nom===angleGagnantParCible[cibleSig(a)] && '⚡ '}A{a.numero}</button>
                      ))}
                    </div>
                  </div>
                ) : batchSetCopies.length > 1 ? (
                  <div style={{fontSize:11,color:C.muted}}>Touchez un lot pour aller directement à ses angles.</div>
                ) : null}
              </div>

              {/* Deliveries + Angles */}
              {(selected.deliveries||[]).map(delivery => {
                if (batchFilterCopies && delivery.semaine !== batchFilterCopies) return null;
                // Filtre cible sur le batch entier — un batch appartient à une seule cible
                if (cibleFilter && cibleSig(delivery) !== cibleFilter) return null;
                const anglesVisibles = delivery.angles.filter(angle => {
                  if (angleQuery.trim()) {
                    const q = angleQuery.toLowerCase();
                    const matchNom = angle.nom.toLowerCase().includes(q);
                    const matchHook = (angle.hooks||[]).some(h => h.toLowerCase().includes(q));
                    if (!matchNom && !matchHook) return false;
                  }
                  return true;
                });
                if (anglesVisibles.length === 0) return null;
                return (
                <div key={delivery.ticketId || delivery.semaine} style={{marginBottom:28}}>
                  <div style={{display:'flex',alignItems:'center',gap:12,marginBottom:14}}>
                    <div style={{height:1,flex:1,background:C.border}}/>
                    <div style={{display:'flex',alignItems:'center',gap:7,padding:'4px 12px',borderRadius:20,background:'rgba(255,255,255,0.07)',border:`1px solid ${C.border}`,flexShrink:0,maxWidth:'80%'}}>
                      <Icon name="clock" size={11} color={C.sec}/>
                      <span style={{fontSize:11,color:C.sec,fontWeight:600,whiteSpace:'nowrap'}}>Lot {delivery.semaine.replace(/^[SB]/,'')} · {delivery.date}</span>
                      {delivery.cible && (
                        <>
                          <span style={{color:C.border}}>·</span>
                          <Icon name="person" size={11} color={C.sec}/>
                          <span style={{fontSize:11,color:C.sec,fontWeight:600,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={delivery.cible}>{delivery.cible}</span>
                        </>
                      )}
                    </div>
                    <div style={{height:1,flex:1,background:C.border}}/>
                  </div>

                  <div style={{display:'flex',flexDirection:'column',gap:16}}>
                    {[...anglesVisibles].sort((a, b) => (b.nom===angleGagnantParCible[cibleSig(delivery)]) - (a.nom===angleGagnantParCible[cibleSig(delivery)])).map(angle => {
                      const estGagnant = angle.nom===angleGagnantParCible[cibleSig(delivery)];
                      const origine = estGagnant ? getBatchOrigineAngle(selected, cibleSig(delivery), angle.nom) : null;
                      return (
                        <CarteAngleCopies key={`${delivery.semaine}-${angle.numero}`} angle={angle} delivery={delivery} produit={selected}
                          estGagnant={estGagnant} repriseDe={origine && origine !== delivery.semaine ? origine.replace(/^[SB]/,'') : null}
                          copied={copied} copy={copy} dejaCopie={dejaCopie} isMobile={isMobile}
                          refEl={el=>{angleRefs.current[`${delivery.semaine}-${angle.numero}`]=el;}}/>
                      );
                    })}
                  </div>
                </div>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
};


const Marche = ({products, isDemo, setSection, subscription, onOpenPayment}) => {
  const isMobile = useIsMobile();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);

  const filtered = products.filter(p => p.nom.toLowerCase().includes(query.toLowerCase()));
  const pick = (p) => { setSelected(p); setQuery(''); };
  const m = selected?.marche;

  return (
  <div>
    <div style={{marginBottom:18}}>
      <h1 style={{fontSize:20,fontWeight:700,color:C.text,margin:0,display:'flex',alignItems:'center',gap:10}}><TuileTitre icon="chart"/>Données Marché</h1>
      <p style={{fontSize:13,color:C.sec,marginTop:3,marginBottom:0}}>Data collectée et applicable à vos campagnes</p>
    </div>

    {!selected ? (
      <>
        {/* Search */}
        <div style={{position:'relative',maxWidth:480,marginBottom:20}}>
          <div style={{position:'absolute',left:13,top:0,bottom:0,display:'flex',alignItems:'center',pointerEvents:'none'}}>
            <Icon name="search" size={15} color={C.sec}/>
          </div>
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Rechercher un produit..."
            style={{width:'100%',padding:'12px 14px 12px 38px',borderRadius:9,background:C.card,border:`1px solid ${C.border}`,color:C.text,fontSize:13,fontFamily:'inherit',outline:'none',transition:'border-color 0.15s'}}
          />
        </div>

        {/* Product card grid */}
        {products.length === 0
          ? <TeaserMarche setSection={setSection}/>
          : filtered.length === 0 && query
          ? <div style={{textAlign:'center',padding:'32px 0'}}>
              <Icon name="search" size={26} color={C.muted}/>
              <div style={{fontSize:12,color:C.sec,marginTop:10}}>Aucun résultat pour "{query}"</div>
            </div>
          : <div style={{display:'grid',gridTemplateColumns:isMobile?'minmax(0,1fr)':'repeat(2,minmax(0,1fr))',gap:10}}>
              {filtered.map(p => (
                <button key={p.id} onClick={() => pick(p)}
                  style={{position:'relative',overflow:'hidden',display:'flex',alignItems:'center',gap:14,padding:'14px 16px',borderRadius:12,border:`1px solid ${C.border}`,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',cursor:'pointer',textAlign:'left',fontFamily:'inherit',transition:'all 0.2s',width:'100%'}}
                  onMouseEnter={e=>{e.currentTarget.style.borderColor='rgba(45,127,249,0.35)';e.currentTarget.style.boxShadow='0 8px 24px rgba(45,127,249,0.1)';}}
                  onMouseLeave={e=>{e.currentTarget.style.borderColor=C.border;e.currentTarget.style.boxShadow='none';}}
                >
                  <div style={{width:48,height:48,borderRadius:10,flexShrink:0,background:p.photo?`url(${p.photo}) center/cover no-repeat`:'rgba(255,255,255,0.06)',display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden'}}>
                    {!p.photo && <Icon name="box" size={20} color={C.sec}/>}
                  </div>
                  <div style={{flex:1,overflow:'hidden'}}>
                    <div style={{fontSize:13,fontWeight:700,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{p.nom}</div>
                    <div style={{display:'flex',alignItems:'center',gap:6,marginTop:4}}>
                      <span style={{width:5,height:5,borderRadius:'50%',background:p.marche?'#22C55E':C.muted,flexShrink:0}}/>
                      <span style={{fontSize:11,color:C.sec}}>{p.pays||'—'} · {p.marche ? 'Données disponibles' : 'En attente'}</span>
                    </div>
                  </div>
                  {p.marche && (
                    <div style={{flexShrink:0,color:'#22C55E'}}><Icon name="check" size={16}/></div>
                  )}
                </button>
              ))}
            </div>
        }
      </>
    ) : (
      <div>
        <BoutonRetour onClick={() => setSelected(null)} libelle="Retour aux produits"/>
        {/* Product banner — same pattern as Ad Copies */}
        <div style={{display:'flex',alignItems:'center',gap:14,padding:'14px 16px',borderRadius:10,background:'rgba(45,127,249,0.10)',border:'1px solid rgba(45,127,249,0.28)',marginBottom:20}}>
          <div style={{width:48,height:48,borderRadius:8,flexShrink:0,background:selected.photo?`url(${selected.photo}) center/cover`:'rgba(255,255,255,0.06)',border:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden'}}>
            {!selected.photo && <Icon name="box" size={20} color={C.sec}/>}
          </div>
          <div style={{flex:1,overflow:'hidden'}}>
            <div style={{fontSize:14,fontWeight:700,color:C.text,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{selected.nom}</div>
            <div style={{fontSize:11,color:C.sec,marginTop:2,display:'flex',gap:8,flexWrap:'wrap'}}>
              <span>{selected.pricing}</span><span>·</span>
              <span>{selected.pays||'—'}</span><span>·</span>
              <span>{m ? 'Données marché disponibles' : "En attente d'analyse"}</span>
            </div>
          </div>
          <button onClick={() => setSelected(null)}
            style={{width:30,height:30,borderRadius:7,border:'none',background:'rgba(255,255,255,0.10)',color:C.sec,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,transition:'background 0.15s'}}
            onMouseEnter={e=>e.currentTarget.style.background='rgba(255,255,255,0.1)'}
            onMouseLeave={e=>e.currentTarget.style.background='rgba(255,255,255,0.05)'}
          ><Icon name="x" size={13}/></button>
        </div>

        {!m ? (
          <div style={{textAlign:'center',padding:'40px',color:C.sec}}>
            <Icon name="clock" size={28} color={C.muted}/>
            <div style={{fontSize:13,fontWeight:600,color:C.text,marginTop:12}}>Aucune donnée marché disponible pour le moment</div>
            <div style={{fontSize:11,marginTop:6}}>Dès que votre agence aura produit votre analyse, elle apparaîtra ici</div>
          </div>
        ) : (
          <>
            <MarcheDossier m={m} selected={selected} isMobile={isMobile} isDemo={isDemo} subscription={subscription} onOpenPayment={onOpenPayment}/>
          </>
        )}
      </div>
    )}
  </div>
  );
};

// Extrait un nombre depuis une chaîne de prix ("8 900 FCFA" → 8900) — retourne null si rien d'exploitable.
function parsePrixNombre(str) {
  if (typeof str === 'number') return str;
  if (!str) return null;
  const digits = String(str).replace(/[^\d]/g, '');
  return digits ? parseInt(digits, 10) : null;
}

// Regroupe l'historique des livraisons (deliveries, déjà accumulé chronologiquement côté
// serveur à chaque commande) en cibles distinctes, chacune avec ses batchs d'angles — c'est
// cette fonction qui permet à la vue de montrer les angles accumulés d'une même cible ET les
// cibles précédentes remplacées, sans qu'aucune sauvegarde supplémentaire ne soit nécessaire :
// la donnée existe déjà dans deliveries[], on ne fait que la regrouper à l'affichage.
function buildCiblesDepuisDeliveries(deliveries, marche) {
  if (!deliveries || !deliveries.length) {
    // Historique détaillé absent (ex: anciens produits) — repli sur le seul persona connu via marche.
    if (!marche?.persona?.nom) return [];
    return [{
      nom: marche.persona.nom, statut: 'actuelle',
      batches: [{ numero: 1, date: null, angles: (marche.angles || []).map((a, i) => ({ numero: i + 1, nom: nettoyerNomAngle(a.nom), justification: a.justification })) }],
    }];
  }
  const groups = [];
  // Cause profonde corrigée (la même cible apparaît dupliquée — une entrée par batch au lieu
  // d'une seule regroupant tous les batches) : ce regroupement comparait le texte affiché
  // (cible), qui inclut le prénom généré par l'IA — susceptible de varier légèrement d'un batch
  // à l'autre même pour "la même" cible logique. Regroupe maintenant par cible_signature (stable,
  // sans prénom) quand disponible ; repli sur l'ancien texte pour les commandes déjà en base,
  // livrées avant l'ajout de ce champ.
  deliveries.forEach(d => {
    const cleGroupe = d.cible_signature || d.cible || 'Cible';
    const nom = d.cible || 'Cible';
    let g = groups.find(x => x.cle === cleGroupe);
    if (!g) { g = { cle: cleGroupe, nom, batches: [] }; groups.push(g); }
    g.batches.push({ numero: g.batches.length + 1, date: d.date, angles: d.angles || [] });
  });
  const dernierGroupeCle = deliveries[deliveries.length - 1]?.cible_signature || deliveries[deliveries.length - 1]?.cible;
  groups.forEach(g => { g.statut = g.cle === dernierGroupeCle ? 'actuelle' : 'precedente'; });
  groups.sort((a, b) => (a.statut === 'actuelle' ? -1 : 0) - (b.statut === 'actuelle' ? -1 : 0));
  return groups;
}

const MDV4_ICONS = {
  shield: <path d="M12 2l8 3v6c0 5-3.4 8.5-8 11-4.6-2.5-8-6-8-11V5z"/>,
  shieldCheck: <><path d="M12 2l8 3v6c0 5-3.4 8.5-8 11-4.6-2.5-8-6-8-11V5z"/><path d="M9 12l2 2 4-4"/></>,
  mechanism: <><circle cx="7" cy="12" r="4"/><circle cx="17" cy="12" r="4" fill="none"/><path d="M11 9.5a4 4 0 0 1 0 5"/></>,
  layers: <><path d="M12 2l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 17l9 5 9-5"/></>,
  fileCheck: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 15l2 2 4-4"/></>,
  megaphone: <path d="M3 11v2a2 2 0 0 0 2 2h1l2 6h2l-1-6h2l7 4V5l-7 4H6a2 2 0 0 0-2 2z"/>,
  gift: <><path d="M20 12v9H4v-9"/><path d="M2 7h20v5H2z"/><path d="M12 22V7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/></>,
  clock: <><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></>,
  fb: <path d="M14 9h3V6h-3c-1.7 0-3 1.3-3 3v2H8v3h3v7h3v-7h3l1-3h-4V9c0-.6.4-1 1-1z" fill="currentColor" stroke="none"/>,
  wa: <><path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.2-1.4A10 10 0 1 0 12 2z"/><path d="M8.5 8.3c.2-.5.5-.5.8-.5h.6c.2 0 .4 0 .6.5s.7 1.8.8 1.9c.1.1.1.3 0 .5s-.2.3-.4.5-.4.4-.2.7c.2.4 1 1.5 2.1 2.4 1.4 1.1 1.9 1 2.2.9.3-.1.7-.7.9-1s.4-.3.6-.2c.2.1 1.6.8 1.9 1s.5.3.5.4c0 .2 0 1-.5 1.6s-1.7 1.2-3 .8c-1.6-.5-3.5-1.6-4.9-3.4-1.1-1.4-1.7-2.5-1.9-3.5-.2-.9.1-1.6.4-2.1z" fill="currentColor" stroke="none"/></>,
  ig: <><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="1" fill="currentColor" stroke="none"/></>,
};
const Mdv4Ic = ({name, size=14, color='currentColor', fill='none'}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{MDV4_ICONS[name]}</svg>
);

// Vue "Données Marché" — voir maquette v4 validée (persona enrichi photo+listes, panneau marché
// unifié barres/camembert/saisonnalité, recommandation de prix personnalisée, angles avec
// justification client-safe + accumulation par cible via buildCiblesDepuisDeliveries, avantages
// clés, recommandations personnalisées). Remplace l'ancien "dossier narratif".
const MarcheDossier = ({m, selected, isMobile, isDemo, subscription, onOpenPayment}) => {
  const p = m.positionnement || {};
  const persona = m.persona || {};
  const angles = m.angles || [];
  const recommandations = m.recommandations || [];
  const deliveries = selected.deliveries || [];
  const cibles = useMemo(() => buildCiblesDepuisDeliveries(deliveries, m), [deliveries, m]);
  const [activeCible, setActiveCible] = useState(0);
  const [batchFiltre, setBatchFiltre] = useState(null); // null = tous les batchs de la cible active

  const devise = deviseProduit(selected, m);
  const fmtFcfa = (n) => formaterMontant(n, devise);

  // ── Graphique en barres — taille du marché datée ──
  const hist = p.taille_marche_historique || [];
  const BarChart = () => {
    if (!hist.length) return <div style={{fontSize:11,color:C.muted}}>Historique non disponible</div>;
    const w = 240, gap = 16, bw = 30, chartH = 62, baseY = 82;
    // Étiquette courte par barre (juste le nombre) — le texte complet ("1,75 Mds FCFA") déborde
    // largement de la largeur d'une barre dès que le conteneur est étroit (bug remonté en
    // production : chiffres qui se chevauchent sur mobile). L'unité s'affiche une seule fois
    // au-dessus du graphique plutôt que répétée 4 fois.
    const valeurCourte = (txt) => (txt || '').match(/^[\d.,]+/)?.[0] || txt;
    return (
      <>
        <div style={{fontSize:9,color:C.muted,marginBottom:4}}>en {(String(hist[0]?.valeur_texte || '').replace(/^[\s~≈]*[\d.,\s]+/, '').trim()) || ('Mds ' + libelleDevise(devise))}</div>
        <svg viewBox={`0 0 ${w} 100`} width="100%" height={100}>
          {hist.map((h, i) => {
            const x = 6 + i * (bw + gap);
            const maxIdx = hist.length - 1;
            // Hauteur proportionnelle à la vraie valeur quand on sait la lire ; sinon progression régulière.
            const lire = (t) => parseFloat(String(valeurCourte(t) || '').replace(/\s/g,'').replace(',', '.'));
            const vals = hist.map(hh => lire(hh.valeur_texte)); const vmax = Math.max(...vals.filter(n => n > 0));
            const heightFrac = (vmax > 0 && vals[i] > 0) ? Math.max(0.18, vals[i] / vmax) : 0.35 + (i / Math.max(maxIdx,1)) * 0.65;
            const bh = chartH * heightFrac;
            const y = baseY - bh;
            const isCurrent = i === maxIdx - (hist[maxIdx]?.estimation ? 1 : 0);
            return (
              <g key={i}>
                <text x={x+bw/2} y={y-6} textAnchor="middle" fontSize="10" fontWeight={isCurrent?800:700} fill={isCurrent?C.accent:C.sec} fontFamily="'DM Mono',monospace">{valeurCourte(h.valeur_texte)}</text>
                {h.estimation ? (
                  // Estimation : barre remplie mais plus douce (une barre vide se lit comme « pas de donnée »)
                  <rect x={x} y={y} width={bw} height={bh} rx="3" fill={isCurrent ? 'rgba(91,141,239,0.55)' : 'rgba(255,255,255,0.10)'} stroke={isCurrent ? C.accent : C.borderM} strokeWidth="1" strokeDasharray="3,2"/>
                ) : (
                  <rect x={x} y={y} width={bw} height={bh} rx="3" fill={isCurrent ? C.accent : '#262A34'}/>
                )}
                <text x={x+bw/2} y={96} textAnchor="middle" fontSize="8.5" fill={isCurrent?C.accent:C.muted} fontWeight={isCurrent?700:400}>{h.annee}{h.estimation?' (est.)':''}</text>
              </g>
            );
          })}
        </svg>
      </>
    );
  };

  // ── Camembert — répartition du marché ──
  const repart = p.repartition_marche || [];
  const DonutChart = () => {
    if (!repart.length) return null;
    const colors = ['#5B8DEF', '#6B7280', '#3E4350', '#8891A0'];
    let cursor = 0;
    const nonCapte = repart.find(r => r.type === 'non_capte');
    return (
      <div style={{display:'flex',alignItems:'center',gap:16}}>
        <svg width={100} height={100} viewBox="0 0 42 42" style={{flexShrink:0}}>
          <circle cx="21" cy="21" r="15.9" fill="transparent" stroke="#20242E" strokeWidth="6"/>
          {repart.map((r, i) => {
            const dash = `${r.part_pourcentage} ${100 - r.part_pourcentage}`;
            const offset = 25 - cursor;
            cursor += r.part_pourcentage;
            return <circle key={i} cx="21" cy="21" r="15.9" fill="transparent" stroke={colors[i%colors.length]} strokeWidth="6" strokeDasharray={dash} strokeDashoffset={offset} transform="rotate(-90 21 21)"/>;
          })}
          {nonCapte && <>
            <text x="21" y="19" textAnchor="middle" fontSize="6.5" fontWeight="800" fill="#fff" fontFamily="'DM Mono',monospace">{nonCapte.part_pourcentage}%</text>
            <text x="21" y="25.5" textAnchor="middle" fontSize="3.4" fill={C.muted}>non capté</text>
          </>}
        </svg>
        <div style={{display:'flex',flexDirection:'column',gap:7}}>
          {repart.map((r, i) => (
            <div key={i} style={{display:'flex',alignItems:'center',gap:7,fontSize:11,color:r.type==='non_capte'?C.accent:C.sec}}>
              <span style={{width:8,height:8,borderRadius:2,background:colors[i%colors.length],flexShrink:0}}/>{r.nom} — {r.part_pourcentage}%
            </div>
          ))}
        </div>
      </div>
    );
  };

  // ── Courbe de saisonnalité ──
  const saison = p.saisonnalite || {};
  const quarters = ['T1','T2','T3','T4'];
  const pkIdx = quarters.indexOf(saison.trimestre_pic);
  const SeasonChart = () => {
    if (!saison.trimestre_pic) return <div style={{fontSize:11,color:C.muted}}>Pas de saisonnalité marquée identifiée pour ce produit</div>;
    const paths = ['M5,55 C35,58 55,60 75,52 C100,44 110,50 130,40 C155,29 165,18 195,12 C210,9 225,7 235,6'];
    const highlightX = 5 + (pkIdx/4)*230;
    return (
      <>
        <svg viewBox="0 0 240 105" width="100%" height={105}>
          <defs><linearGradient id="mdv4Curve" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={C.accent} stopOpacity="0.28"/><stop offset="100%" stopColor={C.accent} stopOpacity="0"/></linearGradient></defs>
          <path d={paths[0]+' L235,80 L5,80 Z'} fill="url(#mdv4Curve)"/>
          <path d={paths[0]} fill="none" stroke={C.accent} strokeWidth="2.2" strokeLinecap="round"/>
          <rect x={highlightX} y="4" width={235-highlightX} height="76" fill="rgba(91,141,239,0.06)"/>
          <text x={highlightX+35} y="20" textAnchor="middle" fontSize="9" fontWeight="800" fill={C.accent}>Pic</text>
          {quarters.map((q,i) => <text key={q} x={5+(i/4)*230+28} y="98" textAnchor="middle" fontSize="9" fill={i===pkIdx?C.accent:C.muted} fontWeight={i===pkIdx?700:400}>{q}</text>)}
        </svg>
        <div style={{fontSize:11,color:C.sec,marginTop:6,lineHeight:1.5}}>{saison.periode_texte} : {saison.explication}</div>
      </>
    );
  };

  const cible = cibles[activeCible];
  const angleGagnantActuel = getAngleGagnantActuel(selected, cible?.nom);

  return (
    <div>
      <style>{`
        @keyframes tpGlow { 0%,100%{box-shadow:0 0 0 1px rgba(234,179,8,0.4), 0 0 12px rgba(234,179,8,0.35);} 50%{box-shadow:0 0 0 1px rgba(234,179,8,0.7), 0 0 22px rgba(234,179,8,0.65);} }
        .tp-badge{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:20px;background:rgba(234,179,8,0.14);border:1px solid rgba(234,179,8,0.4);color:#EAB308;font-size:9.5px;font-weight:800;letter-spacing:.3px;white-space:nowrap;animation:tpGlow 2.4s ease-in-out infinite;flex-shrink:0;}
        .mdv4-hero{display:grid;grid-template-columns:1fr;border-radius:16px;overflow:hidden;margin-bottom:24px;border:1px solid ${C.border}}
        .mdv4-info-grid{display:grid;grid-template-columns:1fr;gap:18px}
        .mdv4-mp-grid{display:grid;grid-template-columns:1fr;gap:0}
        .mdv4-mp-cell{padding:18px}
        .mdv4-mp-cell + .mdv4-mp-cell{border-top:1px solid ${C.border}}
        @media(min-width:900px){
          .mdv4-hero{grid-template-columns:0.8fr 1.3fr}
          .mdv4-info-grid{grid-template-columns:1fr 1fr 1fr}
          .mdv4-mp-grid{grid-template-columns:1fr 1fr 1fr}
          .mdv4-mp-cell + .mdv4-mp-cell{border-top:none;border-left:1px solid ${C.border}}
        }
      `}</style>

      {/* ux-v4 — LE MARCHÉ EN UN COUP D'ŒIL : 4 chiffres lisibles avant de lire quoi que ce soit */}
      {(() => {
        const t = [
          p.taille_marche_personnes && { ic:'layers', c:'#5B8DEF', lib:'Clients potentiels', v:p.taille_marche_personnes },
          p.taux_croissance && { ic:'mechanism', c:'#22C55E', lib:'Croissance', v:p.taux_croissance },
          p.concurrence && { ic:'shield', c:'#EAB308', lib:'Concurrence', v:p.concurrence },
          p.prix_recommande && p.prix_recommande.prix_conseille_fcfa && { ic:'gift', c:'#A78BFA', lib:'Prix conseillé', v:fmtFcfa(p.prix_recommande.prix_conseille_fcfa) },
          !(p.prix_recommande && p.prix_recommande.prix_conseille_fcfa) && saison.periode_texte && { ic:'clock', c:'#A78BFA', lib:'Meilleure période', v:saison.periode_texte },
        ].filter(Boolean).slice(0, 4);
        if (!t.length) return null;
        return (
          <div style={{display:'grid',gridTemplateColumns:isMobile?'repeat(2,minmax(0,1fr))':`repeat(${t.length},minmax(0,1fr))`,gap:10,marginBottom:18}} data-testid="marche-chiffres">
            {t.map((x, i) => (
              <div key={i} style={{position:'relative',overflow:'hidden',padding:'14px 14px 13px',borderRadius:14,border:`1px solid ${C.border}`,background:`linear-gradient(160deg, ${x.c}1F, rgba(255,255,255,0.02) 60%)`}}>
                <div style={{width:28,height:28,borderRadius:8,display:'flex',alignItems:'center',justifyContent:'center',background:`${x.c}24`,color:x.c,marginBottom:10}}><Mdv4Ic name={x.ic} size={14} color={x.c}/></div>
                <div style={{fontSize:10,color:C.muted,fontWeight:700,letterSpacing:'0.8px',textTransform:'uppercase'}}>{x.lib}</div>
                {(() => { // « ~200 000 personnes (estimation cible élargie) » → le chiffre en grand, la précision en petit, rien de coupé
                  const v = String(x.v).trim(); const m = v.match(/^([^(]+?)\s*\((.+)\)\s*$/);
                  return <>
                    <div style={{fontSize:isMobile?15:17,fontWeight:800,color:C.text,marginTop:3,lineHeight:1.25,overflowWrap:'anywhere'}}>{m ? m[1] : v}</div>
                    {m && <div style={{fontSize:10.5,color:C.muted,marginTop:3,lineHeight:1.35}}>{m[2]}</div>}
                  </>;
                })()}
              </div>
            ))}
          </div>
        );
      })()}

      {/* ═══ PERSONA HERO ═══ */}
      {persona.nom && (
        <div className="mdv4-hero">
          <div style={{position:'relative',aspectRatio:isMobile&&persona.portrait_url?'4/3':'auto',overflow:'hidden',background: persona.portrait_url ? '#0d0d10' : 'radial-gradient(circle at 30% 20%, rgba(255,200,140,0.22), transparent 55%), radial-gradient(circle at 75% 70%, rgba(91,141,239,0.28), transparent 55%), linear-gradient(160deg,#2b2118 0%,#181414 60%,#0d0d10 100%)',display:'flex',alignItems:'flex-end',padding:20,minHeight:isMobile?(persona.portrait_url?undefined:150):260}}>
            {persona.portrait_url && (
              <>
                <img src={persona.portrait_url} alt={persona.nom} style={{position:'absolute',inset:0,width:'100%',height:'100%',objectFit:'cover'}}/>
                <div style={{position:'absolute',inset:0,background:'linear-gradient(180deg, rgba(0,0,0,0) 40%, rgba(0,0,0,0.75) 100%)'}}/>
              </>
            )}
            <div style={{position:'relative'}}>
              <h1 style={{fontSize:24,fontWeight:800,color:'#fff',textShadow:'0 2px 12px rgba(0,0,0,0.5)',margin:0}}>{persona.nom}</h1>
              <p style={{fontSize:12.5,color:'rgba(255,255,255,0.75)',marginTop:3}}>{persona.age} ans · {persona.role} · {persona.ville}</p>
            </div>
          </div>
          <div style={{background:C.card,padding:isMobile?20:28}}>
            {persona.quote && <p style={{fontSize:14,lineHeight:1.6,color:C.text,paddingBottom:16,marginBottom:16,borderBottom:`1px solid ${C.border}`}}>"{persona.quote}"</p>}
            <div className="mdv4-info-grid">
              {persona.objectifs?.length > 0 && <PersonaList color={C.accent} titre="Objectifs" items={persona.objectifs}/>}
              {persona.style_de_vie?.length > 0 && <PersonaList color="#A78BFA" titre="Style de vie" items={persona.style_de_vie}/>}
              {persona.freins?.length > 0 && <PersonaList color="#EF4444" titre="Ses freins" items={persona.freins}/>}
              {persona.comportement_achat?.length > 0 && <PersonaList color="#22D3EE" titre="Comportement d'achat" items={persona.comportement_achat}/>}
              {persona.journee_type?.length > 0 && <PersonaList color="#EAB308" titre="Sa journée" items={persona.journee_type.map(j=>`${j.heure} — ${j.texte}`)}/>}
              {persona.platforms?.length > 0 && (
                <div>
                  <div style={{display:'flex',alignItems:'center',gap:7,fontSize:12,fontWeight:800,marginBottom:9}}><span style={{width:7,height:7,borderRadius:2,background:'#22C55E',flexShrink:0}}/>Où la trouver</div>
                  <div style={{display:'flex',gap:8}}>
                    {persona.platforms.map((pl,i) => {
                      const key = (pl||'').toLowerCase();
                      const iconName = key.includes('face')?'fb':key.includes('whats')?'wa':key.includes('insta')?'ig':null;
                      return <div key={i} style={{width:28,height:28,borderRadius:8,background:'#171B24',display:'flex',alignItems:'center',justifyContent:'center',color:C.sec}} title={pl}>{iconName ? <Mdv4Ic name={iconName} size={13} fill={iconName==='wa'?'currentColor':'none'}/> : <span style={{fontSize:9}}>{pl.slice(0,2)}</span>}</div>;
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══ MARCHÉ — panneau unifié ═══ */}
      <div style={{border:`1px solid ${C.border}`,borderRadius:16,overflow:'hidden',marginBottom:24}}>
        <div className="mdv4-mp-grid">
          <div className="mdv4-mp-cell">
            <div style={{fontSize:11,color:C.muted,fontWeight:700,marginBottom:12,display:'flex',alignItems:'center',justifyContent:'space-between'}}>
              TAILLE DU MARCHÉ {p.taux_croissance && <span style={{fontSize:10,fontWeight:800,background:'rgba(34,197,94,0.12)',color:'#22C55E',padding:'3px 9px',borderRadius:20}}>{p.taux_croissance}</span>}
            </div>
            <BarChart/>
          </div>
          <div className="mdv4-mp-cell">
            <div style={{fontSize:11,color:C.muted,fontWeight:700,marginBottom:12}}>RÉPARTITION DU MARCHÉ</div>
            <DonutChart/>
          </div>
          <div className="mdv4-mp-cell">
            <div style={{fontSize:11,color:C.muted,fontWeight:700,marginBottom:12}}>QUAND POUSSER VOS PUBS DANS L'ANNÉE</div>
            <SeasonChart/>
          </div>
        </div>
      </div>

      {/* ═══ RECOMMANDATION DE PRIX ═══ */}
      {p.prix_recommande && (
        <div style={{marginBottom:24}}>
          <div style={{fontSize:16,fontWeight:800,marginBottom:14}}>Notre recommandation sur votre prix</div>
          {Number(p.prix_recommande.prix_actuel_fcfa) > 0 && Number(p.prix_recommande.prix_actuel_fcfa) === Number(p.prix_recommande.prix_conseille_fcfa) ? (
          // Prix déjà juste : on le dit franchement, sans barrer le prix du client.
          <div style={{display:'flex',alignItems:'baseline',gap:12,flexWrap:'wrap',marginBottom:14}}>
            <div style={{fontSize:isMobile?22:26,fontWeight:800,color:'#22C55E',letterSpacing:-0.3}}>{fmtFcfa(p.prix_recommande.prix_conseille_fcfa)}</div>
            <div style={{fontSize:12.5,color:C.text,fontWeight:700}}>Votre prix est le bon : gardez-le.</div>
            {p.prix_recommande.prix_barre_fcfa && <div style={{fontSize:11.5,color:C.muted}}>Prix barré à afficher : <span style={{textDecoration:'line-through'}}>{fmtFcfa(p.prix_recommande.prix_barre_fcfa)}</span></div>}
          </div>
          ) : (
          <div style={{display:'flex',alignItems:'center',gap:16,flexWrap:'wrap',marginBottom:14}}>
            <div><div style={{fontSize:10,color:C.muted,fontWeight:700,textTransform:'uppercase'}}>Prix actuel</div><div style={{fontSize:isMobile?16:20,fontWeight:700,color:C.sec,textDecoration:'line-through'}}>{fmtFcfa(p.prix_recommande.prix_actuel_fcfa)}</div></div>
            <span aria-hidden="true" style={{fontSize:18,color:C.muted}}>→</span>
            <div><div style={{fontSize:10,color:'#22C55E',fontWeight:700,textTransform:'uppercase'}}>Prix conseillé</div><div style={{fontSize:isMobile?22:26,fontWeight:800,color:'#22C55E',letterSpacing:-0.3}}>{fmtFcfa(p.prix_recommande.prix_conseille_fcfa)} {p.prix_recommande.prix_barre_fcfa && <span style={{fontSize:13,color:C.muted,textDecoration:'line-through',fontWeight:400,marginLeft:6}}>{fmtFcfa(p.prix_recommande.prix_barre_fcfa)}</span>}</div></div>
          </div>
          )}
          {p.prix_recommande.justification && <p style={{fontSize:12.5,color:C.sec,lineHeight:1.65,maxWidth:640,marginBottom:16}}>{p.prix_recommande.justification}</p>}
          {(p.prix_recommande.offres||[]).map((o,i) => (
            <div key={i} style={{display:'flex',gap:12,padding:'12px 0',borderTop:i>0?`1px solid ${C.border}`:'none'}}>
              <div style={{width:30,height:30,borderRadius:8,background:C.card,border:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,color:'#22C55E'}}><Mdv4Ic name={i===0?'gift':'clock'} color="#22C55E"/></div>
              <div><div style={{fontSize:12.5,fontWeight:700,marginBottom:2}}>{o.titre}</div><div style={{fontSize:11.5,color:C.muted}}>{o.description}</div></div>
            </div>
          ))}
        </div>
      )}

      {/* ═══ CIBLES & ANGLES ═══ */}
      {cibles.length > 0 && (
        <div style={{marginBottom:24}}>
          <div style={{fontSize:16,fontWeight:800,marginBottom:14}}>Cibles &amp; angles utilisés dans vos créatives</div>
          <div style={{display:'flex',gap:8,marginBottom:16,overflowX:'auto',paddingBottom:2}}>
            {cibles.map((c,i) => {
              const prenom = (c.nom || '').split(',')[0].trim() || 'Cible';
              return (
              <div key={i} onClick={()=>{setActiveCible(i); setBatchFiltre(null);}} style={{flexShrink:0,display:'flex',alignItems:'center',gap:8,padding:'9px 14px',borderRadius:10,border:`1px solid ${i===activeCible?'rgba(91,141,239,0.4)':C.border}`,background:i===activeCible?'rgba(91,141,239,0.12)':C.card,cursor:'pointer',fontSize:12,color:i===activeCible?C.text:C.sec,whiteSpace:'nowrap'}}>
                {prenom} {c.statut==='precedente' && <span style={{opacity:0.6}}>· précédente</span>}
                <span style={{fontSize:9,fontWeight:700,background:i===activeCible?C.accent:'#383D48',color:i===activeCible?'#fff':C.sec,padding:'2px 7px',borderRadius:20}}>{c.batches.reduce((n,b)=>n+b.angles.length,0)} angles</span>
              </div>
              );
            })}
          </div>
          {cible && (
            <>
              <div style={{fontSize:12,color:C.muted,marginBottom:14}}>{cible.nom} · {cible.batches.length} lot{cible.batches.length>1?'s':''}{cible.statut==='precedente' ? ' — remplacée depuis' : ''}</div>
              {cible.batches.length > 1 && (
                <div style={{display:'flex',gap:6,marginBottom:12,flexWrap:'wrap'}}>
                  <button onClick={()=>setBatchFiltre(null)} style={{padding:'5px 11px',borderRadius:20,border:`1px solid ${batchFiltre===null?'rgba(91,141,239,0.4)':C.border}`,background:batchFiltre===null?'rgba(91,141,239,0.12)':'transparent',color:batchFiltre===null?C.text:C.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Tous les lots</button>
                  {cible.batches.map(b => (
                    <button key={b.numero} onClick={()=>setBatchFiltre(b.numero)} style={{padding:'5px 11px',borderRadius:20,border:`1px solid ${batchFiltre===b.numero?'rgba(91,141,239,0.4)':C.border}`,background:batchFiltre===b.numero?'rgba(91,141,239,0.12)':'transparent',color:batchFiltre===b.numero?C.text:C.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Lot {b.numero}</button>
                  ))}
                </div>
              )}
              <div style={{display:'flex',gap:12,overflowX:'auto',paddingBottom:8}}>
                {cible.batches.filter(b => batchFiltre===null || b.numero===batchFiltre).flatMap((b) => b.angles.map((a,ai) => {
                  const accents = ['#5B8DEF','#22C55E','#EAB308','#A78BFA'];
                  const accent = accents[ai % accents.length];
                  return (
                  <div key={`${b.numero}-${ai}`} style={{scrollSnapAlign:'start',flexShrink:0,width:250,background:C.card,border:`1px solid ${a.nom===angleGagnantActuel ? 'rgba(234,179,8,0.5)' : C.border}`,borderTop:`3px solid ${a.nom===angleGagnantActuel ? '#EAB308' : accent}`,borderRadius:14,padding:16}}>
                    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,marginBottom:8}}>
                      <div style={{fontSize:9,color:accent,fontFamily:"'DM Mono',monospace",fontWeight:700}}>LOT {b.numero} · ANGLE {a.numero || ai+1}</div>
                      {a.nom===angleGagnantActuel && <span className="tp-badge">⚡ Top Performer</span>}
                    </div>
                    {a.nom===angleGagnantActuel && (() => {
                      // Filet visuel — même principe que dans Ad Copies : rend la filiation
                      // explicite indépendamment de la reconnaissance automatique par nom.
                      const batchOrigineNum = cible.batches.find(bb => bb.angles.some(aa => aa.nom === a.nom))?.numero;
                      if (!batchOrigineNum || batchOrigineNum === b.numero) return null;
                      return <div style={{fontSize:9.5,color:C.muted,fontWeight:600,marginBottom:6}}>🏆 Repris depuis le lot {batchOrigineNum}</div>;
                    })()}
                    <div style={{fontSize:14,fontWeight:800,marginBottom:8,lineHeight:1.3}}>{a.nom}</div>
                    {a.justification && <div style={{fontSize:11,color:C.sec,lineHeight:1.55,paddingTop:10,borderTop:`1px dashed ${C.border}`}}><b style={{color:C.muted,fontWeight:700,textTransform:'uppercase',fontSize:9,display:'block',marginBottom:4}}>Pourquoi cet angle</b>{a.justification}</div>}
                  </div>
                  );
                }))}
              </div>
            </>
          )}
        </div>
      )}

      {/* ═══ AVANTAGES CLÉS ═══ */}
      {(p.avantages_cles||[]).length > 0 && (
        <div style={{marginBottom:24}}>
          <div style={{fontSize:16,fontWeight:800,marginBottom:14}}>Ce qui rend votre produit défendable</div>
          {p.avantages_cles.map((a,i) => (
            <div key={i} style={{display:'flex',gap:14,padding:'16px 0',borderTop:i>0?`1px solid ${C.border}`:'none'}}>
              <div style={{width:36,height:36,borderRadius:10,background:C.card,border:`1px solid ${C.border}`,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,color:C.accent}}><Mdv4Ic name={i===0?'shieldCheck':'mechanism'} color={C.accent}/></div>
              <div><div style={{fontSize:13.5,fontWeight:800,marginBottom:4}}>{a.titre}</div><div style={{fontSize:12,color:C.sec,lineHeight:1.6}}>{a.description}</div></div>
            </div>
          ))}
        </div>
      )}

      {/* ═══ RECOMMANDATIONS PERSONNALISÉES ═══ */}
      {recommandations.length > 0 && (
        <div>
          <div style={{fontSize:16,fontWeight:800,marginBottom:14}}>Recommandations pour vos prochaines campagnes</div>
          {recommandations.map((r,i) => {
            const iconName = r.type==='campagne'?'layers':r.type==='page_produit'?'fileCheck':'megaphone';
            return (
              <div key={i} style={{padding:'16px 0',borderTop:i>0?`1px solid ${C.border}`:'none'}}>
                <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:8}}>
                  <div style={{width:32,height:32,borderRadius:9,background:'rgba(91,141,239,0.1)',border:'1px solid rgba(91,141,239,0.25)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,color:C.accent}}><Mdv4Ic name={iconName} size={15} color={C.accent}/></div>
                  <div style={{fontSize:13.5,fontWeight:800}}>{r.titre}</div>
                </div>
                <div style={{fontSize:12.5,color:C.sec,lineHeight:1.65,paddingLeft:42}}>{r.texte}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const PersonaList = ({color, titre, items}) => (
  <div>
    <div style={{display:'flex',alignItems:'center',gap:7,fontSize:12,fontWeight:800,marginBottom:9}}><span style={{width:7,height:7,borderRadius:2,background:color,flexShrink:0}}/>{titre}</div>
    <ul style={{margin:0,padding:0}}>
      {items.map((it,i) => <li key={i} style={{fontSize:12,color:C.sec,lineHeight:1.6,listStyle:'none',paddingLeft:14,position:'relative',marginBottom:2}}><span style={{position:'absolute',left:0,top:8,width:4,height:4,borderRadius:'50%',background:C.muted}}/>{it}</li>)}
    </ul>
  </div>
);


const Chatbot = ({user, subscription, products=[], credits={}, allBriefs=[], briefs={}, section='', setSection, openProductForm, priceCtx={currency:'XOF',rate:1}, onOpenPayment}) => {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [showNudge, setShowNudge] = useState(true); // petit badge rouge incitatif, tant que le chat n'a jamais été ouvert
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sessionId] = useState(() => {
    let id = localStorage.getItem('amina_session');
    if (!id) { id = 'sess_' + Math.random().toString(36).slice(2); localStorage.setItem('amina_session', id); }
    return id;
  });
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  const language = (() => {
    const lang = navigator.language || 'fr';
    return lang.startsWith('fr') ? 'fr' : 'en';
  })();

  // Bienvenue frais à chaque ouverture (pas d'historique affiché)
  useEffect(() => {
    if (!open) return;
    setMessages([]);
    const name = user?.user_metadata?.full_name?.split(' ')[0] || '';
    const hour = new Date().getHours();
    const greeting = language === 'fr'
      ? (hour < 12 ? 'Bonne matinée' : hour < 18 ? 'Bonne après-midi' : 'Bonsoir')
      : (hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening');
    const welcome = language === 'fr'
      ? `${greeting}${name ? ' ' + name : ''} ! Je suis **Ava**. Qu'est-ce que je peux faire pour vous ?`
      : `${greeting}${name ? ' ' + name : ''} ! I'm **Ava**. What brings you here today?`;
    setTimeout(() => setMessages([{ role: 'model', content: welcome }]), 120);
  }, [open]);

  // Auto-scroll
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const send = async () => {
    const text = input.trim();
    if (!text || loading) return;
    setInput('');
    const newHistory = [...messages, { role: 'user', content: text }];
    setMessages(newHistory);
    setLoading(true);
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);
      const r = await fetch('https://adstack-server.onrender.com/chat', {
        method: 'POST',
        // ava-v2 : la connexion du client permet à Ava de relire SES avis (jamais ceux d'un autre compte)
        headers: (() => { const h = { 'Content-Type': 'application/json' }; try { const t = JSON.parse(localStorage.getItem('sb_session') || 'null')?.access_token; if (t) h.Authorization = 'Bearer ' + t; } catch (_) {} return h; })(),
        signal: controller.signal,
        body: JSON.stringify({
          message: text,
          history: messages.slice(-8),
          session_id: user?.id || sessionId,
          context: {
            user: user ? { email: user.email, name: user.user_metadata?.full_name } : null,
            subscription, products,
            credits: computeCredits(subscription, allBriefs),
            section, language,
            currency: priceCtx?.currency || 'XOF',
            currencyRate: priceCtx?.rate || 1,
          }
        })
      });
      clearTimeout(timeoutId);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      setMessages(prev => [...prev, { role: 'model', content: data.reply }]);
    } catch(e) {
      setMessages(prev => [...prev, { role: 'model', content: language==='fr' ? "Désolée, je suis temporairement indisponible. Réessayez dans un instant." : "Sorry, I'm temporarily unavailable. Please try again." }]);
    }
    setLoading(false);
  };

  // Parse message for action buttons
  const parseMessage = (content) => {
    const btnRegex = /\[BTN:([^\]]+)\]/g;
    const buttons = [];
    let match;
    while ((match = btnRegex.exec(content)) !== null) buttons.push(match[1]);
    const text = content.replace(/\[BTN:[^\]]+\]/g, '').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').trim();
    return { text, buttons };
  };

  const handleAction = (action) => {
    const parts = action.split(':');
    const type = parts[0];
    if (type === 'navigate' && parts[1]) { setSection(parts[1]); setOpen(false); }
    if (type === 'openProductForm') { setSection('produits'); setOpen(false); setTimeout(() => openProductForm?.(), 200); }
    if (type === 'login') { sbAuth.signInWithGoogle(); }
    if (type === 'checkout' || type === 'checkout-quarterly') {
      const cycle = type === 'checkout-quarterly' ? 'quarterly' : 'monthly';
      const productId = checkoutIdFor(parts[1], cycle);
      if (productId && onOpenPayment) { setOpen(false); startCheckout(productId, onOpenPayment); }
    }
    if (type === 'whatsapp') {
      const msg = encodeURIComponent("Bonjour, j'ai besoin d'aide sur AdStack.");
      window.open(`https://wa.me/221766332693?text=${msg}`, '_blank');
    }
  };

  const BTN_LABELS = {
    'navigate:tarifs': '→ Voir les offres',
    'navigate:produits': '→ Mes produits',
    'navigate:suivi': '→ Suivi de demandes',
    'navigate:notifications': '→ Mes notifications',
    'navigate:galerie': '→ Galerie créatives',
    'openProductForm': '+ Créer mon produit maintenant',
    'login': '→ Connecter mon compte Google',
    'checkout:test': 'Passer en PERF+ →',
    'checkout:starter': 'Passer en PERF+ →',
    'checkout:pro': 'Passer en GROWTH →',
    'checkout:scale': 'Passer en SCALE →',
    'whatsapp': '→ Parler à un humain sur WhatsApp',
  };

  return (
    <>
      {/* Inject chat CSS */}
      <style>{`
        @keyframes aminaIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
        @keyframes aminaPulse{0%,100%{box-shadow:0 4px 20px rgba(45,127,249,0.5)}50%{box-shadow:0 4px 28px rgba(45,127,249,0.8)}}
        @keyframes avaRingPulse{0%{transform:scale(1);opacity:.7}100%{transform:scale(1.5);opacity:0}}
        .ava-launcher-ring{position:absolute;inset:-4px;border-radius:50%;border:2px solid rgba(31,182,255,0.5);animation:avaRingPulse 2.4s ease-out infinite;pointer-events:none}
        .amina-msg strong{font-weight:700;color:#fff}
        .amina-bubble::-webkit-scrollbar{width:4px}
        .amina-bubble::-webkit-scrollbar-track{background:transparent}
        .amina-bubble::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.1);border-radius:2px}
        .amina-input:focus{outline:none;border-color:rgba(45,127,249,0.5)!important;box-shadow:0 0 0 3px rgba(45,127,249,0.12)}
      `}</style>

      {/* Panel chat */}
      {open && (
        <div style={{
          position:'fixed', bottom: isMobile?16:90, right: isMobile?8:20,
          width: isMobile?'calc(100vw - 16px)':380, height: isMobile?'72vh':'min(540px, calc(100dvh - 110px))', // jamais plus haut que l'écran : l'en-tête restait coupé sur les petits portables
          background:'#13131A', border:'1px solid rgba(31,182,255,0.22)',
          borderRadius:16, zIndex:9998,
          display:'flex', flexDirection:'column', overflow:'hidden',
          boxShadow:'0 24px 64px rgba(0,0,0,0.7)',
          animation:'aminaIn .25s cubic-bezier(.34,1.56,.64,1)'
        }}>
          {/* Header */}
          <div style={{display:'flex',alignItems:'center',gap:12,padding:'14px 16px',borderBottom:'1px solid rgba(31,182,255,0.12)',flexShrink:0}}>
            <div style={{width:36,height:36,borderRadius:'50%',background:'#1a1a2e',border:'2px solid rgba(31,182,255,0.4)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,overflow:'hidden'}}>
              <AvaMark size={22}/>
            </div>
            <div style={{flex:1}}>
              <div style={{fontSize:13,fontWeight:800,color:'#fff',fontFamily:"'Inter',sans-serif"}}>Ava</div>
              <div style={{fontSize:10,color:'#32FF7E',fontWeight:600}}>● Disponible · répond en quelques secondes</div>
            </div>
            <button onClick={()=>setOpen(false)} style={{width:28,height:28,borderRadius:7,border:'none',background:'rgba(255,255,255,0.06)',color:'rgba(255,255,255,0.4)',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name="x" size={13} color="rgba(255,255,255,0.4)"/></button>
          </div>

          {/* Messages */}
          <div className="amina-bubble" style={{flex:1,overflowY:'auto',padding:'16px 14px',display:'flex',flexDirection:'column',gap:12}}>
            {messages.map((m, i) => {
              const isUser = m.role === 'user';
              const { text, buttons } = parseMessage(m.content);
              return (
                <div key={i} style={{display:'flex',flexDirection:'column',alignItems:isUser?'flex-end':'flex-start',gap:6,animation:'aminaIn .2s ease'}}>
                  <div className="amina-msg" style={{
                    maxWidth:'82%', padding:'9px 12px', borderRadius: isUser?'14px 14px 4px 14px':'14px 14px 14px 4px',
                    background: isUser ? 'linear-gradient(135deg,#1FB6FF,#0B5CFF)' : '#1E1E2C',
                    color: isUser?'#fff':'#C8CAD0', fontSize:12.5, lineHeight:1.55,
                    fontFamily:"'Inter',sans-serif",
                  }} dangerouslySetInnerHTML={{__html: text}}/>
                  {buttons.length > 0 && (
                    <div style={{display:'flex',flexWrap:'wrap',gap:6,maxWidth:'82%'}}>
                      {buttons.map((b, j) => (
                        <button key={j} onClick={()=>handleAction(b)}
                          style={{padding:'6px 12px',borderRadius:20,border:'1px solid rgba(31,182,255,0.4)',background:'rgba(31,182,255,0.1)',color:'#1FB6FF',fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:"'Inter',sans-serif",transition:'all 0.15s'}}
                          onMouseEnter={e=>{e.currentTarget.style.background='rgba(31,182,255,0.2)';e.currentTarget.style.borderColor='rgba(31,182,255,0.7)';}}
                          onMouseLeave={e=>{e.currentTarget.style.background='rgba(31,182,255,0.1)';e.currentTarget.style.borderColor='rgba(31,182,255,0.4)';}}>
                          {BTN_LABELS[b] || b.split(':').pop()}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {loading && (
              <div style={{display:'flex',alignItems:'center',gap:6}}>
                <div style={{padding:'9px 14px',borderRadius:'14px 14px 14px 4px',background:'rgba(255,255,255,0.07)'}}>
                  <div style={{display:'flex',gap:4,alignItems:'center'}}>
                    {[0,1,2].map(i=><div key={i} style={{width:5,height:5,borderRadius:'50%',background:'rgba(255,255,255,0.4)',animation:`aminaPulse 1.2s ${i*0.2}s infinite`}}/>)}
                  </div>
                </div>
              </div>
            )}
            <div ref={messagesEndRef}/>
          </div>

          {/* Input */}
          <div style={{padding:'12px 14px',borderTop:'1px solid rgba(255,255,255,0.07)',display:'flex',gap:8,flexShrink:0}}>
            <input ref={inputRef} className="amina-input" value={input}
              onChange={e=>setInput(e.target.value)}
              onKeyDown={e=>{ if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send();} }}
              placeholder={language==='fr'?"Posez votre question…":"Ask me anything..."}
              style={{flex:1,padding:'9px 12px',borderRadius:10,border:'1px solid rgba(255,255,255,0.1)',background:'rgba(255,255,255,0.10)',color:'#fff',fontSize:12,fontFamily:"'Inter',sans-serif",outline:'none',transition:'border-color .2s, box-shadow .2s'}}
            />
            <button onClick={send} disabled={!input.trim()||loading}
              style={{width:36,height:36,borderRadius:10,border:'none',background:input.trim()&&!loading?'linear-gradient(135deg,#1FB6FF,#0B5CFF)':'rgba(255,255,255,0.12)',color:'#fff',cursor:input.trim()&&!loading?'pointer':'default',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,transition:'all .2s'}}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
            </button>
          </div>
        </div>
      )}

      {/* Floating button */}
      <button onClick={()=>{setOpen(o=>!o); setShowNudge(false);}} style={{
        position:'fixed', bottom:isMobile?'var(--ava-bas, 16px)':20, right:isMobile?16:20,   // ux-v3 : la bulle remonte quand une page a un bouton collé en bas
        width:isMobile?52:60, height:isMobile?52:60, borderRadius:'50%', border:'none',   // ux-v4 : bulle plus discrète sur téléphone
        background:'linear-gradient(135deg,#1FB6FF 0%,#0B5CFF 100%)',
        color:'#fff', cursor:'pointer', zIndex:9999,
        display:open?'none':'flex', alignItems:'center', justifyContent:'center',
        boxShadow:'0 4px 20px rgba(31,182,255,0.55)',
        transition:'transform .2s, box-shadow .2s',
      }}
      onMouseEnter={e=>{e.currentTarget.style.transform='scale(1.07)';e.currentTarget.style.boxShadow='0 6px 28px rgba(31,182,255,0.75)';}}
      onMouseLeave={e=>{e.currentTarget.style.transform='scale(1)';e.currentTarget.style.boxShadow='0 4px 20px rgba(31,182,255,0.55)';}}>
        <span className="ava-launcher-ring"/>
        <AvaMark size={isMobile?29:34}/>
        {showNudge && (
          <span style={{position:'absolute',top:-2,right:-2,width:20,height:20,borderRadius:'50%',background:'#E55050',color:'#fff',fontSize:11,fontWeight:800,display:'flex',alignItems:'center',justifyContent:'center',border:'2px solid #0A0C11',boxShadow:'0 0 8px rgba(229,80,80,0.6)'}}>
            1
          </span>
        )}
      </button>
    </>
  );
};

// Arrondi COMMERCIAL à la hausse (devises converties) : le chiffre le plus rond possible, avec la plus petite hausse possible
// (3 % maximum). On essaie des pas de plus en plus fins (1, 0,5, 0,25, 0,1, 0,05... fois la puissance de 10 du montant) et on garde le
// premier dont la hausse reste sous 3 %. Au pire, le pas le plus fin ajoute moins de 1 %.
const arrondirPrixHausse = (valeur, avecDecimales) => {
  if (!(valeur > 0)) return valeur;
  const base = Math.pow(10, Math.floor(Math.log10(valeur)));
  const pas = [1, 0.5, 0.25, 0.1, 0.05, 0.025, 0.01, 0.005, 0.0025, 0.001];
  for (let i = 0; i < pas.length; i++) {
    const st = base * pas[i];
    let c = Math.ceil(valeur / st - 1e-9) * st;
    if (c / valeur - 1 <= 0.03 || i === pas.length - 1) {
      c = Math.round(c * 1e6) / 1e6;
      return avecDecimales ? Math.round(c * 100) / 100 : Math.round(c);
    }
  }
  return valeur;
};
// Taille du texte d'un prix : les devises faibles (franc guinéen...) donnent de très longs nombres — on réduit pour que tout reste propre.
const taillePrix = (texte, base, limite = 9) => {
  const n = String(texte || '').replace(/\s/g, '').length;
  return n <= limite ? base : Math.max(Math.round(base * 0.5), Math.round(base * limite / n * 10) / 10);
};

// MAJ pricing (19 nov. 2026 — PERF+ 150 000 / GROWTH 280 000 / SCALE 560 000 FCFA par mois (grille du 11 déc. 2026) ; TEST n'est plus vendue, le ONE SHOT reste hors AdBoard).
// Source unique : /offres.json — chargerOffresLive() (plus bas) relit ce fichier et met ces cartes à jour. Ancienne note :
// 12 / 24 / 48 / 96 créatives par mois, un lot = 2 vidéos + 4 images). Les créatives du mois sont toutes disponibles dès le paiement,
// le client demande lot après lot, dans la limite de 6 lots (36 créatives) par 24 h. Plus de One Shot.
// Miroir à garder identique : OFFERS (server) et LP_OFFERS (vente.html).
// Les identifiants internes (test / starter / pro / scale) restent ceux de la base et des webhooks ; seuls les noms affichés changent.
// convertPrice() (plus bas) n'est qu'un affichage indicatif : Chariow gère la devise réelle au moment du checkout.
const PLANS = [
  {
    id:'starter', name:'PERF+', color:C.gray, best:false,
    tagline:'Automatiser la production de vos créatives, tout en améliorant vos performances publicitaires.',
    ctaText:"S'abonner à Cette Offre",
    lotsPerMonth: 4, produitsLabel:"jusqu'à 4 produits", creativesPerMonth: 24, videosPerMonth: 8, imagesPerMonth: 16, equipe: '2',
    badge:'24 Créatives / Mois',
    features: [
      { icon:'search', bold:'Stratégie Marketing', rest:': recherche sur marché, concurrents, cible' },
      { icon:'image', bold:"Jusqu'à 4 lots / mois", rest:': 2 vidéos et 4 images par lot' },
      { icon:'document', bold:'Ad Copies', rest:': titres et textes optimisés conversion' },
      { icon:'chart', bold:'Données Marché', rest:': vue détaillées, recommandation et opportunités' },
      { icon:'box', bold:'Couverture', rest:": jusqu'à 4 produits" },
      { icon:'person', bold:'Compte Employé', rest:': Ajoutez 2 Membres à AdBoard' },
    ],
    monthly: { price:150000, prixImg:6250, delivery:'48h', checkout:'https://shop.adstackofficial.com/prd_ljowq8/checkout' },
  },
  {
    id:'pro', name:'GROWTH', color:C.accent, best:true,
    tagline:'Accélérer la production créative et la croissance de votre marque, sans la prise de tête de gérer une équipe.',
    ctaText:"S'abonner à Cette Offre",
    lotsPerMonth: 8, produitsLabel:"jusqu'à 8 produits", creativesPerMonth: 48, videosPerMonth: 16, imagesPerMonth: 32, equipe: '5',
    badge:'48 Créatives / Mois',
    lead:'Tout dans PERF+ et :',
    features: [
      { icon:'image', bold:"Jusqu'à 8 lots de créatives / mois", rest:'' },
      { icon:'box', bold:'Couverture', rest:": jusqu'à 8 produits" },
      { icon:'person', bold:'Compte Employé', rest:': Ajoutez 5 Membres à AdBoard' },
      { icon:'bolt', bold:'Délai Production', rest:': 24h' },
    ],
    monthly: { price:280000, prixImg:5833, delivery:'24h', checkout:'https://shop.adstackofficial.com/prd_34w031/checkout' },
  },
  {
    id:'scale', name:'SCALE', color:C.white, best:false,
    tagline:'Exploiter plusieurs marchés avec des langues et cultures différentes, sans exploser vos coûts ni augmenter la complexité.',
    ctaText:"S'abonner à Cette Offre",
    lotsPerMonth: 16, produitsLabel:"jusqu'à 16 produits", creativesPerMonth: 96, videosPerMonth: 32, imagesPerMonth: 64, equipe: '+10',
    badge:'96 Créatives / Mois',
    lead:'Tout dans GROWTH et :',
    features: [
      { icon:'image', bold:"Jusqu'à 16 lots de créatives / mois", rest:'' },
      { icon:'box', bold:'Couverture', rest:": jusqu'à 16 produits" },
      { icon:'person', bold:'Compte Employé', rest:': Ajoutez +10 Membres à AdBoard' },
      { icon:'bolt', bold:'Délai Production', rest:': 24h + file prioritaire' },
    ],
    monthly: { price:560000, prixImg:5833, delivery:'24h', checkout:'https://shop.adstackofficial.com/prd_9fi79y/checkout' },
  },
];

// offres-v1 — /offres.json est la source unique des offres (prix, créatives, lots, produits, membres, délai, garantie, accroche).
// Lu une fois au chargement d'AdBoard ; une valeur absente ou douteuse garde celle écrite ci-dessus.
let offresLiveFaites = false;
const chargerOffresLive = async () => {
  if (offresLiveFaites) return; offresLiveFaites = true;
  try {
    const r = await fetch('/offres.json', { cache: 'no-store' }); if (!r.ok) return;
    const j = await r.json();
    const n = (x, a, b) => { x = Number(x); return Number.isFinite(x) && x >= a && x <= b ? Math.round(x) : null; };
    (Array.isArray(j.offres) ? j.offres : []).forEach(o => {
      const p = PLANS.find(x => x.id === o.id); if (!p) return;
      const prix = n(o.prix, 10000, 5e7), cm = n(o.creatives_mois, 1, 2000), lots = n(o.lots_mois, 1, 400), prod = n(o.produits, 1, 1000);
      if (prix) p.monthly.price = prix;
      if (cm) { p.creativesPerMonth = cm; p.badge = cm + ' Créatives / Mois'; }
      if (p.creativesPerMonth && p.monthly.price) p.monthly.prixImg = Math.round(p.monthly.price / p.creativesPerMonth);
      if (typeof o.badge === 'string' && o.badge) p.badge = o.badge;
      if (typeof o.tagline === 'string' && o.tagline) p.tagline = o.tagline;
      if (typeof o.delai === 'string' && o.delai) p.monthly.delivery = o.delai;
      if (typeof o.membres === 'string' && o.membres) p.equipe = o.membres;
      if (lots) p.lotsPerMonth = lots;
      if (prod) { p.produitsLabel = "jusqu'à " + prod + ' produits'; }
      p.features = p.features.map(f => {
        if (f.bold === 'Couverture' && prod) return { ...f, rest: ": jusqu'à " + prod + ' produits' };
        if (f.bold === 'Garantie' && o.garantie) return { ...f, rest: ': ' + o.garantie };
        if (f.bold === 'Compte Employé' && o.membres) return { ...f, rest: ': Ajoutez ' + o.membres + ' Membres à AdBoard' };
        if (/^Jusqu'à \d+ lots/.test(f.bold) && lots) return { ...f, bold: f.bold.replace(/\d+/, String(lots)) };
        if (f.bold === 'Délai Production' && o.delai) return { ...f, rest: ': ' + o.delai + (o.prioritaire ? ' + file prioritaire' : '') };
        return f;
      });
    });
    window.dispatchEvent(new Event('adstack-offres'));
  } catch (_) { }
};
// Les ids trimestriels restent pour les abonnés existants ; l'offre trimestrielle n'est plus vendue.
// 'test' : l'offre TEST n'est plus vendue (son produit Chariow est devenu le ONE SHOT, vendu hors AdBoard) → un ancien client TEST ou pack est orienté vers PERF+.
const PLAN_CHECKOUT_IDS = {
  'test-monthly':    'prd_ljowq8',
  'starter-monthly': 'prd_ljowq8',   'starter-quarterly': 'prd_wdya3v9h',
  'pro-monthly':     'prd_34w031',
  'scale-monthly':   'prd_9fi79y',
};
// tarif-protege-v1 (19 nov. 2026) — le prix d'entrée d'un client est garanti 2 mois (voir /tarif/protege côté serveur).
let TARIF_PROTEGE = null;
const chargerTarifProtege = async () => {
  try {
    const t = JSON.parse(localStorage.getItem('sb_session') || 'null')?.access_token; if (!t) return;
    const r = await fetch('https://adstack-server.onrender.com/tarif/protege', { headers: { Authorization: 'Bearer ' + t }, signal: AbortSignal.timeout(20000) });
    const d = await r.json(); TARIF_PROTEGE = d && d.concerne ? d : null;
    window.dispatchEvent(new Event('adstack-tarif'));
  } catch (_) { }
};
const useTarifProtege = () => {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set(v => v + 1); window.addEventListener('adstack-tarif', f); if (TARIF_PROTEGE === null) chargerTarifProtege(); return () => window.removeEventListener('adstack-tarif', f); }, []);
  return TARIF_PROTEGE;
};
// Renouvellement de SON offre pendant la garantie : le produit « tarif d'origine » ; sinon l'offre au prix en vigueur.
const checkoutIdFor = (planId, cycle) => (TARIF_PROTEGE && TARIF_PROTEGE.protege && TARIF_PROTEGE.plan === planId && cycle === 'monthly' && TARIF_PROTEGE.checkout_id) || PLAN_CHECKOUT_IDS[`${planId}-${cycle}`];
const renouvelerParWhatsApp = (tp) => { const msg = encodeURIComponent(`Bonjour AdStack, je souhaite renouveler mon offre ${tp.nom} à mon tarif garanti de ${tp.prix_entree.toLocaleString('fr-FR')} FCFA.`); window.open(`https://wa.me/221766332693?text=${msg}`, '_blank'); };

// L'annonce : jamais une hausse découverte du jour au lendemain. Le client voit son prix garanti, la date, le nouveau prix et la raison.
const AnnonceTarif = ({ tp, convertPrice = (f => f.toLocaleString('fr-FR') + ' FCFA'), isMobile, onRenouveler }) => {
  if (!tp || !tp.concerne) return null;
  const date = new Date(tp.date_hausse).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  const or = '#EAB308';
  return (
    <div data-testid="annonce-tarif" style={{position:'relative',overflow:'hidden',borderRadius:16,border:'1px solid rgba(234,179,8,0.32)',background:'linear-gradient(140deg, rgba(234,179,8,0.13), rgba(255,255,255,0.02) 60%)',padding:isMobile?'16px':'20px 22px',marginBottom:18}}>
      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:12}}>
        <span style={{width:34,height:34,borderRadius:10,background:'rgba(234,179,8,0.16)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}><Icon name="lock" size={16} color={or}/></span>
        <div style={{minWidth:0}}>
          <div style={{fontSize:14.5,fontWeight:800,color:C.text,lineHeight:1.25}}>Votre tarif est garanti jusqu'au {date}</div>
          <div style={{fontSize:11.5,color:C.sec,marginTop:2}}>Encore {tp.jours_avant_hausse} jour{tp.jours_avant_hausse > 1 ? 's' : ''} au prix auquel vous nous avez rejoints.</div>
        </div>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) auto minmax(0,1fr)',alignItems:'center',gap:10,marginBottom:14}}>
        <div style={{padding:'10px 12px',borderRadius:11,background:'rgba(255,255,255,0.04)',border:`1px solid ${C.border}`}}>
          <div style={{fontSize:9.5,color:or,fontWeight:700,letterSpacing:'1px',textTransform:'uppercase'}}>Votre tarif garanti</div>
          <div style={{fontSize:isMobile?15:18,fontWeight:800,color:C.text,marginTop:3}}>{convertPrice(tp.prix_entree)}</div>
        </div>
        <span aria-hidden="true" style={{color:C.muted,fontSize:18}}>→</span>
        <div style={{padding:'10px 12px',borderRadius:11,background:'rgba(255,255,255,0.04)',border:`1px solid ${C.border}`}}>
          <div style={{fontSize:9.5,color:C.muted,fontWeight:700,letterSpacing:'1px',textTransform:'uppercase'}}>À partir du {new Date(tp.date_hausse).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</div>
          <div style={{fontSize:isMobile?15:18,fontWeight:800,color:C.text,marginTop:3}}>{convertPrice(tp.prix_actuel)}</div>
        </div>
      </div>
      <div style={{fontSize:12.5,color:C.sec,lineHeight:1.65}}>
        <b style={{color:C.text}}>Pourquoi nos prix évoluent.</b> Nous relevons nos standards : des créatives plus abouties, un suivi plus proche, et plus de puissance de frappe pour chaque marque. Pour tenir ce niveau, nous travaillons avec moins de marques, mieux. Vous étiez là avant : votre tarif d'entrée reste donc garanti pendant vos {tp.mois_garantis} premiers mois.
      </div>
      {tp.protege && onRenouveler && (
        <button onClick={onRenouveler} data-testid="btn-renouveler-garanti" style={{marginTop:14,height:42,padding:'0 16px',borderRadius:11,border:'1px solid rgba(234,179,8,0.5)',background:'rgba(234,179,8,0.16)',color:'#fff',fontSize:12.5,fontWeight:700,cursor:'pointer',fontFamily:'inherit',display:'inline-flex',alignItems:'center',gap:8,width:isMobile?'100%':undefined,justifyContent:'center'}}>
          <Icon name="lock" size={14} color={or}/>Renouveler à mon tarif garanti
        </button>
      )}
    </div>
  );
};

// Point d'entrée UNIQUE pour "payer" — utilisé par Nos Tarifs, le bloc upsell sidebar, et le chatbot.
// Vérifie la connexion Google, mémorise l'intention si pas connecté, reprend automatiquement après connexion.
const startCheckout = (productId, setPaymentProductId) => {
  // Cause profonde corrigée (chatbot — et tous les autres boutons de paiement d'AdBoard —
  // redirigeaient vers "connecte-toi d'abord" au lieu d'ouvrir directement le paiement) :
  // cette fonction forçait une connexion Google AVANT même d'afficher le popup Chariow. Sur la
  // page de vente, on peut payer sans être connecté — la connexion ne redevient obligatoire que
  // plus tard, naturellement, quand on essaie de créer un produit. Ce même principe s'applique
  // maintenant ici : le paiement s'ouvre toujours directement, connecté ou non.
  const user = sbAuth.getUser();
  if (user) adstackTrackFunnelAdboard('paiement_initie', user.id);
  setPaymentProductId(productId);
};

const triggerChariowCheckout = async (plan, cycle, user, popup) => {
  adstackTrackFunnelAdboard('paiement_initie', user?.id);
  const cycleData = plan[cycle];
  const checkoutUrl = cycleData.checkout;
  try {
    const r = await fetch('https://adstack-server.onrender.com/create-checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        product_id: checkoutIdFor(plan.id, cycle),
        email: user.email,
        user_id: user.id,
        plan: plan.id,
        cycle,
      })
    });
    const data = await r.json();
    const url = data.checkout_url || checkoutUrl;
    if (popup === window) { window.location.href = url; }
    else { popup.location.href = url; }
  } catch(e) {
    if (popup === window) { window.location.href = checkoutUrl; }
    else { popup.location.href = checkoutUrl; }
  }
};

const FAQ_ITEMS = [
  {
    q: "Qu'est-ce qu'AdBoard exactement ?",
    a: "AdBoard est la plateforme d'AdStack : vous ajoutez vos produits, et notre équipe produit pour vous des créatives publicitaires (vidéos et images Meta Ads), livrées directement dans votre galerie. À partir de PERF+, vous recevez aussi les textes publicitaires (Ad Copies) et les données de votre marché."
  },
  {
    q: "Quelle est la différence entre les formules ?",
    a: "Chaque lot = 2 vidéos et 4 images. PERF+ : 24 créatives par mois (jusqu'à 4 lots), 4 produits, Ad Copies et Données Marché, 2 membres d'équipe, production en 48h. GROWTH : 48 créatives par mois (jusqu'à 8 lots), 8 produits, 5 membres, production en 24h. SCALE : 96 créatives par mois (jusqu'à 16 lots), 16 produits, plus de 10 membres, production en 24h avec file prioritaire. Vos créatives du mois sont disponibles dès le paiement : vous les demandez lot après lot, quand vous voulez (jusqu'à 6 lots par jour). Une garantie de 60 jours accompagne PERF+, GROWTH et SCALE."
  },
  {
    q: "En combien de temps mes créatives sont-elles livrées ?",
    a: "48 h maximum avec ONE SHOT et PERF+, 24 h avec GROWTH et SCALE (SCALE passe en priorité). Vous suivez l'avancement dans l'onglet Suivi, et vous recevez une notification et un email dès que vos créatives sont prêtes."
  },
  {
    q: "Comment télécharger mes créatives ?",
    a: "Dans la Galerie, ouvrez une créative et touchez Télécharger. Pour en récupérer plusieurs, touchez Sélectionner, cochez vos créatives (ou Tout sélectionner après avoir filtré), puis Télécharger : chaque créative arrive comme un fichier séparé, prêt à être envoyé dans votre gestionnaire de publicités, sans archive à extraire."
  },
  {
    q: "Que contient la section Ad Copies ? (à partir de PERF+)",
    a: "Pour chaque angle, vous trouvez 5 titres et 1 texte principal, correspondant aux deux champs de texte de Meta Ads, avec un aperçu de la pub et les 3 créatives de l'angle. Touchez un titre pour le voir dans l'aperçu, puis copiez-le et collez-le dans votre gestionnaire de publicités."
  },
  {
    q: "Que contient la section Données Marché ? (à partir de PERF+)",
    a: "Pour chaque produit : votre client idéal, la taille de votre marché, la concurrence, le meilleur moment de l'année pour pousser vos pubs, un prix conseillé (dans la devise de votre produit) et des recommandations concrètes pour vos prochaines campagnes."
  },
  {
    q: "Puis-je donner accès à mon équipe ?",
    a: "Oui, avec le Compte Employé, à partir de PERF+ : 2 membres avec PERF+, 5 avec GROWTH, plus de 10 avec SCALE. Depuis l'onglet Équipe, vous invitez une personne par e-mail et choisissez son rôle : media buyer, assistant, lecture seule ou personnalisé. Un membre ne peut jamais rien supprimer ; il peut annuler une demande qu'il a lui-même faite."
  },
  {
    q: "Puis-je changer de formule à tout moment ?",
    a: "Oui. Vous pouvez changer de formule depuis l'onglet Forfait à tout moment ; le changement prend effet immédiatement."
  },
  {
    q: "Comment se passe le paiement ?",
    a: "Le paiement est traité de façon sécurisée par notre partenaire Chariow. Nous ne stockons jamais vos informations bancaires directement. Votre historique de paiements est dans l'onglet Facturation."
  },
  {
    q: "Une créative m'a plu : comment continuer dans cette direction ?",
    a: "Ouvrez-la dans la Galerie et touchez « Nouvelle production sur cet angle ». Votre prochain lot reprend le même angle et le même style, avec de nouveaux textes et de nouvelles scènes, pour ne pas lasser votre audience. Les autres angles du lot restent nouveaux."
  },
  {
    q: "Une créative me plaît moins : que se passe-t-il ?",
    a: "Dites-le avec « Mon avis » sur la créative : ce que vous adorez, ce que vous voudriez voir évoluer. Chaque créative livrée est définitive, mais vos avis sont relus avant chacune de vos prochaines productions : plus vous en donnez, plus vos lots suivants vous ressemblent."
  },
  {
    q: "À quoi sert « Ajouter mes résultats » ?",
    a: "Indiquez les ventes, les dépenses ou le ROAS d'une créative (tout est facultatif). Elle est classée automatiquement parmi vos Top Performers, et vos prochaines productions s'appuient sur ce qui vend vraiment."
  },
  {
    q: "Qu'est-ce que l'offre ONE SHOT ?",
    a: "Un achat unique pour tester AdStack sur un produit : 6 créatives (2 vidéos et 4 images), livrées sous 48 h. Pour recevoir des créatives chaque mois, choisissez PERF+, GROWTH ou SCALE."
  },
  {
    q: "Mes données sont-elles en sécurité ?",
    a: "Oui. Vos informations sont hébergées de façon sécurisée et ne sont jamais revendues à des tiers à des fins publicitaires. Le détail complet est disponible dans notre Politique de confidentialité ci-dessous."
  },
  {
    q: "Pourquoi ma demande est-elle parfois refusée ?",
    a: "Pour garantir que tout le monde soit livré dans les temps, la production est plafonnée à 36 créatives en cours simultanément sur une fenêtre glissante de 24h, tous produits confondus. Si vous atteignez cette limite, on vous indique l'heure exacte à laquelle vous pourrez réessayer — ou vous pouvez annuler une demande en cours pour libérer de la place immédiatement."
  },
  {
    q: "Puis-je annuler une demande en cours ?",
    a: "Oui, depuis l'onglet Suivi, tant que la production n'a pas démarré. L'annulation est immédiate et les créatives correspondantes redeviennent disponibles. Vos demandes terminées restent consultables dans l'historique du Suivi."
  },
  {
    q: "Qui est Ava, l'assistante dans le coin de l'écran ?",
    a: "Ava est notre assistante intégrée à AdBoard : elle connaît votre compte, vos produits, vos créatives livrées, vos données marché et les avis que vous nous avez donnés. Posez-lui vos questions directement, elle répond en tenant compte de votre situation réelle plutôt que de réponses génériques."
  },
];

const Faq = () => {
  const isMobile = useIsMobile();
  const [openIdx, setOpenIdx] = useState(0);
  return (
    <div style={{maxWidth:720, margin:'0 auto', padding: isMobile ? '20px 16px 60px' : '32px 24px 80px'}}>
      <h1 style={{fontSize:isMobile?20:24, fontWeight:800, color:C.text, margin:'0 0 8px',display:'flex',alignItems:'center',gap:10}}><TuileTitre icon="help"/>FAQ & Aide</h1>
      <p style={{fontSize:13, color:C.sec, margin:'0 0 24px', lineHeight:1.6}}>Les réponses aux questions les plus fréquentes sur AdBoard.</p>

      {FAQ_ITEMS.map((item, i) => (
        <div key={i} style={cs({marginBottom:10, overflow:'hidden'})}>
          <button onClick={() => setOpenIdx(openIdx === i ? null : i)} style={{
            width:'100%', display:'flex', alignItems:'center', justifyContent:'space-between', gap:12,
            padding:'14px 16px', background:'transparent', border:'none', cursor:'pointer',
            fontFamily:'inherit', textAlign:'left',
          }}>
            <span style={{fontSize:13.5, fontWeight:700, color:C.text}}>{item.q}</span>
            <Icon name={openIdx === i ? 'x' : 'plus'} size={14} color={C.sec}/>
          </button>
          {openIdx === i && (
            <div style={{padding:'0 16px 16px', fontSize:13, color:C.sec, lineHeight:1.6}}>
              {item.a}
            </div>
          )}
        </div>
      ))}

      <div style={{marginTop:28, padding:'16px', borderTop:`1px solid ${C.border}`, fontSize:12, color:C.sec, lineHeight:1.8}}>
        <div>Une autre question ? Écrivez-nous à <a href="mailto:thefirstquality01@gmail.com" style={{color:'#5B8DEF'}}>thefirstquality01@gmail.com</a></div>
        <div>Pour savoir comment vos données sont traitées, consultez notre <a href="/privacy.html" target="_blank" rel="noopener noreferrer" style={{color:'#5B8DEF'}}>Politique de confidentialité</a>.</div>
      </div>
    </div>
  );
};

const Tarifs = ({convertPrice=(f=>f.toLocaleString('fr-FR')+' FCFA'), subscription=null, credits=null, onOpenPayment=null, user=null}) => {
  const isMobile = useIsMobile();
  const quarterly = false; // abonnement mensuel uniquement (le trimestriel n'est plus vendu)
  const onCta = async (plan) => {
    const cycle = quarterly ? 'quarterly' : 'monthly';
    const cycleData = plan[cycle];
    try { window.fbq && window.fbq('track', 'InitiateCheckout', { content_name: plan.name, value: cycleData.price, currency: 'XOF' }); } catch(e) {}
    try { window.twq && window.twq('track', 'InitiateCheckout', { content_name: plan.name, value: cycleData.price, currency: 'XOF' }); } catch(e) {}
    const productId = checkoutIdFor(plan.id, cycle);
    if (onOpenPayment && productId) { startCheckout(productId, onOpenPayment); return; }
    // Filet de sécurité si jamais le produit n'est pas reconnu : ouvrir le checkout classique
    const user = sbAuth.getUser();
    if (!user) { localStorage.setItem('adstack_pending_plan', JSON.stringify({ ...plan, cycle })); sbAuth.signInWithGoogle(); return; }
    const popup = window.open('', '_blank') || window;
    triggerChariowCheckout(plan, cycle, user, popup);
  };
  const userPlan = subscription?.active ? subscription?.plan : null;
  const tarifP = useTarifProtege();   // tarif-protege-v1
  const renouvelerGaranti = () => { const pl = PLANS.find(x => x.id === tarifP.plan); if (tarifP.checkout_id && pl) onCta(pl); else renouvelerParWhatsApp(tarifP); };

  // Inject gradient animation CSS
  useEffect(() => {
    if (document.getElementById('tarifs-gradient-css')) return;
    const s = document.createElement('style');
    s.id = 'tarifs-gradient-css';
    s.textContent = `
      @keyframes gradientFlow {
        0%   { background-position: 0% 50%; }
        50%  { background-position: 100% 50%; }
        100% { background-position: 0% 50%; }
      }
      .headline-gradient {
        background: linear-gradient(90deg, #1FB6FF, #5B8DEF, #8AB4F8, #1FB6FF);
        background-size: 250% auto;
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
        background-clip: text;
        animation: gradientFlow 4s ease infinite;
        display: inline;
      }
      .cta-btn-active:hover {
        opacity: 0.88;
        transform: translateY(-1px);
        box-shadow: 0 8px 24px rgba(45,127,249,0.45) !important;
      }
    `;
    document.head.appendChild(s);
    return () => { const el = document.getElementById('tarifs-gradient-css'); if(el) el.remove(); };
  }, []);

  return (
    <div>
      {/* ── Header ── */}
      <div style={{marginBottom:28}}>
        <div style={{fontSize:11,color:C.sec,fontWeight:700,letterSpacing:'2px',textTransform:'uppercase',marginBottom:10}}>
          Votre forfait
        </div>
        <h1 style={{fontSize:isMobile?28:34,fontWeight:900,margin:'0 0 12px',lineHeight:1.15,letterSpacing:'-0.5px'}}>
          Choisissez le <span className="headline-gradient">système créatif</span> adapté à votre <span className="headline-gradient">croissance</span>
        </h1>
        <p style={{fontSize:14,color:C.sec,margin:0,lineHeight:1.5,maxWidth:520}}>
          Nous gérons la stratégie, la production et l'amélioration de vos publicités pour vous faire gagner du temps et vous aider à développer vos ventes, semaine après semaine.
        </p>
      </div>

      {/* ── Consommation du mois : la valeur reçue, avant le prix ── */}
      {subscription?.active && subscription?.type !== 'pack' && credits && (credits.total || 0) > 0 && (() => {
        const total = credits.total, utilisees = Math.min(credits.used || 0, total);
        const pct = Math.min(100, Math.round(utilisees / total * 100));
        return (
          <div data-testid="conso-forfait" style={{padding:'14px 16px',borderRadius:11,background:C.card,border:`1px solid ${C.border}`,marginBottom:18}}>
            <div style={{display:'flex',alignItems:'baseline',justifyContent:'space-between',gap:10,marginBottom:9,flexWrap:'wrap'}}>
              <div style={{fontSize:12.5,color:C.text,fontWeight:700}}>Votre forfait en ce moment</div>
              <div style={{fontSize:12,color:C.sec}}><b style={{color:C.text,fontFamily:"'DM Mono',monospace"}}>{utilisees}</b> créatives utilisées sur <b style={{color:C.text,fontFamily:"'DM Mono',monospace"}}>{total}</b> ce mois-ci</div>
            </div>
            <div style={{height:4,borderRadius:3,background:'rgba(255,255,255,0.07)',overflow:'hidden'}}><div style={{height:'100%',width:`${pct}%`,borderRadius:3,background:'linear-gradient(90deg,#5B8DEF,#1FB6FF)'}}/></div>
          </div>
        );
      })()}

      {subscription?.active && <AnnonceTarif tp={tarifP} convertPrice={convertPrice} isMobile={isMobile} onRenouveler={renouvelerGaranti}/>}

      {/* ── Paiement sécurisé — visible sur PC ── */}
      {!isMobile && (
        <div style={{display:'flex',alignItems:'center',gap:10,padding:'12px 16px',borderRadius:11,background:'rgba(45,127,249,0.07)',border:`1px solid rgba(45,127,249,0.22)`,marginBottom:20,flexWrap:'wrap'}}>
          <span style={{width:30,height:30,borderRadius:9,background:'rgba(45,127,249,0.15)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}><Icon name="lock" size={15} color={C.accent}/></span>
          <div style={{fontSize:12.5,color:C.text,lineHeight:1.4}}>
            <strong style={{color:C.accent}}>Paiement sécurisé.</strong> <span style={{color:C.sec}}>Sans engagement caché, résiliable à tout moment.</span>
          </div>
        </div>
      )}

      {/* ── Plan cards ── */}
      <div style={isMobile
        ? {display:'flex',flexDirection:'column',gap:14,marginBottom:20}
        : {display:'flex',flexDirection:'row',gap:14,marginBottom:20,overflowX:'auto',paddingBottom:8}
      }>
        {PLANS.map(p => {
          const selectedCycle = quarterly ? 'quarterly' : 'monthly';
          const sameTier = userPlan === p.id;
          // Abonnements créés avant l'ajout du cycle trimestriel → toujours mensuel historiquement
          const currentCycle = subscription?.cycle || 'monthly';
          const isCurrent = subscription?.active && sameTier && (currentCycle === selectedCycle);
          const isCycleUpsell = sameTier && currentCycle !== selectedCycle && selectedCycle === 'quarterly';   // même palier, passer au trimestriel
          const isCycleDowngradeCycle = sameTier && currentCycle !== selectedCycle && selectedCycle === 'monthly'; // même palier, repasser au mensuel
          const PLAN_ORDER = { oneshot:0, discovery:0, test:1, starter:2, pro:3, scale:4 };
          const isDowngrade = userPlan && !sameTier && PLAN_ORDER[p.id] < PLAN_ORDER[userPlan];
          const isUpgrade = userPlan && !sameTier && PLAN_ORDER[p.id] > PLAN_ORDER[userPlan];
          const cycleData = quarterly ? p.quarterly : p.monthly;
          // Fonctionnalités : texte fourni par Amar (27 oct. 2026), propre à chaque offre — voir PLANS.
          const featureGroups = [ { titre:'', lead:p.lead, items:p.features } ];
          return (
            <div key={p.id}
              style={{
                background: p.best
                  ? 'linear-gradient(180deg,rgba(45,127,249,0.10),rgba(45,127,249,0.03))'
                  : C.card,
                border:`1px solid ${isCurrent?'rgba(255,255,255,0.28)':p.best?'rgba(45,127,249,0.38)':C.border}`,
                borderRadius:14, padding:'22px', display:'flex', flexDirection:'column',
                position:'relative', transition:'transform 0.2s, box-shadow 0.2s',
                ...(isMobile ? {} : {flex:'1 1 0', minWidth:230}),
              }}
              onMouseEnter={e=>{e.currentTarget.style.transform='translateY(-3px)';e.currentTarget.style.boxShadow='0 14px 32px rgba(0,0,0,0.35)';}}
              onMouseLeave={e=>{e.currentTarget.style.transform='translateY(0)';e.currentTarget.style.boxShadow='none';}}
            >
              {/* Badge — masqué si le pack est épuisé (il a "déjà tout reçu de nous", ce n'est
                  plus vraiment "son plan actuel" au sens où on l'entend pour un abonnement) */}
              {isCurrent && (
                <div style={{position:'absolute',top:-1,left:'50%',transform:'translateX(-50%)',background:'rgba(255,255,255,0.9)',color:'#0A0A0E',fontSize:9,fontWeight:900,padding:'3px 14px',borderRadius:'0 0 7px 7px',letterSpacing:'0.5px',textTransform:'uppercase',whiteSpace:'nowrap'}}>
                  VOTRE PLAN ACTUEL
                </div>
              )}
              {p.best && !isCurrent && (
                <div style={{position:'absolute',top:-1,left:'50%',transform:'translateX(-50%)',background:`linear-gradient(90deg,${C.accent},#0B3D91)`,color:'#fff',fontSize:9,fontWeight:900,padding:'3px 14px',borderRadius:'0 0 7px 7px',letterSpacing:'0.5px',textTransform:'uppercase',whiteSpace:'nowrap'}}>
                  RECOMMANDÉ
                </div>
              )}

              <div className="headline-gradient" style={{fontSize:22,fontWeight:900,marginTop:isCurrent||p.best?10:2,marginBottom:8,letterSpacing:'-0.3px',textTransform:'uppercase',lineHeight:1.05}}>{p.name}</div>
              {p.badge && (
                <div style={{display:'inline-flex',alignSelf:'flex-start',alignItems:'center',padding:'3px 10px',borderRadius:20,background:p.best?'rgba(45,127,249,0.15)':'rgba(255,255,255,0.06)',border:`1px solid ${p.best?'rgba(45,127,249,0.3)':C.border}`,marginBottom:10}}>
                  <span style={{fontSize:10,fontWeight:800,color:p.color,letterSpacing:'0.2px'}}>{p.badge}</span>
                </div>
              )}
              <div style={{fontSize:11,color:C.text,lineHeight:1.4,marginBottom:14,minHeight:28}}>{p.tagline}</div>

              {/* Prix en FCFA, convertis dans la devise locale du visiteur via convertPrice()
                  (geo-détection + taux de change) — Chariow reste la source de vérité au
                  moment du checkout, cet affichage n'est qu'indicatif. */}
              <div style={{display:'flex',alignItems:'baseline',gap:4,marginBottom:6,flexWrap:'wrap'}}>
                {(() => { const garanti = isCurrent && tarifP && tarifP.concerne && tarifP.plan === p.id; const prix = garanti ? tarifP.prix_entree : cycleData.price; return <>
                <span style={{fontSize:taillePrix(convertPrice(prix),30),fontWeight:900,fontFamily:"'DM Mono',monospace",color:C.text,lineHeight:1}}>{convertPrice(prix)}</span>
                <span style={{fontSize:11,color:C.sec}}>/ mois</span>
                {garanti && <div style={{flexBasis:'100%',fontSize:11,color:'#EAB308',fontWeight:600,marginTop:5}}>Tarif garanti · {convertPrice(cycleData.price)} à partir du {new Date(tarifP.date_hausse).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}</div>}
                </>; })()}
              </div>

              <div style={{height:1,background:C.border,marginBottom:16}}/>

              <div style={{flex:1,marginBottom:20,display:'flex',flexDirection:'column',gap:18}}>
                {featureGroups.map((groupe,g) => (
                  <div key={g}>
                    {groupe.titre && (
                    <div style={{fontSize:9.5,fontWeight:800,color:p.color,letterSpacing:'1.2px',marginBottom:9,opacity:0.85}}>
                      {groupe.titre}
                    </div>
                    )}
                    {groupe.lead && <div style={{fontSize:12.5,fontWeight:700,color:C.text,marginBottom:11}}>{groupe.lead}</div>}
                    <div style={{display:'flex',flexDirection:'column',gap:11}}>
                      {groupe.items.map((f,j) => (
                        <div key={j} style={{display:'flex',alignItems:'flex-start',gap:10}}>
                          <span style={{flexShrink:0,marginTop:1,width:22,height:22,borderRadius:7,background:`${p.color}18`,display:'flex',alignItems:'center',justifyContent:'center'}}><Icon name="check" size={12} color={p.color}/></span>
                          <div style={{fontSize:12,color:C.sec,lineHeight:1.45}}><strong style={{color:C.text,fontWeight:700}}>{f.bold}</strong> {f.rest}</div>
                        </div>
                      ))}
                    </div>
                    {g < featureGroups.length-1 && <div style={{height:1,background:C.border,marginTop:16,opacity:0.6}}/>}
                  </div>
                ))}
              </div>

              {/* CTA Button */}
              <button
                onClick={() => onCta(p)}
                className={(isDowngrade || isCycleDowngradeCycle) ? '' : 'cta-btn-active'}
                style={{
                  width:'100%', padding:'12px', borderRadius:9, fontFamily:'inherit',
                  border: (isDowngrade || isCycleDowngradeCycle) ? `1px solid ${C.borderM}` : 'none', cursor: 'pointer',
                  fontWeight:700, fontSize:13, transition:'all 0.2s',
                  display:'flex', alignItems:'center', justifyContent:'center', gap:6,
                  background: (isDowngrade || isCycleDowngradeCycle)
                    ? 'transparent'
                    : 'linear-gradient(135deg,#5B8DEF,#0B3D91)',
                  color: (isDowngrade || isCycleDowngradeCycle) ? C.sec : '#fff',
                  boxShadow: (isDowngrade || isCycleDowngradeCycle) ? 'none' : '0 4px 16px rgba(45,127,249,0.35)',
                }}
              >
                {isCurrent
                  ? (<>Renouveler le forfait <Icon name="arrow" size={13} color="#fff"/></>)
                  : isCycleUpsell
                    ? (<>Passer au trimestriel <Icon name="arrow" size={13} color="#fff"/></>)
                    : isCycleDowngradeCycle
                      ? (<>Repasser au mensuel</>)
                      : isDowngrade
                        ? (<>Repasser à cette offre <Icon name="arrow" size={13} color="#fff"/></>)
                        : isUpgrade
                          ? (<>Passer à cette offre <Icon name="arrow" size={13} color="#fff"/></>)
                          : (<>{p.ctaText} <Icon name="arrow" size={13} color="#fff"/></>)
                }
              </button>

              {!isCurrent && (
                <div style={{marginTop:10,textAlign:'center',fontSize:10,color:C.muted}}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:4}}><Icon name="lock" size={10} color={C.muted}/> Paiement sécurisé</span>
                  
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ── Vue Démo : charge la mindmap dans un iframe ──────────────────────────────
const DemoPreview = ({slug}) => {
  if (!slug) return (
    <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',height:'100%',gap:16,padding:40,textAlign:'center'}}>
      <Icon name="eye" size={48} color={C.muted}/>
      <div style={{fontSize:18,fontWeight:700,color:C.text}}>Aucune démo à afficher</div>
      <div style={{fontSize:13,color:C.sec,maxWidth:400}}>
        Dès que votre agence aura généré votre démonstration, elle apparaîtra ici avec l'analyse de marché, le persona cible et vos créatives Meta Ads.
      </div>
    </div>
  );
  return (
    <div style={{position:'relative',width:'100%',height:'100%'}}>
      <iframe
        src={`/demo/${slug}.html`}
        style={{width:'100%',height:'100%',border:'none',display:'block'}}
        title="Démo AdStack"
        allow="fullscreen"
      />
    </div>
  );
};

export default function Platform() {
  const SECTION_PATHS = { equipe:'team', facturation:'billing', tarifs:'offers', produits:'products', galerie:'gallery', copies:'copies', marche:'market', suivi:'tracking', notifications:'notifications', demo:'demo', faq:'faq', commentaires:'feedback', avis:'voice' };
  const PATH_TO_SECTION = Object.fromEntries(Object.entries(SECTION_PATHS).map(([k,v])=>[v,k]));
  // offres-v1 : les offres affichées sont relues dans /offres.json au chargement ; l'écran se redessine quand elles arrivent.
  const [, setOffresV] = useState(0);
  useEffect(() => { const f = () => setOffresV(v => v + 1); window.addEventListener('adstack-offres', f); chargerOffresLive(); return () => window.removeEventListener('adstack-offres', f); }, []);

  const [section, _setSection] = useState(() => {
    try {
      // Priorité 1 : lien direct type /adboard/offers
      const path = window.location.pathname.replace(/^\/adboard\/?/, '').replace(/\/$/, '');
      if (path && PATH_TO_SECTION[path]) return PATH_TO_SECTION[path];
      return sessionStorage.getItem('adstack_section')
        || localStorage.getItem('adstack_section')
        || 'galerie';   // v : première arrivée → la galerie (aperçu flouté des créatives), plus « Mes produits »
    } catch(e) { return 'galerie'; }
  });
  const setSection = (s) => {
    _setSection(s);
    if (s === 'tarifs') adstackTrackFunnelAdboard('ajout_panier', user?.id);
    try {
      sessionStorage.setItem('adstack_section', s);
      localStorage.setItem('adstack_section', s);
      const path = SECTION_PATHS[s];
      if (path) window.history.replaceState({}, '', `/adboard/${path}`);
      // Marquer la section comme vue (fait disparaître son badge de nouveau contenu)
      if (['galerie','copies','marche'].includes(s)) {
        const counts = { galerie: totalCreatives, copies: totalAngles, marche: totalMarche, ...seenCounts };
        counts[s] = s === 'galerie' ? totalCreatives : s === 'copies' ? totalAngles : totalMarche;
        localStorage.setItem('adstack_seen_counts', JSON.stringify(counts));
      }
    } catch(e) { console.warn('[refreshUserData] Échec du rafraîchissement :', e.message); }
  };
  const [isDemo, setIsDemo] = useState(false);
  const pendingPurchaseRef = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const touchStartY = useRef(0);
  const mainRef = useRef(null);
  // Garde synchrone contre les appels chevauchants — cause profonde probable du chaos remonté
  // (demandes qui apparaissent/disparaissent, jauge qui saute) : le sondage automatique toutes les
  // 10s pouvait déclencher un NOUVEL appel avant que le précédent soit terminé, si le serveur
  // Render met plus de 10s à répondre (très plausible s'il vient de s'endormir) — deux requêtes
  // en vol simultanément, celle qui répond en DERNIER écrasait l'état avec des données parfois
  // plus anciennes que celles déjà affichées, peu importe l'ordre réel des réponses.
  const refreshEnCoursRef = useRef(false);
  // Ouverture automatique du formulaire produit — une seule fois par session, juste après la
  // toute première connexion réussie sur un compte à 0 produit (typiquement un client qui vient
  // de payer sur la page de vente et atterrit sur Mes Produits). Sans ce garde-fou, chargerDonneesUtilisateur()
  // étant rappelée à chaque retour sur l'onglet, le formulaire se rouvrirait à répétition tant
  // que le compte n'a toujours pas de produit — agaçant plutôt qu'utile après la première fois.
  const autoOpenProductFormDoneRef = useRef(false);

  // Rafraîchit toutes les données utilisateur (abonnement, produits, briefs) — utilisé par le pull-to-refresh
  const refreshUserData = async () => {
    if (!user) return;
    if (refreshEnCoursRef.current) return; // un rafraîchissement est déjà en vol — on l'ignore plutôt que de le chevaucher
    refreshEnCoursRef.current = true;
    setIsRefreshing(true);
    try {
      const session = await sbAuth.refreshSession();
      if (!session) { return; }
      const [prods, sub] = await Promise.all([sbProducts.load(session), sbSubs.load(session)]);
      if (prods) setProducts(prods);
      setSubscription(sub);
      if (prods?.length > 0) {
        const bs = await sbBriefs.loadForProducts(session, prods.map(p=>p.id));
        setAllBriefs(bs);
        const map = {};
        bs.forEach(b => { if (!map[b.product_id]) map[b.product_id] = b; });
        setBriefs(map);
      }
      setCreditsDataReady(true);
      const notifs = await sbNotifications.load(session);
      if (notifs) {
        setNotifications(notifs);
        setUnreadCount(notifs.filter(n => !n.read).length);
      }
    } catch(e) {
    } finally {
      refreshEnCoursRef.current = false;
      setTimeout(() => setIsRefreshing(false), 500);
    }
  };

  // Pull-to-refresh tactile — actif uniquement si le contenu est tout en haut.
  // Tolérance de quelques pixels plutôt qu'une égalité stricte à 0 : sur iOS, le scroll
  // élastique/momentum ne se stabilise pas toujours pile à 0px (0.4px, 1px...), ce qui
  // bloquait silencieusement le geste environ une fois sur deux avec une égalité stricte.
  const enHaut = () => (mainRef.current?.scrollTop || 0) <= 3;
  const handleTouchStart = (e) => {
    // Ne jamais initier le tirer-pour-rafraîchir depuis un champ de saisie — un simple tap
    // avec un micro-mouvement du doigt peut sinon déclencher un léger pullDistance, qui
    // applique une transformation sur le conteneur juste au moment où le clavier devrait
    // s'ouvrir, et casse les deux (clavier qui ne vient pas + zone du spinner qui s'affiche).
    const cible = e.target;
    if (cible && (cible.tagName === 'TEXTAREA' || cible.tagName === 'INPUT' || cible.isContentEditable)) {
      touchStartY.current = 0;
      return;
    }
    touchStartY.current = enHaut() ? e.touches[0].clientY : 0;
  };
  const handleTouchMove = (e) => {
    if (!touchStartY.current || isRefreshing) return;
    const delta = e.touches[0].clientY - touchStartY.current;
    if (delta > 0 && enHaut()) {
      setPullDistance(Math.min(delta, 100));
    }
  };
  const handleTouchEnd = () => {
    if (pullDistance > 65 && !isRefreshing) refreshUserData();
    setPullDistance(0);
    touchStartY.current = 0;
  };

  const [collapsed, setCollapsed] = useState(false);
  const wsResolvedRef = useRef(false);
  const wsAtRef = useRef(0);
  const [, setWsTick] = useState(0);

  // Événement AddToCart — dès que la section Tarifs devient active
  useEffect(() => {
    if (section === 'tarifs') {
      try { window.fbq && window.fbq('track', 'AddToCart', { content_name: 'Voir les offres' }); } catch(e) {}
      try { window.twq && window.twq('track', 'AddToCart', { content_name: 'Voir les offres' }); } catch(e) {}
      // Tracking léger pour le nudge push "vu Tarifs sans payer"
      if (user?.id) {
        fetch('https://adstack-server.onrender.com/track-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: user.id, event_key: 'viewed_pricing' })
        }).catch(()=>{});
      }
    }
  }, [section]);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [products, setProducts] = useState(INITIAL_PRODUCTS);

  // Précharge chaque MINIATURE de créative en arrière-plan dès qu'elle apparaît dans products —
  // le navigateur la met en cache HTTP standard. Résultat recherché : au moment où le client
  // ouvre réellement la Galerie, l'image est déjà en cache, donc affichage instantané.
  // ⚠️ CRITIQUE : ne JAMAIS précharger c.imageUrl (pleine résolution, souvent plusieurs Mo).
  // Ce useEffect tourne sur TOUTES les pages d'AdBoard, pas seulement la Galerie — précharger
  // les images pleine résolution ici téléchargeait silencieusement tout le catalogue de
  // créatives de l'utilisateur à chaque visite, indépendamment de ce qu'il consultait
  // réellement. C'est ce qui a fait exploser l'egress Supabase (11,73 Go / 5,5 Go de quota).
  useEffect(() => {
    const urls = products.flatMap(p => (p.creatives || []).map(c => c.thumbUrl)).filter(Boolean);
    urls.forEach(url => { const img = new Image(); img.src = url; });
  }, [products]);

  // ── Badges "nouveau contenu" (Galerie/Ad Copies/Données Marché) — même principe que
  // Notifications : compare le total actuel au dernier total vu (localStorage), affiche
  // la différence, se remet à zéro dès que le client ouvre la section concernée. ──
  const totalCreatives = products.reduce((s,p) => s + (p.creatives||[]).length, 0);
  const totalAngles = products.reduce((s,p) => s + (p.deliveries||[]).reduce((s2,d) => s2 + (d.angles?.length||0), 0), 0);
  const totalMarche = products.filter(p => p.marche).length;
  const seenCounts = (() => {
    try { return JSON.parse(localStorage.getItem('adstack_seen_counts') || '{}'); } catch(e) { return {}; }
  })();
  const sectionBadges = {
    galerie: Math.max(0, totalCreatives - (seenCounts.galerie||0)),
    copies: Math.max(0, totalAngles - (seenCounts.copies||0)),
    marche: Math.max(0, totalMarche - (seenCounts.marche||0)),
  };
  const [demoSlug, setDemoSlug] = useState(null);
  const isMobile = useIsMobile();

  // ── Auth state ──
  const [user, setUser] = useState(() => sbAuth.getUser());
  const [showLogin, setShowLogin] = useState(false);
  const [loginAutoPrompt, setLoginAutoPrompt] = useState(false);

  // ── Impersonation admin — voir /admin/impersonate côté serveur pour la vraie vérification
  // de sécurité (jamais fait confiance à un simple champ côté client, le serveur revérifie
  // cryptographiquement que la session envoyée appartient bien à l'admin avant d'agir).
  const ADMIN_EMAIL_UI = 'thefirstquality01@gmail.com';
  const [impersonating, setImpersonating] = useState(() => !!localStorage.getItem('sb_admin_original_session'));
  const startImpersonation = async (targetEmail) => {
    const session = sbAuth.getSession();
    if (!session?.access_token) { alert('Reconnectez-vous d\'abord.'); return; }
    try {
      const r = await fetch('https://adstack-server.onrender.com/admin/impersonate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
        body: JSON.stringify({ targetEmail })
      });
      const data = await r.json();
      if (!r.ok || !data.session) { alert('Échec : ' + (data.error || 'inconnu')); return; }
      // Range la session admin de côté — jamais écrasée, jamais perdue, sert à revenir.
      localStorage.setItem('sb_admin_original_session', JSON.stringify(session));
      localStorage.setItem('sb_admin_original_user', JSON.stringify(sbAuth.getUser()));
      localStorage.setItem('sb_session', JSON.stringify(data.session));
      localStorage.setItem('sb_user', JSON.stringify(data.session.user));
      window.location.reload();
    } catch (e) {
      alert('Erreur réseau : ' + e.message);
    }
  };
  const stopImpersonation = () => {
    const originalSession = localStorage.getItem('sb_admin_original_session');
    const originalUser = localStorage.getItem('sb_admin_original_user');
    if (originalSession) localStorage.setItem('sb_session', originalSession);
    if (originalUser) localStorage.setItem('sb_user', originalUser);
    localStorage.removeItem('sb_admin_original_session');
    localStorage.removeItem('sb_admin_original_user');
    window.location.reload();
  };

  // Déclenchement depuis le CRM (AdStats → carte client → "Aller sur son compte") — le
  // bouton d'admin dans AdBoard lui-même a été retiré, le point d'entrée est maintenant
  // exclusivement côté CRM, pour rester cohérent avec la demande explicite. Nécessite d'être
  // déjà connecté ici en tant qu'admin — sinon startImpersonation le signale proprement.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const targetEmail = params.get('impersonate');
    if (targetEmail && !impersonating) {
      startImpersonation(targetEmail);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Incitation "Ajouter à l'écran d'accueil" — universelle. Sur Android/Chromium, un vrai
  // bouton d'installation en un clic (API beforeinstallprompt, la seule plateforme qui le
  // permet réellement). Sur iOS, Apple n'expose AUCUNE API pour déclencher ça par code —
  // c'est une vraie limite plateforme, pas un manque d'effort : on ne peut qu'afficher des
  // instructions manuelles aussi claires que possible. ──
  // ── CTA global "Découvrir Nos Offres" — se déclenche après 15s passées sur la page démo,
  // mais reste affiché PARTOUT ensuite (toutes sections), tant que le prospect ne le ferme
  // pas explicitement (croix). Fermeture persistée — ne réapparaît jamais après ça. ──
  const [showOffersCta, setShowOffersCta] = useState(false);
  useEffect(() => {
    if (section !== 'demo' || showOffersCta) return;
    try { if (localStorage.getItem('adstack_offers_cta_dismissed')) return; } catch(e) {}
    const t = setTimeout(() => setShowOffersCta(true), 15000);
    return () => clearTimeout(t);
  }, [section, showOffersCta]);

  const [showInstallPrompt, setShowInstallPrompt] = useState(false);
  const deferredInstallPrompt = useRef(null);
  const [canAutoInstall, setCanAutoInstall] = useState(false);
  useEffect(() => {
    const onBeforeInstall = (e) => {
      e.preventDefault();
      deferredInstallPrompt.current = e;
      setCanAutoInstall(true);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);
  useEffect(() => {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    const isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    if (isStandalone) return;
    try {
      if (localStorage.getItem('adstack_install_prompted')) return;
    } catch(e) {}
    const t = setTimeout(() => {
      // Sur Android sans event beforeinstallprompt capté (déjà installé, ou navigateur non
      // compatible) et pas iOS non plus → rien de pertinent à montrer, on n'insiste pas.
      if (!isIOS && !deferredInstallPrompt.current) return;
      setShowInstallPrompt(true);
      try { localStorage.setItem('adstack_install_prompted', '1'); } catch(e) {}
    }, 45000);
    return () => clearTimeout(t);
  }, []);
  const lancerInstallation = async () => {
    if (!deferredInstallPrompt.current) return;
    deferredInstallPrompt.current.prompt();
    await deferredInstallPrompt.current.userChoice;
    deferredInstallPrompt.current = null;
    setShowInstallPrompt(false);
  };

  // ── Auto-prompt connexion Google après 60s (à CHAQUE session tant que non connecté) ──
  // Cause profonde corrigée (popup jamais revu après la 1ère fois) : localStorage mémorisait
  // "déjà montré" de façon permanente, sur l'appareil, pour toujours — dès la 1ère apparition,
  // il ne réapparaissait plus jamais, même sur une toute nouvelle session sans connexion.
  // sessionStorage se remet à zéro à chaque nouvelle session, ce qui est le comportement voulu.
  useEffect(() => {
    if (user) return;
    try {
      if (sessionStorage.getItem('adstack_login_prompted_session')) return;
    } catch(e) {}
    const t = setTimeout(() => {
      if (!sbAuth.getUser()) {
        setShowInstallPrompt(false); // jamais deux bandeaux/popups en même temps à l'écran
        setLoginAutoPrompt(true);
        setShowLogin(true);
        try { sessionStorage.setItem('adstack_login_prompted_session', '1'); } catch(e) {}
      }
    }, 60000);
    return () => clearTimeout(t);
  }, [user]);

  // ── Auto-prompt notifications push après 70s — passe D'ABORD par un écran maison expliquant
  // la valeur, et ne déclenche la VRAIE popup native du navigateur qu'après un clic volontaire.
  // Demander la permission brute sans contexte est un anti-pattern connu qui fait chuter le
  // taux d'acceptation — le navigateur affiche sa popup générique sans aucune explication. ──
  const [showPushPriming, setShowPushPriming] = useState(false);
  useEffect(() => {
    try {
      if (sessionStorage.getItem('adstack_push_prompted')) return;
    } catch(e) {}
    const t = setTimeout(async () => {
      try { sessionStorage.setItem('adstack_push_prompted', '1'); } catch(e) {}
      const status = await getPushStatus();
      if (status === 'default') {
        setShowInstallPrompt(false); // jamais deux bandeaux en bas de l'écran en même temps
        setShowPushPriming(true);
      }
    }, 90000);
    return () => clearTimeout(t);
  }, [user]);
  const activerNotifications = async () => {
    setShowPushPriming(false);
    await registerPushSubscription(user?.id);
  };

  // ── Notifications ──
  const [toasts, setToasts] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const notify = (message, type='info') => {
    const id = Date.now();
    setToasts(prev => [...prev, {id, message, type}]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 4500);
    // Sauvegarder en Supabase si connecté
    sbAuth.refreshSession().then(session => {
      if (session) {
        sbNotifications.create(session, message, type).then(() => {
          setNotifications(prev => [{id, user_id:'', message, type, read:false, created_at:new Date().toISOString()}, ...prev]);
          setUnreadCount(n => n + 1);
        });
      }
    });
  };

  const cancelCreatives = async (p) => {
    const session = await sbAuth.refreshSession();
    const brief = briefs[p.id];
    if (!brief) return;
    if (!peutAnnulerBrief(brief)) return; // un membre n'annule que ses propres demandes
    const ok = await sbBriefs.cancel(session, brief.id);
    if (ok) {
      setAllBriefs(prev => prev.map(b => b.id===brief.id ? {...b,status:'cancelled'} : b));
      setBriefs(prev => { const n={...prev}; delete n[p.id]; return n; });
      notify(`Commande annulée pour "${p.nom}"`, 'warning');
      notifyAction(sbAuth.getUser()?.id, 'request_cancelled', p.nom);
      for (let i=0; i<3; i++) {
        try {
          const r = await fetch('https://adstack-server.onrender.com/commandes/'+brief.id+'/delete', {
            method:'POST', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(12000),
            body: JSON.stringify({ source: 'client_cancel' })
          });
          if (r.ok) break;
        } catch(e) { await new Promise(res=>setTimeout(res,2000)); }
      }
    }
  };

  // Créer une demande + notifier Factory (webhook avec retry) — extrait de onConfirm pour être
  // réutilisable ailleurs (popup de plafond de production notamment). Cause du bug initial :
  // le popup de plafond appelait sbBriefs.create() en direct, sans jamais reproduire l'envoi du
  // webhook vers Factory qui suit — Factory ne recevait donc jamais ces demandes-là, exactement
  // comme cancelCreatives() existe déjà pour éviter la même erreur côté annulation.
  const creerDemandeEtNotifierFactory = async (product, qty, marchesChoisis = null, offreDuMoment = null, reprise = null) => {
    const session = await sbAuth.refreshSession();
    const brief = await sbBriefs.create(session, product.id, qty, marchesChoisis);
    if (!brief || brief.error) {
      const MSG = {
        credits_insuffisants: "Vos crédits sont insuffisants pour cette demande.",
        plafond_production: "Trop de créatives sont déjà en production. Réessayez dans quelques heures.",
        abonnement_inactif: "Votre abonnement n'apparaît pas comme actif. Contactez-nous, nous réglons cela tout de suite.",
        reseau: "Connexion impossible pour le moment. Réessayez dans un instant.",
      };
      notify((brief && MSG[brief.error]) || "Votre demande n'a pas pu être créée. Réessayez ou contactez-nous.", 'warning');
      return null;
    }
    if (!brief) return null;
    setAllBriefs(prev => [...prev, brief]);
    setBriefs(prev => ({...prev, [product.id]: brief}));
    notify(`Demande de ${qty} créatives envoyée — livraison sous ${delaiH()}h`, 'brief');
    { const h = annulH(); setAnnulInfo({ qty, nom: product.nom || 'votre produit', heures: h, limite: new Date(new Date(brief.created_at || Date.now()).getTime() + h * 3600000) }); }

    const pastBriefs = allBriefs.filter(b => b.product_id === product.id && briefCompteCredits(b));
    const webhookPayload = {
      brief_id: brief.id,
      user_id: user?.id,
      user_email: user?.email,
      plan: subscription?.plan || 'starter',
      quantity: qty,
      product: {
        id: product.id, nom: product.nom, pricing: product.pricing,
        // Marchés choisis pour CETTE demande (sous-ensemble des marchés du produit) ; à défaut, tous les marchés du produit.
        pays: (marchesChoisis?.length ? marchesChoisis.join(', ') : product.pays),
        marches: marchesChoisis?.length ? marchesChoisis : parseMarches(product.pays),
        // Prix propres à certains pays (facultatif) : vide = même prix partout.
        prix_par_pays: prixParPaysNettoye(product),
        documents: (product.documents || []).map(d => ({ name: d.name, url: d.url })),
        // Offre saisie dans le pop-up pour CETTE demande seulement (la fiche produit n'est pas modifiée).
        promo: offreDuMoment || product.promo || '', promo_ponctuelle: !!offreDuMoment, cible: product.cible || '', utilite: product.utilite || '',
        couleur1: product.couleur1 || '', couleur2: product.couleur2 || '', couleur3: product.couleur3 || '',
        photo_url: product.photo_url || null,
        photo_base64: product.photo?.startsWith('data:') ? product.photo : null,
        // Carrousel complet — Factory choisit lui-même la vraie photo produit dedans (pas
        // forcément celle présélectionnée côté AdBoard), avant de lancer le pipeline qualité
        // habituel sur l'image retenue.
        galerie_images: product.galerie_images || [],
        // Infos de personnalisation (page produit v7.0) — toutes facultatives ; l'absence d'une info = on ne l'invente jamais.
        logo_url: product.logo || product.logo_url || null,
        galerie_aspects: product.galerie_aspects || {},
        avis_captures: product.avis_captures || [],
        avis_textes: product.avis_textes || [],
        garantie: product.garantie || '',
        livraison_paiement: product.livraison_paiement || '',
        notes: product.notes || '',
        // true = la cible a été proposée automatiquement et jamais modifiée par le client : ce n'est PAS une cible imposée.
        cible_auto: !!(product.cible && product.cible_auto),
        lien_page_produit: product.lien || null,
        marque: product.marque || null,
      },
      // reprise-angle-v1 — créative livrée que le client veut voir refaite : même angle, même CT, textes et scènes nouveaux.
      ...(reprise && reprise.id ? { reprise: { creative_id: reprise.id, angle: reprise.angle || '', ct: reprise.ct || '', format: reprise.type === 'video' ? 'video' : 'image', apercu: reprise.thumbUrl || reprise.imageUrl || '' } } : {}),
      history: {
        batches_count: pastBriefs.length,
        total_creatives_done: pastBriefs.reduce((s,b) => s+(b.credits_used||9), 0),
      }
    };
    // Envoi du webhook en fire-and-forget (jamais attendu) — comportement identique à l'original :
    // la création de la demande doit rester rapide pour l'utilisateur, la notification à Factory
    // se fait en arrière-plan, avec ses propres tentatives, sans bloquer l'interface.
    (async () => {
      for (let i=0; i<3; i++) {
        try {
          const r = await fetch('https://adstack-server.onrender.com/webhook/brief', {
            method:'POST', headers:{'Content-Type':'application/json', 'ngrok-skip-browser-warning':'1'},
            body: JSON.stringify(webhookPayload),
            signal: AbortSignal.timeout(15000)
          });
          if (r.ok) return;
        } catch(e) {
          if (i < 2) await new Promise(res => setTimeout(res, 3000));
          else console.warn('[Webhook] Échec après 3 tentatives:', e.message);
        }
      }
    })();
    return brief;
  };

  const [briefs, setBriefs] = useState({});
  const [allBriefs, setAllBriefs] = useState([]); // tous les briefs pour calcul crédits
  // Distingue "pas encore chargé" de "chargé et vide" — allBriefs=[] est l'état initial ET
  // l'état réel d'un compte sans aucune demande, les deux sont indiscernables sans ce flag.
  // Cause profonde d'un bug remonté en prod : avant que ce flag existe, computeCredits()
  // tournait sur allBriefs=[] pendant la fraction de seconde du chargement, affichant un
  // volume de crédits gonflé (aucune consommation comptée) — assez pour laisser le temps à un
  // clic rapide sur "Demander une production" de passer avec des chiffres faux. Le bouton doit
  // rester désactivé tant que ce flag n'est pas true, quel que soit ce que credits.available
  // affiche dans l'intervalle.
  const [creditsDataReady, setCreditsDataReady] = useState(false);
  const [subscription, setSubscription] = useState(null);
  const [creativesTarget, setCreativesTarget] = useState(null);
  const [repriseCible, setRepriseCible] = useState(null);   // reprise-angle-v1
  const [reAskConfirm, setReAskConfirm] = useState(null); // {product, canCancel} — confirmation stylée "déjà une demande en cours"
  const [plafondModal, setPlafondModal] = useState(null); // {product, qty, totalActuel, actifs, prochaineDateLibre} — plafond 36 images/24h dépassé
  const [consoModal, setConsoModal] = useState(null);     // consommation inhabituelle : {product, qty, marches, offre, reprise, ...consommationSuspecte}
  const [annulInfo, setAnnulInfo] = useState(null);       // demande confirmée : {qty, nom, heures, limite}
  const [consoEnvoi, setConsoEnvoi] = useState(false);
  // Garde synchrone (ref, pas state) contre le double-clic sur "Annuler" dans le popup de
  // plafond — la séquence annulation+recréation enchaîne plusieurs appels réseau avec retries,
  // largement assez long pour qu'un clic impatient déclenche une 2e exécution. Cette 2e exécution
  // relirait alors briefs[p.id] déjà mis à jour par la 1ère vers la NOUVELLE demande tout juste
  // créée, et l'annulerait à son tour sans que personne ne le comprenne — cause profonde exacte
  // du bug remonté ("ma demande de 27 a disparu quelques minutes après, comme auto-annulée").
  const plafondActionEnCoursRef = useRef(false);
  const [plafondBriefEnCours, setPlafondBriefEnCours] = useState(null); // id du brief en cours d'annulation, pour l'affichage
  const [paymentProductId, setPaymentProductId] = useState(null); // id produit Chariow pour la modale de paiement intégrée
  const [showPrepurchaseForm, setShowPrepurchaseForm] = useState(false);
  const [showPostpurchaseForm, setShowPostpurchaseForm] = useState(false);

  // ── Formulaire pré-achat : DÉSACTIVÉ (le pop-up quiz de la page de vente a été retiré, mais
  // ce formulaire pré-achat AdBoard reste désactivé pour l'instant). Code gardé intact ci-dessous
  // (return immédiat en premier) pour pouvoir le réactiver en une ligne si besoin plus tard. ──
  useEffect(() => {
    return; // eslint-disable-line no-unreachable
    // eslint-disable-next-line no-unreachable
    try {
      if (localStorage.getItem('adstack_prepurchase_form_done')) return;
      // Cause profonde corrigée (réapparaît dans la même visite après un simple abandon) :
      // rien ne mémorisait qu'il avait déjà été montré durant cette session précise — seule
      // la VALIDATION posait un flag permanent. sessionStorage comble cet intermédiaire :
      // remis à zéro à chaque nouvelle session (comportement voulu), mais empêche toute
      // réapparition tant qu'on reste dans la même.
      if (sessionStorage.getItem('adstack_prepurchase_shown_session')) return;
    } catch(e) {}
    const t = setTimeout(async () => {
      try {
        const session = await sbAuth.refreshSession();
        if (session) {
          const freshSub = await sbSubs.load(session);
          // Cause profonde corrigée (popup montré à un abonnement expiré) : sbSubs.load()
          // renvoie un objet non-null même pour un abonnement expiré (juste active:false) —
          // seul un utilisateur n'ayant JAMAIS souscrit reçoit null. Vérifier .active
          // seul laissait passer quiconque avait déjà été client mais dont l'offre a expiré.
          if (freshSub) return; // déjà pris une offre un jour (active ou non) — jamais ce popup
        }
      } catch(e) {}
      try { sessionStorage.setItem('adstack_prepurchase_shown_session', '1'); } catch(e) {}
      setShowPrepurchaseForm(true);
    }, 2 * 60 * 1000);
    return () => clearTimeout(t);
  }, []);

  // Vérifie si un achat vient de se conclure (appelé après fermeture de la modale de paiement)
  const checkRecentPurchase = async () => {
    try {
      if (localStorage.getItem('adstack_postpurchase_form_done')) return;
    } catch(e) {}
    for (const delay of [3000, 8000, 15000]) {
      await new Promise(res => setTimeout(res, delay));
      try {
        const session = await sbAuth.refreshSession();
        if (!session) continue;
        const freshSub = await sbSubs.load(session);
        if (freshSub?.active && freshSub.started_at) {
          const startedRecently = (Date.now() - new Date(freshSub.started_at).getTime()) < 10 * 60 * 1000;
          if (startedRecently) { setShowPostpurchaseForm(true); return; }
        }
      } catch(e) {}
    }
  };

  useEffect(() => {
    if (window.location.hash.includes('access_token')) {
      sbAuth.handleCallback();
      return;
    }
    const u = sbAuth.getUser();
    setUser(u);
    if (u) {
      // Attribution CRM — mêmes règles que dans handleCallback, mais pour un utilisateur déjà
      // connecté qui clique un NOUVEAU lien traqué (pas une nouvelle connexion). On veut le
      // dernier message cliqué avant l'achat, donc on met à jour à chaque nouvelle capture.
      try {
        const attribution = JSON.parse(localStorage.getItem('crm_attribution') || 'null');
        // Même fix que handleCallback : la campagne seule doit suffire à mettre à jour, un
        // prospect_id n'est pas toujours disponible (ex: statut WhatsApp).
        if (attribution?.campagne && u.user_metadata?.crm_last_campaign !== attribution.campagne) {
          sbAuth.updateUserMetadata({
            crm_prospect_id: attribution.prospect_id || null,
            crm_last_campaign: attribution.campagne,
          });
        }
      } catch(e) {}
      // Reprise automatique du checkout si l'utilisateur vient de se connecter pour payer
      try {
        const pendingProductId = localStorage.getItem('adstack_pending_checkout');
        if (pendingProductId) {
          localStorage.removeItem('adstack_pending_checkout');
          setSection('tarifs');
          setTimeout(() => { adstackTrackFunnelAdboard('paiement_initie', u?.id); setPaymentProductId(pendingProductId); }, 400);
        } else {
          // Ancienne clé (avant unification du flux de paiement) — compatibilité pendant la transition
          const pendingRaw = localStorage.getItem('adstack_pending_plan');
          if (pendingRaw) {
            localStorage.removeItem('adstack_pending_plan');
            const pendingPlan = JSON.parse(pendingRaw);
            const pendingCycle = pendingPlan.cycle || 'quarterly';
            setSection('tarifs');
            const productId = PLAN_CHECKOUT_IDS[`${pendingPlan.id}-${pendingCycle}`];
            setTimeout(() => {
              if (productId) { adstackTrackFunnelAdboard('paiement_initie', u?.id); setPaymentProductId(productId); }
              else triggerChariowCheckout(pendingPlan, pendingCycle, u, window);
            }, 400);
          }
        }
      } catch(e) {}
      // Rafraîchir le token avant de charger les données
      chargerDonneesUtilisateur();
    }
  }, []);

  // Extrait pour être réutilisable — appelé au montage ET quand l'onglet redevient visible
  // (voir plus bas). Cause profonde corrigée (abonnement fraîchement acheté jamais reflété tant
  // qu'on ne recharge pas complètement la page) : rien ne rafraîchissait subscription/produits/
  // briefs si l'utilisateur revenait sur un onglet déjà ouvert après un paiement externe
  // (Chariow) — la notification push arrivait bien (canal séparé), mais l'état affiché par
  // l'app restait celui chargé au tout premier montage, potentiellement obsolète.
  const chargerDonneesUtilisateur = () => {
    // Même garde que refreshUserData (refreshEnCoursRef) — ces deux fonctions touchent EXACTEMENT
    // les mêmes états (allBriefs, briefs, products, subscription) mais se déclenchent de façon
    // indépendante (celle-ci au montage/retour d'onglet, l'autre par sondage toutes les 10s). Sans
    // garde PARTAGÉE, l'une pouvait démarrer pendant que l'autre était encore en vol — deux
    // sources concurrentes écrivant dans le même état, cause probable d'une bonne partie du
    // chaos remonté (demandes qui apparaissent/disparaissent).
    if (refreshEnCoursRef.current) return;
    refreshEnCoursRef.current = true;
    sbAuth.refreshSession().then(async session => {
      if (!session) { setUser(null); refreshEnCoursRef.current = false; return; }

      // Réconciliation automatique — sans effet pour un compte non concerné par la migration,
      // voir /reconcile-account côté serveur. Doit se faire AVANT de charger les produits,
      // sinon le premier chargement post-migration reviendrait vide.
      // ⚠️ Timeout strict à 4s : un fetch qui ne répond jamais (au lieu d'échouer proprement)
      // bloquerait tout le chargement des produits qui suit, indéfiniment — try/catch seul ne
      // protège que contre une erreur, pas contre une réponse qui ne vient jamais.
      try {
        const u = sbAuth.getUser();
        if (u?.email && u?.id) {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 4000);
          try {
            await fetch('https://adstack-server.onrender.com/reconcile-account', {
              method: 'POST', headers: {'Content-Type':'application/json'},
              body: JSON.stringify({ email: u.email, userId: u.id }),
              signal: controller.signal
            });
          } finally {
            clearTimeout(timeoutId);
          }
        }
      } catch(eReconcile) {
        console.warn('[Réconciliation] échouée ou expirée (sans gravité si le compte n\'était pas concerné) :', eReconcile.message);
      }

      // Espace de travail (équipe) : une seule fois par chargement de page. Ne bloque jamais plus de ~6 s.
      // Première fois : résolution complète. Ensuite (retour sur l'onglet, > 30 s) : mise à jour discrète des droits.
      if (!wsResolvedRef.current || Date.now() - wsAtRef.current > 30000) {
        const premiere = !wsResolvedRef.current;
        const ancienProprio = WS.ownerId;
        try {
          await resolveWorkspace(session, sbAuth.getUser()?.id, { refresh: !premiere });
          if (!premiere && WS.ownerId !== ancienProprio) { window.location.reload(); return; }
          const acc = WS.accepted;
          if (acc?.ok) notify(`Invitation acceptée : vous travaillez maintenant dans l'espace de ${WS.ownerLabel || 'votre équipe'}.`, 'success');
          else if (acc?.error === 'email_different') notify(`Cette invitation est réservée à ${acc.attendu || 'une autre adresse'}. Connectez-vous avec la bonne adresse Google.`, 'warning');
          else if (acc?.error === 'invitation_expiree') notify("Ce lien d'invitation a expiré. Demandez à la personne de vous le renvoyer.", 'warning');
          else if (acc?.error) notify("Cette invitation n'est plus valable.", 'warning');
        } catch(eWs) { console.warn('[Équipe] résolution impossible, espace personnel utilisé :', eWs.message); }
        wsResolvedRef.current = true; wsAtRef.current = Date.now();
        setWsTick(t => t + 1);
      }
      Promise.all([
        sbProducts.load(session),
        sbSubs.load(session),
      ]).then(([prods, sub]) => {
        if (prods.length > 0) {
          setProducts(prods);
          sbBriefs.loadForProducts(session, prods.map(p=>p.id)).then(bs => {
            setAllBriefs(bs);
            const map = {};
            bs.forEach(b => { if (!map[b.product_id]) map[b.product_id] = b; });
            setBriefs(map);
            setCreditsDataReady(true);
          });
        } else {
          // Aucun produit → aucun brief possible non plus, mais le flag doit quand même
          // passer à true : sinon le bouton resterait indéfiniment désactivé pour un compte
          // qui vient tout juste de créer son premier produit.
          setCreditsDataReady(true);
          // Ouverture automatique du formulaire — voir autoOpenProductFormDoneRef plus haut.
          // Réutilise exactement le même mécanisme que le chatbot (window event 'openProductForm'),
          // déjà écouté par la vue Produits — aucun nouveau plomberie à ajouter côté formulaire.
          if (!autoOpenProductFormDoneRef.current) {
            autoOpenProductFormDoneRef.current = true;
            setSection('produits');
            setTimeout(() => window.dispatchEvent(new Event('openProductForm')), 300);
          }
        }
        setSubscription(sub);
        if (sub?.expired) {
          // Une seule fois par session — évite de re-notifier à chaque retour sur l'onglet
          // tant qu'il reste réellement expiré (pas de nouvelle info à chaque fois).
          let dejaNotifie = false;
          try { dejaNotifie = !!sessionStorage.getItem('adstack_expired_notified_session'); } catch(e) {}
          if (!dejaNotifie) {
            notify(`Votre abonnement ${sub.plan?.charAt(0).toUpperCase()+sub.plan?.slice(1)} a expiré. Renouvelez pour continuer à recevoir vos créatives chaque mois.`, 'warning');
            try { sessionStorage.setItem('adstack_expired_notified_session', '1'); } catch(e) {}
          }
        }
        // Événement Purchase — déclenché ici pour avoir le vrai montant du plan
        if (pendingPurchaseRef.current && sub?.plan) {
          pendingPurchaseRef.current = false;
          const boughtPlan = PLANS.find(pl => pl.id === sub.plan);
          try {
            window.fbq && window.fbq('track', 'Purchase', {
              currency: 'XOF',
              value: boughtPlan?.monthly?.price || 0,
              content_name: boughtPlan?.name || sub.plan,
            });
          } catch(e) {}
          const conversionId = `${user?.id || 'anon'}-${sub.plan}-${Date.now()}`;
          try {
            window.twq && window.twq('event', 'tw-rf8c2-rf8cp', {
              value: boughtPlan?.monthly?.price || 0,
              currency: 'XOF',
              email_address: user?.email || undefined,
              conversion_id: conversionId,
            });
          } catch(e) {}
          // Doublon serveur (Conversions API X) — ne dépend pas du navigateur/bloqueurs de pub.
          try {
            if (user?.email) {
              fetch('https://adstack-server.onrender.com/x-conversion', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  email: user.email,
                  value: boughtPlan?.monthly?.price || 0,
                  plan_name: boughtPlan?.name || sub.plan,
                  conversion_id: conversionId,
                })
              }).catch(()=>{});
            }
          } catch(e) {}
        }
        // Charger notifications si pas encore chargées
        if (notifications.length === 0) {
          sbNotifications.load(session).then(notifs => {
            if (notifs?.length) {
              setNotifications(notifs);
              setUnreadCount(notifs.filter(n => !n.read).length);
            }
          });
        }
      }).finally(() => { refreshEnCoursRef.current = false; });
    }).catch(() => { refreshEnCoursRef.current = false; });
  };

  // Rafraîchit tout dès que l'onglet redevient visible (retour depuis un autre onglet, une
  // autre app, ou un paiement externe Chariow) — sinon l'app pouvait rester figée sur un état
  // obsolète indéfiniment tant que la page n'était pas rechargée manuellement.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && sbAuth.getUser()) {
        chargerDonneesUtilisateur();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);
  const [priceCtx, setPriceCtx] = useState({ currency: 'XOF', rate: 1, ready: false });

  useEffect(() => {
    (async () => {
      try {
        const geo = await fetch('https://ipapi.co/json/').then(r => r.json());
        const currency = (geo.currency || 'XOF').toUpperCase();
        const persistIfNeeded = (curr) => {
          const u = sbAuth.getUser();
          if (u && u.user_metadata?.currency !== curr) sbAuth.updateUserMetadata({ currency: curr });
        };
        if (currency === 'XOF') { setPriceCtx({ currency: 'XOF', rate: 1, ready: true }); persistIfNeeded('XOF'); return; }
        const rates = await fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xof.json').then(r => r.json());
        const rate = rates.xof?.[currency.toLowerCase()];
        if (!rate) { setPriceCtx({ currency: 'XOF', rate: 1, ready: true }); persistIfNeeded('XOF'); return; }
        setPriceCtx({ currency, rate, ready: true });
        persistIfNeeded(currency);
      } catch(e) { setPriceCtx({ currency: 'XOF', rate: 1, ready: true }); }
    })();
  }, [user]);

  const convertPrice = (fcfa) => {
    const { currency, rate, ready } = priceCtx;
    // XAF (Afrique centrale) et XOF (Afrique de l'ouest) portent le même nom "FCFA" — sans ce
    // traitement commun, XAF passait par Intl.NumberFormat qui l'affiche "FCFA 53" (mot avant
    // le chiffre), à l'inverse de la convention du site ("53.000 FCFA") — source du "doublon"
    // visuel du mot FCFA quand affiché près d'un autre prix.
    if (!ready || currency === 'XOF' || currency === 'XAF') return fcfa.toLocaleString('fr-FR') + ' FCFA';
    const CHARIOW_COEFF = 1.035; // +3.5% pour rester légèrement au-dessus de Chariow
    const NO_DECIMALS = ['XOF','XAF','GNF','KMF','DJF','RWF','BIF','UGX','TZS','MGA','JPY','KRW','VND','CLP','PYG','IDR','MMK'];
    const hasDecimals = !NO_DECIMALS.includes(currency);
    const raw = fcfa * rate * CHARIOW_COEFF;
    const arrondi = arrondirPrixHausse(raw, hasDecimals);
    const decimals = hasDecimals && !Number.isInteger(arrondi) ? 2 : 0;
    return new Intl.NumberFormat(undefined, { style:'currency', currency, minimumFractionDigits:decimals, maximumFractionDigits:hasDecimals ? 2 : 0 }).format(arrondi);
  };
  useEffect(() => {
    const style = document.createElement('style');
    style.id = 'ios-zoom-fix';
    style.textContent = `
      html,body,#root{margin:0;padding:0;width:100%;height:100%;overflow:hidden;overscroll-behavior:none;}
      html,body{font-family:'Inter',sans-serif;}
      input,textarea,select{touch-action:manipulation;font-size:16px !important;font-family:'Inter',sans-serif;}
    `; // iOS zoom fix: Safari zoome si font-size<16px + fix rebond blanc PWA standalone
       // + police Inter posée sur html/body : les popups en createPortal (document.body) sortent
       // Cause profonde corrigée (bug de scroll bloqué au survol des cartes) : la règle
       // "*{overscroll-behavior-y:contain;}" s'appliquait à CHAQUE élément de la page, y compris
       // les cartes avec overflow:hidden (ProductCard, cartes d'angle...) qui n'ont pourtant
       // aucun contenu scrollable — piégeant le scroll dessus au lieu de le laisser remonter à la
       // page. Le conteneur principal a déjà sa propre règle ciblée (overscrollBehaviorY inline
       // plus bas) ; cette règle globale était redondante et strictement nuisible ailleurs.
       // de l'arbre React et n'héritaient donc pas de la police du conteneur principal.
    if (!document.getElementById('ios-zoom-fix')) document.head.appendChild(style);
    return () => { const s = document.getElementById('ios-zoom-fix'); if(s) s.remove(); };
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const slug = params.get('demo');
    if (slug) {
      setDemoSlug(slug);
      setSection('demo');
      setIsDemo(true);
      // Stocker dans localStorage pour que le prospect retrouve sa démo
      localStorage.setItem('adstack_demo_slug', slug);
    } else {
      // Vérifier si un slug est stocké
      const saved = localStorage.getItem('adstack_demo_slug');
      if (saved) setDemoSlug(saved);
    }
    // Détection retour paiement réussi (redirect Chariow) → on force un re-check répété (le webhook peut arriver avec quelques secondes de délai)
    if (params.get('payment') === 'success') {
      pendingPurchaseRef.current = true;
      window.history.replaceState({}, '', window.location.pathname);
      let attempts = 0;
      const maxAttempts = 10; // 10 x 3s = 30s de fenêtre
      const poll = setInterval(async () => {
        attempts++;
        const session = await sbAuth.refreshSession();
        if (session) {
          const sub = await sbSubs.load(session);
          if (sub?.active) {
            setSubscription(sub);
            notify(`Abonnement ${sub.plan?.charAt(0).toUpperCase()+sub.plan?.slice(1)} activé !`, 'payment');
            clearInterval(poll);
          }
        }
        if (attempts >= maxAttempts) clearInterval(poll);
      }, 3000);
    }
  }, []);

  useEffect(() => {
    const s = document.createElement('style');
    s.textContent = `
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      ::-webkit-scrollbar { width: 3px; height: 3px; }
      ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.16); border-radius: 4px; }
      ::-webkit-scrollbar-track { background: transparent; }
      @keyframes blink { 0%,60%,100%{ opacity:.3; transform:scale(1); } 30%{ opacity:1; transform:scale(1.25); } }
      .gallery-item { position: relative; transition: outline-color 0.15s; outline: 1px solid transparent; outline-offset: 0; }
      .gallery-overlay { opacity: 0; transition: opacity 0.15s; }
      .gallery-item:hover .gallery-overlay { opacity: 1; }
      .gallery-item:hover { outline-color: rgba(255,255,255,0.32); }
    `;
    document.head.appendChild(s);
  }, []);

  const Commentaires = ({ user }) => {
  const [texte, setTexte] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [envoye, setEnvoye] = useState(false);

  const envoyer = async () => {
    if (!texte.trim()) { setError('Écrivez quelque chose avant d\'envoyer.'); return; }
    setSubmitting(true);
    setError('');
    try {
      const r = await fetch('https://adstack-server.onrender.com/save-comment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: user?.id || null, email: user?.email || null, texte }),
      });
      const data = await r.json();
      if (!r.ok) {
        if (data.error === 'contenu_inapproprie') { setError("Merci de reformuler votre message de façon constructive."); setSubmitting(false); return; }
        throw new Error(data.error || 'unknown');
      }
      setEnvoye(true);
      setTexte('');
    } catch(e) {
      setError("Un souci technique est survenu — réessaie dans un instant.");
    }
    setSubmitting(false);
  };

  return (
    <div style={{maxWidth:640}}>
      <h1 style={{fontSize:20,fontWeight:800,color:C.text,margin:'0 0 6px'}}>Commentaires</h1>
      <p style={{fontSize:13.5,color:C.sec,lineHeight:1.6,marginBottom:24}}>
        Une remarque sur nos tarifs, une idée d'amélioration, un résultat que vous aimeriez avoir ?
        Dis-nous tout ici — on lit chaque message pour améliorer AdStack.
      </p>

      {envoye ? (
        <div style={{position:'relative',overflow:'hidden',textAlign:'center',padding:'40px 20px',borderRadius:16,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',border:`1px solid ${C.borderM}`}}>
          <div style={{position:'absolute',top:-50,left:'50%',transform:'translateX(-50%)',width:200,height:200,borderRadius:'50%',background:'radial-gradient(circle, rgba(34,197,94,0.12), transparent 70%)',pointerEvents:'none'}}/>
          <div style={{position:'relative',width:48,height:48,borderRadius:12,background:'rgba(34,197,94,0.14)',display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 14px'}}>
            <Icon name="check" size={22} color="#22C55E"/>
          </div>
          <p style={{position:'relative',fontSize:14,fontWeight:700,color:C.text,marginBottom:6}}>Merci pour votre message !</p>
          <p style={{position:'relative',fontSize:12.5,color:C.sec,marginBottom:18}}>C'est bien pris en compte.</p>
          <button onClick={()=>setEnvoye(false)} style={{position:'relative',padding:'9px 20px',borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',color:C.text,fontWeight:600,fontSize:12.5,cursor:'pointer',fontFamily:'inherit'}}>
            Envoyer un autre commentaire
          </button>
        </div>
      ) : (
        <div style={{position:'relative',overflow:'hidden',borderRadius:16,background:'linear-gradient(160deg, #12151f 0%, #0d0f16 100%)',border:`1px solid ${C.borderM}`,padding:22}}>
          <div style={{position:'absolute',top:-50,right:-30,width:170,height:170,borderRadius:'50%',background:'radial-gradient(circle, rgba(45,127,249,0.12), transparent 70%)',pointerEvents:'none'}}/>
          <textarea
            value={texte}
            onChange={e => setTexte(e.target.value)}
            placeholder="Écrivez votre commentaire ici..."
            rows={6}
            maxLength={2000}
            style={{position:'relative',width:'100%',padding:'12px 14px',borderRadius:9,border:`1px solid ${C.border}`,background:'rgba(255,255,255,0.03)',color:C.text,fontSize:16,fontFamily:'inherit',resize:'vertical',outline:'none',boxSizing:'border-box'}}
          />
          <div style={{position:'relative',display:'flex',justifyContent:'space-between',alignItems:'center',marginTop:6}}>
            <span style={{fontSize:11,color:C.muted}}>{texte.length}/2000</span>
          </div>
          {error && <div style={{position:'relative',marginTop:10,padding:'10px 14px',borderRadius:8,background:'rgba(229,80,80,0.1)',border:'1px solid rgba(229,80,80,0.3)',color:'#E55050',fontSize:12}}>{error}</div>}
          <button onClick={envoyer} disabled={submitting} style={{position:'relative',marginTop:14,padding:'12px 26px',borderRadius:9,border:'none',background:`linear-gradient(135deg, ${C.accent}, #2D6FE0)`,color:'#fff',fontWeight:700,fontSize:13.5,cursor:submitting?'default':'pointer',fontFamily:'inherit',opacity:submitting?0.6:1,boxShadow:'0 4px 16px rgba(45,127,249,0.3)'}}>
            {submitting ? 'Envoi...' : 'Envoyer'}
          </button>
        </div>
      )}
    </div>
  );
};

const avisStore = useAvis({ user, getToken: async () => { const ss = await sbAuth.refreshSession(); return ss?.access_token || null; }, owner: wsOwner(user && user.id) });
PLAN_CTX.plan = subscription?.plan || null; PLAN_CTX.active = !!subscription?.active;
  // reprise-angle-v1 — UN seul chemin pour demander une production : bouton du produit OU « Refaire dans ce style » de la galerie.
  // `reprise` (facultatif) = la créative livrée que le client veut voir refaite (même angle, même CT).
  const demanderProduction = async (p, reprise = null) => { 
            if(!user){setShowLogin(true);return;} 
            // Cause profonde corrigée (client déjà payant redirigé à tort vers "Nos offres") :
            // `subscription` est un état React chargé une seule fois au démarrage de la page —
            // si l'abonnement est activé PENDANT que la page reste ouverte (paiement en cours de
            // traitement, réconciliation après migration, etc.), ce vieil état ne le sait jamais
            // tant que la page n'est pas rechargée manuellement. On revérifie maintenant en
            // direct, juste avant la décision qui compte, plutôt que de faire confiance à un
            // instantané potentiellement vieux de plusieurs minutes.
            let subFraiche = subscription;
            try {
              const sessionFraiche = await sbAuth.refreshSession();
              if (sessionFraiche) {
                const subVerif = await sbSubs.load(sessionFraiche);
                if (subVerif) { subFraiche = subVerif; setSubscription(subVerif); }
              }
            } catch(eSubCheck) { console.warn('[Vérif abonnement] échouée, repli sur l\'état déjà en mémoire :', eSubCheck.message); }
            if(!subFraiche?.active){setSection('tarifs');return;}
            // Cause profonde corrigée (chaos remonté : plafond qui bloque avant même d'avoir
            // choisi une quantité, incohérent avec le popup de plafond du modal) : il existait
            // ICI un 2e système de plafond, entièrement séparé de verifierPlafondProduction et
            // du popup plafondModal, avec sa PROPRE logique légèrement différente (4 demandes OU
            // 36 images, pas juste 36) — les deux pouvaient se contredire selon lequel se
            // déclenchait en premier. Un seul système de plafond doit exister : celui du modal,
            // qui connaît la vraie quantité demandée. Retiré d'ici entièrement.
            // Anti-doublon : brief actif existant pour CE produit précis ? briefEstActif — seule
            // notion cohérente d'"actif" dans tout le fichier (voir sa définition : ni terminé,
            // ni annulé sous aucune forme, y compris probleme_agence, précédemment oublié ici).
            const existing = briefs[p.id];
            const CANCEL_WIN = annulH()*60*60*1000;
            if(briefEstActif(existing)){
              const canCancel = existing.status==='pending' && (Date.now()-new Date(existing.created_at).getTime()) < CANCEL_WIN;
              setReAskConfirm({ product: p, canCancel });
              return;
            }
            setRepriseCible(reprise); setCreativesTarget(p); };
  const views = {
    demo: <DemoPreview slug={demoSlug}/>,
    produits: <Produits products={products} setProducts={setProducts} user={user} onNeedLogin={()=>setShowLogin(true)} briefs={briefs} setBriefs={setBriefs} allBriefs={allBriefs} setAllBriefs={setAllBriefs} creditsDataReady={creditsDataReady} subscription={subscription} credits={computeCredits(subscription,allBriefs)} notify={notify} cancelCreatives={cancelCreatives} setSection={setSection} onOpenPayment={(productId)=>setPaymentProductId(productId)} onAskCreatives={(p)=>demanderProduction(p)}/>,
    galerie: <Galerie onRefaire={(pr, c) => demanderProduction(pr, c)} products={products} setProducts={setProducts} isDemo={isDemo} setSection={setSection} isMobile={isMobile} notify={notify} subscription={subscription} onOpenPayment={(productId)=>setPaymentProductId(productId)} user={user} avisStore={avisStore}/>,
    copies: !accesGrowth() ? <LockedFeature apercu="copies" C={C} icon="document" titre="Ad Copies" texte="Pour chaque angle, des titres et des textes publicitaires prêts à coller dans votre gestionnaire de publicités, optimisés pour convertir." points={['Titres et textes classés par angle','Prêts à copier-coller dans Meta Ads','Livrés avec chaque lot de créatives']} owner={!isMember()} onUpgrade={()=>setSection('tarifs')}/> : <Copies products={products} setSection={setSection}/>,
    marche: !accesGrowth() ? <LockedFeature apercu="marche" C={C} icon="chart" titre="Données Marché" texte="La vue détaillée de votre marché, de vos concurrents et de votre cible, avec nos recommandations et les opportunités à saisir." points={['Analyse du marché, des concurrents et de la cible','Recommandations claires pour vos prochaines campagnes','Opportunités repérées pour chaque produit']} owner={!isMember()} onUpgrade={()=>setSection('tarifs')}/> : <Marche products={products} isDemo={isDemo} setSection={setSection} subscription={subscription} onOpenPayment={(productId)=>setPaymentProductId(productId)}/>,
    tarifs: <Tarifs convertPrice={convertPrice} subscription={subscription} credits={computeCredits(subscription,allBriefs)} onOpenPayment={(productId)=>setPaymentProductId(productId)} user={user}/>,
    equipe: isMember() ? <div style={{color:C.sec,fontSize:13}}>Cette page est réservée au propriétaire de l'espace.</div> : <TeamPage C={C} isMobile={isMobile} notify={notify} onUpgrade={()=>setSection('tarifs')} getToken={async()=>{const ss=await sbAuth.refreshSession();return ss?.access_token||null;}}/>,
    avis: <VotreRegard products={products} user={user} isMobile={isMobile} avisStore={avisStore} notify={notify} onNeedLogin={()=>setShowLogin(true)}/>,
    faq: <Faq/>,
    facturation: isMember() ? <div style={{color:C.sec,fontSize:13}}>Cette page est réservée au propriétaire de l'espace.</div> : <BillingPage C={C} isMobile={isMobile} convertPrice={convertPrice} getToken={async()=>{const ss=await sbAuth.refreshSession();return ss?.access_token||null;}} onOpenPlans={()=>setSection('tarifs')}/>,
    suivi: <SuiviDemande allBriefs={allBriefs} products={products} briefs={briefs} cancelCreatives={cancelCreatives} C={C} onRefresh={refreshUserData} setSection={setSection}/>,
    notifications: <Notifications
        notifications={notifications}
        C={C}
        user={user}
        notify={notify}
        onMarkRead={async()=>{const s=await sbAuth.refreshSession();if(!s)return;const fresh=await sbNotifications.load(s);if(fresh?.length){setNotifications(fresh);}await sbNotifications.markAllRead(s);setUnreadCount(0);setNotifications(p=>p.map(n=>({...n,read:true})));}}
        onDeleteAll={async()=>{const s=await sbAuth.refreshSession();if(s){await fetch(`${SUPABASE_URL}/rest/v1/notifications?user_id=eq.${user?.id}`,{method:'DELETE',headers:{apikey:SUPABASE_ANON,Authorization:`Bearer ${s.access_token}`}});}setNotifications([]);setUnreadCount(0);}}
        onDeleteOne={async(id)=>{const s=await sbAuth.refreshSession();if(s){await fetch(`${SUPABASE_URL}/rest/v1/notifications?id=eq.${id}`,{method:'DELETE',headers:{apikey:SUPABASE_ANON,Authorization:`Bearer ${s.access_token}`}});}setNotifications(p=>p.filter(n=>n.id!==id));setUnreadCount(p=>Math.max(0,p-1));}}
        onMarkOne={async(id)=>{const s=await sbAuth.refreshSession();if(s){await fetch(`${SUPABASE_URL}/rest/v1/notifications?id=eq.${id}`,{method:'PATCH',headers:{apikey:SUPABASE_ANON,Authorization:`Bearer ${s.access_token}`,'Content-Type':'application/json',Prefer:'return=minimal'},body:JSON.stringify({read:true})});}setNotifications(p=>p.map(n=>n.id===id?{...n,read:true}:n));setUnreadCount(p=>Math.max(0,p-1));}}
      />,
  };

  return (
    <>
    <div style={{display:'flex',flexDirection:'column',height:'100dvh',overflow:'hidden',background:C.bg,fontFamily:"'Inter',sans-serif",color:C.text,WebkitFontSmoothing:'antialiased',MozOsxFontSmoothing:'grayscale'}}>



      <div style={{display:'flex',flex:1,overflow:'hidden',position:'relative'}}>
        <Sidebar chargement={!!user && !creditsDataReady && !isDemo} active={section} set={setSection} isDemo={isDemo} setDemo={setIsDemo} collapsed={collapsed} setCollapsed={setCollapsed} isMobile={isMobile} mobileOpen={mobileOpen} setMobileOpen={setMobileOpen} convertPrice={convertPrice} user={user} setUser={setUser} unreadCount={unreadCount} subscription={subscription} activeBriefsCount={allBriefs.filter(b=>b.status==='pending'||b.status==='in_production').length} onOpenPayment={(productId)=>setPaymentProductId(productId)} onOpenLogin={()=>setShowLogin(true)} sectionBadges={sectionBadges}/>

        {isMobile && mobileOpen && (
          <div onClick={() => setMobileOpen(false)} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.55)',zIndex:400}}/>
        )}

        <main
          ref={mainRef}
          onTouchStart={isMobile ? handleTouchStart : undefined}
          onTouchMove={isMobile ? handleTouchMove : undefined}
          onTouchEnd={isMobile ? handleTouchEnd : undefined}
          style={{
          flex:1,overflow:section==='demo'?'hidden':'auto',
          padding: section==='demo' ? 0 : isMobile
            ? 'calc(16px + env(safe-area-inset-top, 0px)) 16px calc(96px + env(safe-area-inset-bottom, 0px))'
            : '28px 30px 110px', // place en bas pour la bulle d'Ava : elle ne cache plus la fin des pages
          marginLeft:isMobile?60:0,
          overscrollBehaviorY:'contain',
          // Pas de transition PENDANT le glissement du doigt (suivi direct, 1:1) — mais une
          // vraie transition douce dès qu'on relâche, que ce soit pour se caler sur la position
          // de rafraîchissement ou pour revenir à zéro une fois terminé. Avant, le retour à zéro
          // était instantané dès le relâchement, faisant "disparaître" le cercle de chargement
          // avant même que le rafraîchissement soit fini — donnant une impression de blocage.
          transition: (pullDistance>0 && !isRefreshing) ? 'none' : 'transform 0.25s cubic-bezier(.34,1.56,.64,1), margin-left 0.22s cubic-bezier(.4,0,.2,1)',
          transform: (isRefreshing ? 56 : pullDistance) > 0 ? `translateY(${isRefreshing ? 56 : pullDistance}px)` : undefined,
          position:'relative',
        }}>
          {isMobile && (pullDistance > 0 || isRefreshing) && (
            <div style={{position:'absolute',top:'calc(-40px + env(safe-area-inset-top, 0px))',left:0,right:0,display:'flex',justifyContent:'center',alignItems:'center',height:40,color:C.accent}}>
              <div style={{
                width:18,height:18,borderRadius:'50%',border:`2px solid ${C.border}`,borderTopColor:C.accent,
                animation: isRefreshing ? 'spin 0.7s linear infinite' : 'none',
                transform: !isRefreshing ? `rotate(${Math.min(pullDistance*3.6,360)}deg)` : undefined,
                opacity: isRefreshing ? 1 : Math.min(pullDistance/65, 1),
                transition: 'opacity 0.15s ease',
              }}/>
              <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
            </div>
          )}
          {impersonating && (
            <div style={{position:'fixed',top:0,left:0,right:0,zIndex:99999,background:'#7C2D12',color:'#fff',padding:'8px 16px',display:'flex',alignItems:'center',justifyContent:'center',gap:12,fontSize:12.5,fontWeight:700,boxShadow:'0 2px 12px rgba(0,0,0,0.4)'}}>
              <span>👁 Vous voyez le compte de <b>{user?.email}</b></span>
              <button onClick={stopImpersonation} style={{padding:'4px 12px',background:'#fff',color:'#7C2D12',border:'none',borderRadius:6,fontWeight:800,fontSize:11.5,cursor:'pointer'}}>← Revenir à mon compte admin</button>
            </div>
          )}
          {!impersonating && user?.email?.toLowerCase() === ADMIN_EMAIL_UI && (
            <div style={{position:'fixed',bottom:16,left:16,zIndex:99999,padding:'6px 12px',background:'#1E293B',color:'rgba(255,255,255,0.5)',border:'1px solid rgba(255,255,255,0.1)',borderRadius:10,fontSize:10.5,fontWeight:600}}>
              Mode admin actif — déclenche "Aller sur son compte" depuis AdStats
            </div>
          )}
          <WorkspaceBar C={C} isMobile={isMobile} user={user} getToken={async()=>{const ss=await sbAuth.refreshSession();return ss?.access_token||null;}} notify={notify}/>
          {/* Tant que les données du compte ne sont pas arrivées, on ne montre ni l'aperçu verrouillé
              ni « 0 produit » : un client abonné croirait avoir perdu son accès. */}
          {(user && !creditsDataReady && !isDemo && ['produits','galerie','copies','marche','suivi','tarifs'].includes(section))
            ? <ChargementSection C={C}/>
            : (views[section] || views.produits)}
        </main>
      </div>
    </div>
    <Chatbot user={user} subscription={subscription} products={products} credits={computeCredits(subscription,allBriefs)} allBriefs={allBriefs} briefs={briefs} section={section} setSection={setSection} priceCtx={priceCtx} openProductForm={()=>{setSection('produits'); setTimeout(()=>window.dispatchEvent(new Event('openProductForm')),100);}} onOpenPayment={(productId)=>setPaymentProductId(productId)} />
    {showLogin && <LoginModal onClose={()=>setShowLogin(false)} C={C} autoPrompt={loginAutoPrompt}/>}
    {showOffersCta && (
      <div style={{position:'fixed', bottom:88, left:'50%', transform:'translateX(-50%)', zIndex:8000, animation:'ctaFloat 0.6s cubic-bezier(.34,1.56,.64,1) forwards'}}>
        <style>{`
          @keyframes ctaFloat { from{ opacity:0; transform:translateX(-50%) translateY(20px); } to{ opacity:1; transform:translateX(-50%) translateY(0); } }
          @keyframes ctaPulse { 0%,100%{ box-shadow:0 6px 28px rgba(45,127,239,0.55); } 50%{ box-shadow:0 6px 36px rgba(45,127,249,0.80); } }
        `}</style>
        <div style={{display:'flex',alignItems:'center',gap:10,padding:'10px 20px',borderRadius:50,background:'linear-gradient(135deg,#5B8DEF,#0B3D91)',color:'#fff',fontFamily:"'Inter',sans-serif",animation:'ctaPulse 2.5s ease infinite',cursor:'pointer',whiteSpace:'nowrap',userSelect:'none'}}
          onClick={() => window.location.href = 'https://www.adstackofficial.com'}>
          <Icon name="sparkle" size={16} color="#fff"/>
          <div style={{display:'flex',flexDirection:'column',alignItems:'center',lineHeight:1.25}}>
            <span style={{fontWeight:700,fontSize:13}}>S'abonner à nos offres</span>
            <span style={{fontWeight:500,fontSize:10,opacity:0.85}}>Travaillez dès maintenant avec notre agence</span>
          </div>
          <button onClick={e=>{e.stopPropagation(); setShowOffersCta(false); try{localStorage.setItem('adstack_offers_cta_dismissed','1');}catch(e){}}} style={{marginLeft:4,width:18,height:18,borderRadius:'50%',border:'none',background:'rgba(255,255,255,0.2)',color:'#fff',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}><Icon name="x" size={9} color="#fff"/></button>
        </div>
      </div>
    )}
    {showInstallPrompt && (
      <div style={{position:'fixed',left:12,right:12,bottom: isMobile ? 88 : 96,zIndex:550,maxWidth:420,margin:'0 auto',borderRadius:14,background:'#12151C',border:'1px solid rgba(255,255,255,0.14)',padding:'14px 16px',boxShadow:'0 12px 40px rgba(0,0,0,0.5)',display:'flex',alignItems:'center',gap:12,animation:'toastIn .3s cubic-bezier(.34,1.56,.64,1)'}}>
        <div style={{width:36,height:36,borderRadius:10,background:'rgba(91,141,239,0.14)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
          <Icon name="bell" size={17} color="#5B8DEF"/>
        </div>
        <div style={{flex:1,fontSize:12,color:'#E8EAF0',lineHeight:1.5}}>
          Ajoutez AdBoard à votre écran d'accueil pour recevoir vos notifications (créatives prêtes, suivi de commande...).
          {!canAutoInstall && (
            <div style={{marginTop:4,color:'#8891A0',fontSize:11}}>
              Appuie sur <strong>Partager</strong> <span style={{fontSize:13}}>⎋</span> puis <strong>"Sur l'écran d'accueil"</strong>.
            </div>
          )}
        </div>
        {canAutoInstall && (
          <button onClick={lancerInstallation} style={{padding:'8px 14px',borderRadius:8,border:'none',background:'#5B8DEF',color:'#fff',fontWeight:700,fontSize:12,cursor:'pointer',fontFamily:'inherit',flexShrink:0,whiteSpace:'nowrap'}}>
            Installer
          </button>
        )}
        <button onClick={()=>setShowInstallPrompt(false)} style={{width:26,height:26,borderRadius:8,border:'none',background:'rgba(255,255,255,0.08)',color:'#8891A0',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
          <Icon name="x" size={12} color="#8891A0"/>
        </button>
      </div>
    )}

    {showPushPriming && (
      <div style={{position:'fixed',left:12,right:12,bottom: isMobile ? 88 : 96,zIndex:550,maxWidth:420,margin:'0 auto',borderRadius:14,background:'#12151C',border:'1px solid rgba(255,255,255,0.14)',padding:'14px 16px',boxShadow:'0 12px 40px rgba(0,0,0,0.5)',display:'flex',alignItems:'center',gap:12,animation:'toastIn .3s cubic-bezier(.34,1.56,.64,1)'}}>
        <div style={{width:36,height:36,borderRadius:10,background:'rgba(91,141,239,0.14)',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
          <Icon name="bell" size={17} color="#5B8DEF"/>
        </div>
        <div style={{flex:1,fontSize:12,color:'#E8EAF0',lineHeight:1.5}}>
          Soyez prévenu dès que vos créatives sont prêtes, sans avoir à revenir vérifier.
        </div>
        <button onClick={activerNotifications} style={{padding:'8px 14px',borderRadius:8,border:'none',background:'#5B8DEF',color:'#fff',fontWeight:700,fontSize:12,cursor:'pointer',fontFamily:'inherit',flexShrink:0,whiteSpace:'nowrap'}}>
          Activer
        </button>
        <button onClick={()=>setShowPushPriming(false)} style={{width:26,height:26,borderRadius:8,border:'none',background:'rgba(255,255,255,0.08)',color:'#8891A0',cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
          <Icon name="x" size={12} color="#8891A0"/>
        </button>
      </div>
    )}

    {paymentProductId && (
      <PaymentModal productId={paymentProductId} userEmail={user?.email} onClose={()=>{ setPaymentProductId(null); checkRecentPurchase(); }}/>
    )}

    {showPrepurchaseForm && (
      <InsightForm mode="prepurchase" user={user} C={C} onClose={()=>setShowPrepurchaseForm(false)}/>
    )}

    {showPostpurchaseForm && (
      <InsightForm mode="postpurchase" user={user} C={C} onClose={()=>setShowPostpurchaseForm(false)}/>
    )}

    {reAskConfirm && (
      <div onClick={()=>setReAskConfirm(null)} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:600,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
        <div onClick={e=>e.stopPropagation()} style={{width:'100%',maxWidth:380,borderRadius:14,background:C.card,border:`1px solid ${C.borderM}`,padding:'22px'}}>
          <div style={{width:40,height:40,borderRadius:11,background:C.accentS,border:`1px solid ${C.borderM}`,display:'flex',alignItems:'center',justifyContent:'center',marginBottom:14,color:C.accent}}>
            <Icon name="sparkle" size={18} color={C.accent}/>
          </div>
          <h2 style={{fontSize:15,fontWeight:700,color:C.text,margin:'0 0 8px'}}>Nouvelle demande pour "{reAskConfirm.product.nom}" ?</h2>
          <p style={{fontSize:12.5,color:C.sec,lineHeight:1.6,margin:0}}>
            {reAskConfirm.canCancel
              ? 'Vous avez déjà une commande en cours pour ce produit. Voulez-vous en ajouter une supplémentaire ?'
              : 'Vos créatives pour ce produit sont déjà en production. Voulez-vous commander un lot supplémentaire ?'}
          </p>
          <div style={{display:'flex',gap:8,marginTop:18}}>
            <button onClick={()=>setReAskConfirm(null)} style={{flex:1,padding:'10px',borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',color:C.text,fontWeight:600,fontSize:12.5,cursor:'pointer',fontFamily:'inherit'}}>Annuler</button>
            <button onClick={()=>{ setCreativesTarget(reAskConfirm.product); setReAskConfirm(null); }} style={{flex:1,padding:'10px',borderRadius:8,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:12.5,cursor:'pointer',fontFamily:'inherit'}}>Confirmer</button>
          </div>
        </div>
      </div>
    )}

    {plafondModal && (
      <div onClick={()=>setPlafondModal(null)} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:600,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
        <div onClick={e=>e.stopPropagation()} style={{width:'100%',maxWidth:420,borderRadius:14,background:C.card,border:`1px solid ${C.borderM}`,padding:'22px'}}>
          <div style={{width:40,height:40,borderRadius:11,background:'rgba(234,179,8,0.12)',border:`1px solid ${C.borderM}`,display:'flex',alignItems:'center',justifyContent:'center',marginBottom:14,color:'#EAB308'}}>
            <Icon name="clock" size={18} color="#EAB308"/>
          </div>
          <h2 style={{fontSize:15,fontWeight:700,color:C.text,margin:'0 0 8px'}}>Capacité de production atteinte</h2>
          <p style={{fontSize:12.5,color:C.sec,lineHeight:1.6,margin:'0 0 16px'}}>
            Vous avez déjà <b style={{color:C.text}}>{plafondModal.totalActuel} créatives</b> en cours de production sur les dernières 24h — la limite est de {PLAFOND_PRODUCTION_24H} à la fois, pour garantir que tout soit livré dans les temps. Cette nouvelle demande de {plafondModal.qty} créatives devra attendre, à moins d'annuler une commande en cours.
          </p>

          {plafondModal.prochaineDateLibre && (
            <div style={{background:C.accentS,border:`1px solid ${C.borderM}`,borderRadius:10,padding:'12px 14px',marginBottom:16}}>
              <div style={{fontSize:10.5,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:0.4,marginBottom:4}}>Vous pourrez réessayer à partir de</div>
              <div style={{fontSize:14,fontWeight:700,color:C.accent}}>
                {plafondModal.prochaineDateLibre.toLocaleDateString('fr-FR', {weekday:'long', day:'numeric', month:'long'})} à {plafondModal.prochaineDateLibre.toLocaleTimeString('fr-FR', {hour:'2-digit', minute:'2-digit'})}
              </div>
            </div>
          )}

          {plafondModal.actifs?.length > 0 && (
            <>
              <div style={{fontSize:11,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:0.4,margin:'0 0 8px'}}>Ou annulez une demande en cours pour faire de la place</div>
              <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:16,maxHeight:220,overflowY:'auto'}}>
                {plafondModal.actifs.map(b => (
                  <div key={b.id} style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,padding:'9px 12px',borderRadius:9,background:C.sidebar,border:`1px solid ${C.border}`}}>
                    <div style={{minWidth:0}}>
                      <div style={{fontSize:12,fontWeight:600,color:C.text,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{products.find(p => p.id === b.product_id)?.nom || 'Produit'}</div>
                      <div style={{fontSize:10.5,color:C.muted}}>{b.credits_used || b.quantity} créatives · demandé {new Date(b.created_at).toLocaleDateString('fr-FR',{day:'numeric',month:'short'})} à {new Date(b.created_at).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</div>
                    </div>
                    <button
                      disabled={plafondActionEnCoursRef.current}
                      onClick={async () => {
                        if (plafondActionEnCoursRef.current) return; // déjà en cours — ignore le clic répété
                        plafondActionEnCoursRef.current = true;
                        setPlafondBriefEnCours(b.id);
                        try {
                          const produitCible = products.find(pr => pr.id === b.product_id);
                          if (!produitCible) return;
                          // Même chemin que le vrai bouton d'annulation (Suivi de demande) :
                          // notifie Factory (webhook delete) + notifie l'utilisateur (email + in-app)
                          // + toast. Cause du bug initial : ce bouton appelait sbBriefs.cancel() en
                          // direct, sautant TOUTES ces étapes silencieusement.
                          await cancelCreatives(produitCible);
                          const nouveauxBriefs = allBriefs.map(x => x.id === b.id ? {...x, status:'cancelled'} : x);
                          const reverif = verifierPlafondProduction(nouveauxBriefs, plafondModal.qty);
                          if (reverif.autorise) {
                            // Assez de place libérée — on crée directement la demande initialement
                            // bloquée, en notifiant Factory correctement cette fois (même chemin que
                            // le flux normal de création, voir creerDemandeEtNotifierFactory).
                            await creerDemandeEtNotifierFactory(plafondModal.product, plafondModal.qty, plafondModal.marches, plafondModal.offre, plafondModal.reprise);
                            setPlafondModal(null);
                          } else {
                            // Toujours au-dessus du plafond — on met juste la modale à jour
                            setPlafondModal({product: plafondModal.product, qty: plafondModal.qty, marches: plafondModal.marches, offre: plafondModal.offre, reprise: plafondModal.reprise, ...reverif});
                          }
                        } finally {
                          plafondActionEnCoursRef.current = false;
                          setPlafondBriefEnCours(null);
                        }
                      }}
                      style={{flexShrink:0,padding:'6px 11px',borderRadius:7,border:`1px solid ${C.border}`,background:'transparent',color:plafondActionEnCoursRef.current?C.muted:'#EF4444',fontWeight:600,fontSize:11,cursor:plafondActionEnCoursRef.current?'default':'pointer',fontFamily:'inherit',opacity:plafondActionEnCoursRef.current?0.6:1}}
                    >{plafondBriefEnCours===b.id ? 'Annulation…' : 'Annuler'}</button>
                  </div>
                ))}
              </div>
            </>
          )}

          <button onClick={()=>setPlafondModal(null)} style={{width:'100%',padding:'10px',borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',color:C.text,fontWeight:600,fontSize:12.5,cursor:'pointer',fontFamily:'inherit'}}>Compris, je reviendrai plus tard</button>
        </div>
      </div>
    )}

    {creativesTarget && (
      <CreativesModal
        product={creativesTarget}
        repriseInitiale={repriseCible}
        credits={computeCredits(subscription, allBriefs)}
        subscription={subscription}
        onOpenPayment={(productId)=>setPaymentProductId(productId)}
        C={C}
        onClose={()=>{ setCreativesTarget(null); setRepriseCible(null); }}
        verifierPlafond={(q) => verifierPlafondProduction(allBriefs, q)}
        onEditProduct={(p) => {
          // Ferme le pop-up, ouvre la section Produits puis la fiche du produit (même écran que le bouton Modifier).
          setCreativesTarget(null);
          try { window.__adOuvrirFiche = p.id; } catch(e) {}
          setSection('produits');
          setTimeout(() => { try { window.dispatchEvent(new CustomEvent('adboard:ouvrir-fiche', { detail: p.id })); } catch(e) {} }, 60);
        }}
        onConfirm={async (qty, marches, offre, reprise) => {
          // Plafond de charge — 36 images max en production simultanée, tous produits
          // confondus, sur une fenêtre glissante de 24h. Vérifié AVANT toute création,
          // indépendant des crédits d'abonnement (qui suivent une autre logique de rechargement).
          const verif = verifierPlafondProduction(allBriefs, qty);
          if (!verif.autorise) {
            setPlafondModal({ product: creativesTarget, qty, marches, offre, reprise, ...verif });
            setCreativesTarget(null); setRepriseCible(null);
            return;
          }
          // Consommation inhabituelle : on demande confirmation, le pop-up de commande reste ouvert derrière pour pouvoir diminuer.
          const conso = consommationSuspecte(subscription, allBriefs, qty);
          if (conso) { setConsoModal({ product: creativesTarget, qty, marches, offre, reprise, ...conso }); return; }
          await creerDemandeEtNotifierFactory(creativesTarget, qty, marches, offre, reprise);
          setCreativesTarget(null); setRepriseCible(null);
        }}
      />
    )}

    {consoModal && (() => {
      const m = consoModal;
      const fin = m.finPeriode ? m.finPeriode.toLocaleDateString('fr-FR', {day:'numeric', month:'long'}) : null;
      return (
      <div onClick={()=>{ if (!consoEnvoi) setConsoModal(null); }} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:650,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
        <div onClick={e=>e.stopPropagation()} style={{width:'100%',maxWidth:420,borderRadius:14,background:C.card,border:`1px solid ${C.borderM}`,padding:'22px'}}>
          <div style={{width:40,height:40,borderRadius:11,background:'rgba(234,179,8,0.12)',border:`1px solid ${C.borderM}`,display:'flex',alignItems:'center',justifyContent:'center',marginBottom:14}}>
            <Icon name="clock" size={18} color="#EAB308"/>
          </div>
          <h2 style={{fontSize:15,fontWeight:700,color:C.text,margin:'0 0 8px'}}>Êtes-vous sûr de demander {m.qty} créatives ?</h2>
          <p style={{fontSize:12.5,color:C.sec,lineHeight:1.6,margin:'0 0 14px'}}>
            {m.raison === 'premiere'
              ? <>C'est votre première demande du mois et elle utilise d'un coup <b style={{color:C.text}}>{m.qty} créatives sur {m.total}</b>.</>
              : <>Ce serait votre <b style={{color:C.text}}>{m.nbDemandes24h}e demande en 24 h</b> ({m.en24h} créatives au total sur cette journée).</>}
          </p>
          <div style={{background:C.accentS,border:`1px solid ${C.borderM}`,borderRadius:10,padding:'12px 14px',marginBottom:16}}>
            <div style={{fontSize:10.5,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:0.4,marginBottom:4}}>Après cette demande, il vous restera</div>
            <div style={{fontSize:14,fontWeight:700,color:C.accent}}>{m.restant} créative{m.restant>1?'s':''}{fin ? ` jusqu'au ${fin}` : ' pour le mois'}</div>
          </div>
          <div style={{display:'flex',gap:8}}>
            <button disabled={consoEnvoi} onClick={()=>setConsoModal(null)} style={{flex:1,padding:'10px',borderRadius:8,border:`1px solid ${C.border}`,background:'transparent',color:C.text,fontWeight:600,fontSize:12.5,cursor:'pointer',fontFamily:'inherit'}}>Non, revenir et diminuer</button>
            <button disabled={consoEnvoi} onClick={async ()=>{
              if (consoEnvoi) return;
              setConsoEnvoi(true);
              try {
                await creerDemandeEtNotifierFactory(m.product, m.qty, m.marches, m.offre, m.reprise);
                setConsoModal(null); setCreativesTarget(null); setRepriseCible(null);
              } finally { setConsoEnvoi(false); }
            }} style={{flex:1,padding:'10px',borderRadius:8,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:12.5,cursor:consoEnvoi?'default':'pointer',fontFamily:'inherit',opacity:consoEnvoi?0.6:1}}>{consoEnvoi ? 'Envoi…' : 'Oui, je confirme'}</button>
          </div>
        </div>
      </div>);
    })()}

    {annulInfo && (
      <div onClick={()=>setAnnulInfo(null)} style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',zIndex:660,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
        <div onClick={e=>e.stopPropagation()} style={{width:'100%',maxWidth:420,borderRadius:14,background:C.card,border:`1px solid ${C.borderM}`,padding:'22px'}}>
          <div style={{width:40,height:40,borderRadius:11,background:'rgba(34,197,94,0.12)',border:`1px solid ${C.borderM}`,display:'flex',alignItems:'center',justifyContent:'center',marginBottom:14}}>
            <Icon name="check" size={18} color="#22C55E"/>
          </div>
          <h2 style={{fontSize:15,fontWeight:700,color:C.text,margin:'0 0 8px'}}>Demande bien confirmée</h2>
          <p style={{fontSize:12.5,color:C.sec,lineHeight:1.6,margin:'0 0 14px'}}>
            Vos {annulInfo.qty} créatives pour <b style={{color:C.text}}>{annulInfo.nom}</b> sont enregistrées. Vous pouvez encore annuler cette demande pendant <b style={{color:C.text}}>{annulInfo.heures} heures</b>.
          </p>
          <div style={{background:C.accentS,border:`1px solid ${C.borderM}`,borderRadius:10,padding:'12px 14px',marginBottom:14}}>
            <div style={{fontSize:10.5,color:C.muted,fontWeight:700,textTransform:'uppercase',letterSpacing:0.4,marginBottom:4}}>Annulation possible jusqu'au</div>
            <div style={{fontSize:14,fontWeight:700,color:C.accent}}>
              {annulInfo.limite.toLocaleDateString('fr-FR', {weekday:'long', day:'numeric', month:'long'})} à {annulInfo.limite.toLocaleTimeString('fr-FR', {hour:'2-digit', minute:'2-digit'})}
            </div>
          </div>
          <p style={{fontSize:12,color:C.muted,lineHeight:1.6,margin:'0 0 16px'}}>
            Passé ce délai, la production démarre et les ressources sont déjà engagées : la demande ne pourra plus être annulée.
          </p>
          <button onClick={()=>setAnnulInfo(null)} style={{width:'100%',padding:'10px',borderRadius:8,border:'none',background:C.accent,color:'#fff',fontWeight:700,fontSize:12.5,cursor:'pointer',fontFamily:'inherit'}}>Compris</button>
        </div>
      </div>
    )}
    <Toast toasts={toasts}/>
    </>
  );
}
