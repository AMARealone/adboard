/* AdStack 3D — scènes 3D de la page de vente et des slides d'appel (v1, 2 déc. 2026)
   AdStack3D.systeme(el, opts)  le système en 4 étapes (marché → angles → AdBoard → Top Performers), caméra pilotée par .aller(n)
   AdStack3D.flux(el, opts)     flux de vraies créatives en profondeur (fond de l'en-tête)
   AdStack3D.cible(el, opts)    « un seul message » contre « des messages variés » (Meta Andromeda)
   AdStack3D.relief(el)         relief 3D en CSS sur la maquette AdBoard (sans WebGL)
   three.min.js (r128) est chargé à la demande depuis le même dossier. Sans WebGL, les fonctions renvoient null : la page garde ses visuels habituels. */
(function () {
  'use strict'
  var A = window.AdStack3D = window.AdStack3D || {}
  var ICI = (document.currentScript && document.currentScript.src || '').replace(/[^\/]*$/, '')
  var T = null, attente = []
  var COL = { b1: 0x1FB6FF, b2: 0x0B5CFF, b3: 0x2EF2E8, y: 0xFFC53D, v: 0x8FA8FF, bg: 0x070A12 }
  var HEX = { b1: '#1FB6FF', b3: '#2EF2E8', y: '#FFC53D', v: '#8FA8FF' }
  var POLICE = '800 {s}px Inter,-apple-system,"Segoe UI",Arial,sans-serif'
  var mobile = function () { return Math.min(innerWidth, innerHeight) < 700 }
  var reduit = function () { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch (e) { return false } }

  A.webgl = function () { try { var c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl') || c.getContext('experimental-webgl'))) } catch (e) { return false } }
  A.pret = function (cb) {
    if (window.THREE) { T = window.THREE; return cb() }
    attente.push(cb); if (attente.length > 1) return
    var s = document.createElement('script'); s.src = ICI + 'three.min.js'; s.async = true
    s.onload = function () { T = window.THREE; var f = attente; attente = []; var go = function () { f.forEach(function (c) { try { c() } catch (e) { if (window.console) console.error(e) } }) }
      if (document.fonts && document.fonts.ready) { var fait = false, une = function () { if (!fait) { fait = true; go() } }; document.fonts.ready.then(une); setTimeout(une, 1500) } else go() }
    s.onerror = function () { attente = [] }
    document.head.appendChild(s)
  }

  // ───────── outils communs ─────────
  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath() }
  function tex(w, h, dessin) { var c = document.createElement('canvas'); c.width = w; c.height = h; dessin(c.getContext('2d'), w, h); var t = new T.CanvasTexture(c); t.anisotropy = 8; return t }
  var lisse = function (x) { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x) }
  function geoArrondi(w, h, r) {
    var s = new T.Shape(), x = -w / 2, y = -h / 2
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h); s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r); s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y)
    var g = new T.ShapeGeometry(s, 8), p = g.attributes.position, uv = g.attributes.uv
    for (var i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + w / 2) / w, (p.getY(i) + h / 2) / h)
    return g
  }
  var chargeur = null
  function image(src, mat, ratio) {   // image du site posée sur un matériau, recadrée « cover »
    chargeur = chargeur || new T.TextureLoader()
    chargeur.load(src, function (t) { t.anisotropy = 8; var ri = t.image.width / t.image.height
      if (ratio && ri > ratio) { t.repeat.x = ratio / ri; t.offset.x = (1 - t.repeat.x) / 2 } else if (ratio) { t.repeat.y = ri / ratio; t.offset.y = (1 - t.repeat.y) / 2 }
      mat.map = t; mat.color.set(0xffffff); mat.needsUpdate = true })
  }
  // Carte de créative : vraie image, coins arrondis, liseré de couleur, pastille « lecture » pour une vidéo
  function carte(src, o) {
    o = o || {}; var w = o.w || .95, h = o.h || 1.19, g = new T.Group(), mats = []
    var bord = new T.MeshBasicMaterial({ color: o.coul || 0x2a3550, transparent: true }); var mb = new T.Mesh(geoArrondi(w + .06, h + .06, .09), bord); mb.position.z = -.004; g.add(mb); mats.push(bord)
    var m = new T.MeshBasicMaterial({ color: 0x16233f, transparent: true, side: T.DoubleSide }); g.add(new T.Mesh(geoArrondi(w, h, .07), m)); mats.push(m)
    if (src) image(src, m, w / h)
    if (o.video) { var pm = new T.SpriteMaterial({ transparent: true, depthWrite: false, map: tex(128, 128, function (c) { c.fillStyle = 'rgba(255,255,255,.94)'; c.beginPath(); c.arc(64, 64, 56, 0, 7); c.fill(); c.fillStyle = '#0b1222'; c.beginPath(); c.moveTo(50, 36); c.lineTo(94, 64); c.lineTo(50, 92); c.fill() }) })
      var sp = new T.Sprite(pm); sp.scale.set(.3, .3, 1); sp.position.z = .02; g.add(sp); mats.push(pm) }
    g.userData = { w: w, h: h, mats: mats, opa: function (a) { for (var i = 0; i < mats.length; i++) mats[i].opacity = a } }
    return g
  }
  function etiquette(txt, coul, taille, o) {
    o = o || {}; var W = o.large ? 1024 : 640, H = 96
    var t = tex(W, H, function (c, w, h) { c.font = POLICE.replace('{s}', 40); var ic = o.icone ? 62 : 0, tw = Math.min(w - 24, c.measureText(txt).width + 48 + ic), x0 = (w - tw) / 2
      rr(c, x0, 12, tw, 72, 36); c.fillStyle = o.fond || 'rgba(10,14,24,.9)'; c.fill(); c.lineWidth = 3; c.strokeStyle = coul; c.stroke()
      c.fillStyle = o.texte || '#fff'; c.textAlign = 'left'; c.textBaseline = 'middle'; c.fillText(txt, x0 + 24 + ic, 50, w - 60 - ic)
      if (o.icone) { var im = new Image(); im.onload = function () { c.drawImage(im, x0 + 14, 18, 60, 60); t.needsUpdate = true }; im.src = o.icone } })
    var s = new T.Sprite(new T.SpriteMaterial({ map: t, transparent: true, depthWrite: false })); s.scale.set(taille * W / H, taille, 1); return s
  }
  function halo(coul, taille) { var s = new T.Sprite(new T.SpriteMaterial({ color: coul, transparent: true, opacity: .5, blending: T.AdditiveBlending, depthWrite: false, map: halo.t || (halo.t = tex(128, 128, function (c) { var g = c.createRadialGradient(64, 64, 4, 64, 64, 64); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.4, 'rgba(255,255,255,.35)'); g.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = g; c.fillRect(0, 0, 128, 128) })) })); s.scale.set(taille, taille, 1); return s }
  function faisceau(a, b, coul, ep) { var d = new T.Vector3().subVectors(b, a), m = new T.Mesh(new T.CylinderGeometry(ep, ep, d.length(), 8, 1, true), new T.MeshBasicMaterial({ color: coul, transparent: true, opacity: .35, blending: T.AdditiveBlending, depthWrite: false })); m.position.copy(a).addScaledVector(d, .5); m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), d.clone().normalize()); return m }
  var ligne = function (a, b) { return { getPoint: function (t, o) { return (o || new T.Vector3()).copy(a).lerp(b, t) } } }

  // Monte un rendu dans « el » : redimensionnement, pause hors écran ou onglet caché, netteté plafonnée
  function monter(el, o, construire) {
    var cv = document.createElement('canvas'); cv.style.cssText = 'display:block;width:100%;height:100%'; cv.setAttribute('aria-hidden', 'true'); el.appendChild(cv)
    var R; try { R = new T.WebGLRenderer({ canvas: cv, antialias: true, alpha: true, powerPreference: 'high-performance' }) } catch (e) { el.removeChild(cv); return null }
    R.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile() ? 1.5 : 2))
    var S = new T.Scene(), cam = new T.PerspectiveCamera(o.fov || 42, 1, .1, 300), x = { el: el, cv: cv, R: R, S: S, cam: cam, souris: { x: 0, y: 0 }, w: 1, h: 1 }
    var maj = construire(x), visible = true, actif = true, id = 0, h0 = performance.now(), tp = 0, mort = false
    function taille() { var w = el.clientWidth || 1, h = el.clientHeight || 1; x.w = w; x.h = h; R.setSize(w, h, false); cam.aspect = w / h
      if (o.decalage) cam.setViewOffset(w, h, -o.decalage * w, (o.decalageY || 0) * h, w, h); cam.updateProjectionMatrix() }
    taille(); var ro = window.ResizeObserver ? new ResizeObserver(taille) : null; if (ro) ro.observe(el); else addEventListener('resize', taille)
    function bouger(e) { x.souris.x = e.clientX / innerWidth - .5; x.souris.y = e.clientY / innerHeight - .5 } addEventListener('pointermove', bouger, { passive: true })
    function boucle(n) { id = 0; if (mort) return; var t = Math.max(0, (n - h0) / 1000), dt = Math.min(.05, Math.max(0, t - tp)); tp = t; maj(t, dt); R.render(S, cam); if (visible && actif && !document.hidden) id = requestAnimationFrame(boucle) }
    function relance() { if (!id && visible && actif && !mort && !document.hidden) id = requestAnimationFrame(boucle) }
    var io = window.IntersectionObserver ? new IntersectionObserver(function (es) { visible = es[0].isIntersecting; relance() }, { rootMargin: '120px' }) : null; if (io) io.observe(el)
    document.addEventListener('visibilitychange', relance); relance()
    x.ctrl = { canvas: cv, actif: function (v) { actif = !!v; relance() }, detruire: function () { mort = true; if (io) io.disconnect(); if (ro) ro.disconnect(); removeEventListener('pointermove', bouger); R.dispose(); if (cv.parentNode) cv.parentNode.removeChild(cv) } }
    return x.ctrl
  }

  // ═════════════ 1. LE SYSTÈME EN 4 ÉTAPES ═════════════
  var V = '/assets/vente/'
  var ANGLES = [
    { nom: 'La fatigue de l’après-midi', coul: COL.b3, hex: HEX.b3, vid: V + 'video/vitalina.jpg', img: [V + 'vitalina-creative-1.jpg', V + 'exemple-vitalina.jpg'] },
    { nom: 'Le risque de blessure', coul: COL.b1, hex: HEX.b1, vid: V + 'adboard/vit-video.jpg', img: [V + 'vitalina-creative-2.jpg', V + 'proc-step3-vitalina3.jpg'] },
    { nom: 'La vraie efficacité', coul: COL.v, hex: HEX.v, vid: '/assets/teaser/v1.jpg', img: [V + 'proc-step3-vitalina1.jpg', V + 'proc-step3-vitalina2.jpg'] },
  ]
  var SOURCES = [['resultats', 'Vos résultats'], ['avis', 'Avis de vos clients'], ['concurrence', 'Votre concurrence'], ['cliente', 'Votre client idéal']]
  var AVIS = ['« Trop cher ? »', '« Ça marche vraiment ? »', '★★★★★', '« J’ai déjà essayé… »', '★★☆☆☆', '« Je veux le même »']
  // caméra : [position], [cible], cible x quand l'écran est en hauteur
  var VUES = [[[1.6, 9.4, 30], [1.6, 3.2, 0]], [[-13.3, 2.7, 10.8], [-12.9, 1.3, 0], -12.9], [[.6, 3.6, 14.6], [.9, 2.9, 0], 1.6], [[8.6, 3.3, 10.4], [9.6, 2.2, -.6], 10.9], [[6.6, 6.1, 16.8], [5.8, 3.5, -.4], 6.2]]

  A.systeme = function (el, o) {
    o = o || {}; if (!T || !A.webgl()) return null
    var etape = o.etape || 0, api
    var ctrl = monter(el, o, function (x) {
      var S = x.S, cam = x.cam, flux = [], v3 = new T.Vector3(), q0 = new T.Quaternion(), eu = new T.Euler()
      S.fog = new T.Fog(COL.bg, 24, 64)
      S.add(new T.AmbientLight(0xffffff, .8)); var dl = new T.DirectionalLight(0xbfd9ff, .9); dl.position.set(4, 10, 8); S.add(dl)
      function particules(chemin, coul, n, taille, vit, e) { var g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(new Float32Array(n * 3), 3)); var p = new T.Points(g, new T.PointsMaterial({ color: coul, size: taille, transparent: true, opacity: .95, blending: T.AdditiveBlending, depthWrite: false })); S.add(p); flux.push({ p: p, c: chemin, n: n, v: vit, e: e }) }
      var grille = new T.GridHelper(110, 70, 0x1FB6FF, 0x16306a); grille.material.transparent = true; grille.material.opacity = .2; grille.position.y = -1.2; S.add(grille)
      // poussière lumineuse : donne la profondeur
      var gp = new T.BufferGeometry(), np = mobile() ? 140 : 320, pp = new Float32Array(np * 3); for (var i = 0; i < np; i++) { pp[i * 3] = (Math.random() - .5) * 70; pp[i * 3 + 1] = Math.random() * 14 - 1; pp[i * 3 + 2] = (Math.random() - .5) * 40 - 6 }
      gp.setAttribute('position', new T.BufferAttribute(pp, 3)); var poussiere = new T.Points(gp, new T.PointsMaterial({ color: 0x6fb8ff, size: .07, transparent: true, opacity: .55, depthWrite: false })); S.add(poussiere)

      // ── étape 1 : le marché ──
      var X1 = -13, g1 = new T.Group(); g1.position.set(X1, 0, 0); S.add(g1)
      var produit = carte(V + 'adboard/carte-produit.webp', { w: 1.75, h: 2.2, coul: COL.b1 }); produit.position.y = .85; g1.add(produit)
      var socle = halo(COL.b1, 6); socle.position.set(0, .7, -.4); g1.add(socle)
      var etP = etiquette('Votre produit', HEX.b1, .6); etP.position.set(0, 2.45, 0); g1.add(etP)
      var anneau = new T.Mesh(new T.TorusGeometry(2.7, .028, 8, 96), new T.MeshBasicMaterial({ color: COL.b3, transparent: true, opacity: .8, blending: T.AdditiveBlending })); anneau.rotation.x = Math.PI / 2; g1.add(anneau)
      var orbites = []
      SOURCES.forEach(function (s, i) { var e = etiquette(s[1], 'rgba(31,182,255,.75)', .56, { icone: V + 'systeme/ico/' + s[0] + '.webp' }); g1.add(e); orbites.push({ o: e, r: 3.5, a: i / 4 * 6.283 + .5, y: .1 + (i % 2) * 1.5, v: .16 }) })
      AVIS.forEach(function (a, i) { var e = etiquette(a, 'rgba(255,255,255,.3)', .4); g1.add(e); orbites.push({ o: e, r: 4.9 + (i % 2) * .5, a: i / AVIS.length * 6.283, y: -.5 + (i % 3) * 1.1, v: -.1, pale: .8 }) })

      // ── étape 2 : la stratégie, un faisceau par angle ──
      var X2 = -4, P2 = new T.Vector3(X2, 1.1, 0)
      var prisme = new T.Mesh(new T.OctahedronGeometry(1.25), new T.MeshStandardMaterial({ color: 0x1b3d8a, emissive: COL.b1, emissiveIntensity: .5, transparent: true, opacity: .6, roughness: .1, metalness: .3, flatShading: true })); prisme.position.copy(P2); S.add(prisme)
      prisme.add(new T.LineSegments(new T.EdgesGeometry(prisme.geometry), new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: .9 })))
      var coeur = halo(COL.b1, 5.5); coeur.position.copy(P2); S.add(coeur)
      var lueur = new T.PointLight(COL.b1, 2.2, 14); lueur.position.copy(P2); S.add(lueur)
      var etS = etiquette('AdStack · on s’occupe de tout', HEX.b1, .6, { large: true }); etS.position.set(X2, 3.3, 0); S.add(etS)
      var D1 = new T.Vector3(X1 + 1.3, 1.1, 0), entree = faisceau(D1, P2, 0xffffff, .05); S.add(entree); particules(ligne(D1, P2), 0xffffff, 26, .16, .22, 1)
      var XA = 2.2, YA = [5.5, 2.9, .3], ZA = [-.5, 0, .5], sorties = [], etA = [], lots = []
      ANGLES.forEach(function (a, i) {
        var fin = new T.Vector3(XA - 1.15, YA[i], ZA[i]), f = faisceau(P2, fin, a.coul, .045); S.add(f); sorties.push(f); particules(ligne(P2, fin), a.coul, 16, .15, .3, 2)
        var e = etiquette('Angle ' + (i + 1) + ' · ' + a.nom, a.hex, .52, { large: true }); e.position.set(XA + 1.6, YA[i] + 1.08, ZA[i]); S.add(e); etA.push(e)
        ;[[a.vid, true, -.55, 0], [a.img[0], false, .42, 0], [a.img[1], false, 1.46, 0]].forEach(function (d, k) {
          var m = carte(d[0], d[1] ? { w: .82, h: 1.46, coul: a.coul, video: true } : { w: .95, h: 1.19, coul: a.coul })
          m.userData.depart = new T.Vector3(XA + d[2], YA[i] + d[3], ZA[i]); m.userData.ang = i; m.userData.rang = k; m.position.copy(m.userData.depart); S.add(m); lots.push(m) })
      })

      // ── étape 3 : AdBoard ──
      var XB = 11, BW = 7.4, BH = 5.5, tableau = new T.Group(); tableau.position.set(XB, 2.35, -1.2); tableau.rotation.y = -.34; S.add(tableau)
      var matFond = new T.MeshBasicMaterial({ transparent: true, map: tex(1110, 825, function (c, w, h) {
        rr(c, 4, 4, w - 8, h - 8, 30); c.fillStyle = 'rgba(12,16,26,.97)'; c.fill(); c.lineWidth = 4; c.strokeStyle = 'rgba(31,182,255,.7)'; c.stroke()
        c.fillStyle = '#ff5f57'; c.beginPath(); c.arc(42, 40, 9, 0, 7); c.fill(); c.fillStyle = '#febc2e'; c.beginPath(); c.arc(70, 40, 9, 0, 7); c.fill(); c.fillStyle = '#28c840'; c.beginPath(); c.arc(98, 40, 9, 0, 7); c.fill()
        c.font = POLICE.replace('{s}', 20).replace('800', '600'); c.fillStyle = '#6b7383'; c.textAlign = 'center'; c.fillText('adstackofficial.com/adboard', w / 2, 47); c.textAlign = 'left'
        c.strokeStyle = 'rgba(255,255,255,.08)'; c.lineWidth = 2; c.beginPath(); c.moveTo(4, 72); c.lineTo(w - 4, 72); c.stroke()
        c.font = POLICE.replace('{s}', 32); c.fillStyle = '#fff'; c.fillText('Galerie Créatives', 40, 124); c.font = POLICE.replace('{s}', 19).replace('800', '600'); c.fillStyle = '#7f8aa0'; c.fillText('Vitalina Energy · Lot 1 · 3 angles · 9 créatives livrées', 330, 122)
        ANGLES.forEach(function (a, i) { var x0 = 40 + i * 350; c.font = POLICE.replace('{s}', 18); c.fillStyle = a.hex; c.fillText('ANGLE ' + (i + 1) + ' · ' + a.nom.toUpperCase(), x0, 172, 320); c.setLineDash([8, 8]); c.strokeStyle = 'rgba(255,255,255,.13)'; rr(c, x0, 188, 328, 606, 18); c.stroke(); c.setLineDash([]) })
      }) }); tableau.add(new T.Mesh(new T.PlaneGeometry(BW, BH), matFond))
      tableau.updateMatrixWorld(true)
      lots.forEach(function (m) { var col = m.userData.ang, r = m.userData.rang, cx = -BW / 2 + (40 + col * 350 + 164) / 1110 * BW, lx = cx + (r === 0 ? -.52 : .5), ly = r === 0 ? -.5 : r === 1 ? .17 : -1.17
        m.userData.arrivee = tableau.localToWorld(new T.Vector3(lx, ly, .06)); m.userData.ech = r === 0 ? 1.08 : .98 })
      var qTab = new T.Quaternion().setFromEuler(new T.Euler(0, -.34, 0)), avant = new T.Vector3(Math.sin(-.34), 0, Math.cos(-.34))

      // ── étape 4 : Top Performers, retour vers la stratégie, lot suivant, résultats ──
      var TOPS = [0, 4], halos = []
      TOPS.forEach(function (k) { var m = lots[k], h = halo(COL.y, 2.7); h.position.z = -.05; h.material.opacity = 0; m.add(h); var b = etiquette('★ Top Performer', HEX.y, .44, { fond: '#FFC53D', texte: '#201500' }); b.position.set(0, m.userData.h / 2 + .26, .06); b.material.opacity = 0; b.material.depthTest = false; b.renderOrder = 20; m.add(b); halos.push({ m: m, h: h, b: b }) })
      var dep = tableau.localToWorld(new T.Vector3(-1.2, BH / 2 + .1, 0)), arc = new T.CatmullRomCurve3([dep, new T.Vector3(6.2, 7.6, -1.5), new T.Vector3(.5, 7.5, -1), new T.Vector3(X2 + .2, 4.6, -.2), new T.Vector3(X2, 2.5, 0)])
      var tube = new T.Mesh(new T.TubeGeometry(arc, 90, .035, 8, false), new T.MeshBasicMaterial({ color: COL.y, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false })); S.add(tube); particules(arc, COL.y, 36, .2, .16, 4)
      var etR = etiquette('Vos résultats guident la production suivante', HEX.y, .74, { large: true }); etR.position.set(3.4, 8.7, -1.2); S.add(etR)
      var suite = []   // lot suivant : 2 créatives sur l'angle gagnant + 1 nouvel angle
      ;[[V + 'proc-step3-vitalina3.jpg', -.45, YA[0], ZA[0], COL.y], [V + 'exemple-vitalina.jpg', .6, YA[0], ZA[0], COL.y]].forEach(function (d) { var m = carte(d[0], { coul: d[4] }); m.userData.y0 = d[2]; m.position.set(XA + d[1], d[2], d[3]); m.userData.opa(0); S.add(m); suite.push(m) })
      var plus = new T.Mesh(geoArrondi(.95, 1.19, .08), new T.MeshBasicMaterial({ transparent: true, opacity: 0, map: tex(190, 238, function (c, w, h) { c.setLineDash([12, 10]); c.lineWidth = 5; c.strokeStyle = '#2EF2E8'; rr(c, 6, 6, w - 12, h - 12, 18); c.stroke(); c.font = POLICE.replace('{s}', 96); c.fillStyle = '#2EF2E8'; c.textAlign = 'center'; c.fillText('+', w / 2, h / 2 + 30) }) })); plus.position.set(XA + 1.65, YA[0], ZA[0]); S.add(plus)
      var etN1 = etiquette('Lot suivant · sur l’angle gagnant', HEX.y, .54, { large: true }); etN1.position.set(XA + .4, YA[0] + 1.1, ZA[0]); S.add(etN1)
      var etN2 = etiquette('Nouvel angle à tester', HEX.b3, .5); etN2.position.set(XA + 1.7, YA[0] - 1.0, ZA[0]); S.add(etN2)
      var barres = [], gB = new T.Group(); gB.position.set(3.4, -1.2, 4.4); gB.scale.setScalar(.7); S.add(gB)
      ;[.7, 1.1, 1.7, 2.6, 3.7].forEach(function (h, i) { var b = new T.Mesh(new T.BoxGeometry(.55, 1, .55), new T.MeshStandardMaterial({ color: 0x123a8f, emissive: i === 4 ? COL.b3 : COL.b1, emissiveIntensity: .6 })); b.position.set(i * .8, 0, 0); b.userData.h = h; gB.add(b); barres.push(b) })
      var etB = etiquette('Vos résultats', HEX.b3, .56); etB.position.set(1.6, 4.7, 0); gB.add(etB)

      var p = [0, 1, 1, 1, 1], pos = new T.Vector3(1.6, 9.4, 30), vis = new T.Vector3(1.6, 2.8, 0), cible = new T.Vector3(), premier = true
      if (etape) for (var k = 1; k <= 4; k++) p[k] = etape >= k ? 1 : 0
      api = { aller: function (n) { etape = Math.max(0, Math.min(4, n | 0)) }, etape: function () { return etape } }

      return function (t, dt) {
        for (var i = 1; i <= 4; i++) { var c = etape === 0 || etape >= i ? 1 : 0; p[i] += (c - p[i]) * Math.min(1, dt * 1.5) }
        var e1 = lisse(p[1]), e2 = lisse(p[2]), e3 = lisse(p[3]), e4 = lisse(p[4])
        poussiere.rotation.y = t * .012
        // 1
        produit.rotation.y = Math.sin(t * .5) * .35; produit.position.y = .85 + Math.sin(t * .9) * .06; anneau.position.y = .85 + Math.sin(t * 1.1) * 1.25; anneau.material.opacity = .15 + .65 * e1
        orbites.forEach(function (o) { var a = o.a + t * o.v; o.o.position.set(Math.cos(a) * o.r, o.y + Math.sin(t + o.a) * .12, Math.sin(a) * o.r * .8); o.o.material.opacity = (o.pale || 1) * (.2 + .8 * e1) })
        entree.material.opacity = .1 + .32 * e1
        // 2
        prisme.rotation.y = t * .5; prisme.rotation.x = Math.sin(t * .4) * .2; prisme.material.emissiveIntensity = .35 + .35 * e2 + .5 * e4 * (.5 + .5 * Math.sin(t * 3)); lueur.intensity = 1.2 + 1.4 * e2 + 1.2 * e4; coeur.material.opacity = .25 + .2 * e2 + .2 * e4 * (.5 + .5 * Math.sin(t * 3))
        sorties.forEach(function (f, i) { f.material.opacity = .05 + .4 * lisse(p[2] * 1.6 - i * .2) })
        etA.forEach(function (e, i) { e.material.opacity = lisse(p[2] * 1.8 - i * .25) * (etape === 0 ? 0 : 1 - e3) })
        // cartes : naissent au bout de leur faisceau, puis s'envolent se ranger dans AdBoard
        lots.forEach(function (m, k) { var u = m.userData, ap = lisse(p[2] * 2.3 - u.ang * .32 - u.rang * .14), vol = lisse(p[3] * 1.7 - k * .06), top = TOPS.indexOf(k) >= 0, at = top ? lisse(p[4] * 1.8 - TOPS.indexOf(k) * .3) * e3 : 0
          v3.copy(u.depart); v3.y += Math.sin(t * 1.3 + k) * .05 * (1 - vol); m.position.lerpVectors(v3, u.arrivee, vol); m.position.y += Math.sin(vol * Math.PI) * 1.5; m.position.addScaledVector(avant, at * .5)
          eu.set(0, -.22 + Math.sin(t * .6 + k) * .08, 0); q0.setFromEuler(eu); m.quaternion.copy(q0).slerp(qTab, vol)
          m.scale.setScalar(Math.max(.001, ap) * (1 + (u.ech - 1) * vol) * (1 + .2 * at)); u.opa(ap * (top ? 1 : 1 - .62 * e4 * e3)) })
        matFond.opacity = .3 + .7 * e3
        // 4
        halos.forEach(function (o, i) { var a = lisse(p[4] * 1.8 - i * .3) * e3; o.h.material.opacity = a * (.5 + .15 * Math.sin(t * 3 + i)); o.b.material.opacity = a })
        tube.material.opacity = .5 * e4; etR.material.opacity = e4; etB.material.opacity = e4
        var es = lisse(p[4] * 2 - .9) * e3
        suite.forEach(function (m, i) { var a = lisse(es * 1.5 - i * .3); m.userData.opa(a); m.scale.setScalar(Math.max(.001, a)); m.position.y = m.userData.y0 + Math.sin(t * 1.2 + i) * .05 })
        plus.material.opacity = lisse(es * 1.5 - .5); etN1.material.opacity = es; etN2.material.opacity = lisse(es * 1.5 - .5)
        barres.forEach(function (b, i) { var a = lisse(p[4] * 1.6 - i * .12), h = .05 + b.userData.h * a; b.scale.y = h; b.position.y = h / 2 })
        flux.forEach(function (f) { var a = f.p.geometry.attributes.position, act = f.e === 4 ? e4 : f.e === 2 ? e2 : e1; for (var i = 0; i < f.n; i++) { f.c.getPoint((t * f.v + i / f.n) % 1, v3); a.setXYZ(i, v3.x, v3.y + Math.sin(t * 4 + i) * .03, v3.z) } a.needsUpdate = true; f.p.material.opacity = .95 * act })
        // caméra
        var W = VUES[etape], haut = cam.aspect < 1, recul = Math.max(1, (o.decalage ? 1.05 : 1.25) / cam.aspect) * (o.recul || 1), cx = haut && W[2] != null ? W[2] : W[1][0]
        cible.set(cx, W[1][1], W[1][2]); v3.set(W[0][0] + cx - W[1][0], W[0][1], W[0][2]).sub(cible).multiplyScalar(recul).add(cible)
        v3.x += x.souris.x * 1.1 + Math.sin(t * .25) * .45; v3.y += -x.souris.y * .6
        if (premier) { premier = false; pos.copy(v3); vis.copy(cible) }
        pos.lerp(v3, Math.min(1, dt * 1.8)); vis.lerp(cible, Math.min(1, dt * 2.1)); cam.position.copy(pos); cam.lookAt(vis)
      }
    })
    if (!ctrl) return null
    ctrl.aller = api.aller; ctrl.etape = api.etape; return ctrl
  }

  // ═════════════ 2. FLUX DE CRÉATIVES (fond de l'en-tête) ═════════════
  var FLUX = ['vitalina-creative-1.jpg', 'vitalina-creative-2.jpg', 'exemple-vitalina.jpg', 'exemple-saelia.jpg', 'exemple-veloce.jpg', 'exemple-saelia2.jpg', 'proc-step3-vitalina1.jpg', 'proc-step3-vitalina3.jpg', 'saelia-creative-2.jpg', 'veloce-creative-2.jpg',
    'travaux/travaux-01-traducteur1.jpg', 'travaux/travaux-04-novoma1.jpg', 'travaux/travaux-07-brilliantkids1.jpg', 'travaux/travaux-10-naturlose1.jpg', 'travaux/travaux-13-cameroontreasures1.jpg', 'travaux/travaux-05-novoma2.jpg', 'travaux/travaux-11-naturlose2.jpg', 'travaux/travaux-08-brilliantkids2.jpg']
  var FLUXV = ['video/vitalina.jpg', 'video/teint.jpg', 'video/sommeil.jpg', 'video/saelia.jpg', 'video/cerveau.jpg', 'video/beevenom.jpg']
  A.flux = function (el, o) {
    o = o || {}; if (!T || !A.webgl()) return null
    return monter(el, { fov: 50 }, function (x) {
      var S = x.S, cam = x.cam, petit = mobile(), n = o.nombre || (petit ? 12 : 24), cartes = [], PROF = 46
      S.fog = new T.Fog(o.fond != null ? o.fond : 0x050912, 10, PROF)
      cam.position.set(0, 0, 9)
      var liste = o.images || FLUX.map(function (f) { return [V + f, false] }).concat(FLUXV.map(function (f) { return [V + f, true] }))
      function place(c, debut) { var u = c.userData, cote = u.i % 2 ? 1 : -1
        u.x = cote * ((petit ? 2.2 : 6.4) + Math.random() * (petit ? 3 : 8)); u.y = (Math.random() - .5) * (petit ? 13 : 8.5); u.z = debut ? -Math.random() * PROF : -PROF; u.v = .9 + Math.random() * .9; u.ry = -cote * (.25 + Math.random() * .35); u.ph = Math.random() * 6.28 }
      for (var i = 0; i < n; i++) { var d = liste[(i * 5 + 3) % liste.length], c = carte(d[0], d[1] ? { w: 1.7, h: 3.02, video: true, coul: COL.b1 } : { w: 2.2, h: 2.75, coul: 0x24407a }); c.userData.i = i; place(c, true); S.add(c); cartes.push(c) }
      var gp = new T.BufferGeometry(), np = petit ? 120 : 300, pp = new Float32Array(np * 3); for (var j = 0; j < np; j++) { pp[j * 3] = (Math.random() - .5) * 46; pp[j * 3 + 1] = (Math.random() - .5) * 22; pp[j * 3 + 2] = -Math.random() * PROF }
      gp.setAttribute('position', new T.BufferAttribute(pp, 3)); var pts = new T.Points(gp, new T.PointsMaterial({ color: 0x6fb8ff, size: .08, transparent: true, opacity: .6, depthWrite: false })); S.add(pts)
      var fort = o.force != null ? o.force : (petit ? .3 : .42), fige = reduit()
      return function (t, dt) {
        if (fige) dt = 0
        for (var i = 0; i < cartes.length; i++) { var c = cartes[i], u = c.userData; u.z += u.v * dt * 1.25; if (u.z > 7) place(c, false)
          c.position.set(u.x, u.y + Math.sin(t * .5 + u.ph) * .25, u.z); c.rotation.set(0, u.ry + Math.sin(t * .3 + u.ph) * .06, Math.sin(t * .25 + u.ph) * .03)
          u.opa(fort * lisse((u.z + PROF) / 12) * lisse((7 - u.z) / 5)) }
        var a = gp.attributes.position; for (var j = 0; j < np; j++) { var z = a.getZ(j) + dt * .9; a.setZ(j, z > 8 ? -PROF : z) } a.needsUpdate = true
        cam.position.x += (x.souris.x * 1.6 - cam.position.x) * Math.min(1, dt * 2); cam.position.y += (-x.souris.y * 1 - cam.position.y) * Math.min(1, dt * 2); cam.lookAt(0, 0, -12)
      }
    })
  }

  // ═════════════ 3. UN SEUL MESSAGE / DES MESSAGES VARIÉS ═════════════
  A.cible = function (el, o) {
    o = o || {}; if (!T || !A.webgl()) return null
    var phase = 0, api
    var ctrl = monter(el, o, function (x) {
      var S = x.S, cam = x.cam, N = 5, XS = [-4.4, -2.2, 0, 2.2, 4.4], gens = [], pubs = [], rayons = [], v3 = new T.Vector3()
      S.fog = new T.Fog(COL.bg, 16, 40); cam.position.set(0, 2.4, 13.5)
      var grille = new T.GridHelper(60, 40, 0x1FB6FF, 0x16306a); grille.material.transparent = true; grille.material.opacity = .18; grille.position.y = -2.2; S.add(grille)
      var cr = ['g2', 'g3', 'g4', 'g5', 'g6'].map(function (g) { return '/assets/teaser/' + g + '.jpg' })
      for (var i = 0; i < N; i++) {
        var g = new T.Group(); g.position.set(XS[i], -1.1, 0); S.add(g)
        var hl = halo(COL.b3, 3.2); hl.position.z = -.1; g.add(hl)
        var pm = new T.SpriteMaterial({ transparent: true, depthWrite: false, map: tex(256, 256, (function (k) { return function (c, w, h) { var col = ['#1d3a6b', '#3a2a5c', '#0f4a52', '#4a3320', '#24324a'][k % 5]; c.save(); c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 6, 0, 6.2832); c.closePath(); c.fillStyle = col; c.fill(); c.clip(); c.fillStyle = 'rgba(255,255,255,.9)'; c.beginPath(); c.arc(w / 2, h * .4, w * .17, 0, 6.2832); c.fill(); c.beginPath(); c.ellipse(w / 2, h * 1.02, w * .34, h * .38, 0, 0, 6.2832); c.fill(); c.restore(); c.lineWidth = 5; c.strokeStyle = 'rgba(255,255,255,.22)'; c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 6, 0, 6.2832); c.stroke() } })(i)) }); var p = new T.Sprite(pm); p.scale.set(1.9, 1.9, 1); g.add(p)
        var an = new T.Mesh(new T.TorusGeometry(1.08, .035, 8, 64), new T.MeshBasicMaterial({ color: COL.b3, transparent: true, opacity: 0, blending: T.AdditiveBlending })); g.add(an)
        var coeur = etiquette('♥', '#FF6B85', .42, { fond: '#FF6B85' }); coeur.position.set(.75, .85, .1); g.add(coeur)
        gens.push({ g: g, hl: hl, pm: pm, an: an, coeur: coeur, a: 0 })
        var c = carte(cr[i], { w: 1.5, h: 1.88, coul: COL.b1 }); c.position.set(XS[i], 3.1, 0); S.add(c); pubs.push(c)
        var mr = new T.MeshBasicMaterial({ color: COL.b3, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }), r = new T.Mesh(new T.CylinderGeometry(.035, .035, 1, 8, 1, true), mr); S.add(r); rayons.push(r)
      }
      var seul = carte(cr[0], { w: 1.9, h: 2.38, coul: 0x6b7689 }); seul.position.set(0, 3.2, 0); S.add(seul)
      var t1 = etiquette('Un seul message · 1 personne sur 5 touchée', '#FF6B85', .82, { large: true }); t1.position.set(0, -3.05, 0); S.add(t1)
      var t2 = etiquette('Des messages variés · chacun trouve le sien', HEX.b3, .82, { large: true }); t2.position.set(0, -3.05, 0); S.add(t2)
      var m = 0, haut = new T.Vector3(0, 1, 0), d = new T.Vector3(), auto = o.auto !== false, depuis = 0
      function rayon(r, a, b, op) { d.subVectors(b, a); var L = d.length(); r.scale.set(1, L, 1); r.position.copy(a).addScaledVector(d, .5); r.quaternion.setFromUnitVectors(haut, d.normalize()); r.material.opacity = op }
      api = { aller: function (n) { phase = n ? 1 : 0; depuis = 0; auto = false }, auto: function (v) { auto = !!v } }
      return function (t, dt) {
        depuis += dt; if (auto && depuis > (phase ? 6.5 : 5)) { phase = 1 - phase; depuis = 0 }
        m += (phase - m) * Math.min(1, dt * 1.6); var k = lisse(m)
        seul.userData.opa(1 - k); seul.scale.setScalar(Math.max(.001, 1 - .5 * k)); seul.position.y = 3.2 + Math.sin(t) * .06
        t1.material.opacity = 1 - k; t2.material.opacity = k
        for (var i = 0; i < N; i++) { var G = gens[i], ap = lisse(k * 1.9 - i * .18), touche = i === 2 ? 1 : ap; G.a += (touche - G.a) * Math.min(1, dt * 4)
          pubs[i].userData.opa(ap); pubs[i].scale.setScalar(Math.max(.001, ap)); pubs[i].position.y = 3.1 + Math.sin(t * 1.1 + i) * .06
          G.pm.opacity = .32 + .68 * G.a; G.hl.material.opacity = .45 * G.a; G.an.material.opacity = .9 * G.a; G.an.rotation.z = t * .6; G.coeur.material.opacity = G.a; G.g.position.y = -1.1 + G.a * .18 + Math.sin(t * 1.4 + i) * .03
          var src = v3.set(XS[i] * k, 3.1 - (k > .5 ? .95 : 1.2), 0), pulse = .55 + .25 * Math.sin(t * 5 - i)
          rayon(rayons[i], src, G.g.position.clone().setY(G.g.position.y + .95), (i === 2 ? 1 : ap) * pulse * (i === 2 || k > .05 ? 1 : 0))
          rayons[i].material.color.setHex(COL.b3) }
        cam.position.x += (x.souris.x * 1.2 - cam.position.x) * Math.min(1, dt * 2); cam.position.y += (2.4 - x.souris.y * .7 - cam.position.y) * Math.min(1, dt * 2)
        var rec = Math.max(1, 1.15 / cam.aspect); cam.position.z = 13.5 * rec; cam.lookAt(0, .35, 0)
      }
    })
    if (!ctrl) return null
    ctrl.aller = api.aller; ctrl.auto = api.auto; return ctrl
  }

  // ═════════════ 4. RELIEF CSS DE LA MAQUETTE ADBOARD ═════════════
  // Pas de WebGL : la vraie interface reste nette. La fenêtre s'incline, se redresse en arrivant à l'écran, et les cartes flottent devant elle.
  A.relief = function (scene, o) {
    o = o || {}; if (!scene || reduit() || !window.requestAnimationFrame) return null
    var couches = o.couches || [], sx = 0, sy = 0, cx = 0, cy = 0, pr = 0, vu = false, id = 0
    scene.style.perspective = (o.perspective || 1700) + 'px'; scene.style.perspectiveOrigin = '50% 30%'
    couches.forEach(function (c) { if (c.el) { c.el.style.willChange = 'transform'; c.base = c.base || '' } })
    function bouger(e) { var r = scene.getBoundingClientRect(); sx = ((e.clientX - r.left) / r.width - .5) * 2; sy = ((e.clientY - r.top) / r.height - .5) * 2 }
    function image() { id = 0; var r = scene.getBoundingClientRect(), h = innerHeight, cibleP = Math.max(0, Math.min(1, (h - r.top) / (h * .85)))
      pr += (cibleP - pr) * .09; cx += (sx - cx) * .07; cy += (sy - cy) * .07; var ouv = 1 - lisse(pr)
      couches.forEach(function (c) { if (!c.el) return; var z = c.z || 0
        c.el.style.transform = c.base + ' translate3d(' + (cx * z * .12).toFixed(2) + 'px,' + (cy * z * .08 + ouv * (c.monte || 0)).toFixed(2) + 'px,' + (z * (1 - ouv * .6)).toFixed(1) + 'px) rotateX(' + ((c.rx || 0) * (1 + ouv * 3) - cy * (c.tilt || 0)).toFixed(2) + 'deg) rotateY(' + ((c.ry || 0) * (1 + ouv * 2) + cx * (c.tilt || 0)).toFixed(2) + 'deg)' })
      if (vu) id = requestAnimationFrame(image) }
    scene.addEventListener('pointermove', bouger, { passive: true }); scene.addEventListener('pointerleave', function () { sx = 0; sy = 0 })
    if (window.IntersectionObserver) new IntersectionObserver(function (e) { vu = e[0].isIntersecting; if (vu && !id) id = requestAnimationFrame(image) }, { rootMargin: '200px' }).observe(scene); else { vu = true; id = requestAnimationFrame(image) }
    return { arret: function () { vu = false } }
  }
})()
