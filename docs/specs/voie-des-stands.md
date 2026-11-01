# Cahier des charges : voie des stands et arrêt aux stands

Statut : **validé le 01/11/2026** · Série 3 · s'appuie sur les pneus vivants et les données de bord de piste (dans `main`) · **prérequis : le raccord exact des bretelles d'autoroute** (session en cours), dont on réutilise le mécanisme

## 1. But

Pouvoir, comme dans F1 24 :
1. entrer dans la voie des stands,
2. rouler au limiteur,
3. s'arrêter à son emplacement,
4. changer de pneus en choisissant la gomme,
5. ressortir.

Et ce, sur tous les circuits dont on connaît la voie des stands, sans casser le chrono ni la physique.

Hors périmètre : adversaires et vraies courses (donc pas de stratégie d'arrêt imposée, ni de pénalité en temps de course), équipe de mécaniciens animée, réparations, réglages au stand.

## 2. Ce qui existe déjà

État au 01/11/2026, après la session 1 du §7 (voie et règles).

- **Le tracé**, pour **36 circuits sur 40** (`PitLane` dans `src/world/tracksideData.ts`, `source: 'manual' | 'osm' | 'osm-shape'`, détection dans `scripts/pitLane.ts`). Sans voie : Albert Park, Jacarepaguá, Madring, Sotchi. L'emplacement des garages (`boxS`) n'est presque jamais connu.
- **La voie en jeu** (`src/world/pitLane.ts`, pur ; rendu `src/world/pitLaneMesh.ts`) pour **29 circuits**. Une voie qu'OSM colle à la piste (Bakou, Marina Bay) est décalée vers l'extérieur de 5 m au plus pour laisser sa place au mur. Désactivées, avec la raison affichée par le mode développeur et listée par le test de données : Montréal, Shanghai, Djeddah (`osm-shape`, à valider à l'œil) ; Yas Marina (sortie en tunnel sous la piste, non construite) ; Indianapolis (l'entrée s'arrête à 20 m de la piste) ; Spa et Paul Ricard, retenues à la main (`HELD`) en attendant d'être enregistrées en roulant : à Spa la voiture quitte la voie autour de La Source, à Paul Ricard l'entrée se recouvre elle-même.
  - Couloir d'une rangée par échantillon du tour (2 m), voie rapide 6 m + voie de travail 5 m le long des garages (Monaco 5 + 3,5 m), raccordée par `CorridorJoin`, au niveau de l'accotement. La physique lit les triangles dessinés. Là où les coordonnées de piste ne tiennent pas (voie qui coupe l'intérieur d'un virage serré : Antony Noghes à Monaco, virage 1 à Austin), la voie suit sa propre ligne centrale.
  - Mur des stands (données de barrière, collisions) ; sur circuit urbain, le mur de la route s'ouvre sur la bouche de la voie et 8 m de part et d'autre.
  - Lignes blanches d'entrée et de sortie, zone limitée (80 km/h, 60 à Monaco), limiteur (L), excès de vitesse et lignes coupées invalident le tour ; la voie n'invalide pas le tour.
  - Emplacements le long des garages (`slots`, celui du milieu marqué au sol), façades de garages à la place des boîtes grises, panneaux de vitesse.
  - Pas de vibreur là où la voie rejoint la piste ; terrain, arbres, décor de Monaco tenus à l'écart de la voie.
- **Le mode développeur** (touche `, ² en AZERTY) : `s`, `u`, sol et source sous la voiture, copie d'une ligne de zone (K), enregistrement d'une voie en roulant (P), copie de la voie du circuit en `manual` (O). `scripts/build-trackside.ts` lit dans les fichiers manuels la voie des stands et les vibreurs (`kerbs`), qui l'emportent sur OSM et sur les règles.
- **Les pneus** : `Player.fitTyres(compound)` monte un jeu neuf sortant des couvertures ; l'usure suit `RaceRules`.
- **Reste pour la session 2** : la machine à états de l'arrêt (à côté du `TyreSet`, `Player.pit` garde déjà l'état des règles), les stands automatiques, le changement de pneus, le HUD de l'arrêt et le son.

## 2 bis. Circuits dont on ne connaît pas la voie des stands

La fidélité prime : **on n'invente jamais une voie des stands**. Quatre niveaux, du plus automatique au plus manuel.

1. **OSM, recherche par le nom dans la langue du pays** (session en cours).
   - Le script ne cherchait que « pit ». Il reconnaît désormais box, boxen, Boxenstraße, stand(s), « voie / sortie / entrée des stands », « corsia box », « calle de boxes », ainsi que les tags dédiés.
   - On attend au moins **Monaco** (« Voie des stands » + « Sortie des stands »), **Autriche** (« Boxenstraße »), **Buenos Aires** (« Boxes ») et **Magny-Cours** (« Stand »). Mugello avait une « Pit Lane » rejetée à tort, à vérifier.
2. **OSM, reconnaissance par la forme** des raceways sans nom (Chine, Hongrie, Djeddah, Sotchi) :
   - ils partent de la piste et y reviennent ;
   - ils longent la ligne droite de départ à 8 à 40 m ;
   - ils passent à hauteur de la ligne d'arrivée.

   Source `osm-shape`, **à valider à l'œil** avant d'être activée en jeu.
3. **Tracé manuel en roulant** pour le reste (Albert Park, Jacarepaguá, Madring, Montréal et ce qui reste après 1 et 2).
   - Un **mode développeur d'enregistrement** : on roule sur l'emplacement de la voie des stands, avec une photo aérienne comme repère à côté (à l'œil seulement, cf. licences du cahier des charges du bord de piste).
   - Le jeu enregistre la trajectoire en coordonnées de piste et produit l'entrée `pitLane` prête à coller dans `scripts/trackside/manual/<id>.json`.
   - Environ 5 minutes par circuit, à faire avec l'utilisateur. Cet outil fait partie de la première session du §7 : il étend le « mode développeur » prévu par le cahier des charges du bord de piste (§6).
4. **Sinon, pas de voie des stands** : le jeu affiche « Voie des stands indisponible sur ce circuit », et l'arrêt n'est pas proposé.

Source de chaque voie : `manual` > `osm` > `osm-shape`. Une voie `osm-shape` n'est utilisée en jeu qu'une fois validée, c'est-à-dire recopiée en `manual`.

## 2 ter. Cas particulier : Monaco

- **Circuit urbain** : les murs viennent du maillage de la route (`roadMesh.ts`), pas des données. Le mur entre la piste et la voie des stands doit s'ouvrir exactement à l'entrée (après la Rascasse) et à la sortie (vers Sainte-Dévote), avec des collisions qui suivent.
- **Le port** : la voie longe les quais. Le décor de Monaco (`cityScenery.ts` : quais, yachts, bâtiments) ne doit pas déborder sur la voie, ni la voie sur l'eau.
- **Vitesse limite de 60 km/h** (à confirmer), dans la table de surcharge par circuit.
- La voie est étroite, avec peu de place pour les garages : la façade des garages et l'emplacement d'arrêt doivent tenir dans la largeur réelle.

## 3. Décisions d'architecture

1. **La voie des stands est un couloir décrit en coordonnées de la piste principale**, pas une deuxième route.
   - La ligne centrale OSM est projetée une fois sur le tour : pour chaque `s` entre l'entrée et la sortie, on obtient le décalage `u` du centre de la voie, sa largeur et sa hauteur.
   - La physique, le sol, le chrono et le delta continuent de tout repérer sur la piste principale, comme pour les bretelles d'autoroute. Le passage par les stands compte donc normalement dans le tour.
   - **Raccord exact** : l'entrée et la sortie se raccordent à la piste sans trou, sans marche et sans scintillement, avec un écart ≤ 2 cm entre la voie et la piste, et entre ce que la physique voit et ce qui est dessiné. On réutilise le mécanisme de raccord mis au point pour les bretelles d'autoroute, corrigées avant ce chantier parce qu'elles ne collaient pas exactement à la route.
   - **Limite assumée** : une voie des stands qui passe *sous* la piste (sortie en tunnel d'Abu Dhabi) ou qui ne se projette pas proprement (`s` qui ne croît pas) est désactivée sur ce circuit et signalée. Elle pourra être corrigée à la main plus tard.
2. **Un module de simulation pur** (`src/world/pitLane.ts` par exemple, sans `three`) fournit :
   - `inPitLane(s, u)` ;
   - le sol, le grip et les bords du couloir ;
   - les lignes d'entrée et de sortie ;
   - la zone de limitation de vitesse ;
   - la position de l'emplacement d'arrêt.
3. **L'arrêt est une machine à états par voiture**, sérialisable : `piste → entrée → limiteur → arrivée à l'emplacement → arrêté (service) → départ → sortie → piste`. Elle vit à côté du `TyreSet` de la voiture, pas dans `Game`, pour que chaque voiture (IA ou joueur distant) ait la sienne plus tard.
4. **Les règles des stands sont des données** : vitesse limite par circuit (80 km/h par défaut, table de surcharge pour les circuits plus lents, dont Monaco à 60 km/h), durée du changement de pneus. Les choix qui touchent à l'équité (comme une pénalité) passeront dans `RaceRules` quand il y aura des courses.

## 4. Comportement en jeu

**Entrer et rouler**
- La voie est roulable : asphalte, grip 1, sans invalider le tour.
- Le **mur des stands** (muret entre la piste et la voie) a des collisions et s'ouvre à l'entrée et à la sortie.
- **Ligne d'entrée** : franchir la ligne blanche qui sépare la piste de l'entrée, d'un côté comme de l'autre, invalide le tour, comme en F1.
- **Ligne de sortie** : même règle.

**Limiteur**
- Une touche ou un bouton l'active (Pit limiter : L au clavier, bouton à choisir à la manette).
- Avec l'aide « Stands automatiques » activée (par défaut, comme l'aide aux stands des jeux F1), le limiteur s'engage tout seul à la ligne de limitation et la voiture se conduit seule jusqu'à l'emplacement, puis jusqu'à la sortie de la zone limitée.
- **Excès de vitesse** dans la zone limitée : message « Excès de vitesse dans les stands » et tour invalidé, pour l'instant.

**Arrêt et changement de pneus**
- La voiture s'arrête dans son emplacement : au milieu des garages s'il est connu, sinon au milieu de la partie droite de la voie.
- Le changement prend **2,5 s** (comme un bon arrêt F1), puis la voiture repart.
- **Choix de la gomme** : pendant le tour, une touche fait défiler la « prochaine gomme » parmi celles du mode (S / M / H), affichée dans le HUD à côté de l'indicateur pneus. Par défaut, c'est une gomme différente de celle montée.
- Le nouveau jeu sort des couvertures (`fitTyres`) : il faut le remettre en température au tour de sortie.

**Repères visuels**
- Voie asphaltée.
- Lignes blanches d'entrée et de sortie.
- Panneaux de vitesse limite au début et à la fin de la zone.
- Emplacement marqué au sol.
- Façades de garages le long de la voie : elles remplacent les boîtes grises génériques de `circuitDecor.ts` là où la voie des stands est connue.

**HUD**
- Témoin « LIMITEUR ».
- Distance jusqu'à l'emplacement.
- Compte à rebours de l'arrêt.
- Gomme choisie.
- Temps perdu dans les stands, affiché à la sortie (utile pour la stratégie).

**Son**
- Le moteur tenu au limiteur de vitesse (régime stable, rupteur doux).
- Un bruit simple de pistolets de roue pendant l'arrêt (synthèse ou enregistrement CC0).

## 5. Contraintes multijoueur

- **Couloir, lignes, zone limitée et machine à états** : purs, déterministes, sans `three` ni DOM. Le serveur décidera des excès de vitesse et des lignes franchies.
- **État de l'arrêt par voiture**, compact et sérialisable : état, temps restant, gomme demandée.
- **Plusieurs voitures** devront partager la voie : prévoir une liste d'emplacements (un par équipe ou par joueur, le long des garages), même si un seul est utilisé aujourd'hui.

## 6. Tests d'acceptation

1. **Données** : pour chaque circuit avec voie des stands, la projection est valide (`s` croissant, centre hors de la piste sauf à l'entrée et à la sortie, largeur plausible), sinon le circuit est listé comme désactivé avec la raison.
2. **Roulage** : à Silverstone et Bahreïn, le pilote simulé entre, traverse et ressort sans invalider le tour, sans toucher le mur des stands, et le chrono continue.
3. **Lignes** : couper la ligne d'entrée ou de sortie invalide le tour ; dépasser la vitesse limite invalide le tour.
3 bis. **Raccords** : à l'entrée et à la sortie, écart latéral et vertical ≤ 2 cm entre la voie et la piste, et entre physique et rendu (même test que pour les bretelles d'autoroute).
4. **Arrêt** : la voiture s'arrête dans son emplacement (± 1 m), le changement dure 2,5 s, la gomme demandée est montée, neuve et à 70 °C.
5. **Temps perdu** : de l'ordre de la réalité, soit **15 à 30 s** selon le circuit (temps du tour avec arrêt moins temps d'un tour normal, au pilote simulé). Donne les chiffres de chaque circuit dans le rapport.
6. **Aucune régression** : tous les tests existants passent sans changer leurs seuils ; les circuits sans voie des stands se comportent comme avant.

## 7. Découpage proposé (sessions successives)

0. **Prérequis, en cours** : raccord exact des bretelles d'autoroute (mécanisme de raccord réutilisé) et recherche élargie des voies des stands dans OSM (§2 bis, niveaux 1 et 2).
1. **Voie et règles** :
   - le module pur (couloir, lignes, zone limitée, emplacement) ;
   - le mode développeur d'enregistrement d'une voie des stands (§2 bis, niveau 3) ;
   - le message « Voie des stands indisponible » ;
   - Monaco traité comme cas de référence (§2 ter) ;
   - sa projection depuis les données, avec les circuits désactivés listés ;
   - la physique et les collisions du mur des stands ;
   - l'exemption du chrono ;
   - le limiteur et les excès de vitesse ;
   - le rendu (asphalte, lignes, panneaux, garages) ;
   - les tests 1 à 3.
2. **Arrêt** :
   - la machine à états ;
   - les stands automatiques ;
   - le changement de pneus et le choix de la gomme ;
   - le HUD et le son ;
   - les tests 4 à 5.

   Cette session dépend de la première.
3. **Avec l'utilisateur** : enregistrer en roulant la voie des stands des circuits qui en manquent encore, et valider les voies `osm-shape`.
