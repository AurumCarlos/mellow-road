# Cahier des charges : pneus vivants (température, usure, gommes)

Statut : **validé le 31/10/2026** · Série 2 · prépare la série 3 (voie des stands et changement de pneus)

## 1. But

Dans un jeu F1, gérer ses pneus fait partie du pilotage : il faut les amener en température, ne pas les surchauffer, sentir la gomme s'user et choisir le bon moment pour s'arrêter. Aujourd'hui, μ est constant ([tyre.ts](../../src/vehicle/tyre.ts)) et rien ne vit.

On veut :
- une **température** par pneu (surface et carcasse), avec une **fenêtre de fonctionnement** ;
- une **usure** qui fait baisser le grip, avec une « falaise » en fin de vie ;
- des **gommes** au comportement différent ;
- un état qui **persiste d'un tour à l'autre** et qui **se remplace au stand** (série 3).

Hors périmètre de ce chantier : pression, graining et cloques, méplats, choix des pneus au stand (série 3). **La pluie (piste mouillée, intermédiaires, pneus pluie) est reportée** : la priorité est de peaufiner le cœur du jeu avant d'ajouter des chantiers.

## 2. Décisions d'architecture

1. **L'état des pneus n'appartient pas à `CarPhysics`.** Un objet `TyreSet` (gomme + 4 `TyreState`) appartient à la voiture du joueur (`Player`) et est donné à la physique. Changer de pneus au stand revient donc à remplacer le `TyreSet` : la physique n'est pas touchée.
2. **Le modèle thermique et d'usure est fait de fonctions pures** dans un nouveau module `src/vehicle/tyreWear.ts` (nom libre), par exemple `stepTyre(state, input, compound, dt)`, testable sans la voiture.
3. **Un seul point d'accroche dans la physique** : `fmax[k] = effectiveMu(tyre, load) · grip[k] · load` ([carPhysics.ts:320](../../src/vehicle/carPhysics.ts:320)) devient `… · tyreGrip[k]`, où `tyreGrip` vient de l'état du pneu. Après le calcul des forces, la physique fournit à chaque pneu ce qu'il faut pour chauffer : forces `fx`, `fy`, vitesses de glissement longitudinale (`ω·R − v_l`) et latérale (`v_t`), charge, vitesse.
4. **Les gommes sont des données**, comme les modes : une table `TYRE_COMPOUNDS` (id, nom, couleur, facteur de grip, fenêtre de température, coefficients thermiques, vitesse d'usure, début de la falaise).
5. **Les autres modes ne changent pas.** Autoroute et drift reçoivent une gomme « route » à fenêtre très large et usure quasi nulle : tous les tests existants doivent passer sans modifier leurs seuils.
6. **L'usure est un réglage de la partie, choisi par l'hôte**, pas une préférence du joueur : en multijoueur, tout le monde doit rouler avec les mêmes règles.
   - « Usure des pneus » = désactivée / faible (×0,5) / **moyenne (×1, par défaut)** / forte (×2) / très forte (×3). La valeur par défaut donne les durées de vie du §4.
   - Ces réglages vivent dans un objet **règles de la partie** (`RaceRules`, sérialisable), séparé des préférences locales de `src/core/settings.ts`. En solo, le joueur est l'hôte : il les choisit dans le menu avant de rouler. La météo y prendra place plus tard.
   - Le niveau « très forte » sert aussi à tester une course sans rouler 50 tours.

## 3. Modèle physique (point de départ, à calibrer)

Pour chaque pneu, à chaque pas de la physique :

**Chaleur produite**
- Puissance de glissement : `P = |Fx · v_gx| + |Fy · v_gy|` (W). C'est l'énergie dissipée par le frottement, et la vraie source de chaleur.
- Une fraction `a` va dans la surface ; le reste est perdu (piste, air).
- La carcasse chauffe aussi en roulant sous charge (flexion) : `b · Fz · v`.

**Échanges**
- Surface ↔ carcasse : conduction `c · (T_surf − T_carc)`. La surface réagit en dixièmes de seconde, la carcasse en dizaines de secondes.
- Refroidissement de la surface par l'air : `h(v) · (T_surf − T_air)`, avec `h` qui croît avec la vitesse (≈ `h0 + h1 · v^0.8`). C'est pour ça qu'on perd de la température dans les longues lignes droites.
- Contact avec la piste : `h_piste · (T_surf − T_piste)`. `T_air` et `T_piste` sont fixes au départ (25 °C et 35 °C), par circuit et par heure plus tard.

**Grip**
- Température utile `T = 0,6 · T_surf + 0,4 · T_carc`.
- `facteurTemp(T)` vaut 1 dans la fenêtre de la gomme, et descend en douceur en dehors : environ −10 % à 40 °C sous la fenêtre, environ −8 % à 25 °C au-dessus, plafonné à −25 %.
- `facteurUsure(u)` : baisse linéaire jusqu'au début de la falaise (≈ −4 % à 70 % d'usure), puis chute rapide (≈ −20 % à 100 %).
- `tyreGrip = facteurGomme · facteurTemp · facteurUsure`.

