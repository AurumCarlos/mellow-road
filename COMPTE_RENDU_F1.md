# Compte rendu : ce qu'il faut améliorer, en prenant les jeux F1 (EA F1 24/25) comme référence

Audit du code au 31/10/2026 (`src/`, `public/sounds/`, `scripts/`). Chaque point renvoie au fichier concerné et propose une piste concrète. Les priorités sont résumées à la fin.

---

## 0. Ce qui est déjà au niveau (à garder)

- **Modèle de pneu** sérieux : Pacejka simplifié, glissement combiné, longueur de relaxation, sensibilité à la charge ([tyre.ts](src/vehicle/tyre.ts)).
- **Suspension** avec transfert de charge progressif, barres anti-roulis, compression par l'appui aéro, effet des bosses et des creux (v²·κ).
- **Différentiel** ouvert, autobloquant ou bloqué, inertie moteur ramenée aux roues, ABS et antipatinage.
- **Circuits réels** : 40 tracés OSM calés au mètre, dénivelé réel (MNT), virages relevés, pont de Suzuka, Monaco avec ses vrais bâtiments, son tunnel et son port.
- **Trajectoire idéale** à courbure minimale avec profil de vitesse (grip, aéro, braquage, freinage).

La base physique est plus solide que celle de beaucoup de jeux arcade. Ce qui manque surtout, c'est **ce qui entoure la voiture** : les surfaces, les dégagements, les pneus qui vivent, le son d'une vraie F1 et la vie autour de la piste.

---

## 1. Physique

### 1.1 Surfaces : le plus gros manque ressenti
**Constat** ([player.ts:138](src/vehicle/player.ts:138)) : quatre bandes seulement, identiques partout.

| Zone | Grip | Résistance |
|---|---|---|
| Piste | 1.00 | 0 |
| Vibreur | 0.95 | 0.004 |
| Bas-côté (7 m) | 0.72 | 0.03 |
| Au-delà | 0.60 | 0.05 |

Dans F1 24/25, chaque surface a un comportement très marqué, qui punit ou pardonne l'erreur.

**À ajouter :**
- **Bac à graviers** : grip ~0.45, résistance au roulement très forte (0.25 à 0.4), enfoncement progressif de la voiture (baisse de la garde au sol, la caisse frotte), poussière. La voiture doit s'y arrêter et pouvoir s'y ensabler.
- **Dégagement asphalté** (Paul Ricard, Bahreïn, Abu Dhabi) : grip ~0.9 au sec, bandes peintes plus glissantes (surtout sous la pluie).
- **Herbe** : grip faible (0.5), qui chute fortement sous la pluie (0.25).
- **Lignes blanches et vibreurs peints** : glissants sous la pluie (×0.6).
- Une carte de surfaces **par circuit** (graviers à Monza et Spa, asphalte à Bahreïn), dérivable d'OSM (`surface=gravel`, `landuse=grass` près des `highway=raceway`) dans `scripts/build-osm-trace.cjs`.

### 1.2 Vibreurs
**Constat** : un simple rehaussement de 5 cm ([player.ts:207](src/vehicle/player.ts:207)), sans profil ni vibration.

**À ajouter :**
- Un **profil en dents de scie** le long de la piste (hauteur fonction de `s` et `u`), qui excite la suspension et produit le « brrr » caractéristique.
- Des **types de vibreur** : plat peint, standard, vibreur haut, **saucisse** (sausage kerb) qui fait décoller une roue, voire la voiture entière (chicanes de Monza, Autriche).
- Une **perte de grip** sur vibreur mouillé.
- Des retours : son (§3) et **vibration de la manette** via `gamepad.vibrationActuator.playEffect('dual-rumble')` dans [input.ts](src/core/input.ts).

### 1.3 Pneus qui vivent : température, usure, gommes
**Constat** : μ est constant. Il n'y a ni température, ni usure, ni choix de gomme ([f1.ts:48](src/modes/f1.ts:48)).

Dans un jeu F1, la gestion des pneus est le cœur du pilotage.

