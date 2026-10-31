# Cahier des charges : bord de piste fidèle (surfaces, barrières, tribunes, voie des stands)

Statut : **validé le 31/10/2026** · Série 2 · prépare la série 3 (voie des stands)

## 1. But

Les tracés et les dénivelés sont fidèles ; le bord de piste ne l'est pas. Sur les circuits permanents, chaque côté est fait de 7 m d'« herbe » uniforme, sans barrière ([circuit.ts:483](../../src/world/circuit.ts:483), [player.ts:138](../../src/vehicle/player.ts:138)).

On veut, circuit par circuit : les **bacs à graviers**, les **dégagements asphaltés**, l'**herbe**, les **murs, rails, murs de pneus et grillages** (avec collisions), les **tribunes** à leur vraie place, et le **tracé de la voie des stands** (utilisé en série 3).

## 2. Sources, par ordre de priorité

1. **Corrections manuelles** : un petit fichier par circuit, écrit à la main en regardant des vidéos embarquées et des photos aériennes (à l'œil seulement, cf. §7).
2. **OpenStreetMap** : relevé du 31/10/2026 dans les 120 m autour de la piste.

   | | Monza | Silverstone | Bahreïn |
   |---|---|---|---|
   | `natural=sand` (bacs à graviers, en général) | 10 | 18 | 26 |
   | `building=grandstand` | 41 | 22 | 10 |
   | `barrier=wall / fence / guard_rail` | 7 / 14 / 8 | 76 / 170 / 3 | 105 / 26 / 0 |
   | `landuse=grass`, `landuse=forest`/`natural=wood` | 15 / 14 | 204 / 21 | 34 / 1 |
   | voie des stands (`highway=raceway` nommée « pit ») | non trouvée | oui | oui |

   C'est riche mais incomplet et inégal : c'est une base, pas une vérité.
3. **Règles par défaut**, là où rien d'autre ne dit quoi faire : graviers à l'extérieur des virages rapides, dégagement asphalté au bout des grands freinages, herbe ailleurs. Le **style du circuit** fixe les proportions : classique (Monza, Spa, Suzuka : graviers et herbe), moderne (Bahreïn, Abu Dhabi, Paul Ricard : asphalte, bandes peintes), urbain (murs partout, déjà géré).

Une correction manuelle l'emporte sur OSM, qui l'emporte sur les règles.

## 3. Format des données : coordonnées de piste

Tout est décrit en **coordonnées de piste** : `s` = distance le long du tour depuis la ligne (m), `u` = décalage latéral depuis l'axe (m, positif à gauche), comme le reste du jeu. C'est compact, lisible et facile à corriger à la main.

```ts
interface TracksideData {
  id: string;            // id du circuit, ex. 'it-1922'
  style: 'classic' | 'modern' | 'street';
  zones: SurfaceZone[];  // surfaces au sol
  barriers: Barrier[];   // obstacles linéaires, avec collision
  stands: Footprint[];   // tribunes (empreinte OSM en mètres monde + hauteur)
  pitLane?: PitLane;     // utilisé en série 3
}
type Side = 1 | -1;     // +1 gauche, −1 droite, comme TracksideSpot
interface SurfaceZone { s0: number; s1: number; side: Side; u0: number; u1: number; surface: Surface; source: 'manual' | 'osm' | 'rule' }
type Surface = 'tarmacRunoff' | 'paintedStripes' | 'grass' | 'gravel' | 'sand';
interface Barrier { s0: number; s1: number; side: Side; u: number; kind: 'wall' | 'guardRail' | 'tyres' | 'tecpro' | 'fence'; source: 'manual' | 'osm' | 'rule' }
interface PitLane { entryS: number; exitS: number; centreline: [number, number][]; side: Side; boxS?: [number, number] }
```

- **Repartir de `src/world/trackside.ts`** (ajouté avec les panneaux de freinage) : `TracksideSpot` (`s`, `side` = ±1), `clear()` et `railOffset()`. Les panneaux de freinage deviennent une catégorie de plus de ces données.

- Un fichier généré par circuit, chargé **à la demande** quand on choisit le circuit, comme Monaco (`src/world/city/monaco.ts`), pour ne pas alourdir le paquet principal (déjà 1 Mo).
- Les corrections manuelles vivent dans un fichier séparé (`scripts/trackside/manual/<id>.json`), jamais écrasé par le script.

## 4. Pipeline

Un nouveau script `scripts/build-trackside.cjs`, sur le modèle de `fetch-osm-tracks.cjs` et `build-osm-trace.cjs` (mêmes miroirs Overpass, même User-Agent, reprise sur erreur 429/502/504 avec attente exponentielle) :

1. Télécharge, autour de la piste, les objets du §2 (zones de sable et de gravier, herbe, forêts, barrières, tribunes, voie des stands) et les met en cache dans `scripts/trackside/osm/`.
2. Projette chaque objet sur le tracé du jeu (la même ligne que `circuitData.ts`) pour obtenir `s` et `u`. Un polygone devient une ou plusieurs zones `[s0, s1] × [u0, u1]` par côté ; une ligne de barrière devient un segment à `u` à peu près constant. Les objets à plus de 120 m, ou qui recouvrent la piste, sont ignorés.
3. Complète avec les règles par défaut, applique les corrections manuelles et écrit le fichier du circuit.
4. Affiche un résumé par circuit : nombre de zones et de barrières par source, et part du bord de piste couverte par OSM.

## 5. Dans le jeu

**Physique** ([player.ts:138](../../src/vehicle/player.ts:138)) : `surface(u)` devient `surface(s, u)`, qui cherche dans les zones (index par `s`, recherche rapide). Valeurs de départ :

| Surface | Grip | Résistance au roulement | Particularités |
|---|---|---|---|
| Piste | 1,00 | 0 | |
| Vibreur | 0,95 | 0,004 | inchangé dans ce chantier |
| Dégagement asphalté | 0,92 | 0,005 | |
| Bandes peintes | 0,85 | 0,005 | |
| Herbe | 0,55 | 0,04 | |
| Graviers | 0,45 | 0,30 | la voiture s'enfonce de quelques cm (garde au sol plus basse, frottement) |
| Sable | 0,40 | 0,40 | |

Sur les graviers, une voiture qui arrive à 150 km/h doit être presque arrêtée au bout de 60 à 80 m : à valider par un test.

**Barrières** : collisions comme les rails des circuits urbains (contacts contre un mur fixe, déjà en place dans `player.ts`), sur tous les circuits.

**Rendu** :
- surfaces au sol en bandes colorées le long de la piste, avec une légère variation de couleur pour le gravier ;
- murs (béton), rails (métal), murs de pneus (cylindres noirs instanciés), Tecpro (blocs bleus et rouges), grillages (matériau semi-transparent existant) ;
- tribunes extrudées depuis leur empreinte OSM, avec un toit si elles sont hautes ;
- tout regroupé par matériau : pas plus de ~10 appels de rendu en plus par circuit.

**Chrono** : le tour reste invalidé en sortant de la zone asphaltée, comme aujourd'hui. Les limites de piste façon F1 (4 roues au-delà de la ligne blanche) sont un chantier à part.

## 6. Outil de correction

Un **mode développeur** (touche ou réglage caché) affiche en permanence `s`, `u`, la surface et la source sous la voiture. Une touche copie dans le presse-papiers une ligne de zone prête à coller dans le fichier manuel. C'est ce qui rend les corrections manuelles rapides.

## 7. Licences

- OSM : ODbL, attribution déjà présente dans le README.
- Photos aériennes de Google, Bing ou Esri : **référence visuelle uniquement**, aucune donnée extraite.
- Photos aériennes sous licence ouverte (IGN en France, PDOK aux Pays-Bas…) : utilisables pour la détection automatique, au cas par cas, licence vérifiée et citée.

## 8. Tests d'acceptation

1. **Données** : sur les 40 circuits, aucune zone ni barrière ne recouvre la surface roulable d'une autre portion de piste ; chaque circuit permanent a au moins un bac à graviers ou un dégagement ; les barrières ne coupent pas la piste.
2. **Physique** : une voiture lancée à 150 km/h dans un bac à graviers s'y arrête en 60 à 80 m ; les tests existants passent.
3. **Voie des stands** : un tracé est extrait pour au moins Silverstone et Bahreïn, avec une entrée et une sortie cohérentes (sortie après l'entrée, longueur plausible).
4. **Rendu** : appels de rendu en plus ≤ 10 par circuit, mesurés avec `window.__game.debug()`.
5. **Validation à l'œil par l'utilisateur** sur les 5 circuits de référence (Monza, Spa, Silverstone, Monaco, Bahreïn), en comparant à des photos aériennes.

## 9. Contraintes multijoueur (but final : jeu en ligne dans le navigateur)

- **Données identiques pour tous** : les fichiers de bord de piste sont générés hors ligne et versionnés. Le jeu ne télécharge rien à OSM en direct, sinon deux joueurs pourraient avoir des graviers différents.
- **Recherche de surface et collisions côté simulation**, sans `three` : le serveur doit savoir qu'une voiture est dans les graviers ou contre un mur. La géométrie de rendu est construite à part, à partir des mêmes données.
- **Poids** : les données d'un circuit sont chargées à la demande et restent petites (objectif : moins de 50 Ko compressés par circuit, hors Monaco), comme un jeu navigateur qui se lance tout de suite.

## 10. Découpage proposé (sessions successives)

1. **Données** : format, script, projection OSM, règles par défaut, tests de données. Aucun changement visible en jeu.
2. **Surfaces** : physique des surfaces et rendu au sol (dépend de 1).
3. **Barrières et tribunes** : rendu et collisions (dépend de 1 ; peut tourner en parallèle de 2, fichiers différents à vérifier au moment du brief).
4. **Outil de correction** et corrections des 5 circuits de référence, avec l'utilisateur.
