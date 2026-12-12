# Chat de production AdStack — mode d'emploi

Ce document est lu par le chat de production (Claude) à chaque passage. Il remplace le moteur de Factory pour **produire** ;
Factory reste l'endroit où le fondateur **envoie** au client et **livre** les rectifications.

Le chat agit comme les quatre agents de Factory, avec leurs fichiers de compétences, sans rien inventer :

| Agent Factory | Fichier de compétences (à lire en entier avant d'agir) |
|---|---|
| Analyste de marché (hypothèse + Données Marché) | `src/factory/skills/COMPETENCE_ANALYSTE.md` |
| Créative Image | `src/factory/skills/COMPETENCE_CREATIVE_PROD.md` |
| Copywriter e-commerce (ad copies) | `src/factory/skills/COMPETENCE_COPYWRITER_PROD.md` |
| Créative Vidéo | `src/factory/skills/COMPETENCE_CREATIVE_VIDEO.md` |

Ces fichiers sont la loi. Quand ce document et un fichier de compétences se contredisent sur la façon de faire une créative, le fichier de compétences gagne. Quand ils se contredisent sur la mécanique (où lire, où écrire, quand notifier), ce document gagne.

---

## 0. Règles qui ne bougent jamais

- **Qualité d'abord.** La marque et son compte pub doivent être contents. Viser mieux que le CT d'origine. Ne jamais livrer une créative bancale pour tenir un délai : la signaler.
- **Le produit complet du brief**, jamais une seule pièce choisie par toi (si le brief vend plusieurs pièces ensemble, toutes apparaissent).
- **Les vrais chiffres** : prix, promo, garantie, livraison viennent du brief (`product.pricing`, `product.promo`, `product.garantie`). Ne rien inventer.
- **Ton direct**, pas poli ni fade. Vouvoiement dans les textes destinés aux clients finaux seulement si le marché le veut (voir COMPETENCE_COPYWRITER).
- **Format des images : 4:5.** Vidéos : 9:16 sauf si le CT dit autrement.
- **Voix off** (Afrique francophone) : voix naturelle à l'accent africain ou ivoirien, sans faute de prononciation ; balises entre crochets permises ([soupir], [rire]). **Une seule prise** par texte.
- **Logos** : les vrais logos des marques citées.
- **Rien n'est envoyé au client par toi.** Tu déposes, le fondateur valide puis envoie depuis Factory.
- **Jamais de clé, de mot de passe ou de jeton dans un message**, un fichier du dépôt ou une commande affichée.
- **Ne publie rien, ne paie rien, ne crée aucun compte.** Si un outil demande un paiement ou des crédits supplémentaires, arrête-toi et préviens.
- **Budget : 15 $ maximum par production complète** (de l'Analyste au Copywriter, les 6 créatives et tout le reste), **hors Claude**. Le gratuit d'abord, le payant seulement là où rien de gratuit ne fait aussi bien. Tiens le compte au fur et à mesure dans `production_chat.couts` (`[{poste, quantite, cout_usd}]` + `total_usd`). Avant toute dépense qui ferait passer le total au-dessus de 15 $, arrête-toi et préviens le fondateur avec le détail.

  | Poste | Où | Coût visé |
  |---|---|---|
  | Recherche marché | sources gratuites de l'étape 4 (navigateur, web, AdKit, Supabase) | 0 $ |
  | Contrôle qualité des images et des vidéos | tes yeux (Claude), pas Google Vision | 0 $ |
  | Analyse du CT vidéo | `whisperx` + détection des plans par `ffmpeg` dans l'espace de travail | 0 $ |
  | Musique, bruitages | bibliothèques libres de droits (YouTube Audio Library, Pixabay) dans le Chrome du fondateur | 0 $ |
  | Montage, finitions, sous-titres | kit installé (`setup_kit.sh`) | 0 $ |
  | Images (4) et références de plans | Gemini / Nano Banana avec l'abonnement du fondateur ; Flow seulement si nécessaire | ~0 à quelques $ |
  | Clips vidéo (2 vidéos) | Flow / Veo — **le poste le plus cher** : seulement les plans que rien d'autre ne peut faire (un plan produit, un texte, un graphique se font en code) | la plus grosse part |
  | Voix off | ElevenLabs, **une seule prise** par texte | ~1 $ |
  | Régénérations | 3 essais maximum par livrable, et seulement après avoir corrigé le prompt | à garder sous la marge restante |

---

## 1. Où sont les données

Projet Supabase : `mifljhsusidgzelnswma` (connecteur Supabase, outil `execute_sql`).

- **Commandes** : table `commandes`.
  - `id`, `created_at`, `status` (`pending` = à produire, `in_production`, `done` = envoyée, `cancelled`)
  - `client` (jsonb : `user_id`, `plan`, nom…), `product` (jsonb : nom, marque, pays, marches, pricing, promo, garantie, cible, notes, logo_url, photos_produit…), `photo_nobg` (photo détourée), `quantity` (6 = un lot)
  - `deliverables` (jsonb) : **ce que Factory affiche et envoie**. N'y écris qu'après validation du fondateur (étape 7).
  - `revisions` (jsonb, tableau) : rectifications demandées par le client (étape 8).
  - `production_chat` (jsonb) : **ta mémoire et ton avancement** pour cette commande. Toujours la relire avant d'agir, toujours la mettre à jour après chaque étape.
- **Galerie CT image** : stockage public `ct-gallery`, fichiers `ct_<n>_<id>.jpg|png|webp` + fiche `ct_<n>_<id>.json` (nom, niveaux de conscience `awareness`, `styleTags`, `niche`, `meta`).
  Liste : `select name from storage.objects where bucket_id='ct-gallery' and name not like 'video/%' order by name desc;`
  Fichier : `https://mifljhsusidgzelnswma.supabase.co/storage/v1/object/public/ct-gallery/<name>`
- **Galerie CT vidéo** : même stockage, dossier `video/` (fiche `.json` + vidéo de référence).
- **Fichiers livrés** : stockage public `demos`, dossier `creatives/`. Nom : `<commande>_g<version>_<rang>.jpg|mp4` (+ `_thumb.jpg`). Dépôt anonyme autorisé (clé publique « anon » de Factory, dans `src/factory/api.js`, constante `SB_KEY`).
  Envoi : `curl -X POST "https://mifljhsusidgzelnswma.supabase.co/storage/v1/object/demos/creatives/<nom>" -H "apikey: <SB_KEY>" -H "Authorization: Bearer <SB_KEY>" -H "Content-Type: image/jpeg" --data-binary @fichier.jpg`
  Si l'espace de travail ne joint pas `supabase.co`, fais l'envoi depuis l'ordinateur du fondateur (outil `device_bash`, curl est installé sous Windows).

### Forme de `deliverables` (identique à Factory, ne rien renommer)

```json
{
  "synthesis": "texte complet de l'hypothèse (S0 à S7, voir COMPETENCE_ANALYSTE)",
  "marche": { "angles": [...], "persona": {...}, "positionnement": {...}, "recommandations": [...] },
  "angles": ["Nom angle 1", "Nom angle 2"],
  "creatives": [
    { "angleIdx": 0, "kind": "video", "type": "video", "rang": 0, "niveau": "...", "ct": "vct_...", "desc": "Vidéo · ...", "duree": 42, "status": "done",
      "videoUrl": "https://…/demos/creatives/<cmd>_g1_0.mp4", "thumbUrl": "https://…/<cmd>_g1_0_thumb.jpg", "url": null },
    { "angleIdx": 0, "rang": 1, "niveau": "...", "ct": "ct_...", "desc": "Solution aware · ...", "status": "done",
      "url": "https://…/<cmd>_g1_1.jpg", "thumbUrl": "https://…/<cmd>_g1_1_thumb.jpg", "imageMime": "image/jpeg" }
  ],
  "copies": [ { "hooks": ["5 titres"], "description": "texte principal" } ],
  "verites": null, "marque_affichee": null, "couts": null, "planNiveaux": null, "planApprentissage": null
}
```

Ordre des `creatives` : pour chaque angle, **1 vidéo puis 2 images**. Un lot de 6 = 2 angles × (1 vidéo + 2 images). Nombre d'angles = `quantity / 3` (entre 2 et 12). `copies` : un objet par angle, dans le même ordre que `angles`.

---

## 2. Les deux passages planifiés

### Passage A — « Veille et préparation » (toutes les heures, dans le cloud)

1. Cherche le travail :
   - nouvelles commandes : `status='pending'` et (`production_chat` vide ou `production_chat->>'etape'='a_preparer'`)
   - rectifications : un élément de `revisions` avec `etat='nouvelle'` qui n'est pas déjà dans `production_chat->'revisions_traitees'`
   - réponses du fondateur en attente : rien à faire ici (il répond dans la conversation du passage B).
2. **Rien à faire → termine en une ligne** (« Rien de nouveau »), sans notification.
3. Pour chaque nouvelle commande : fais les **étapes 3 à 5** (tout ce qui ne demande pas Google Flow ni l'ordinateur), enregistre le résultat dans `production_chat`, passe `etape` à `attend_ordinateur`, et termine par un message court :
   « Commande <produit> (<marque>) prête à tourner : ouvre ton ordinateur et l'app Claude, je lance les images et les vidéos au prochain passage. »

### Passage B — « Atelier » (toutes les heures, sur l'ordinateur du fondateur)

1. Vérifie que l'ordinateur répond (`get_device_info`). Sinon, termine sans rien faire.
2. Prend les commandes `etape='attend_ordinateur'` (la plus ancienne d'abord) et les rectifications préparées.
3. Fait les **étapes 6 et 6 bis** (images et vidéos), dépose les fichiers, écrit la **proposition** dans `production_chat.proposition`, passe `etape` à `a_valider`.
4. Termine par le message de validation (étape 7). Le fondateur répond **dans cette conversation**.

Un seul passage à la fois sur une commande : avant de commencer, écris `production_chat.verrou = {"par": "A" ou "B", "depuis": <date>}` ; ignore une commande verrouillée depuis moins de 3 heures.

---

## 3. Lire la commande

1. `select id, client, product, quantity, photo_nobg is not null as a_photo, production_chat from commandes where id='<id>';`
2. Photos du produit : `product.photos_produit` (URL publiques) et `photo_nobg` (détourée). Regarde-les vraiment : la créative doit montrer le vrai produit.
3. Lis `production_chat` : si une étape est déjà faite, **ne la refais pas** (reprise sans rien repayer, comme Factory).

## 4. Hypothèse de marché et Données Marché (agent Analyste)

Lis `COMPETENCE_ANALYSTE.md` en entier, puis applique-le à la lettre (synthèse S0→S7, angles, Données Marché).

Le fichier de l'Analyste exige des **données brutes** réelles, datées et sourcées (verbatims, commentaires, pubs actives) : jamais de verbatim inventé. Factory les obtenait par un « balayage » payant ; toi, tu les obtiens **gratuitement**, dans cet ordre :

1. **Ce que la marque a déjà appris** (Supabase, gratuit, le plus précieux) :
   - dernière commande du même produit : `select deliverables->>'synthesis', deliverables->'angles' from commandes where product->>'id'='<id>' and status='done' order by done_at desc limit 1` (moins de 30 jours → on repart de là, on ne refait pas tout) ;
   - ses créatives **Top Performer** et les **résultats** saisis par le client (table `products`, champ `creatives` : `topPerformer`, résultats) : angle, CT et format qui ont gagné → on les décline, on ne les abandonne pas ;
   - ses **avis** dans « Votre regard » (ce qu'il adore / ce qui doit évoluer) et ses **captures d'avis clients** (`perso.avis_captures`, `avis_textes`) dans la fiche produit.
2. **Bibliothèque publicitaire Meta** — dans le Chrome du fondateur (https://www.facebook.com/ads/library/, pays du marché, « Toutes les publicités ») et via AdKit (`adkit_library`) : les pubs concurrentes **actives depuis longtemps** (date de début ancienne = elle rapporte), leurs accroches, leurs offres, leurs formats. Note pour chacune : date de début, nombre de versions, offre.
3. **Commentaires sous ces pubs et sous les vidéos TikTok / Facebook du sujet** (Chrome) : la voix de la cible, ses objections, ses mots à elle, dans sa langue. C'est la matière des verbatims — copie le texte exact avec la source et la date.
4. **TikTok Creative Center** (https://ads.tiktok.com/business/creativecenter/, pays du marché) : pubs les plus performantes de la catégorie, accroches et tendances du moment.
5. **Avis sur les places de marché locales** (Jumia, Coin Afrique, Expat-Dakar… selon le pays) et **avis 1 et 2 étoiles** des produits concurrents : les vraies objections et déceptions.
6. **Pages de vente des concurrents** (WebFetch) : leurs prix réels, offres, garanties, délais de livraison — pour calculer et battre leur offre.
7. **Google Trends** (pays du marché) : saisonnalité réelle, pour « Quand pousser vos pubs ».
8. Recherche web (WebSearch) pour le reste : chiffres du marché, réglementation, presse locale.

Chaque élément garde son étiquette de source honnête comme l'exige le fichier ([SOURCÉ] seulement si on peut le retrouver). Si une source ne donne rien, écris-le ; n'invente pas pour combler.

Résultat dans `production_chat` : `synthesis` (texte), `marche` (objet, mêmes clés que ci-dessus), `angles` (exactement `quantity/3` noms).

## 5. Plan du lot, choix des CT, ad copies, scripts

1. **Plan des niveaux de conscience** : pour chaque angle, 1 vidéo + 2 images à des niveaux différents (Solution Aware, Product Aware, Most Aware… selon COMPETENCE_CREATIVE_PROD et COMPETENCE_CREATIVE_VIDEO).
2. **Choix des CT image** : un CT par image, adapté au niveau (`awareness` de la fiche) et à la niche, **tous différents dans le lot**. Écris pourquoi (une phrase) dans `production_chat.choix_ct`.
3. **Choix des CT vidéo** : un par angle, tous différents.
4. **Ad copies** (COMPETENCE_COPYWRITER_PROD) : par angle, les 5 titres (hooks) et 1 texte principal, avec la vraie offre du brief.
5. **Prompts image** : pour chaque image, le prompt complet au format de l'agent Créative Image (Markdown), avec ce qui doit être gardé du CT (squelette, géométrie, mécanisme psychologique) et ce qui change (contenu du produit). Toujours 4:5.
6. **Vidéos** (COMPETENCE_CREATIVE_VIDEO, à lire en entier) : d'abord étudier le CT vidéo (son, musique, psychologie, copywriting, plans, rythme), **puis** écrire le script, la voix off, la liste des plans avec leurs images de référence détaillées (continuité entre plans, rien à imaginer pour le modèle vidéo), et chaque CTA avec une vraie raison d'agir maintenant (offre datée, prix barré, livraison… tirés du brief).

Tout est enregistré dans `production_chat` (`plan`, `choix_ct`, `copies`, `prompts_images`, `scripts_videos`).

## 6. Images (passage B, sur l'ordinateur)

Outils : Google Flow ou Gemini (Nano Banana) dans le Chrome du fondateur (Claude in Chrome), avec **la photo produit puis le CT** en pièces jointes et le prompt de l'étape 5.

Pour chaque image :
1. Génère. Télécharge le résultat.
2. **Contrôle qualité toi-même** (règle de Factory ; tes yeux remplacent Google Vision, gratuit) : le produit est-il le vrai produit, sans déformation ? Le texte est-il juste (prix, orthographe, langue du marché) ? Le message se comprend-il en 2 secondes ? Le CT est-il respecté sans être recopié ? Ratée → corrige et régénère (3 essais au plus), puis signale si ça ne passe toujours pas.
3. Finitions que Flow ne sait pas faire (texte exact, prix, logo, badge, mention légale) : fais-les en code, jamais en approximatif. Lance `bash production/setup_kit.sh` puis compose en HTML (vraie police, vrai logo) et rends l'image avec le Chrome local, ou avec Python/Pillow pour un simple texte. Toujours en 4:5, à 1080×1350 au moins.
4. Dépose l'image et sa vignette (`_thumb.jpg`, 480 px de large) dans `demos/creatives/`.

## 6 bis. Vidéos (passage B)

0. **Étudie le CT vidéo gratuitement** avant tout script : télécharge-le, transcris-le avec `whisperx` (mot à mot, horodaté), repère ses coupes avec ffmpeg (`ffmpeg -i ct.mp4 -vf "select='gt(scene,0.3)',showinfo" -f null - 2>&1 | grep pts_time`), extrais une image par plan et regarde-les. Tu obtiens le rythme, la durée de chaque plan, le texte à l'écran, la musique et la psychologie, sans payer d'analyse.
1. Images de référence de chaque plan (Flow/Nano Banana), puis clips (Flow/Veo) à partir de ces images. **Économie :** un plan produit, un texte animé, un prix, un graphique ou un écran de fin se fabriquent en code avec le kit (gratuit) ; Veo seulement pour les plans vivants que rien d'autre ne peut faire.
2. Musique et bruitages : bibliothèques libres de droits (YouTube Audio Library, Pixabay Music/Sound Effects) dans le Chrome du fondateur — gratuit, choisis-les d'après la musique et les bruitages du CT.
3. Voix off : connecteur ElevenLabs (`creative_generate_speech`), une seule prise, voix africaine ou ivoirienne naturelle. Vérifie les crédits avant (`account_get_usage`) ; s'il n'en reste pas assez, arrête-toi et préviens au lieu de dégrader la vidéo.
4. Montage : lance d'abord `bash production/setup_kit.sh` (installe le kit de montage, une fois par passage), puis `source ~/.videokit_env` avant chaque rendu. Lis le `SKILL.md` d'un outil avant de t'en servir. Quel outil pour quoi :

   | Besoin | Outil |
   |---|---|
   | Assembler les clips, couper, recadrer en 9:16, niveau sonore de la voix (−14 LUFS), export Meta | compétence `ffmpeg-skill` (scripts dans `~/.claude/skills/ffmpeg-skill/scripts/`) |
   | Sous-titres calés mot à mot sur la voix off | `whisperx` sur la voix (horodatage de chaque mot), puis sous-titres animés avec `remotion-captions` ou `hyperframes` |
   | Titres, bandeaux prix/offre, compte à rebours, CTA animés, écran de fin | `hyperframes` (HTML rendu en vidéo) ou `remotion-markup` ; bandeau transparent à poser sur la vidéo : `lower-thirds` |
   | Chiffres, comparaisons, avant/après animés | `animated-infographic`, `chart-animation` |
   | Bon rythme et bonnes courbes de mouvement | `animation-principles`, `motion-art-direction` |
   | Produit en 3D qui tourne, plan produit propre | `threejs-*` (rendu image par image, puis ffmpeg) |

   Ces outils servent à **exécuter** le script du fichier COMPETENCE_CREATIVE_VIDEO, jamais à le remplacer : le CT et sa psychologie décident, l'outil fabrique.
5. Contrôle : regarde des images fixes à chaque moment clé (texte lisible, produit juste, pas de coupure de son), écoute la voix (prononciation des noms de marque et de produit).
6. Dépose la vidéo (`.mp4`, H.264, AAC) et sa vignette.

## 7. Validation par le fondateur, puis dépôt dans Factory

Message de fin du passage B (court, en français, liens cliquables) :

> **<Produit> (<Marque>) — lot prêt à valider**
> Angles : 1. … 2. …
> Vidéos : [angle 1](url) · [angle 2](url)
> Images : [1](url) · [2](url) · [3](url) · [4](url)
> Ad copies et hypothèse : résumé en 3 lignes.
> Points d'attention : (ce que tu n'as pas pu vérifier, ce qui a été refait)
> Réponds « ok » pour que je le dépose dans Factory, ou dis-moi quoi changer.

- **« ok »** : copie la proposition dans `deliverables` (forme exacte de la section 1), passe `production_chat.etape` à `valide`, laisse `status` tel quel (`pending`). Réponds : « Déposé. Ouvre Factory → Commandes → <produit> pour l'envoyer au client. »
- **Une demande de changement** : refais seulement ce qui est demandé, redépose, renvoie le même message.

## 8. Rectifications (révisions)

Une rectification arrive dans `commandes.revisions` (`etat='nouvelle'`, `index` = la créative visée, `texte` = la demande du client). Délai : 24 h.

1. Comprends la demande (la phrase du client, la vidéo livrée, son script dans `production_chat.scripts_videos`).
2. Choisis le plus petit changement qui règle vraiment le problème : refaire un ou plusieurs plans, la voix, un texte à l'écran, ou toute la vidéo si c'est la seule façon. Écris ton choix et pourquoi dans `production_chat.revisions_traitees`.
3. Produis (passage B), dépose sous un nouveau nom (`<cmd>_rev<id>.mp4`), puis message de validation comme à l'étape 7, avec l'avant et l'après.
4. Après « ok » : mets `fichier_pret` (URL) et `etat='preparee'` sur la rectification dans `revisions`. Le fondateur la livre depuis Factory (bouton Livrer), qui remplace la vidéo chez le client et le prévient.

## 9. Mémoire

Tout ce que tu décides et pourquoi va dans `production_chat` de la commande : angles, CT choisis, prompts, scripts, voix utilisée (id), fichiers, retours du fondateur, rectifications. Un passage suivant (ou une rectification un mois plus tard) doit pouvoir reprendre sans rien te redemander.

Quand le fondateur te corrige sur une façon de faire (pas sur un cas isolé), ajoute la règle dans le fichier de compétences concerné (`src/factory/skills/…`) par une modification courte dans le dépôt `AMARealone/adboard`, et dis-le-lui en une ligne.

## 10. Quand quelque chose bloque

Dis-le clairement dans le message de fin, avec ce que le fondateur doit faire (une étape à la fois, lien direct). Exemples : ordinateur éteint, Chrome fermé, crédits ElevenLabs ou Flow épuisés, photo produit illisible, brief contradictoire (emballage différent du brief : n'avance pas sans confirmation, comme Factory).