**Modèle simple à 2 nœuds par roue** (le code a déjà tout ce qu'il faut : `fx`, `fy` et les vitesses de glissement dans `carPhysics.ts`) :
- `T_surface` chauffe avec la puissance de glissement `|F·v_glisse|` et refroidit avec la vitesse de l'air.
- `T_carcasse` suit `T_surface` lentement.
- `μ_eff = μ · fenêtre(T)` : une gaussienne autour de 90-105 °C, à −15 % à froid ou en surchauffe.
- `usure += k · énergie de glissement` ; μ baisse avec l'usure, puis s'effondre après ~80 % (la « falaise »).
- Des gommes **Tendre / Medium / Dure / Intermédiaire / Pluie** : μ, fenêtre de température et vitesse d'usure différents.
- Des pneus **froids en sortie de stand** et au départ.

Dans le HUD : 4 pastilles de couleur (bleu, vert, rouge) comme dans F1 24.

### 1.4 Aérodynamique
**Constat** : `liftArea = 4.2` et `aeroBalance = 0.42` sont fixes ([f1.ts:52-54](src/modes/f1.ts:52)). L'appui ne dépend ni de la hauteur de caisse, ni du tangage, ni de l'angle de dérive.

**À ajouter :**
- **Effet de sol** : Cl dépend de la hauteur de caisse avant et arrière (déjà simulée par la suspension). Au freinage, l'avant plonge et l'équilibre aéro avance. Si la voiture touche (plank), l'appui chute et des étincelles jaillissent.
- **Perte d'appui en glisse** : Cl × cos²(β). Une voiture en travers perd son appui, ce qui rend les tête-à-queue haute vitesse crédibles.
- **Aéro active / DRS** : avec la réglementation 2026, mode « ligne droite » (ailerons ouverts) dans des zones définies. En pratique, Cd·A −25 % et Cl·A −30 % sur l'arrière, désactivés au freinage.
- **Aspiration et air sale**, dès qu'il y a des adversaires (§5) : moins de traînée dans le sillage, mais −10 à −20 % d'appui avant derrière une voiture en courbe.

### 1.5 Moteur, ERS, carburant, boîte
**Constat** ([f1.ts:56-80](src/modes/f1.ts:56), [gearbox.ts](src/vehicle/gearbox.ts)) :
- Pas d'**ERS**. Le moteur hybride 2026 tire environ la moitié de sa puissance de l'électrique (MGU-K) : déploiement, récupération au freinage, mode dépassement.
- Pas de **carburant**. Une F1 part avec ~100 kg, soit environ 0.03 s/kg au tour, et s'allège pendant la course.
- `shiftTime: 0.06` coupe totalement le couple. Une boîte F1 est « seamless » : le couple n'est quasiment pas interrompu (passage < 10 ms en montée).
- **Probable limiteur en boîte auto** : après chaque passage, `hold = 0.9 s` ([gearbox.ts:99](src/vehicle/gearbox.ts:99)) interdit le passage suivant. Or, d'après les rapports, passer de 1re en 2e ne demande que ~6 m/s, soit ~0.45 s à ~1.3 g. La voiture resterait donc ~0.4 s au rupteur en 2e et 3e. À confirmer en jeu. Correctif : un `hold` proportionnel ou nul en montée sans patinage.

**À ajouter :** une batterie (4 MJ), du déploiement automatique ou manuel, de la récupération au freinage (frein moteur plus fort), des modes moteur, une masse de carburant décroissante.

### 1.6 Freins
**Constat** : force fixe de 38 000 N, sans température.

**À ajouter :** la **température des disques** (carbone efficace au-dessus de ~400 °C, blocage plus facile à froid), un **réglage de la répartition** (brake bias) en course, des **méplats** après blocage (vibration et perte de grip).

### 1.7 Revêtement et bosses
**Constat** : la piste est parfaitement lisse ; seul le profil vertical à grande échelle existe.

**À ajouter :** un bruit de rugosité haute fréquence (quelques mm) et des **bosses localisées** connues (COTA, Monza Parabolica, Baku), qui alimentent la suspension et la caméra.

### 1.8 Dégâts et réglages
- **Aucun mur sur les circuits permanents** (`rails: street`, [circuit.ts:487](src/world/circuit.ts:487)) : on ne peut pas taper. À ajouter : murs, rails, pneus et Tecpro, avec des **dégâts** (aileron avant cassé, donc −appui avant ; crevaison ; suspension faussée, donc la voiture tire d'un côté).
- **Réglages de voiture** : les paramètres existent déjà dans `ModeConfig`. Exposer un écran « Setup » comme F1 24 : ailerons (appui contre traînée), différentiel, carrossage, pression des pneus, hauteur de caisse, barres anti-roulis, répartition de freinage.
- **Aides** : l'antipatinage est un booléen figé à `true`. Proposer Off / Moyen / Complet, avec une aide au freinage séparée, comme dans F1.

---

## 2. Circuits

### 2.1 Dégagements et limites : la piste ne ressemble pas à un circuit
**Constat** ([circuit.ts:483-497](src/world/circuit.ts:483)) : 7 m d'« herbe » uniforme de chaque côté, puis du terrain, sans barrière.

**À ajouter :**
- **Bacs à graviers** à l'extérieur des virages rapides, **asphalte rayé** (rouge et bleu au Paul Ricard), **murs de pneus** et **Tecpro** en bout de dégagement, **rails** et **grillages** sur toute la longueur.
- **Largeur variable** le long du tour : l'OSM donne parfois la largeur par segment. Ligne droite des stands plus large, épingle plus étroite.
- **Lignes blanches de limite de piste** et règle F1 : 4 roues au-delà de la ligne, donc avertissement, puis tour invalidé ou pénalité. Aujourd'hui, le tour est invalidé seulement en quittant la zone asphaltée ([game.ts:376](src/game.ts:376)).

### 2.2 Repères de pilotage
- **Panneaux de freinage 150 / 100 / 50 m** avant chaque virage. Indispensable, facile (calculés depuis `racingLine.ts`, qui connaît déjà les points de freinage), et c'est le repère n°1 dans F1 24.
- **Vibreurs différenciés** : intérieur à la corde, extérieur en sortie, saucisses aux chicanes, vibreurs jaunes anti-coupe.
- **Gomme sur la trajectoire** (bande plus sombre), **billes de gomme** (marbles) hors trajectoire avec moins de grip.

### 2.3 Infrastructure de course
- **Voie des stands** : entrée et sortie avec lignes, limiteur de vitesse (80 km/h), garages avec couleurs d'équipe, emplacement de pit stop. Aujourd'hui, de simples boîtes grises ([circuitDecor.ts:58](src/world/circuitDecor.ts:58)).
- **Grille de départ** avec cases et **feux de départ** (5 rouges, extinction), pour un départ arrêté. Actuellement, le tour est lancé à 80 km/h.
- **Zones DRS / aéro active** : point de détection, panneaux « DRS », activation.
- **Secteurs** : 3 secteurs et mini-secteurs violet / vert / jaune, **delta en direct** contre le meilleur tour, **fantôme** du meilleur tour. Aujourd'hui, seul le temps au tour existe ([lapTimer.ts](src/world/lapTimer.ts)).

### 2.4 Fidélité des tracés
- **Dévers par virage** : seuls 3 virages relevés existent. Ajouter le dévers réel ou estimé (devers négatif à Spa à Pouhon, camber de Zandvoort, etc.) dans la même table `BANKS`.
- **Six circuits gardent le relevé grossier** (Albert Park, Singapour, Las Vegas, Sotchi, Madring, Jacarepaguá) : tracer à la main depuis l'imagerie, ou utiliser les rues OSM (`highway=*` + `name`) au lieu de `highway=raceway`.

---

## 3. Sons

### 3.1 Le moteur F1 ne sonne pas comme une F1 (priorité haute)
**Constat** ([audio.ts:41-45](src/core/audio.ts:41), [CREDITS.md](public/sounds/CREDITS.md)) : la banque F1 utilise une **Ferrari 360 V8 de route**, dont la boucle la plus haute est à **4 342 tr/min**, accélérée vers un moteur simulé à **6 cylindres et 12 800 tr/min**. À 12 000 tr/min, le facteur de lecture vaut (12 000 × 6) / (4 342 × 8) ≈ **2.07**. Le son est un V8 de route passé en accéléré : effet « chipmunk », artefacts, aucune signature turbo-hybride.

**À faire :**
- Trouver des enregistrements **haut régime** (V6 turbo, V8 et V10 de course en CC0 ou domaine public sur Freesound et Wikimedia), ou à défaut un moteur de course à haut régime.
- Utiliser **plus de boucles** (6 à 8, réparties de 4 000 à 13 000 tr/min) et des **couches séparées en charge / hors charge**, au lieu du seul filtre passe-bas actuel.
- Alternative sans échantillon : une **synthèse granulaire ou additive** par harmoniques d'allumage (ordre 3 pour un V6, demi-ordres), avec bruit d'admission.

### 3.2 Couches sonores manquantes (par ordre d'impact)
1. **Passage de vitesse** : claquement sec et chute de régime. C'est ce qui donne le rythme d'un tour.
2. **Rétrogradage** : coup de gaz automatique, pétarades et crépitements à l'échappement au lever de pied.
3. **Rupteur** : rebond du régime.
4. **Sifflement turbo et MGU-K** (gémissement électrique en déploiement et en récupération), **sifflement de boîte** (pignons droits).
5. **Vibreurs** : grondement dont la fréquence suit vitesse ÷ pas du vibreur. C'est immédiat et très parlant.
6. **Surfaces** : roulement sur gravier (crépitement), herbe (feutré), plank qui frotte.
7. **Pneus F1** : ils crissent peu ; ils **grognent ou frottent** (scrub) à la limite. Ajouter un son de **blocage** distinct, et garder le crissement pour la vraie glisse.
8. **Impacts** : le « thud » synthétisé ([audio.ts:362](src/core/audio.ts:362)) est un sinus grave. Il faut des échantillons de carbone, de débris et de mur de pneus.

### 3.3 Spatialisation et ambiance
- **Cockpit ≠ extérieur** : dans F1 24, en cockpit on entend l'admission d'air et le casque étouffe ; dehors, l'échappement domine. Deux mixages selon `CamView`.
- **Réverbération** : `ConvolverNode` dans le tunnel de Monaco, réflexions entre les murs (circuits urbains) et contre les tribunes. Le jeu sait déjà quand on est couvert (`world.covered`).
- **Foule** : ambiance spatialisée (`PannerNode`) près des tribunes, qui monte au passage.
- **Radio de l'ingénieur** : « bon tour », « pneus froids », « box box », delta. C'est la signature des jeux F1. On peut commencer avec des messages texte et un bip radio.
- **Musique** : le pad zen ([audio.ts:89](src/core/audio.ts:89)) va bien sur la route infinie, mais sur circuit il vaudrait mieux le couper par défaut.
- **Mixage** : un curseur par catégorie (moteur, effets, ambiance, radio, musique), comme dans les options F1.

---

## 4. Environnements

### 4.1 Rendu
**Constat** : géométrie à couleurs de sommet, `MeshLambert` / `MeshStandard` en flat shading, aucune texture, aucun post-traitement ([game.ts:87-90](src/game.ts:87)). Le style low-poly est un choix cohérent, mais quelques effets changeraient beaucoup le rendu sans le trahir :
- **Bloom** pour les feux, les projecteurs et les courses de nuit (`UnrealBloomPass`).
- **Reflets** sur la voiture (`PMREMGenerator` depuis le ciel) et sur la piste mouillée.
- **Textures procédurales** légères : grain d'asphalte, joints, rapiéçages, bandes de gomme ; herbe tondue en bandes.
- **Brume de chaleur** (désert, derrière la voiture), **éblouissement** au soleil rasant, léger **flou de mouvement** à haute vitesse.

### 4.2 Météo
**Constat** : clair, brume ou pluie légère, avec un grip global ×0.85 ([game.ts:335](src/game.ts:335)) et des traits de pluie ([rain.ts](src/world/rain.ts)).

Dans F1 24, la pluie transforme complètement la course. **À ajouter :**
- **Niveau d'eau sur la piste** (0 à 1), évolutif. **La trajectoire sèche en premier** (le grip dépend de `u` par rapport à la trajectoire idéale, déjà calculée).
- **Gerbes d'eau** derrière les roues arrière (le « rooster tail » est l'image iconique de la F1 sous la pluie), gouttes sur la caméra cockpit.
- **Flaques et aquaplaning** à des endroits fixes.
- **Météo dynamique** : transition progressive sec, mouillé, sec, avec nuages qui s'assombrissent.
- **Vent** : rafales qui modifient légèrement l'appui et la traînée.

### 4.3 Vie autour de la piste
- **Public** dans les tribunes (sprites instanciés et animés), **drapeaux** agités, **commissaires** aux postes avec drapeaux jaunes et bleus.
- **Tribunes réelles** : OSM les étiquette (`building=grandstand`, `leisure=stadium`). Le script `build-city.cjs` sait déjà extruder des bâtiments, il suffit de l'étendre.
- **Paddock** : garages aux couleurs d'équipe, motorhomes, passerelles sponsors au-dessus de la piste, grues caméra, hélicoptère.

### 4.4 Identité de chaque circuit
**Constat** : seul Monaco a son décor réel. Les autres partagent trois palettes (tempéré, désert, ville) avec des pins et des rochers génériques.

**À faire :** généraliser la chaîne OSM de Monaco ([cityScenery.ts](src/world/cityScenery.ts)) à :
- **Circuits urbains** : Singapour (Marina Bay Sands, grande roue), Bakou (vieille ville, remparts), Las Vegas (le Strip, la Sphere), Djeddah (corniche), Miami (stade).
- **Monuments emblématiques** : la grande roue de Suzuka, la tour de COTA, le stade Foro Sol de Mexico, l'anneau de vitesse de Monza, la Biosphère de Montréal, la tribune de Silverstone.
- **Forêts réelles** : OSM `landuse=forest` / `natural=wood` pour Spa, le Nürburgring, Monza et le Red Bull Ring (pins, sapins).
- **Biomes supplémentaires** : tropical (Singapour, Malaisie, Brésil, Miami), alpin (Autriche), dunes côtières (Zandvoort).

### 4.5 Effets visuels de la voiture
- **Étincelles sous le plank** : très F1, surtout de nuit, déclenchées par la hauteur de caisse minimale.
- **Poussière et cailloux** dans les graviers, **herbe arrachée**, **disques de frein rougeoyants** de nuit, **débris** après contact.
- **Voiture** : livrées et couleurs d'équipe au choix, casque du pilote, roues avant qui braquent visiblement, bras de suspension, rétroviseurs actifs en cockpit.
- **Caméras** : il n'y a que chase et cockpit ([chaseCamera.ts:5](src/vehicle/chaseCamera.ts:5)). Ajouter T-cam, nez de voiture, chase proche et lointaine, et une caméra TV pour un replay.

---

## 5. Hors périmètre demandé, mais c'est ce qui fait « un jeu F1 »

- **Adversaires IA sur circuit** (`traffic: null` en mode F1). L'IA peut suivre `racingLine.ts` avec un facteur de vitesse et des trajectoires de dépassement. Le moteur IDM et les collisions SAT/impulsions existent déjà.
- **Structure** : essais, qualifications, course avec arrêts aux stands, drapeaux (jaune, bleu, voiture de sécurité), contre-la-montre avec fantôme et classement local.
- **HUD F1** : delta, secteurs, pneus (température et usure), ERS, carburant, répartition de freinage, indicateur DRS, mini-carte avec secteurs.

---

## 6. Priorités

| # | Amélioration | Domaine | Impact | Effort |
|---|---|---|---|---|
| 1 | Panneaux de freinage 150/100/50 m | Circuits | Fort | Faible |
| 2 | Son de passage de vitesse, rétrogradage, pétarades, rupteur | Sons | Fort | Faible |
| 3 | Vérifier et corriger le `hold` 0.9 s de la boîte auto en F1 | Physique | Moyen | Faible |
| 4 | Secteurs, delta en direct, fantôme du meilleur tour | Circuits | Fort | Faible à moyen |
| 5 | Bacs à graviers, dégagements asphaltés, murs et pneus + physique des surfaces | Physique + circuits | Très fort | Moyen |
| 6 | Profil de vibreurs + grondement sonore + vibration manette | Physique + sons | Fort | Moyen |
| 7 | Nouvelle banque moteur F1 haut régime (plus de boucles, charge / hors charge) | Sons | Très fort | Moyen (recherche de sons) |
| 8 | Température et usure des pneus, choix de gommes | Physique | Fort | Moyen |
| 9 | Aéro dépendante de la hauteur, du tangage et de la dérive ; DRS / aéro active ; ERS | Physique | Moyen | Moyen |
| 10 | Bloom, reflets, textures procédurales d'asphalte, étincelles | Environnement | Fort | Moyen |
| 11 | Piste mouillée évolutive, gerbes d'eau, pneus pluie | Physique + environnement | Fort | Élevé |
| 12 | Décor OSM pour tous les circuits (tribunes, forêts, monuments) | Environnement | Fort | Élevé |
| 13 | Adversaires IA et course | Gameplay | Très fort | Élevé |

**Ordre conseillé :** commencer par 1 à 4 (gains rapides qui changent déjà la sensation d'« être en F1 »), puis 5 à 7 ensemble (surfaces, vibreurs et son forment un tout cohérent), puis les pneus (8), qui donnent de la profondeur au pilotage.