**Usure**
- `du = k_usure · P · dt · f(T)`, où `f(T)` augmente quand le pneu surchauffe (×2 à 20 °C au-dessus de la fenêtre).
- Glisser, bloquer ou patiner use donc beaucoup plus que rouler proprement. C'est le comportement voulu.

**Départ**
- Pneus sortant des couvertures chauffantes : surface et carcasse à environ 70 °C, en dessous de la fenêtre. Le premier tour doit servir à les chauffer.

## 4. Gommes (valeurs cibles, à calibrer)

| Gomme | Couleur | Grip relatif | Fenêtre (°C) | Durée de vie visée* | Mise en température* |
|---|---|---|---|---|---|
| Tendre | rouge | 1,000 | 90 – 110 | 15 – 20 tours | < 1 tour |
| Medium | jaune | ≈ 0,990 | 95 – 115 | 25 – 30 tours | ≈ 1 tour |
| Dure | blanc | ≈ 0,980 | 100 – 120 | 35 – 45 tours | 1,5 – 2 tours |
\* En F1, avec l'usure « moyenne » (par défaut), pour le pilote simulé des tests qui suit la trajectoire idéale à 95 % sur un circuit moyen (Silverstone ou Barcelone).

Écarts visés en début de relais : tendre plus rapide que medium de 0,5 à 0,8 s au tour, medium plus rapide que dure de 0,4 à 0,6 s. Une fois la falaise passée, on perd 2 s au tour et plus.

## 5. Affichage

- Un **indicateur pneus** dans le HUD, comme dans F1 24 : silhouette de la voiture vue de dessus avec 4 pneus colorés selon la température (bleu froid, vert dans la fenêtre, orange puis rouge en surchauffe), le pourcentage d'usure, et la gomme (lettre S/M/H dans sa couleur).
- Il se cache avec le reste du HUD (H) et peut être désactivé dans les réglages.
- Seulement en F1 et sur circuit au départ.

## 6. Tests d'acceptation

Les tests sont dans `tests/`, avec le pilote simulé `tests/bot.ts` sur un vrai circuit :

1. **Fonctions pures** : un pneu qui glisse chauffe ; un pneu qui roule sans glisser à 300 km/h refroidit ; à température égale, la tendre est dans sa fenêtre plus tôt que la dure ; `tyreGrip` vaut 1 dans la fenêtre avec un pneu neuf.
2. **Mise en température** : avec des pneus à 70 °C, la tendre atteint sa fenêtre en moins d'un tour, la dure en moins de deux.
3. **Stabilité** : en roulant normalement, aucun pneu ne dépasse 140 °C ; un blocage prolongé fait monter la surface en flèche, puis elle redescend.
4. **Dégradation** : sur un long relais, le temps au tour augmente de façon monotone (à ±0,1 s près), la falaise est franchie dans la plage visée par gomme, et l'ordre tendre < medium < dure est respecté en début de relais.
5. **Aucune régression** : avec l'usure désactivée et la gomme « route », tous les tests existants (`vehicle`, `assists`, `circuit`…) passent sans modifier leurs seuils.

## 7. Préparation de la voie des stands (série 3)

À fournir dès ce chantier, sans l'utiliser encore :
- `Player.fitTyres(compound)` : monte un jeu neuf (sortie de couvertures à 70 °C) ;
- un **jeu de pneus sérialisable** (pour sauvegarder un relais, ou passer l'état à une IA plus tard) ;
- un **historique par tour** (température moyenne, usure) que la radio et le HUD pourront lire.

## 8. Contraintes multijoueur (but final : jeu en ligne dans le navigateur)

- **Simulation pure** : le module de pneus n'importe ni `three` ni le DOM et n'utilise pas `Math.random`. Mêmes entrées, même résultat : le serveur et les clients doivent pouvoir faire tourner le même code.
- **Un `TyreSet` par voiture**, sans état global ni référence au joueur local. Les adversaires (IA ou humains) auront leurs propres pneus.
- **État compact** : 4 × (température de surface, température de carcasse, usure) + gomme, soit quelques dizaines d'octets, à envoyer régulièrement sur le réseau. Prévoir `serialize()` / `deserialize()`.
- L'indicateur du HUD lit l'état d'une voiture donnée, pas « le joueur ».

## 9. Découpage proposé

Une seule session si possible, dans cet ordre de commits :
1. le module pur, la table des gommes et les tests unitaires ;
2. le branchement dans `CarPhysics` et `Player`, et les tests de non-régression ;
3. le calibrage sur circuit (tests 2 à 4) ;
4. l'indicateur dans le HUD, les règles de la partie (`RaceRules` : niveau d'usure), la gomme de départ dans le menu, le README.
