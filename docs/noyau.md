# Noyau : note de conception du premier tronçon

Premier tronçon : **le zoom pendant le tracé**. On trace un trait à main levée avec la souris, et on peut changer le niveau de zoom (molette) alors que le trait est en cours. Le trait doit rester exact, même après plusieurs centaines de niveaux de zoom.

C'est le cœur de zveceditor et la base de zpixeleditor. Il est choisi parce qu'il valide le noyau : si la caméra et la précision tiennent ici, le reste (objets, slots, maths) se construit dessus.

Contexte : voir [audit-ancien-moteur.md](./audit-ancien-moteur.md).

## Le problème de fond

Un `number` JavaScript est un flottant 64 bits : 53 bits de précision, et un exposant limité (un facteur de zoom de 2^1024 déborde en `Infinity`). Un zoom « infini » ne peut donc pas être un simple facteur multiplicatif sur des coordonnées flottantes.

L'ancien moteur le résout ainsi (à garder comme principe) :

- le **niveau de zoom est un entier** (`zLevel`, en puissances de 2) auquel s'ajoute un facteur continu de faible amplitude ;
- les positions précises sont exprimées dans une représentation à précision arbitraire, et le rendu ne manipule que des flottants **relatifs à la caméra** (petits, donc exacts) ;
- les objets sont rangés en **zones de rendu** par niveau de zoom, et seuls ceux du niveau courant et de ses voisins sont dessinés ;
- un trait tracé pendant un changement d'échelle est **découpé en sections**, une par échelle (`DrawingSession` → `DrawingBout` dans l'ancien code).

## Décisions (2026-10-18)

Ce sont des hypothèses de départ : un prototype et des tests les confirmeront ou les invalideront (voir « Quand revenir sur une décision »).

### 1. Rendu : fabric.js, derrière une petite interface

On garde **fabric.js**, en version **7.4.0** (la dernière ; l'ancien code utilisait la 5.3.0, dont les patchs visaient des détails internes qu'on ne reprendra pas tels quels). Fabric calcule en flottants : le modèle exact reste de notre côté, et on lui donne des coordonnées **relatives à la caméra**.

Le rendu passe par une **petite interface** (« dessine ces traits avec cette caméra »), pour qu'un rendu Canvas 2D direct reste possible plus tard si fabric devient un frein. Le choix de fabric vaut « pour l'instant ».

### 2. Grand nombre : rationnels dyadiques en `BigInt`

Une valeur vaut `n / 2^e`, avec `n` un `BigInt` natif et `e` un entier. Zoomer d'un facteur 2 revient à changer l'exposant : exact et sans coût. Pas de dépendance. Cela colle aux pixels parfaits (une grille à chaque niveau). Repli : `decimal.js` si le prototype échoue.

Le facteur de zoom continu (molette) est stocké comme `zLevel` (entier) + un facteur flottant entre 1 et 2, jamais comme un seul `number` de 2^k.

### 3. Trait : découpé en sections

Comme dans l'ancien code, un trait qui traverse plusieurs niveaux de zoom est découpé en **sections**, une par échelle :

- chaque section a un **ancrage exact** (valeur dyadique), un `zLevel` entier et des **points en flottants locaux** : un point local vaut `(position − ancrage) × 2^zLevel`, et sa position exacte est **définie** comme `ancrage + local × 2^-zLevel` ;
- une nouvelle section commence dès que le `zLevel` de la caméra change ; le facteur continu de la molette à l'intérieur d'un niveau n'a aucun effet, les unités locales n'en dépendent pas ;
- chaque point porte aussi son **épaisseur** (`width`, en unités locales), choisie au moment du tracé pour que le trait fasse un nombre constant de pixels à l'écran à cet instant (`pixels / facteur de la caméra`) ; voir « Épaisseur : un dégradé continu » ;
- chaque section devient un objet fabric (un `Path`) dans son propre repère ; une transformation relative à la caméra le place à l'écran ;
- le dernier point d'une section est **le même point exact** que le premier de la section suivante, avec la même épaisseur exprimée dans la nouvelle unité (pas de trou ni de marche à la jonction) ;
- la jonction entre deux objets fabric ne se voit pas : extrémités arrondies (vérifié dans le navigateur).

### Épaisseur : un dégradé continu

L'ancien code coupait le trait **à chaque cran de molette** pendant le tracé (`isBreakingBout = true`, L33762) pour recalculer l'épaisseur : l'épaisseur y est constante par morceau, avec des sauts entre morceaux. Sébastien a demandé mieux : un dégradé qui ne laisse pas voir les crans.

- Une largeur par point, et **aucune coupure par cran de molette** : on ne coupe qu'au changement de niveau entier.
- Deux points consécutifs sont reliés par l'**enveloppe convexe de deux disques** de diamètres `width` (`strokeOutline`, dans `packages/engine/src/outline.ts`) : une capsule effilée. Un point seul est un disque. Le trait est l'union de ces formes : extrémités et jonctions rondes, épaisseur qui varie linéairement entre deux points.
- Effet : un cran de molette entre deux positions du pointeur donne un affinement progressif sur le segment suivant. Vu de loin, le trait s'affine doucement quand on plonge.
- Écartés : des segments à largeur moyenne et extrémités rondes (marches visibles) ; un sous-échantillonnage des segments (approximatif et coûteux).
- **Non inclus** : animer le zoom sur ~100 ms au lieu de le faire d'un coup. Cela changerait le ressenti par rapport à l'ancienne version ; à décider après essai.

### 4. Frontière entre moteur et applis

Le moteur (`packages/engine`) offre : coordonnées et caméra, conversion écran ↔ monde, zones de rendu, entrées pointeur + molette, traits en sections. L'application décide de ce qu'on en fait : lissage en courbe de zveceditor (`zCurve3`, `ZIndexPencilBrush` dans l'ancien code) ou grille de pixels de zpixeleditor.

### 5. Sauvegarde

Pas dans ce tronçon, mais le modèle doit être **sérialisable en JSON dès le départ** (les grands nombres s'écrivent en chaînes). Le format `.shu` de l'ancien code n'a pas été audité ; on décidera plus tard si on le lit.

## Conventions (code dans `packages/engine/src`)

- Une position du monde est un `Dyadic` exact (`n / 2^e`, forme canonique : `n` impair). L'écran est en pixels, origine en haut à gauche.
- L'axe **y est vers le bas**, dans le monde comme à l'écran : rien à inverser.
- L'échelle (pixels écran par unité monde) vaut `2^zLevel × factor`, avec `factor` dans [1, 2). **`zLevel` augmente quand on zoome en avant.** Le sens du `zLevel` de l'ancien code n'est pas établi avec certitude : à vérifier quand on portera les pixels parfaits de zpixeleditor.
- La caméra est une valeur immuable `{ center, zLevel, factor }` : `center` est le point du monde affiché au milieu du viewport. Les fonctions (`screenToWorld`, `worldToScreen`, `pan`, `zoomAt`) renvoient de nouvelles valeurs.
- Seuls de petits décalages en pixels passent par un `number` ; ils sont convertis **exactement** en dyadiques.
- `-0` devient `0` dans la conversion, et `NaN`/`Infinity` sont refusés.

## Quand revenir sur une décision

- **Fabric 7** : si on doit le patcher en profondeur pour suivre le zoom, ou si la jonction entre sections reste visible malgré les extrémités arrondies, on bascule sur le Canvas 2D direct (d'où l'interface de rendu).
- **BigInt dyadique** : si les opérations par image sont trop lentes à quelques centaines de points, on mesure, on met en cache par niveau, puis seulement ensuite on envisage `decimal.js`. Deux autres signaux : un besoin réel de division ou de racine exactes sur les positions du monde, ou une mesure dans un navigateur (avec fabric et des traits réalistes) qui dépasse le budget d'une image. Le retour reste abordable, car la caméra n'utilise qu'une petite interface (`add`, `sub`, `mul`, `shift`, `compare`, `fromNumber`, `toNumber`). Choix confirmé le 2026-10-18 après les premières mesures ; `decimal.js` n'a pas été mesuré, la comparaison reste possible.
- **Sections** : si le nombre de sections explose (zoom très oscillant), on envisage de regrouper ou de re-découper.

## Premiers résultats : nombres dyadiques et caméra (2026-10-18)

Construit : `dyadic.ts` (nombres exacts), `camera.ts` (caméra), 44 tests Vitest (21 sur les dyadiques, 20 sur la caméra, 3 sur les prémisses), build TypeScript strict sans erreur. Pas de fabric, pas de trait, pas d'interface.

**Ce que les tests montrent.**
- Les aller-retours écran → monde → écran sont justes à moins de 1e-9 pixel de −1000 à +1000 niveaux de zoom, avec des centres de 1 000 bits.
- `zoomAt` garde **exactement** le point sous le curseur (égalité des dyadiques, pas une tolérance) après 5 000 zooms avant (environ 2^687) puis 5 000 zooms arrière.
- Les ratios extrêmes (1e300, 1e-300) ne débordent pas, car le ratio est découpé en puissance de 2 et partie dans [1, 2).
- Vérifié par une mutation volontaire : en cassant le calcul du nouveau centre dans `zoomAt`, trois tests échouent. Les tests détectent donc bien une erreur d'ancrage.

**Vitesse** (Node 24, une seule machine, quelques dizaines de passes après échauffement ; script jetable, non conservé). Hypothèse « BigInt dyadique » : tenable pour ce tronçon, sans cache par niveau.

| Opération | zLevel −1000 | zLevel 0 | zLevel +1000 |
| --------- | ------------ | -------- | ------------ |
| `worldToScreen`, 1 000 points | 3,2 ms | 3,0 ms | 1,7 ms |
| `screenToWorld`, 1 000 points | 1,0 ms | 1,1 ms | 1,1 ms |

Soit 2 à 3 µs par point avec un centre de 1 000 bits. `zoomAt` : 6,5 µs par appel (5 000 zooms consécutifs en 32 ms). Ce n'est pas mesuré dans un navigateur, ni avec fabric.

**Taille d'un centre.** Elle dépend de l'**étendue** de la position (du chiffre binaire le plus gros au plus fin), pas de la profondeur atteinte :
- zoomer vers un point *hors du centre de l'écran* l'allonge d'environ un bit par niveau : 191, 327, 464, 603 puis 738 bits après 1 000 à 5 000 zooms (de `zLevel` 137 à 687), soit environ `zLevel + 54` bits ;
- dézoomer autour du même point la raccourcit (10 bits de retour au niveau 0) ;
- zoomer autour du milieu de l'écran ne change pas le centre (0 bit), et un déplacement à 500 niveaux de profondeur n'y ajoute que 52 bits, quelle que soit la profondeur ;
- 738 bits, c'est une centaine d'octets : sans conséquence à ce stade. Si besoin, on pourra arrondir le centre à quelques dizaines de bits sous la taille d'un pixel.

(Cette section corrige une hypothèse du plan de travail, qui supposait une taille croissant avec la profondeur et ne rétrécissant jamais.)

**Limite de précision de l'écran.** Une coordonnée écran est un `number` : près de 400, son pas est d'environ 6e-14 pixel. Un point à moins de cet écart du milieu est donc affiché *au* milieu, même si son décalage exact est connu. C'est sans conséquence pour l'affichage, mais ça compte pour les tests : un premier test de dézoom comparait des distances à l'écran et échouait (1,7e-9 d'écart relatif) parce qu'il mesurait cet arrondi et non la caméra. Il ne compare maintenant les distances que lorsqu'elles sont mesurables.

**Pas encore vérifié** : le comportement avec fabric 7, dans un navigateur, avec des traits en sections, et la lecture du `zLevel` de l'ancien code.

## Sérialisation et export

La question posée : ces traits « un peu particuliers » peuvent-ils être sauvegardés et lus ailleurs, ou seul notre logiciel peut-il les afficher ? Trois niveaux.

1. **Format natif, sans perte** : JSON versionné `eurekanvas/stroke`, spécifié dans [stroke-format.md](./stroke-format.md). Ancrages exacts écrits en texte (`"3/2^-4"`), points en nombres. Tout langage qui sait lire de grands entiers peut le lire, donc des lecteurs tiers sont possibles. En pratique, notre moteur sera le seul à afficher un trait **en entier à toute profondeur**.
2. **Exports vers les formats courants, avec perte assumée** (pas encore faits) : instantané d'une vue en SVG, PNG ou PDF, en projetant les sections visibles ; vidéo ou GIF du zoom, qui raconte la plongée telle qu'elle a été dessinée ; pour du raster, une pyramide de tuiles bornée en profondeur. À ma connaissance (non vérifié), les formats courants reposent sur des flottants 32 ou 64 bits : un trait de 700 niveaux n'y tient pas en un seul repère, d'où la perte. Un instantané ne contient que ce qui est visible à l'échelle de la vue (ce qui est bien plus petit qu'un pixel, ou hors de l'écran, disparaît) ; la fourchette de niveaux utile dépend de la précision de l'application qui ouvrira le fichier, et n'a pas été mesurée.
3. **Visionneur web** : le moteur est du JavaScript, donc un lien vers le site suffit pour que quelqu'un voie le trait en entier.

Un export exige un style de trait (couleur, épaisseur), absent du modèle pour l'instant : il viendra avec le rendu.

## Résultats : traits découpés en sections (2026-10-18)

Construit : `stroke.ts` (modèle, enregistreur, projection, JSON), 24 tests ; 68 tests au total, build TypeScript strict sans erreur. Toujours sans fabric.

**Ce que les tests montrent.**
- Un trait tracé en zoomant (pointeur sur un cercle, puis pointeur qui erre) à travers 211 niveaux garde sa forme : l'écart entre le point sous le pointeur et le point enregistré reste sous 1e-9 unité locale.
- Il y a exactement une section par niveau traversé, en zoom avant comme en zoom arrière.
- Les jonctions sont exactement partagées (égalité des dyadiques).
- Les coordonnées locales restent petites à n'importe quelle profondeur, ce qui est le but des sections. Plus grande valeur mesurée sur 3 000 événements et 211 niveaux : 112 pour un pointeur qui tourne en cercle, 1 255 dans le pire cas (le pointeur saute à travers tout l'écran à chaque événement). Les tests exigent moins de 5 000.
- Un va-et-vient du zoom autour d'une frontière de niveau crée une section par événement. C'est le pire cas de la règle simple « une section par niveau » ; il reste exact. Une hystérésis pourra l'atténuer si fabric montre un problème.
- Contrôle par mutation : en ancrant la nouvelle section sur le mauvais point, 10 tests échouent ; en inversant le signe du niveau dans `pointWorld`, 9 échouent (chaque modification a été défaite ensuite).

**Vitesse** (Node 24, une machine, script jetable non conservé ; trait de 10 000 points, 1 375 niveaux de profondeur) :

| Opération | Coût |
| --------- | ---- |
| `addPoint` | 1,8 µs par point |
| `strokeWorldPoints`, 10 000 points | 13 ms |
| `strokeToJSON` + `JSON.stringify` | 7,6 ms |
| `projectSection`, 212 sections (une image) | 0,37 ms (1,8 µs par section) |

**Taille du JSON** pour ce trait (1 376 sections, 11 375 points) : 1 082 Kio, dont 638 Kio pour les ancrages (59 %) ; 403 Kio avec gzip. Les ancrages sont redondants (celui d'une section est le dernier point de la précédente) : une version future pourrait les omettre et diviser la taille par deux environ. La version 1 les garde pour que chaque section soit lisible seule.

**Erreur de la projection en flottants** (`origin + local × scale`) selon l'écart de niveaux entre la caméra et la section, pire cas sur 30 positions à l'écran, en pixels :

| Étendue de la section | écart 0 | 10 | 20 | 30 | 40 | 50 |
| --------------- | ------- | -- | -- | -- | -- | -- |
| 10 unités locales | 0 | 2e-12 | 2e-9 | 2e-6 | 2e-3 | 1,9 |
| 100 unités locales | 6e-14 | 1,5e-11 | 2,5e-8 | 2,8e-5 | 1,6e-2 | 20 |
| 1 000 unités locales | 2e-13 | 2e-10 | 2e-7 | 2e-4 | 0,24 | 350 |

L'erreur est multipliée par environ 1 000 tous les 10 niveaux. **Règle proposée** : projeter une section par la voie rapide (`projectSection`) quand l'écart de niveaux est d'au plus 30 (erreur sous 3e-4 px pour des sections de moins de 1 000 unités locales), et au-delà projeter chaque point par la voie exacte (`pointWorld` puis `worldToScreen`, environ 3 µs par point). Le seuil sera fixé avec les zones de rendu.

**Cette règle est remplacée par la mesure dans le navigateur** (section « Résultats : page jouable » plus bas) : le canvas d'un navigateur calcule en simple précision et se dégrade bien avant les nombres JavaScript.

**Leçons de la mise au point, pour mémoire.**
- Une première mesure de cette erreur donnait 0 partout : le point était pile au milieu d'un écran de taille paire, donc aligné sur la grille des flottants, et l'arrondi se compensait. La mesure ci-dessus utilise un écran de taille impaire et 30 positions quelconques.
- Trois tests échouaient d'abord par erreur de test (pointeur collé à un coin de l'écran, point de départ du zoom arrière, va-et-vient qui ne franchissait aucune frontière de niveau), pas par défaut du modèle.
- Un calcul fait à la collecte des tests (dans le corps d'un `describe`) faisait disparaître tous les tests du fichier quand il échouait ; il est maintenant dans un `beforeAll`.

**Pas encore vérifié** : fabric, un navigateur, un vrai pointeur, la sensation de dessin « comme dans l'ancienne version ».

## Résultats : page jouable et rendu fabric (2026-10-18)

L'objectif de Sébastien est un moteur qui se comporte **comme l'ancien** quand on trace en zoomant ; il jugera sur pièce, avec cette page.

**Construit.** `packages/engine` : `outline.ts` (contour d'un trait d'épaisseur variable), `render.ts` (l'interface `Renderer` et `selectDrawableSections`), largeur par point, renommage `bout` → `section`. `packages/renderer-fabric` : `FabricRenderer` (fabric 7.4.0, un `StaticCanvas`, un `Path` par section, gardé en cache tant que la section existe). `apps/zveceditor` : `Editor` (comportement de l'outil, sans DOM, testé) et `main.ts` (événements du navigateur, boucle d'images, affichage de contrôle). 115 tests (94 pour le moteur, 21 pour l'éditeur), build TypeScript strict sans erreur.

**Gestes.** Bouton gauche : tracer. Molette : zoomer autour du pointeur, y compris en traçant (formule de l'ancien code : facteur `1 − deltaY / 500`, borné ; elle est additive en `deltaY`, donc trois crans d'un coup valent ×1,6 et trois crans séparés ×1,73). Bouton droit, bouton du milieu, ou Espace + gauche : déplacer la vue. `Ctrl+Z` : annuler le dernier trait. `0` : revenir à la vue de départ. Les touches `²` et `` ` `` de l'ancienne version ne sont pas reprises.

**Mesures dans le navigateur** (Chrome dans le panneau Browser, écran à l'échelle 1,5, serveur de développement Vite ; lecture des pixels du canvas) :

1. **Placement.** Un disque de 20 px posé en (100, 50) tombe exactement sur l'écran en (500, 350) : la transformation par `pathOffset` et `applyTransformToObject` est la bonne.
2. **Dégradé.** Un trait dont l'épaisseur passe linéairement de 4 à 24 px sur 600 px, mesuré par la couverture des pixels (précis sous le pixel) : écart maximal de 0,003 px, et variation de 0,329 à 0,335 px par pas de 10 px (0,333 attendu). Aucune marche.
3. **Précision du canvas.** Erreur, en pixels, de la position de l'extrémité d'un trait fin, selon l'écart de niveaux (le plancher de 0,07 px vient de la taille du pixel de l'écran) :

| Étendue de la section | écart 6 à 12 | 13 | 14 | 16 | 18 |
| --------------------- | ------------ | -- | -- | -- | -- |
| 10 unités locales | 0,07 | 0,07 | 0,07 | 0,07 | 0,07 |
| 100 unités locales | 0,07 | 0,07 | 0,07 | −0,6 | 0,07 (au hasard) |
| 1 000 unités locales | 0,07 | −0,6 | −0,6 | −3,9 | −22,6 (trait absent de la colonne mesurée) |

   Avec 100 unités locales, l'erreur atteint −1,3 px à 20 niveaux, −97 px à 24, et rien n'est dessiné à 30 et 40. Ce n'est donc pas une limite en niveaux mais en **étendue en pixels** (distance de l'ancrage à l'extrémité, multipliée par l'échelle) : sous environ 6 millions de pixels l'erreur reste sous 0,1 px, vers 10 millions elle vaut 0,6 px. Le canvas du navigateur calcule en simple précision. `selectDrawableSections` applique donc `DEFAULT_MAX_REACH_PIXELS = 4e6`, plus `maxLevelGap = 24` comme dans l'ancien code.
4. **Un essai de placement près de l'écran.** En posant l'objet fabric sur un point de la section proche de l'écran (au lieu de son ancrage), l'erreur reste au plancher de mesure jusqu'à 80 niveaux d'écart, pour des traits fins. Mais en vrai, un trait de 3 px dessiné à un niveau devient, vu 12 niveaux plus profond, une bande d'environ 12 000 px de large, dont les bords sont des arcs de très grand rayon : le même problème de précision revient pour ces bords. Il faudrait calculer le contour en double précision et le découper au cadre de l'écran avant de le donner au canvas. **Non fait** à cette étape (fait le 2026-11-08, voir « Voir un trait à tout niveau de zoom : livraison »).

**Conséquence par rapport à l'ancienne version, à connaître.** L'ancien code dessinait les objets jusqu'à 24 niveaux plus grands que l'écran. Ici, une section de 100 unités locales n'est plus dessinée au-delà d'environ 14 niveaux de zoom avant, et une de 1 000 unités au-delà d'environ 12. Quand on zoome plus profondément dans un trait dessiné plus tôt, il disparaît (écran blanc), là où l'ancienne version l'aurait montré comme une grande masse noire. Quand on dessine en zoomant, ce n'est pas visible (les sections récentes sont proches du niveau courant), c'est quand on revient zoomer dans un dessin. À juger à l'usage. **Réglé le 2026-11-08** : un trait ne disparaît plus, à aucune profondeur.

**Vérifié à l'usage** (page lancée dans le panneau Browser) :
- un trait au vrai glisser de la souris : 1 trait, au bon endroit ;
- une spirale tracée en zoomant (700 événements, ×1,012 chacun) : 13 sections, trait lisse dont l'épaisseur diminue progressivement ;
- une plongée de 130 niveaux en traçant (800 événements, ×1,12 chacun, injectés par le chemin normal de la page) : 131 sections et 931 points, traités en 13 ms ; la page n'en dessine que 4 à ce niveau ; bords lisses, pas de coupure aux jonctions ;
- le dézoom de ce trait, de 130 niveaux jusqu'à −6, en passant par 100, 60 et 8 : le trait reste lisse et s'épaissit vers les sections anciennes, puis se réduit à un point ;
- la vraie molette et la vraie touche `0`, via les outils du panneau ; aucune erreur dans la console.

**Pas vérifié** : le déplacement de la vue avec les boutons droit et milieu, ou avec Espace (tests unitaires seulement) ; le tactile et le stylet ; Firefox et Safari ; une plongée de 200 niveaux ; et surtout la sensation de dessin « comme dans l'ancienne version », qui revient à Sébastien.

**Suite possible, selon ce qu'il constatera.** (1) Dessiner les sections lointaines : contour en double précision découpé au cadre, pour retrouver et dépasser les 24 niveaux de l'ancien. (2) Animer le zoom. (3) Reprendre les gestes `²` et molette de l'ancien. (4) Sauvegarder et charger un dessin (le format JSON existe, pas de bouton).

## Le stylo lissé et le déplacement de la vue en traçant (2026-10-18)

Premiers retours de Sébastien sur la page jouable : « très satisfaisant », avec deux remarques. (1) Le trait tremble avec la souris : il veut garder le mode brut et avoir **en plus** un mode lisse, plus tendu. (2) Dans l'ancienne version, bouton gauche enfoncé, on pouvait appuyer sur le bouton droit pour déplacer la vue, puis continuer son trait.

**Lissage : une corde** (`apps/zveceditor/src/rope.ts`). Le pinceau est attaché au pointeur par une corde de longueur fixe, **en pixels d'écran** (c'est là que la main tremble). Tant que le pointeur reste à moins d'une longueur de corde, le pinceau ne bouge pas ; au-delà, il est tiré en ligne droite vers le pointeur jusqu'à être exactement à une longueur de lui. Le trait suit donc le pointeur avec un retard d'au plus une longueur de corde, et se termine là où l'on relâche (un dernier segment droit ; remplacé le 2026-10-25 : le trait s'arrête au pinceau, voir « Fin de trait et corde qui suit la vitesse »). Pour dessiner plus fin, on zoome : un écran infini rend ce réglage naturel. Longueurs : 4, 8, 16, 32, 64, 128 px ; 16 au départ ; 0 = stylo brut (comportement d'avant). `S` bascule, `[` et `]` règlent, le choix est mémorisé par le navigateur. Choix fait avec Sébastien : corde en temps réel, mode lisse au démarrage.

La corde suit le dessin quand la vue change : un zoom autour du pointeur ramène le pinceau à `pivot + (pinceau − pivot) × ratio`, un déplacement de la vue le décale d'autant. Le bout du trait reste ainsi sur le même endroit du dessin.

**Mesures** (même séquence de tremblements, ±4,5 px à 3 px d'intervalle, une droite de 410 px ; rugosité = écart-type de la position verticale des points enregistrés, dans le navigateur) :

| Stylo | rugosité |
| ----- | -------- |
| brut | 2,5 px |
| corde de 16 px | 0,66 px |
| corde de 32 px | 0,42 px |

Soit 3,8 fois plus lisse à 16 px. Les tests (`rope.test.ts`, `editor-pen.test.ts`) obtiennent au moins un facteur 3 avec 32 px sur une autre séquence. **La corde supprime le tremblement, pas les points** : tant que le pointeur avance, le pinceau avance au même rythme, donc le nombre de points ne baisse pas (une de mes hypothèses de test était fausse là-dessus).

**Déplacer la vue en traçant** (`Editor`). L'état est maintenant fait de trois choses indépendantes : un trait ouvert, des boutons de déplacement (droit et milieu), et Espace + gauche. Appuyer sur le bouton droit pendant un tracé met le trait en pause (il reste ouvert, rien n'est ajouté) ; la vue suit le pointeur ; au relâchement, le trait reprend **depuis son propre bout**, sans saut : le contenu suit le pointeur, donc le dernier point tracé et le pointeur se déplacent du même décalage. Appuyer sur le bouton gauche pendant un déplacement est ignoré ; relâcher le gauche pendant un déplacement ferme le trait.

**Piège du navigateur, traité.** Quand on appuie sur un second bouton de la souris alors qu'un premier est enfoncé, le navigateur n'envoie **pas** de `pointerdown` : il envoie un `pointermove` dont le masque `event.buttons` a changé (idem au relâchement d'un seul des deux). `main.ts` compare donc le masque à chaque événement de pointeur (`controls.ts`, `buttonChanges`) au lieu de se fier à `event.button`.

**Vérifié dans le navigateur** : la touche `S` (vraie touche) bascule et se mémorise, `[` et `]` aussi, `Ctrl+Z` aussi ; les trois stylos comparés sur une capture (brut, 16 px, 32 px) ; la séquence d'événements d'un geste gauche + droit (masques `buttons` 1, 3, 1) : le trait reste ouvert, ne grandit pas pendant le déplacement, la vue suit le pointeur de (100, 60), le trait reprend sans saut (50 px au plus entre deux points) ; une plongée de 163 niveaux avec la corde de 32 px (164 sections, 1 160 points, aucune erreur).

**Pas vérifié** : le geste réel avec deux boutons de souris tenus ensemble (les outils du panneau ne peuvent pas le faire : seule la séquence d'événements a été rejouée) ; Firefox et Safari ; la sensation du retard de la corde à la main, à juger par Sébastien. **Écarté** : lisser le trait après coup par ajustement de courbes (pas de retard mais la forme change au relâchement ; chantier plus lourd, notamment à travers plusieurs niveaux de zoom).

## Fin de trait et corde qui suit la vitesse (2026-10-25)

Deux demandes de Sébastien. (1) Plus de segment droit à la fin d'un trait lissé. (2) Pouvoir dessiner des épingles à cheveux de rayon arbitraire : la corde fixe arrondit tout virage plus serré qu'elle.

**La fin de trait : rien n'est ajouté au relâchement.** Le trait s'arrête là où est le pinceau, avec les deux cordes : ce qu'on voit pendant le tracé est ce qu'on obtient (« il faut que ce qui est visible soit ce que l'on obtient à la fin », Sébastien, après essai). Un geste plus court que la corde ne laisse qu'un point. Avec la corde-vitesse, la corde vaut 4 px pendant les 50 premières ms, donc seul un geste de moins de 4 px est concerné.

Le chemin pour y arriver, pour mémoire :
- Le pinceau est toujours tiré vers le pointeur : sa vitesse pointe vers lui (une courbe de poursuite). Au relâchement, le pointeur est donc sur la tangente du pinceau (mesuré : 0,000° sur des cercles de 100 à 400 px, avec des cordes de 16 à 128 px et des pas de 1 à 8 px). Une courbe tangente au trait qui tourne d'un seul côté ne peut pas rejoindre un point de sa tangente : un arc tangent qui finit au pointeur est une droite.
- Une première version continuait la courbure du trait et finissait à côté du pointeur. La courbure était lue sur trois points du chemin du pinceau, espacés de deux fois la longueur de la fin. Avec un espacement de la moitié seulement, le tremblement restant dans le chemin courbait la fin jusqu'à 7 px sur une ligne droite tremblée (±3 px). Après essai, Sébastien l'a écartée au profit de la règle ci-dessus, et le code a été supprimé (il n'avait pas été commité).

**La corde qui suit la vitesse** (troisième mode). Sa longueur est la distance entre le pointeur et sa position 50 ms plus tôt (interpolée), bornée entre 4 et 128 px : un retard constant en temps. Une main rapide donne une corde longue et un trait tendu ; une main lente, une corde courte, et l'on serre un virage en ralentissant. Tant que les positions du pointeur ne couvrent pas le retard (début du trait, reprise après un déplacement de la vue), la longueur ne change pas : pas de rattrapage en ligne droite à la reprise. Le zoom ne touche pas à ces positions, puisque la main ne bouge pas.

Écart entre le sommet du trait et celui du pointeur, en pixels, pour une épingle dont le virage est pris à 100 px/s (simulation, un événement toutes les 4 ms) :

| Rayon du virage | corde fixe 16 | corde fixe 64 | vitesse, 25 ms | vitesse, 50 ms | vitesse, 100 ms |
| --------------- | ------------- | ------------- | -------------- | -------------- | --------------- |
| 5 px | 15,1 | 63,8 | 1,7 | 2,4 | 7,1 |
| 10 px | 11,6 | 63,1 | 0,9 | 1,3 | 4,7 |
| 20 px | 6,5 | 60,2 | 0,4 | 0,7 | 2,6 |

Dans le navigateur (événements synthétiques minutés, virage de 10 px de rayon, lecture des pixels du canvas) : 1 px avec la corde-vitesse à 50 ms, 12 px avec la corde fixe de 16. Un arc tracé à 750 px/s puis relâché : le trait a le même nombre de points avant et après le relâchement (159), et s'arrête à une longueur de corde (36,5 px) du point de relâchement.

**Freinage.** Une souris immobile n'envoie pas d'événement, donc la corde ne raccourcit pas quand la main s'arrête. Aucun segment droit n'a été mesuré au freinage (de 1 000 px/s à l'arrêt en 30 à 200 ms, sur un cercle) ; le trait s'arrête alors à 11 à 39 px du point de relâchement. **Mais** un appareil qui envoie des événements à l'arrêt (stylet ou tactile, non vérifié) ferait rattraper le pointeur en ligne droite : jusqu'à 41 px mesurés en simulation. Sébastien a choisi d'essayer sans limiter la vitesse à laquelle la corde raccourcit.

**Touches.** `S` passe du stylo brut à la corde fixe, puis à la corde-vitesse. `[` et `]` règlent la longueur de la corde fixe (4 à 128 px) ou le retard (25 à 400 ms) ; ils marchent aussi avec AltGr (clavier AZERTY, que le navigateur signale comme Ctrl+Alt). Le panneau affiche la longueur de la corde pendant un tracé. Les réglages sont mémorisés sous `zveceditor.pen` ; l'ancienne clé `zveceditor.rope` est ignorée.

**Contrôle par mutation** : 5 modifications volontaires (un rattrapage du pointeur au relâchement, les positions gardées après un déplacement de la vue, pas de minimum de 4 px, pas d'interpolation, une corde-vitesse qui ne suit jamais la main) ; chacune fait échouer au moins un test.

**Pas vérifié** : le stylet et le tactile ; Firefox et Safari ; un zoom en plein tracé avec la corde-vitesse dans le navigateur (tests unitaires seulement).

## Enregistrer et ouvrir un dessin (2026-10-25)

Demande de Sébastien : ne plus perdre un dessin au rechargement, et pouvoir le garder dans un fichier. L'assemblage de plusieurs fichiers vient après la sélection (voir « Suite »).

**Le format** `eurekanvas/drawing`, version 1 ([drawing-format.md](./drawing-format.md), en anglais pour des lecteurs tiers) : la vue (centre exact, `zLevel`, `factor`) et la liste des traits, chacun un document `eurekanvas/stroke` complet. Code : `packages/engine/src/drawing.ts`. L'aller-retour par du vrai texte JSON est exact (ancrages et centre égaux en dyadiques) pour un trait de 600 niveaux.

**L'enregistrement automatique** se fait dans IndexedDB plutôt que dans `localStorage`, limité à environ 5 Mo (un seul trait de 1 375 niveaux pèse 1,3 Mo). Il a lieu 500 ms après la dernière modification (trait, ajout, effacement, annulation, molette, déplacement, `0`) et quand la page passe en arrière-plan. Les traits et la vue reviennent à l'ouverture de la page. Pour ne rien perdre :
- rien n'est enregistré avant d'avoir relu le dessin gardé, sinon la page vide du démarrage l'écraserait ;
- un trait tracé pendant ce chargement est gardé, après les traits relus ;
- un dessin gardé illisible (version inconnue, texte abîmé) est mis de côté sous `unreadable-<date>`, jamais écrasé ; s'il ne peut même pas être mis de côté, l'enregistrement automatique s'arrête ;
- sans IndexedDB, la page marche sans enregistrement automatique, et le panneau le dit.

**Commandes** (choix de Sébastien) :
- `Ctrl+S` télécharge une copie, `drawing-AAAA-MM-JJ-HHMM.zvec.json` à l'heure locale. Le trait en cours n'en fait pas partie.
- `Ctrl+O` **ajoute** les traits d'un fichier là où ils ont été dessinés, et montre la vue du fichier.
- `K` efface tout, comme dans l'ancienne version.
- `Ctrl+Z` annule la dernière action : un trait, un ajout de fichier (tous ses traits d'un coup) ou un effacement (tout revient). Il ne ramène pas la vue.

L'historique garde l'état d'avant chaque action, ce qui ne copie que des références.

**Vérifié dans le navigateur** (Chromium du panneau Browser) :
- un dessin de 2 traits, dont un tracé en zoomant jusqu'au niveau 19, revient à l'identique après un rechargement (21 sections, 181 points, même centre exact) ;
- les vraies touches `Ctrl+S` (fichier `drawing-2026-10-25-1700.zvec.json`, contenu relu sans erreur), `0`, `K` et `Ctrl+Z` ;
- l'ouverture du fichier enregistré ajoute ses traits et va au niveau 19, et `Ctrl+Z` retire tout l'ajout en laissant la vue ;
- deux fichiers invalides (un `zLevel` de 1,5, un texte qui n'est pas du JSON) sont refusés sans rien changer ;
- un dessin gardé de version 99 est mis de côté, et la page démarre vide ;
- aucune erreur dans la console.

**Contrôle par mutation** : 6 modifications volontaires (un ajout annulé trait par trait, un ajout qui ne change pas la vue, une lecture qui accepte un `zLevel` non entier, une reprise qui remplace les traits tracés pendant le chargement, un effacement à vide qu'on peut annuler, une reprise qui garde l'historique) ; chacune fait échouer au moins un test.

**Essayé à la main par Sébastien** dans Edge et dans Firefox : ça marche.

**Pas vérifié** :
- l'affichage des messages dans le panneau par mes outils, parce que le panneau Browser était caché et ne dessinait pas d'image ;
- la garde « rien avant le chargement » par une mutation : la course est trop courte pour la provoquer.

**Limites** : avec deux onglets ouverts, le dernier qui enregistre l'emporte. Pas de glisser-déposer de fichier, pas de compression.

**Suite** : la sélection, avec deux gestes de l'ancienne version. Avec le zoomScroll, la sélection suit la vue quand on zoome. Avec le craneScroll (`1` + molette), la vue reste fixe et la sélection change d'échelle. Ensuite, `Ctrl+O` sélectionnera ce qu'il ajoute pour qu'on le place.

## La sélection : décisions (2026-10-25)

La sélection doit servir à tout : assembler des fichiers, corriger un dessin, composer en profondeur, préparer mathgame, copier-coller, appliquer des opérations à un ensemble d'objets. La sélection native de fabric, qu'utilisait l'ancienne version, calcule en flottants dans un seul repère : elle ne tient pas à travers les profondeurs. Il faut donc une sélection à nous.

**Ce que faisait l'ancienne version** (deux lectures de `3DRoom+ic.html`) :
- la sélection de fabric : clic, rectangle, Maj+clic, Ctrl+A ; relâcher Espace désélectionnait tout ;
- un cadre avec des poignées ; `Suppr` effaçait ; `Ctrl+C` / `Ctrl+V` copiaient un seul objet, collé à la même place et à la même taille à l'écran ;
- `X` dupliquait ; Maj+G / Maj+B composaient et décomposaient ;
- tous les traits d'un même appui sur `²` devenaient un seul objet composite ;
- la molette n'emportait en profondeur que les objets **tenus** (bouton enfoncé sur eux), à taille constante à l'écran, et Maj le faisait par puissances de 2 (L33791, L33841) ;
- `1` + molette changeait l'échelle de la sélection autour de son centre (probablement cassé dans la dernière version : NaN, L34493) ;
- les boutons de la souris étaient inversés par défaut (L77053) ; il n'y avait aucune annulation.

**Décisions de Sébastien** :
- **Dessin et sélection, comme avant.**
  - Le bouton gauche sélectionne et tient ; `²` tenu (la touche `Backquote`, quelle que soit la disposition du clavier) puis le bouton gauche dessinent.
  - Seul l'ordre `²` d'abord compte, et lâcher `²` pendant un trait ne l'arrête pas.
  - Le bouton droit, celui du milieu, et Espace + gauche déplacent la vue ; Espace + gauche garde la sélection.
- **Un objet = un appui sur `²`**, même si l'on relâche le bouton entre deux traits.
  - `Ctrl+Z` pendant l'appui retire le dernier trait ; après l'appui, tout le groupe.
  - Maj+G groupe la sélection (les groupes s'emboîtent), et Maj+B défait un niveau.
  - Un groupe tracé ne devient pas la sélection.
- **Sélectionner.**
  - Clic ; Maj+clic ajoute ou retire ; `Alt`+clic prend l'objet du dessous (comme Inkscape et CorelDRAW ; Illustrator fait la même chose avec Ctrl+clic). Depuis le 2026-11-08, c'est Ctrl+clic, et Alt sert à l'altération.
  - `Échap` ou un clic dans le vide désélectionnent.
  - Le rectangle dépend du sens, comme dans AutoCAD : de gauche à droite, seulement ce qui est entièrement dedans ; de droite à gauche, tout ce qu'il touche. Il prend à toute profondeur.
- **Affichage** : une autre couleur et un cadre pointillé, sans poignées. Précisé le 2026-10-31 :
  - les traits sélectionnés passent en bleu ;
  - un seul cadre pointillé, autour de toute la sélection ; il englobe aussi les objets pris mais invisibles (trop petits, trop loin), et un message bref dit combien ne se voient pas ;
  - au survol d'un objet, le curseur change (pas de surlignage) ;
  - un clic prend un trait jusqu'à 4 px de son bord (l'encre, pas la boîte englobante comme fabric dans l'ancienne version).
- **Grouper** (2026-10-31) : Maj+G place le groupe à la place de l'objet sélectionné le plus haut, comme Inkscape. Après Maj+G ou Maj+B, le résultat est sélectionné (le groupe, ou les objets libérés).
- **Tout sélectionner** (2026-10-31) : `Ctrl+A`, à toute profondeur, dès l'étape 2. `Espace` + `Ctrl+A` (les trois tenues, dans n'importe quel ordre) prend seulement ce qui touche l'écran, comme un rectangle tiré de droite à gauche sur tout l'écran, objets trop petits pour être vus compris. `A` et `E` restent libres : dans l'ancienne version ils zoomaient et dézoomaient (plus vite avec Maj), et ce comportement devrait revenir.
- **Déplacer.**
  - Appuyer sur un objet le prend et le déplace en un geste.
  - Flèches : 1 px, Maj : 10 px.
  - `Échap` pendant un glisser remet tout à sa place et à sa profondeur d'avant.
- **En profondeur.**
  - **zoomScroll** : la molette emporte ce qu'on tient, qui garde sa place et sa taille à l'écran et reste sous le pointeur, même quand la vue se déplace.
  - **craneScroll** : `1` + molette ; la vue reste fixe et la sélection change d'échelle autour de son centre.
  - Avec Maj, ces deux gestes avancent par puissances de 2.
- **Déplacer et tenir, précisé le 2026-11-08** :
  - Un appui sur un objet hors de la sélection le prend seul. Sur un objet de la sélection, glisser déplace toute la sélection, et un clic sans bouger ne garde que cet objet.
  - Maj + appui sur un objet non sélectionné l'ajoute dès l'appui, et glisser déplace tout. Maj + clic sans bouger sur un objet sélectionné le retire. (Changé le 2026-12-06 : Maj + glisser trace toujours un rectangle, voir « Les finitions de l'exploration ».)
  - Ctrl + appui prend l'objet du dessous dès l'appui, et glisser le déplace seul (Alt à l'origine, voir « L'altération »).
  - Le déplacement commence au-delà de 4 px ; l'objet rattrape alors le pointeur et le suit exactement.
  - On attrape l'encre seulement : l'intérieur du cadre pointillé ne compte pas.
  - `Échap` pendant un glisser remet aussi la vue comme à l'appui. C'est la seule fois où annuler touche la vue : `Ctrl+Z` ne la touche jamais.
  - Tenu, un objet reste à sa place à l'écran quand `R` tourne la vue. La souris tourne la vue tant que `R` est tenu ; au relâchement, l'objet reprend sous le pointeur.
- **Flèches, précisé le 2026-11-08** : une suite de flèches est une seule action, jusqu'à la prochaine autre action ou le prochain clic. Sans sélection, la caméra suit la flèche : flèche droite, on regarde plus à droite, donc le dessin part à gauche (1 px, 10 avec Maj).
- **En profondeur, précisé le 2026-11-08** :
  - Maj + molette en tenant, comme l'ancienne version (L33841) : la vue zoome normalement, et l'échelle de l'objet reste celle de l'appui multipliée par une puissance de 2 exacte, la plus proche du zoom fait. Entre deux sauts, il grossit ou rétrécit avec la vue, jusqu'à un facteur √2 de chaque côté, et ce qu'on tient reste sous le pointeur.
  - `1` + Maj + molette : un cran multiplie ou divise la sélection exactement par 2 autour de son centre. Sans Maj, ×1,2 ou ×0,8 par cran, comme le zoom. Une suite de crans, tant que `1` reste tenu, est une seule action (mon choix, comme les flèches).
  - `1` + molette sans sélection ne fait rien, comme avant. La touche est lue par sa place (`Digit1`), car `1` demande Maj sur un clavier AZERTY.
- **Effacer** : `Suppr` et Retour arrière ; `Ctrl+X` coupe.
- **Copier-coller** par le presse-papiers du système, au format du dessin. On colle à la même place et à la même taille à l'écran qu'à la copie, avec un décalage de 20 px si la copie tomberait exactement sur l'original. Ce qui est collé devient la sélection, comme ce qu'ajoute `Ctrl+O`.
- **Interface** : rien que le dessin.
  - Le panneau est caché par défaut et `H` l'affiche.
  - Un message bref s'affiche en bas de l'écran pendant 3 s.
  - Les avertissements de perte possible restent jusqu'à un clic ou `Échap`.

**Livraison en quatre étapes**, chacune essayée à la main et commitée :
1. les groupes, le mode `²`, le format, l'interface ;
2. sélectionner, effacer, grouper ;
3. déplacer, zoomScroll, craneScroll ;
4. copier, couper, coller, et `Ctrl+O` qui sélectionne.

**Non prévu pour l'instant** : poignées, lasso, verrouillage, ordre d'affichage, aimantation à une grille.

## La couleur : décisions (2026-11-15)

Sébastien veut la couleur comme dans l'ancienne version (`3DRoom+ic.html` : `colorScroll`, `opacityScroll`, `lightnessScroll`), d'abord pour pouvoir essayer les fonds : un trait noir sur un fond noir ne se voit pas.

Notation de Sébastien (déjà dans `still_shute.txt`), qui garde l'ordre des appuis : la première touche désigne le sujet, les suivantes l'opération, et le dernier élément est l'événement qui agit. `C.scroll` = la molette pendant que `C` est tenu ; `R.H` = `H` relâché pendant que `R` est tenu ; `C^` = `C` relâché ; `C` seul = `C` relâché sans rien d'autre pendant l'appui. Ajouts acceptés le 2026-11-15 : `^` au milieu d'une chaîne pour un relâchement qui compte (`².C.²^.B.scroll`), le sens de la molette (`scroll↓` vers soi, `scroll↑` vers l'écran), et les boutons de la souris (`lmb`, `rmb`, `mmb`, avec `^` pour le relâchement). L'ancienne version s'appelle **iC** ou **iC legacy**.

**Décisions de Sébastien** :
- **Les réglages de l'encre sur la rangée du bas**, lus par leur place :
  - `C.scroll` : la couleur suivante d'une liste de 10, celle de l'ancienne version (lime, rouge, vert, bleu, blanc, noir, orange, violet, jaune, transparent), noir au départ ;
  - `X.scroll` (nouveau, son idée) : la teinte, 15° par cran (24 crans pour un tour). Sur du noir, du blanc, un gris ou du transparent, le premier cran donne la couleur pure (rouge), puis elle tourne ;
  - `V.scroll` : l'opacité, par 10 %, de 0 à 100 % ;
  - `W.scroll` (nouveau, au lieu de `C.V.scroll`) : la luminosité, par 10 %. `W` est à gauche de `X` (Z sur un clavier anglais) ;
  - `C` seul : la pipette.
- **Le sens de l'ancienne version** : la molette vers soi donne la couleur suivante, moins d'opacité, moins de lumière ; la teinte tourne de +15°.
- **Une encre invisible est permise** (transparent, 0 %), comme dans l'ancienne version : elle se clique là où elle est.
- **En traçant, l'encre glisse** (précisé le 2026-11-15, après son essai : au début, changer l'encre coupait le trait, comme dans iC legacy, et il voulait un dégradé) : `².lmb.C.scroll`, `².lmb.X.scroll`, `².lmb.W.scroll` et `².lmb.V.scroll` font aller l'encre de la fin du trait vers la nouvelle sur la même longueur que l'épaisseur après un cran, `max(30 px, 3 × la brosse)`, dans un seul trait. Un cran pendant un glissement repart de l'encre du moment. Les couleurs se mélangent directement (rouge, violet foncé, bleu), et un dégradé d'opacité ne fonce nulle part.
- **`C.scroll` en traçant glisse plus longtemps** (précisé le 2026-11-22, après son essai : les sauts de la liste étaient trop brusques à l'écran) : la longueur va de celle de l'épaisseur pour deux encres proches à 8 fois plus pour deux encres opposées (noir et blanc, opaque et transparent), selon leur écart, quitte à ce que la couleur visée n'arrive pas tout de suite sous la brosse. Le mélange reste direct. `X`, `W` et `V` gardent `max(30 px, 3 × la brosse)`. `C.scroll` garde la liste d'iC ; `X.scroll` reste le parcours fin de la teinte.
- **Des intervalles de couleur unie : essayés, abandonnés** (le 2026-11-22). Il est revenu au dégradé dans chaque intervalle, après avoir vu le trait « tout bumpy » : les marches de couleur se voient en écailles (l'œil exagère les marches sur un dégradé, effet des bandes de Mach, même à 4 niveaux sur 255 ; à 12 niveaux pour `V` sur 30 px). Ce qui avait été essayé, une fois le glissement de `C` allongé (il voulait des traits « parfaits » « comme avant ») : plus de dégradé à l'intérieur d'un intervalle. Chaque intervalle entre deux points a la couleur unie de son point d'arrivée, celui que la brosse vient de poser, et son bout rond recouvre la fin du précédent, comme un tampon. Il a essayé aussi une limite droite en travers du trait, au point, et a préféré les tampons. Sur un long glissement de `C`, les marches font quelques niveaux sur 255 ; sur les 30 px de `X`, `W`, `V`, une dizaine, plus si la main va vite.
- **`W` garde la couleur de base** (précisé le 2026-11-22) : en blanc ou en noir, la teinte et la saturation disparaissent, et `W` ramenait du gris. Le pinceau, l'encre générale et la page gardent donc leur teinte et leur saturation (rechargées avec la page pour les deux encres), jusqu'à ce que `C`, `X` ou la pipette changent la couleur. Chaque trait changé par les touches de l'encre garde aussi la sienne : un objet poussé jusqu'au blanc retrouve sa couleur.
- **Deux encres** (précisé le 2026-11-15, après son premier essai) : celle du pinceau, réglée seulement en mode dessin (`².C.scroll`, `².C^`), et une encre générale hors mode dessin. Hors dessin, `C.scroll` fait avancer l'encre générale dans la liste et la donne à toute la sélection ; `X`, `V` et `W` la changent aussi, et partent de l'encre de chaque trait sélectionné : un dessin garde ses écarts de couleur. Sans sélection, c'est l'objet sous le pointeur qui change ; sur la page vide, rien, et la molette ne zoome pas. `C^` hors dessin prend l'encre générale sous le pointeur, et `C.rmb^` la donne à l'objet sous le pointeur (son idée, reprise d'iC legacy) : pipette sur un objet, peinture sur un autre.
- **La preview du pinceau** (le `brushPreview` d'iC legacy) : en mode dessin seulement, hors tracé, un disque de la vraie taille du pinceau et une pastille de 16 px à côté du pointeur, tous deux de l'encre réelle (couleur et opacité), avec un fin contour gris. Il l'a demandée après avoir cru que `C^` changeait la couleur : la pastille de 24 px montrée pendant `C.scroll` disparaissait au relâchement.
- **La sélection** : l'encre garde sa couleur, entourée d'un liseré bleu de 2 px, et le cadre pointillé reste.
- **La page** : `B.C.scroll`, `B.X.scroll`, `B.W.scroll`, en mode dessin ou non ; `B.V.scroll` ne fait rien. L'ordre compte : `B` d'abord désigne la page, et `C.B.scroll` fait comme `C.scroll`. Sa couleur est enregistrée avec le dessin.
- **Au relâchement** : seulement `C`, `X` et `W` (seul `C` a un geste au relâchement pour l'instant, la pipette). Les autres touches gardent l'appui.
- **Pour plus tard** : la saisie de nombres de l'ancienne version (`W` tenu) passera sur `N` avec mathgame : `N` tenu pour taper, `N.scroll` pour changer une valeur (l'ancien `valueScroll`), `Shift.N` pour verrouiller.

**Mes choix, à juger** :
- une encre par trait, et une par point seulement quand elle change le long du trait ;
- un trait translucide est dessiné d'une seule couche : ses jonctions entre niveaux de zoom ne foncent pas ;
- la pipette en traçant (`².lmb.C^`) fait glisser l'encre aussi, plus ou moins longtemps selon l'écart, comme `C` ; sur un dégradé, elle prend l'encre à l'endroit visé ;
- l'écart de deux encres est le plus grand de la distance de leurs couleurs (rouge, vert et bleu ensemble, 1 entre le noir et le blanc) et de l'écart de leurs opacités ; une encre transparente prend la couleur de l'autre, sans opacité. Le glissement de `C` fait `max(30 px, 3 × la brosse) × (1 + 7 × écart)` : 240 px du noir au blanc, environ 200 px de la chartreuse au rouge, 175 px du noir à l'orange, 165 px du rouge au vert, avec une brosse fine ;
- `X` depuis le blanc ou le noir obtenus par `W` tourne la teinte gardée et donne sa couleur pure (luminosité 50 %), au lieu de repartir du rouge ;
- la teinte gardée avec chaque trait dure le temps de la session, pas seulement le temps d'un appui sur `W` : elle n'est pas dans le fichier, et elle est perdue quand le trait change autrement (déplacé, tourné, recoloré par `C`). Celle de la page aussi ; un dessin rechargé donne à la page la teinte de sa couleur ;
- sur une sélection, `C.scroll` donne la même couleur à tout un dégradé (chaque point garde son opacité), `X`, `W` et `V` changent chaque point à partir du sien ; `C.rmb^` donne une encre unie ;
- la pipette prend l'encre du trait le plus haut sous le pointeur, fond compris, ou la couleur de la page ;
- hors dessin, tant que `C`, `X`, `V` ou `W` est tenu, la pastille montre l'encre générale (la couleur de la page quand `B` est venu d'abord) ; les messages disent « brush ink: red, 100% », « ink: red, 100% » ou « page: black » ;
- `C.rmb^` peint l'objet entier (tous ses traits) ; sur la page vide, il donne la couleur à la page, comme le rectangle de fond qu'iC legacy créait ; avec `C` tenu, le bouton droit ne déplace pas la vue ;
- `B` seul hors mode dessin ne montre plus de cercle : la molette y zoome ;
- les deux encres sont retenues par le navigateur, comme l'épaisseur ;
- une suite de crans sur la sélection est une seule action. La couleur de la page ne s'annule pas, comme la vue, et `Ctrl+O` ne la change pas.

## Voir un trait à tout niveau de zoom : décisions (2026-11-08)

Sébastien veut voir un trait quel que soit le niveau de zoom à l'intérieur de celui-ci.

**Décisions de Sébastien** :
- **Pas de limite de profondeur** : un trait ne disparaît plus (avant : 12 à 14 niveaux ; 24 dans l'ancienne version).
- **Un trait devient un fond quand il est plus épais que l'écran** : là où on vise, son épaisseur à l'écran atteint le plus petit côté de la fenêtre. On ne peut alors plus voir ses deux bords à la fois. Sur un écran de 720 px de haut : environ 8 niveaux pour un trait de 3 px, 4,6 pour 30 px, 2,5 pour 128 px. Sur un trait tracé en zoomant, la partie fine reste un objet et la partie énorme est un fond.
- **Un fond ne se prend pas** : ni au clic, ni au rectangle, ni par `Ctrl+A`, ni par `Espace` + `Ctrl+A`. Pour le prendre, on dézoome.
- **Un cadre le signale** (son idée) : une bande de 8 px sur les quatre bords de l'écran, hachurée en biais, en gris, dès qu'un fond touche l'écran. Un seul cadre, quel que soit le nombre de fonds.

**Conséquence** : un trait noir tracé sur un fond noir ne se voit pas, tant que la couleur n'existe pas.

## Copier, couper, coller : décisions (2026-11-08)

Étape 4 de la sélection. Les grandes lignes étaient décidées le 25 octobre (« La sélection : décisions »).

**Précisions de Sébastien** :
- Le collage garde tout ce qu'on voyait : même place, même taille, même angle et même miroir à l'écran qu'à la copie, même si la vue a changé.
- En cascade : un collage qui tomberait exactement sur un objet déjà là se décale de 20 px de plus (20, 40, 60...).
- **Une partie** (voir « L'altération ») : `Ctrl+V` colle en objet libre, comme l'ancienne version qui oubliait le groupe parent. `Ctrl+X` retire la partie de son groupe.
- **`Ctrl+Alt+V` colle dans le groupe de la sélection**, l'idée de Sébastien : une partie sélectionnée, la copie arrive juste après elle dans son groupe parent ; un groupe entier sélectionné, à la fin de ce groupe. Sinon, un message et rien d'autre. Il colle la dernière copie faite dans cette page : le navigateur ne donne le presse-papiers sans autorisation que pour `Ctrl+V`.
- `X` (dupliquer) n'est pas repris pour l'instant.

**Mes choix** (à faire juger) : `Ctrl+C` sans sélection ne touche pas au presse-papiers. Plusieurs objets collés dans un groupe : c'est le groupe qui est alors sélectionné, puisqu'une seule partie peut l'être.

## L'altération : décisions (2026-11-08)

Modifier une partie d'un groupe sans casser le groupe. Sébastien l'a demandée avant l'étape 4, après avoir appuyé sur Alt par réflexe pour déplacer une syllabe d'un prénom groupé.

**Ce que faisait l'ancienne version** (`3DRoom+ic.html`, `programmashute.txt`, `still_shute.txt`) : « alt is for alteration ». Alt tenu : le groupe le plus proche de l'objet visé bougeait seul (`isAltering`, L47031) ; Maj+Alt, l'altération profonde : seulement l'objet sous le pointeur (`isDeepAltering`, L47028). Le reste du groupe ne bougeait pas, le groupe restait entier. Les notes parlaient aussi d'un bord d'une autre couleur (« soleSelecting »).

**Décisions de Sébastien** :
- **Alt = altération**, comme avant. L'objet du dessous passe à Ctrl + clic (comme Illustrator), Ctrl + Maj + clic pour l'ajouter.
- **Un niveau par clic**. Sur un prénom (groupe de syllabes, chaque syllabe un groupe de traits), le premier Alt + clic prend tout de suite le premier niveau dedans (la syllabe), puisqu'un clic simple prend déjà l'objet entier. Le suivant descend d'un niveau (le trait). Tout en bas, on y reste. Maj + Alt + clic remonte d'un niveau. `Échap` désélectionne, comme d'habitude.
- **La partie reste sélectionnée** une fois Alt relâché. Tous les gestes s'y appliquent : glisser, flèches, `R`+`H`/`G`, `F`+`H`/`V`, `R` + bouton gauche, `1` + molette, redresser, effacer. Un groupe vidé disparaît aussi. Chaque geste est une action à annuler. Une seule partie à la fois.
- **Cadres emboîtés** : la partie en bleu avec son cadre pointillé bleu, chaque groupe parent avec un cadre gris pointillé plus discret, et un message bref (« level 2 of 3 »).

**Mes choix, par cohérence** (à faire juger) :
- Alt + appui puis glisser descend dès l'appui et déplace la partie. Un appui simple sur la partie sélectionnée la déplace ; un appui simple ailleurs reprend l'objet entier.
- Maj+`B` ne fait rien sur une partie, et Maj+`G` non plus.

## L'épaisseur du pinceau : décisions (2026-11-08)

Sébastien l'a demandée avant l'étape 4 de la sélection. Rien ne lie les deux, et le moteur stocke déjà une épaisseur par point.

**Ce que faisait l'ancienne version** (`3DRoom+ic.html`) : `B` + molette, seulement en mode dessin (L77337, L34315), ±5 par cran, de 0 à 40, 20 par défaut (L73417). Chaque cran coupait le trait (L34328). En mode dessin, taper `1` rendait la molette élastique sans tenir `B` ; l'épaisseur revenait à sa valeur au relâchement du bouton (L75831, L77254). « Comme le freeDrawingZscroll, mais sans suivre le zoom » (`still_book.txt`).

**Décisions de Sébastien** :
- `B` + molette règle l'épaisseur, seulement avec `²` tenu ou pendant un trait. Sans cela, la molette zoome.
- Le brushWidthScroll fait la même chose que le freeDrawingZoomScroll, mais la vue ne bouge pas : même loi par cran (épaisseur ÷ le facteur du zoom), donc plus épais quand on tire la molette vers soi, comme en dézoomant (÷0,8 vers soi, ÷1,2 vers l'avant). De 0,5 à 128 px à l'écran : pour plus gros, on dézoome. On part de 3 px.
- Un seul lissage, pour le zoom pendant un trait comme pour le pinceau : l'épaisseur rejoint sa cible sur 30 px de tracé, ou 3 fois l'épaisseur de la brosse quand c'est plus (au-delà de 10 px), comptés depuis le dernier cran. Chaque cran relance le lissage à partir de l'épaisseur du moment.
- Le mode élastique revient : taper `1` avec `²` tenu ou pendant un trait rend la molette « épaisseur », sans tenir `B`, jusqu'au relâchement du bouton (ou de `²`, sans trait), puis l'épaisseur reprend sa valeur.
- Un cercle fin de la vraie taille autour du pointeur tant que `B` ou `²` est tenu, sans tracer, et un message bref quand elle change.
- L'épaisseur réglée est retenue par le navigateur, comme le stylo, pas dans le dessin.

**Conséquence** (mon choix) : avec `²` tenu ou pendant un trait, `1` ne change plus l'échelle de la sélection. Comme avant, c'est alors la touche élastique.

## La rotation : décisions (2026-10-31)

Sébastien veut la rotation tôt : dans l'ancienne version, il l'avait faite tard et elle lui avait coûté beaucoup d'efforts. Elle passe avant l'étape 3 de la sélection.

**Ce que faisait l'ancienne version** (`3DRoom+ic.html`) :
- la vue : `R` tenu + la souris la tournent autour du centre de l'écran, comme un bouton qu'on tourne, même pendant un trait (L33544, L77203) ; `R`+Maj+`H` / `R`+Maj+`G` : ±90° (L75734, L76197) ; `R` + relâcher `Espace` remet l'angle à 0 ;
- les objets : `R`+`H` / `R`+`G` tournent l'objet sélectionné de ±90° autour de son centre (L31384) ; `R` + relâcher `Espace` l'aligne sur l'angle de la vue (L31400, L76613) ; la poignée de rotation de fabric ;
- chaque objet est un parallélogramme (une transformation affine complète) en Decimal, et la caméra aussi, avec du cisaillement.

**Décisions de Sébastien** :
- **On tourne la vue et les objets.**
- **Un objet garde sa transformation** au lieu d'avoir ses points recalculés. C'est une similitude : rotation, échelle uniforme, miroir possible, et une position exacte, sans cisaillement. L'échelle s'écrit comme celle de la caméra (2^k × facteur dans [1, 2)) pour rester finie à toute profondeur ; le niveau effectif d'une section combine alors son niveau et celui de son cadre.
- **À l'étape 3, tout passe par la transformation** : glisser, flèches, zoomScroll, craneScroll. Les traits gardent les coordonnées de leur tracé.
- **Gestes** :
  - vue : `R` + souris, autour du centre de l'écran, aussi pendant un trait ; `R`+Maj+`H` / `R`+Maj+`G` : ±90° ;
  - objets : `R`+`H` / `R`+`G` : ±90° autour du centre de la sélection ; `R` + bouton gauche + souris : rotation libre de la sélection ;
  - `R` + relâcher `Espace` : la sélection prend l'angle de la vue ; sans sélection, la vue revient à 0° ;
  - avec Maj, la rotation libre avance par crans de 15°.
- **Deux livraisons**, chacune essayée à la main et commitée : d'abord la vue (caméra, rendu, clic, rectangle, tracé pendant la rotation), puis les transformations d'objets (format version 3, gestes des objets, aligner sur la vue).

**Choix techniques à prévoir** : les angles en degrés, pour que les quarts de tour soient exacts (cos et sin valent alors exactement 0 ou ±1) ; les différences de positions exactes restent calculées avant d'être tournées.

**Précisions pour les objets** (2026-10-31) :
- `R`+`H`, `R`+`G` et `R` + bouton gauche tournent toute la sélection d'un bloc, autour du centre de son cadre, comme Inkscape. Sans sélection, `R`+`H` et `R`+`G` tournent la vue, comme `R` + relâcher `Espace` la redresse. Avec Maj, la rotation libre avance par crans de 15° de la rotation faite (pas de l'angle des objets).
- Un seul objet tourné sélectionné : son cadre suit son angle propre. Plusieurs objets : le cadre suit les axes du dessin.
- Le miroir vient dans cette livraison, comme avant : `F`+`H` retourne la sélection de gauche à droite, `F`+`V` de haut en bas, autour du centre de son cadre (L75742, L76271 dans l'ancienne version).
- `R` + relâcher `Espace` avec une sélection : chaque objet tourne sur place, autour de son propre centre, jusqu'à apparaître droit à l'écran (vue droite : il est remis droit). Le miroir n'est pas touché. C'est la seule exception au « tout en bloc ».

**Miroir de la vue** (2026-11-01). Sébastien avait demandé « f+h et f+g sans sélection » ; `F`+`G` était une erreur, il voulait `F`+`H` et `F`+`V`. L'ancienne version n'avait pas de miroir de la vue : sans sélection, `F`+`H` n'y faisait rien.
- **Sans sélection**, `F`+`H` / `F`+`V` retournent la vue, de gauche à droite ou de haut en bas tels qu'on les voit, autour du milieu de l'écran. La caméra porte un miroir ; les objets ne changent pas.
  - Avec une sélection, ils la retournent, comme avant. Avec Maj, ils retournent la vue même avec une sélection, comme `R`+Maj. `F`+`G` ne fait rien.
  - Comme pour l'angle, `Ctrl+Z` ne l'annule pas (la vue n'est pas une action). Un message bref le dit.
- **`F` + relâcher `Espace`** remet à l'endroit et droit.
  - Sans sélection, la vue perd son miroir et revient à 0°. Avec une sélection, chaque objet devient à l'endroit et droit à l'écran, autour de son propre centre.
  - Toujours, même sans miroir : c'est `R` + relâcher `Espace`, plus le miroir enlevé.
  - Pourquoi redresser aussi : pour enlever un miroir, on retourne soit de gauche à droite, soit de haut en bas, et les deux résultats diffèrent d'un demi-tour. Redresser en même temps lève l'ambiguïté.
- **Pendant un trait**, `F` tenu met le trait en pause, comme `R`. Le bout du pinceau suit le dessin retourné.
- **Droit, pour ce qui est retourné** : le haut en haut, gauche et droite inversés, comme un texte vu dans un miroir posé à côté. `R` + relâcher `Espace` suit cette règle, pour une vue retournée comme pour un objet retourné.
  - C'est une correction : avant, après `F`+`H` sur un objet droit, `R` + `Espace` lui faisait faire un demi-tour, et il apparaissait à l'envers.
- **Mes choix, par cohérence** (à faire juger) :
  - dans une vue retournée, les gestes restent tels qu'on les voit à l'écran : `R` + souris, `R`+`H` (dans le sens des aiguilles d'une montre à l'écran), `R` + bouton gauche, `F`+`H`/`V` sur la sélection ;
  - `0` remet aussi la vue à l'endroit.

## Étape 1 de la sélection : groupes, touche `²`, interface (2026-10-25)

- **Objets** (`packages/engine/src/drawing.ts`) : `Item = Stroke | Group`, avec des groupes emboîtables.
- **Format `eurekanvas/drawing` version 2** ([drawing-format.md](./drawing-format.md)) : `items`, où chaque objet est un document de trait ou `{ "group": [...] }`. La version 1 se lit toujours, chaque trait devenant un objet seul, donc les fichiers et le dessin gardé restent lisibles.
- **L'éditeur** ne dessine que si `²` était tenu à l'appui du bouton.
  - Pendant l'appui sur `²`, chaque trait est une action. À la fin de l'appui (relâchement de `²`, ou fin du trait en cours s'il dure plus longtemps), les traits deviennent un seul objet et leurs actions n'en font plus qu'une.
  - Une autre action au milieu d'un appui (`K`, `Ctrl+O`, reprise du dessin gardé) termine d'abord le groupe en cours.
  - La perte de focus de la page vaut relâchement de `²` et d'Espace.
- **Interface** : le panneau est caché par défaut, `H` l'affiche (choix mémorisé), et les messages s'affichent en bas de l'écran.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements et touches) :
- sans `²`, rien n'est dessiné ;
- trois traits avec `²` tenu, puis `Ctrl+Z` qui retire le dernier ; au relâchement, un groupe de deux traits ; `Ctrl+Z` le retire d'un coup ;
- la perte de focus termine l'appui ;
- `H` (vraie touche) affiche puis cache le panneau, et le choix est mémorisé ;
- `Ctrl+S` affiche son message, qui disparaît après 3 s ;
- le dessin gardé en version 1 se relit ; le groupe s'enregistre en version 2 et revient après un rechargement ;
- un dessin gardé illisible donne un avertissement encore affiché après 4 s, qu'un clic ferme ;
- aucune erreur dans la console.

**Contrôle par mutation** : 7 modifications volontaires (dessin sans `²`, historique non fondu, groupe non terminé après un trait commencé avant le relâchement, annulation qui oublie le compte des traits, `K` qui ne termine pas le groupe, groupe vide accepté, version 1 refusée) ; chacune fait échouer au moins un test.

**Essayé à la main par Sébastien**, avec la vraie touche `²` : ça marche. Mes outils, eux, ne peuvent pas tenir une touche pendant un glisser : ils envoient des événements clavier synthétiques.

## Étape 2 de la sélection : sélectionner, effacer, grouper (2026-10-31)

- **Moteur** (`packages/engine/src/hit.ts`) :
  - `itemsAt` donne les objets dessinés sous un point de l'écran, du dessus vers le dessous. Seul ce qui est dessiné compte : mêmes règles que `selectDrawableSections`, dont le choix par section est devenu `drawableProjection`. Le test mesure, en unités locales, la distance du pointeur à chaque segment, avec l'épaisseur interpolée entre ses deux bouts, plus la tolérance (4 px).
  - `itemsInRectangle` travaille sur un rectangle exact du monde (dyadiques). En mode `inside`, il compare la boîte exacte de l'encre de l'objet. En mode `touching`, la boîte exacte de chaque section tranche les cas simples. Quand le rectangle coupe cette boîte, ses côtés passent en unités locales de la section, bornés près d'elle pour tenir dans un `number`. Chaque segment est alors élargi de sa demi-épaisseur, en carré : jusqu'à 0,4 épaisseur de trop près d'un coin.
  - `itemBounds`, `boundsOf` et `boundsToScreen` (devenue `viewBounds` avec la rotation) donnent des boîtes exactes, mémorisées par section et par objet.
- **Éditeur** :
  - La sélection est un ensemble d'objets du premier niveau, gardés par identité. À chaque changement des objets, `Ctrl+Z` compris, elle ne garde que ceux encore présents.
  - Un appui sur un objet est un clic (l'étape 3 en a fait un déplacement). Ailleurs, il devient un rectangle au-delà de 4 px. Le coin de départ est un point exact du monde : on peut zoomer ou déplacer la vue pendant le tracé, et le rectangle prend à toute profondeur.
  - Alt+clic prend l'objet sous le plus profond des objets sélectionnés à cet endroit (sous celui du dessus si aucun ne l'est), puis repart du haut. Maj+Alt+clic ajoute cet objet.
  - Maj+clic dans le vide garde la sélection ; Maj+rectangle ajoute.
  - Effacer, grouper et dégrouper sont chacun une action, et terminent d'abord l'appui sur `²` en cours. Sélectionner ne le termine pas. Maj+G demande au moins deux objets.
  - `Échap` abandonne le rectangle en cours, sinon désélectionne.
- **Rendu** : bleu `#1a66ff` pour la sélection, le cadre et le rectangle tiré de gauche à droite ; vert `#1f9d55`, en pointillé, pour le rectangle tiré de droite à gauche, comme AutoCAD. Le cadre est à 4 px de l'encre, et un côté lointain est dessiné à 10 px hors de l'écran au plus.
- **Page** : curseur en main au survol d'un objet ; `Alt` n'ouvre plus la barre de menus ; un message (« 3 objects selected (1 not visible) ») après un rectangle, `Ctrl+A` ou `Espace` + `Ctrl+A`.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques ; le panneau était caché, donc le rendu a été forcé à la main) :
- un clic à 2 px d'un trait de groupe prend le groupe ; Maj+clic ajoute ; un clic dans le vide désélectionne ;
- rectangles dans les deux sens (bleu plein, vert pointillé) ; `Échap` pendant un rectangle ;
- `Ctrl+A`, et `Espace` + `Ctrl+A` dans les deux ordres, après un déplacement de la vue (« 3 objects selected (2 not visible) ») ;
- Maj+G, Maj+B, `Ctrl+Z`, `Suppr`, Retour arrière ; Alt+clic sur deux objets superposés ; `Alt` empêché à l'appui et au relâchement ;
- après un rechargement, les groupes sont relus ; aucune erreur dans la console.

**Contrôle par mutation** : 26 modifications volontaires. Au premier passage, 7 survivaient :
- deux montraient un cas absent des tests : la partie fine d'un trait au bord d'une boîte élargie par sa partie épaisse ;
- une venait de trois objets superposés identiques, que `toEqual` ne distinguait pas ;
- deux montraient que rien ne vérifiait `Ctrl+Z` après un effacement ou un groupement pendant un appui sur `²` ;
- une était mal écrite, et a été refaite ;
- la dernière (`Ctrl+A` qui terminait l'appui) a fait changer le code : sélectionner ne termine plus l'appui.

Toutes sont tuées ensuite.

## Rotation, première livraison : la vue (2026-10-31)

- **Caméra** (`packages/engine/src/camera.ts`) : un angle en degrés, dans [0, 360). Un décalage `d` du monde par rapport au centre apparaît à `R(angle) · d · échelle` du milieu de l'écran, dans le sens des aiguilles d'une montre (l'axe y descend).
  - Les quarts de tour utilisent les valeurs exactes 0 et ±1 (`turnOf`) : quatre quarts de tour autour du milieu redonnent exactement la même caméra.
  - La rotation ne s'applique qu'aux petits décalages en pixels, après la différence exacte avec le centre : la précision ne change pas, à toute profondeur.
  - `rotateAt` tourne autour d'un point de l'écran en gardant exactement le point du monde qui est dessous, par le même argument que `zoomAt` (un seul calcul, `worldOffset`, pour aller et revenir).
  - Un coefficient nul annule son terme même devant un infini : un point trop loin pour un `number` reste sur sa colonne après un quart de tour.
- **Sections, rendu, clic** : la projection d'une section porte la rotation ; le choix de ce qu'on dessine prend la boîte tournée ; le clic ramène le pointeur dans les unités locales en détournant.
- **Rectangle** (`OrientedRectangle`, `packages/engine/src/hit.ts`) : un rectangle tiré à l'écran est droit à l'écran, donc tourné dans le monde.
  - On le décrit dans les coordonnées de la vue, `R · (w − centre)`, calculées exactement : un cosinus et un sinus sont des `number`, donc des dyadiques, et leur produit avec une différence exacte reste exact.
  - Les quatre coins de la boîte exacte de chaque section y passent ; si elle n'est ni dehors ni dedans, le test fin se fait en unités locales tournées.
  - « Dedans » se juge maintenant point par point (chaque bout rond dans le rectangle), et non plus sur la boîte de l'objet, qui serait trop large une fois tournée.
- **Cadre de la sélection** : il suit les axes du dessin, donc tourne avec la vue (`viewBounds` le donne avant la rotation, le rendu le tourne).
- **Format** : `view.angle`, facultatif. Un lecteur plus ancien l'ignore et montre la vue droite, sans perdre d'objet : la version reste 2.
- **Éditeur et page** :
  - `R` tenu : la souris tourne la vue autour du milieu de l'écran, de l'angle qu'elle balaie autour de lui, comme un bouton. Avec Maj, par crans de 15° : l'angle balayé s'additionne, donc un geste lent atteint quand même le cran suivant.
  - À moins de 8 px du milieu, la souris ne tourne rien : l'angle y est trop instable.
  - `R`+Maj+`H` / `R`+Maj+`G` : un quart de tour (H dans le sens des aiguilles d'une montre). `R` + relâcher `Espace` : la vue revient droite par le plus court chemin, s'il n'y a pas de sélection. `0` remet aussi l'angle à 0.
  - `R`+`H`, `R`+`G` sans Maj, et `R` + bouton gauche ne font rien pour l'instant : ils tourneront la sélection (deuxième livraison). Avec `R` tenu, le bouton gauche ne sélectionne pas.
  - Pendant un trait, `R` met le trait en pause ; la corde garde son bout sur le dessin (`Rope.rotated`). Au relâchement de `R`, le trait reprend de son bout vers le pointeur, par un segment droit si la main s'est éloignée. L'ancienne version coupait le trait à cet endroit : à faire juger par Sébastien.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques ; rendu forcé à la main, panneau caché) :
- `R` + souris : 30° ; avec Maj : 45° ; `R`+Maj+`H` : +90° sans ouvrir le panneau ; `R` + `Espace` : 0° ;
- pendant un trait, aucun point ajouté tant que `R` est tenu ;
- clic sur un trait à sa place tournée, et rien à son ancienne place ; rectangle de droite à gauche droit à l'écran ; cadre tourné de l'angle de la vue ;
- l'angle est dans la sauvegarde automatique ; aucune erreur après rechargement.

**Contrôle par mutation** : 24 modifications volontaires, 23 tuées. La survivante saute le raccourci « boîte entièrement dans le rectangle » : elle est équivalente, puisque le test fin donne alors la même réponse.

## Rotation, deuxième livraison : les objets (2026-10-31)

- **Transformation** (`packages/engine/src/transform.ts`) : `T(p) = position + 2^zLevel · factor · R(angle) · M · (p − origin)`.
  - `origin` est un pivot exact dans les coordonnées du tracé, et `position` l'endroit exact où il arrive.
  - L'échelle s'écrit comme celle de la caméra. L'angle est en degrés, exact pour les quarts de tour. `M` est le miroir haut-bas, appliqué avant la rotation.
  - Chaque produit d'une différence exacte par un cosinus, un sinus ou un facteur est exact (un `number` est un dyadique). La transformation ne perd que l'arrondi de ses propres coefficients.
  - **Le pivot doit être près de l'objet.** Deux rotations successives calculent `R(a + b)` au lieu de `R(b) · R(a)` : l'écart, de l'ordre de 1e-16, est multiplié par la distance au pivot. Un pivot à l'origine du monde ferait sauter un objet situé 600 niveaux plus bas dès la deuxième rotation. Un objet qui reçoit sa première transformation prend donc pour pivot le centre de sa boîte. Le test en profondeur le vérifie, et la mutation « pivot à l'origine » le fait échouer.
  - Composer, tourner autour d'un point et faire un miroir le long d'une droite (`composeTransforms`, `turnedAround`, `mirroredAcross`) restent exacts pour les coefficients arrondis. Quatre quarts de tour, ou deux miroirs le long d'une droite verticale ou horizontale, redonnent exactement la même transformation.
- **Objets** (`packages/engine/src/drawing.ts`) : un trait ou un groupe peut porter une `transform`. Un trait garde les coordonnées de son tracé.
- **Sections placées** (`packages/engine/src/placement.ts`) : chaque section, avec la transformation de son objet et de ses groupes composée, devient une section placée.
  - Son ancrage est exact. Son niveau effectif est `zLevel − T.zLevel`. Elle a son facteur, son angle et son miroir.
  - Le rendu, le choix de ce qu'on dessine, le clic, le rectangle et les boîtes travaillent tous sur les sections placées. La projection, déplacée de `stroke.ts`, combine l'angle de la vue et celui de l'objet.
- **Cadres** : un seul objet transformé sélectionné a un cadre selon ses axes propres (`itemFrame`, un `OrientedRectangle` exact). Sinon, le cadre suit les axes du dessin. `rectangleOnScreen` donne au rendu son centre, sa taille et son angle à l'écran.
- **Format version 3** : `transform` facultatif sur chaque objet ([drawing-format.md](./drawing-format.md)). Les versions 1 et 2 se lisent toujours. Un lecteur de la version 2 dessinerait mal les objets transformés : d'où le changement de version.
- **Éditeur** :
  - `R`+`H` / `R`+`G` : un quart de tour de la sélection, d'un bloc, autour du centre de son cadre. Avec Maj, ou sans sélection, un quart de tour de la vue (demande de Sébastien après essai : sans sélection, `R`+`H` ne faisait rien, comme dans l'ancienne version).
  - `R` + bouton gauche : le pointeur tourne la sélection autour de ce centre, comme la vue. Maj avance par crans de 15° de la rotation faite. Tout le geste est une seule action. `Échap` remet tout en place. La vue ne tourne pas pendant ce geste.
  - `F`+`H` / `F`+`V` : miroir gauche-droite ou haut-bas, tels qu'on les voit à l'écran, autour du centre du cadre.
  - `R` + relâcher `Espace` avec une sélection : chaque objet tourne autour de son propre centre jusqu'à paraître droit à l'écran. Sans sélection, la vue revient droite.
  - Maj+G crée un groupe sans transformation. Maj+B donne à chaque objet libéré la transformation du groupe composée avec la sienne : rien ne bouge.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques ; rendu forcé à la main, panneau caché) :
- `R`+`H` tourne d'un quart de tour sans ouvrir le panneau ; `F`+`H` fait un miroir ;
- `R` + bouton gauche tourne d'environ 30° sans tourner la vue, et un seul `Ctrl+Z` annule le geste ;
- `R` + `Espace` redresse chaque objet ; grouper, tourner puis dégrouper compose les transformations ;
- la sauvegarde automatique est en version 3 avec les transformations ; le cadre d'un objet tourné suit son angle ; aucune erreur.

**Contrôle par mutation** : 32 modifications volontaires, toutes tuées à la fin. Au premier passage, 12 survivaient :
- mon script ne lançait que les tests du moteur pour un fichier du moteur, alors que certains cas n'étaient testés que par l'application : désormais, tous les tests tournent ;
- deux miroirs d'un segment centré donnent le même segment : le test du miroir dans une vue tournée trace un L ;
- le test d'annulation du geste passait aussi sans action enregistrée, puisque `Ctrl+Z` retirait alors le trait ;
- un seul tour en profondeur ne révèle pas un mauvais pivot : il en faut deux (voir plus haut) ;
- il manquait des tests pour le miroir et le facteur dans le rendu, le clic et le rectangle, pour l'ordre de composition avec un groupe, et pour un objet déjà tourné dans un groupe qu'on défait.

**Note** : mes scripts Python d'édition avaient écrit des fins de ligne CRLF dans cinq fichiers (Windows, mode texte). Elles sont remises en LF ; les scripts écrivent maintenant avec `newline=""`.

## Miroir de la vue (2026-11-01)

Décisions dans « La rotation : décisions », paragraphe « Miroir de la vue ».

- **Caméra** (`packages/engine/src/camera.ts`) : un miroir `M`, comme celui d'une transformation. Un décalage `d` du monde apparaît à `R(angle) · M · d · échelle` du milieu de l'écran.
  - Une vue retournée de gauche à droite, le haut toujours en haut, est `R(180) · M` : `uprightAngle` donne cet angle « droit » (0 sans miroir, 180 avec), pour la vue comme pour un objet.
  - `mirrorAt` retourne la vue le long d'une droite de l'écran (90 : gauche-droite, 0 : haut-bas) en gardant exactement le point du monde sous l'ancre, par le même argument que `zoomAt`. Deux fois le même miroir redonnent exactement la même caméra.
  - Le miroir ne touche que le signe d'un petit décalage en pixels : la précision ne change pas, à toute profondeur.
- **Sections, clic, rendu** : la projection d'une section combine la vue et l'objet comme `composeTransforms` (`M · R(a) = R(−a) · M`). Le clic, le choix de ce qu'on dessine et le rendu fabric passent tous par elle.
- **Rectangle** : `screenRectangle` donne le rectangle tiré à l'écran. Dans une vue retournée, ses coordonnées sont `R(−angle) · d`, celles de l'écran au signe de y près. `rectangleOnScreen` tourne le cadre dans l'autre sens.
- **Format** : `view.mirror`, facultatif. Un lecteur plus ancien l'ignore et montre la vue sans miroir, sans perdre d'objet : la version reste 3.
- **Éditeur et page** :
  - `F`+`H` / `F`+`V` sans sélection, ou avec Maj : miroir de la vue autour du milieu de l'écran, avec un message.
  - `F` + relâcher `Espace` : `uprightView` (miroir le long de la droite à angle/2 de l'écran, qui laisse exactement 0°, ou bien un redressement) ; avec une sélection, `uprightSelection`.
  - `R` + relâcher `Espace` vise `uprightAngle` : la correction de l'objet retourné qui finissait à l'envers.
  - Les gestes de la sélection passent de l'écran au monde par `worldTurn` (un tour change de sens dans une vue retournée) et `worldAngle` (la direction du monde qu'on voit à un angle de l'écran).
  - `F` tenu met le trait en pause ; `Rope.mirrored` garde le bout du pinceau sur le dessin. `0` remet aussi la vue sans miroir. Le panneau affiche « mirrored ».
- **Conséquence de la règle « à l'endroit à l'écran »** : un objet tracé dans une vue retournée n'a pas de miroir, donc il paraît retourné pour `F` + `Espace`, qui lui en donne un. `R` + `Espace`, lui, le laisse : son haut est déjà en haut.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques, panneau visible) :
- `F`+`H` sans sélection : le côté du L passe à gauche, le message s'affiche, le panneau ne s'ouvre pas ;
- `R`+Maj+`H` dans une vue retournée : 270° ; `R` + `Espace` : 180°, toujours retournée ; `F` + `Espace` : 0°, sans miroir ;
- avec une sélection : `F`+`H` retourne l'objet, pas la vue ; `F`+Maj+`V` retourne la vue ; `F` + `Espace` met l'objet à l'endroit à l'écran ;
- un trait en pause pendant `F`, puis repris ; la sauvegarde automatique contient `view.mirror`, qui revient après un rechargement ; `0` l'enlève ; aucune erreur.

**Contrôle par mutation** : 36 modifications volontaires, toutes tuées à la fin. Au premier passage, 3 survivaient :
- dans une vue retournée à 180°, `c − ψ` et `ψ − c` donnent la même droite : un test dans une vue retournée et tournée de 30° les sépare ;
- le test de pause tirait la corde vers un pointeur aligné avec le bout du trait, donc au même endroit avec ou sans `Rope.mirrored` : le pointeur est maintenant à côté.

## Étape 3 de la sélection : déplacer, zoomScroll, craneScroll (2026-11-08)

Décisions dans « La sélection : décisions », aux paragraphes « précisé le 2026-11-08 ».

- **Ce qui suit la vue** (`followingView`, `packages/engine/src/transform.ts`) : la transformation qui, composée après celle d'un objet, le laisse tel qu'il était à l'écran quand la vue passe de `avant` à `après`, décalé d'un certain nombre de pixels.
  - C'est une similitude de pivot `avant.center` et de position `après.center + worldOffset(décalage)`.
  - Vue inchangée : exactement un déplacement de `worldOffset(décalage)`, à toute profondeur.
  - Zoom, déplacement de la vue, rotation et miroir passent tous par elle : l'éditeur n'a qu'un seul calcul.
- **Tenir** (`Grab`, `apps/zveceditor/src/editor.ts`) : dès l'appui sur un objet, la sélection est réglée et tenue.
  - À chaque événement, tout est recalculé depuis l'état à l'appui : rien ne s'additionne, donc aucune dérive, même après des centaines de crans.
  - Le geste devient actif au-delà de 4 px, ou dès que la vue change (molette, bouton droit, `R`, `F`+Maj, `0`). Tout le geste est une seule action.
  - Tant qu'une sélection est tenue, rien d'autre ne change les objets : effacer, grouper, annuler, `K`, `Ctrl+O`, `Ctrl+A`, tourner, flèches, `1` + molette sont sans effet.
- **Maj + molette en tenant** : `levels = round(log2(zoom fait depuis l'appui))`. L'échelle de l'objet est celle de l'appui × `2^-levels`, exactement. `sizeOnScreen` retient de combien l'objet a grossi à l'écran, autour du pointeur. Un cran sans Maj garde cette taille.
- **Une suite de petits changements** (`changeSelectedInRun`) : flèches et `1` + molette ne font qu'une action tant que ni la sélection ni les objets n'ont changé autrement. `1` relâché termine la suite.
- **Page** : `1` est lu par sa place (`Digit1`). Avec Maj, certains navigateurs transforment la molette en défilement de côté : `deltaY` vaut 0 et la valeur est dans `deltaX`, que la page prend alors. Le curseur devient une main fermée pendant le déplacement.

**Limite connue** : la composition avec un zoom a pour pivot le centre de la vue. L'erreur vaut environ 1e-16 × la distance en pixels entre ce centre et le pivot de l'objet. C'est négligeable, sauf pour un objet immense dont on a zoomé très loin à l'intérieur et qu'on emporte à la molette (vers 2^50 px et au-delà). Un déplacement simple reste exact.

**Choix par défaut, à faire juger** : `1` + molette ne fait rien tant qu'on tient un objet ; pendant un trait, la molette zoome, même avec `1` tenu.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques passant par `main.ts`) :
- glisser un trait, curseur en main fermée ; flèche (touche empêchée de faire défiler la page) et Maj+flèche ;
- zoomScroll de 5 crans sans bouger le pointeur ; Maj + molette transformée en défilement de côté (`deltaX`), échelle exactement `2^-2` ;
- `R`+Maj+`H` en tenant : l'objet reste sous le pointeur ; `Échap` remet objet, sélection et vue ;
- `Digit1` avec `key: "&"`, comme sur AZERTY : ×1,2, puis ×2 avec Maj, et `Ctrl+Z` annule toute la suite ;
- flèches sans sélection : le dessin part à l'opposé ; aucune erreur.

**Mesure** : pour un trait de 4 000 points, une image pendant le déplacement prend 115 ms, dont 102 ms déjà présentes pour un dessin immobile (le tracé du contour). Traiter un mouvement du pointeur prend 0,1 ms. Le coût vient du dessin, pas du déplacement.

**Contrôle par mutation** : 46 modifications volontaires, toutes tuées à la fin. Au premier passage, 8 survivaient, chacune signalant un cas absent des tests : un déplacement de vue de moins de 4 px, Alt sur un objet déjà sélectionné, l'arrondi du niveau vers 1,73, l'emplacement exact autour du pointeur avec Maj, `Ctrl+A` avec un autre objet présent, un trait tracé au milieu d'une suite de flèches, et `0` en tenant.

## Copier, couper, coller : livraison (2026-11-08)

Décisions dans « Copier, couper, coller : décisions ». Le format ne change pas : ce qui est copié est un dessin ordinaire, avec la vue où on le voyait.

- **Page** : les événements `copy`, `cut` et `paste` du navigateur donnent le presse-papiers sans demander d'autorisation. Le dessin y va en texte, au format `eurekanvas/drawing`. Ce qui n'est pas un dessin donne un message.
- **Éditeur** :
  - `copySelection` donne la sélection dans l'ordre du dessin, ou la partie sortie de ses groupes (`placed`), et retient ce dernier pour `Ctrl+Alt+V`.
  - Le collage passe par `followingView(vue de la copie, vue actuelle)`, la même transformation que pour ce qu'on tient : l'objet garde sa place, sa taille, son angle et son miroir à l'écran.
  - La cascade (`samePlace`, `placement.ts`) compare exactement la première section de chaque objet collé à celles du dessin. Elle cherche des positions de 20 en 20 px, et s'arrête au pire après autant d'essais qu'il y a de sections : chacune ne peut bloquer qu'une position.
  - `pasteIntoGroup` et `insertedIn` (`part.ts`) ajoutent des objets donnés dans le monde à un groupe, à travers l'inverse des transformations de ses parents.
  - `Ctrl+O` sélectionne ce qu'il ajoute.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements `ClipboardEvent` et touches synthétiques passant par `main.ts`) :
- `copy` sans sélection laisse le presse-papiers ; avec une sélection, il reçoit un document `eurekanvas/drawing` ;
- `paste` : à 20 px, puis 40 px en cascade ; deux `Ctrl+Z` les retirent ; un texte quelconque donne « the clipboard holds no drawing » ;
- après un dézoom, la copie est à la même place à l'écran ;
- `Ctrl+Alt+V` : un message sans groupe ; sur une syllabe, la copie arrive juste après elle et devient la partie sélectionnée, en cascade ; `cut` retire une partie, `Ctrl+Z` la remet ; aucune erreur.

**Non vérifié** : le vrai raccourci `Ctrl+C` / `Ctrl+V` du navigateur (mes outils envoient des événements synthétiques, et je n'ai pas voulu écraser le presse-papiers de la machine), et Firefox.

**Contrôle par mutation** : 42 modifications volontaires, toutes tuées à la fin. Au premier passage, une boucle sans fin dans le collage a bloqué les tests : la cascade a maintenant une limite prouvée. Deux survivaient : une section plus courte que l'autre n'était testée que dans un sens, et un collage vide enregistrait une action et vidait la sélection. Les tests les couvrent.

## L'altération : livraison (2026-11-08)

Décisions dans « L'altération : décisions ». Le format ne change pas : les groupes emboîtés et leurs transformations existaient déjà.

- **Une partie** (`packages/engine/src/part.ts`) : un objet dans un groupe, désigné par les indices qui y mènent depuis l'objet du premier niveau.
  - `partOf` la place dans le monde en composant les transformations de ses groupes (`placed`), et donne les groupes autour d'elle (`parents`) et ses sections dans l'objet entier.
  - `replacedPart` remet un objet donné dans le monde à sa place dans les groupes, en composant avec l'inverse de leurs transformations. Sans transformation autour, rien n'est calculé. Avec `null`, la partie est retirée, et les groupes vidés avec elle.
  - `pathAt` trouve le trait du dessus sous un point, à l'intérieur d'un objet.
  - `inverseTransform` (`transform.ts`) défait une similitude : `M · R(−a) = R(a) · M`. Exacte pour les quarts de tour et les puissances de 2.
- **Éditeur** : la sélection reste l'ensemble des objets du premier niveau. Une partie sélectionnée ajoute `_part`, et son objet est alors le seul sélectionné.
  - Tous les gestes passent par `changed` : avec une partie, le changement reçoit l'objet placé dans le monde, exactement comme pour un objet du premier niveau, et le résultat est remis à sa place. Les gestes eux-mêmes n'ont pas changé.
  - Une partie sélectionnée ne survit pas à un `Ctrl+Z` qui remplace son objet : la sélection ne garde que ce qui est encore là.
- **Rendu** : `Scene.parentFrames`, un cadre gris pointillé par groupe parent, dessiné sous le cadre bleu de la partie.

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques passant par `main.ts`) :
- un prénom de 3 syllabes : Alt + clic prend la syllabe (« level 2 of 3 »), le suivant le trait (« level 3 of 3 »), le suivant y reste ; Maj + Alt + clic remonte, jusqu'à l'objet entier ;
- cadres emboîtés : gris pour le prénom, bleu pour la syllabe (capture) ;
- Alt + glisser déplace la syllabe seule, les autres restent identiques, le groupe reste entier ;
- Alt relâché : Maj + flèche, `R`+`H` ; trois `Ctrl+Z` remettent tout ;
- `Suppr` sur un trait ; Ctrl + clic prend l'objet entier ; aucune erreur.

**Contrôle par mutation** : 46 modifications volontaires, toutes tuées à la fin. Au premier passage, une survivait : rien ne distinguait une partie d'un autre objet ayant le même chemin. Un test le couvre maintenant.

## L'épaisseur du pinceau : livraison (2026-11-08)

Décisions dans « L'épaisseur du pinceau : décisions ».

- **Les « bumps »** : Sébastien a vu des bosses dans le freeDrawingZoomScroll après avoir épaissi la brosse. Le code du zoom n'avait pas changé. Un cran change l'épaisseur de 20 à 25 %, et ce saut passait sur un seul segment de quelques pixels : 0,85 px à 3 px (invisible), 3,4 px à 12 px, 8,5 px à 30 px.
- **Éditeur** (`apps/zveceditor/src/editor.ts`) : `brushWidth` remplace la constante `STROKE_WIDTH_PIXELS` (devenue `DEFAULT_BRUSH_WIDTH`). Le moteur et le format ne changent pas.
  - **Un seul calcul** : `inkWidth` est l'épaisseur du bout du trait à l'écran, et `glideLeft` ce qui reste de tracé pour rejoindre la brosse. Un cran de zoom change `inkWidth` (×r : l'encre grossit ou rétrécit à l'écran), un cran de pinceau change la brosse (÷r). Les deux relancent le lissage, et l'épaisseur va en ligne droite vers sa cible. Sur le dessin, les deux gestes donnent exactement la même épaisseur.
  - **La distance suit la brosse** : `max(30, 3 × brosse)`. Un cran change l'épaisseur en proportion : avec une distance fixe de 30 px, le flanc était 20 fois plus raide à 64 px qu'à 3 px (15° contre 0,7°). Avec une distance en proportion, il reste à 1,9° au plus (mesuré à 30, 64 et 128 px). En contrepartie, à 128 px, la transition s'étale sur 384 px de tracé, soit 3 fois la largeur du trait, comme à toute taille.
  - Les pixels sont comptés le long du tracé du pinceau, donc derrière la corde. La main immobile, rien ne change. À 30 px, le plus grand saut par segment tombe de 8,5 px à 0,35 px ; à 3 px, de 0,85 px à 0,10 px.
  - Le « mode dessin » est `²` tenu ou un trait en cours. La molette y règle le pinceau si `B` est tenu, ou après un tap sur `1`.
  - L'élastique retient l'épaisseur à laquelle revenir (`elasticFrom`). Un deuxième tap ne l'oublie pas. Il se termine au relâchement du bouton, ou de `²` sans trait. Perdre le focus pendant un trait ne compte pas comme un tap.
- **Rendu** : `Scene.brushOutline`, un cercle gris de la vraie taille autour du pointeur, tant que `B` ou `²` est tenu sans tracer et que le pointeur est sur le dessin.
- **Page** : message « brush 12 px » à chaque changement ; `settledBrushWidth` est retenue par le navigateur, donc un changement élastique ne s'enregistre pas. Maj+`B` ne se répète plus quand la touche reste tenue.

**À juger** : `B` seul montre le rond, alors que sans `²` la molette zoome (réponses « rond quand `B` ou `²` » et « seulement avec `²` tenu »).

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques passant par `main.ts`) :
- le rond suit la taille (rayon 1,5 px, puis 11,2 px après 9 crans), absent sans touche ;
- `²` + `B` + molette : la vue ne bouge pas, plus épais vers soi (« brush 3.8 px »), maximum 128, atteint en 17 crans depuis 3 px ; valeur retenue et relue après un rechargement ;
- `B` seul : le rond, et la molette zoome ;
- trait aminci en plein tracé et trait élastique : une seule section, effilés sans coupure, l'épaisseur revient au relâchement ;
- zoom à 3 px, zoom à 30, 64 et 128 px et `B` + molette à 30 px, avec les mêmes crans : flancs de 0,6° à 1,9°, sans épaulement (capture) ;
- Maj+`B` en répétition ne dégroupe pas ; aucune erreur.

**Contrôle par mutation** : 46 modifications volontaires, toutes tuées à la fin sauf une, équivalente (`>=` ou `>` à la fin du lissage : même résultat). Au premier passage, d'autres survivaient : une perte de focus pendant un trait aurait lancé l'élastique, un cran nul relançait le lissage, et rien ne fixait le maximum : les tests les couvrent. Une dernière a montré une ligne inutile, retirée.

## Voir un trait à tout niveau de zoom : livraison (2026-11-08)

Décisions dans « Voir un trait à tout niveau de zoom : décisions ». Le format ne change pas.

- **L'idée** : celle d'un pixel parfait. Calculer exactement, ne garder que ce qui touche l'écran, et ne convertir en nombre ordinaire qu'à la fin. Vu de l'intérieur, l'écran ne voit jamais le trait entier. Pour chaque capsule, il est entièrement dehors, entièrement dedans, ou un bord le traverse, et ce bord est une droite ou un arc de grand rayon.
- **Deux routes** (`selectDrawableSections`) : une section qui s'étend à moins de 4 millions de pixels garde le rendu d'avant (`Path` en cache, `projection`), donc le zoom et le tracé courants ne changent pas. Au-delà, elle passe par `farOutline`, qui donne un contour en coordonnées d'écran (`outline`), refait à chaque image.
- **`packages/engine/src/far.ts`** :
  - Une distance signée en flottants, dans les unités locales de la section, décide des deux premiers cas : dehors on passe, dedans de façon certaine la section vaut tout l'écran. La marge est la demi-diagonale de l'écran dans ces unités.
  - Pour un bord, les normales sont en flottants. La distance en pixels du milieu de l'écran au bord, différence de deux nombres immenses, se calcule en dyadiques, puis tient dans un flottant. Les deux tangentes d'une capsule effilée utilisent la racine de `d² − (r₁ − r₂)²`, prise avec assez de bits pour que le résultat soit juste au pixel. Le coût est d'environ un bit par niveau.
  - Un arc de rayon sous 1e7 px s'échantillonne en flottants, là où il peut toucher l'écran. Au-delà, il est droit à l'écran : une seule tangente exacte, dans la direction du milieu de l'écran.
  - Le rectangle de l'écran (+2 px) est coupé par ces demi-plans. Tous les contours tournent dans le même sens : le remplissage non-zero donne l'union, comme `strokeOutline`.
- **`dyadic.ts`** : `magnitude`, `squareRoot` (arrondie vers le bas au nombre de bits demandé) et `quotient` (le quotient de deux dyadiques, en flottant, quelles que soient leurs tailles).
- **`placement.ts`** : `sectionExtent` (venu de `render.ts`, avec l'épaisseur minimale), `sectionScale` et `backgroundWidth` (le plus petit côté de la fenêtre, en unités locales).
- **Fonds** :
  - `DrawableSection.background` dit qu'une section dessinée a de l'encre au moins aussi épaisse que `backgroundWidth`.
  - `itemsAt` ignore cette encre, segment par segment : sur un trait tracé en zoomant, la partie fine reste prenable.
  - `itemsInRectangle` reçoit `BackgroundView` : une section entièrement fond ne compte pas, et l'encre trop épaisse d'une section mixte non plus.
  - `isBackground` (toutes les sections sont des fonds) écarte l'objet de `Ctrl+A`.
- **Cadre** : `backgroundFrameFor` (`fabric-renderer.ts`), un `Path` de bandes hachurées gardé tant que la fenêtre garde sa taille, dessiné au-dessus du reste.

**À savoir** : zoomer autour du pointeur multiplie par 2 à chaque niveau l'écart entre le pointeur et un bord. Un écart d'un demi-pixel vaut 500 000 px à 20 niveaux. On se retrouve donc vite tout dedans (écran noir, cadre) ou tout dehors (écran blanc). Le bord reste juste, c'est la visée qui ne peut pas suivre.

**Vérifié dans le navigateur** (Chromium du panneau Browser, pixels lus dans le canvas) :
- un trait de 3 px, la vue posée en position exacte 100 px sous son bord bas, à 20, 60, 100, 300 et 1000 niveaux : dernier pixel noir à y = 283, premier blanc à 284, comme calculé ;
- son bout rond, 50 px à droite du milieu de l'écran, aux mêmes niveaux : dernier noir à x = 561, premier blanc à 562 ;
- le zoom à la molette jusqu'à 1000 niveaux, aucune erreur ;
- le cadre (3 px, fenêtre de 768 px de haut, donc une échelle de 256) : absent aux niveaux 5, 7 × 1,99 et 8 × 0,99, présent à 8 × 1 et 9, sur les quatre côtés, et absent au niveau 0 ;
- au niveau 9, ni le clic, ni le rectangle, ni `Ctrl+A` ne prennent le trait ; au niveau 5, un clic le prend ;
- le temps d'une image avec 300 traits de 80 points dont le bord traverse l'écran : 14 à 25 ms de 13 à 1000 niveaux, contre 38 ms au niveau 0 par la route habituelle.

**Contrôle par mutation** : 70 modifications volontaires, 68 tuées. Les 2 qui survivent sont équivalentes : le rejet par la boîte de la section et le saut des capsules lointaines ne font que gagner du temps, le résultat est le même sans eux. Au premier passage, 22 survivaient. Certaines ont montré du code inutile, retiré : l'échantillonnage grossier des arcs, la condition sur l'écart de niveaux dans le choix de la route, deux tests dans `sectionTouches`, et les cas particuliers d'une division par zéro. Les autres ont montré des trous dans les tests : un objet transformé loin de son ancre, un disque contenu dans l'autre, les deux bouts d'une capsule effilée, une racine irrationnelle, le milieu d'une tangente, un arc doux, un coin d'écran, et l'échelle de l'objet pour un fond.

## La couleur : livraison (2026-11-15)

Décisions dans « La couleur : décisions ».

- **Format** (`drawing.ts`, `docs/drawing-format.md`) : `Ink { color, opacity }` sur un trait (`color` en `#rrggbb` ou `transparent`, `opacity` de 0 à 1), `background` dans l'enveloppe. Les deux sont facultatifs et la version reste 3 : un lecteur plus ancien dessine en noir sur blanc, sans rien déplacer. Un trait noir et opaque n'écrit pas d'encre.
- **Moteur** :
  - `placement.ts` : chaque section placée porte l'encre de son trait et son `owner`, ce qui tient lieu de son trait (les sections d'un trait le partagent). `placedAlone` garde la même section placée tant que l'encre et le trait ne changent pas. `localPointOf`, venu de `far.ts`, donne un point du monde dans les unités locales d'une section.
  - `hit.ts` : `inkAt`, l'encre dessinée sous un point, fond compris. Elle suit ce que `selectDrawableSections` dessine : un bord vu de très profond est là où le contour coupé à l'écran le met. Un premier essai en flottants se trompait de bord au-delà d'une cinquantaine de niveaux.
  - `render.ts` : `Scene.background`, et la pastille (`brushOutline.ink`).
- **Rendu** (`fabric-renderer.ts`) :
  - chaque trait avec son encre, la page de la couleur de la scène ;
  - un trait translucide de plusieurs sections est dessiné sur un calque (`Layer` : une toile hors écran de la taille de la page, partagée par les calques d'une image), opaque, puis posé avec son opacité : aucune jonction ne fonce. Un trait d'une seule section se dessine directement avec son opacité, puisque ses contours sont remplis ensemble ;
  - le liseré : un calque où l'encre sélectionnée est élargie de 2 px de chaque côté, puis découpée, posé sous le premier trait sélectionné. Il reste donc juste sous une encre translucide.
- **Éditeur** :
  - `ink.ts` : les listes, `turnedHue`, `lighter`, `moreOpaque`. La luminosité repart du dixième le plus proche quand seul l'arrondi à 8 bits l'en écarte : sans ça, 10 crans vers le haut puis 10 vers le bas laissaient `#040404` au lieu du noir.
  - `editor.ts` : `setInkKeyHeld`, `inkWheel`, `cutStroke`, `pickInk`, `background`. La molette suit d'abord une touche de l'encre, avant l'épaisseur et le zoom. Une coupe finit le trait au bout du pinceau et en commence un autre au même point, dans la même tenue de `²`. Rien ne change la sélection pendant que le bouton la tient.
  - `main.ts` : `C`, `X`, `V` et la touche à gauche de `X` lues par leur place ; la pipette au relâchement de `C` si rien d'autre n'a eu lieu pendant l'appui ; `F.V` reste le miroir ; l'encre retenue (`zveceditor.ink`).

**Vérifié dans le navigateur** (Chromium du panneau Browser, événements synthétiques, pixels lus dans le canvas) :
- `C.scroll` deux crans vers soi : violet, message « ink purple, 100% », retenu par le navigateur ; la vue ne bouge pas ;
- un trait violet et un rouge à leur couleur exacte, la page blanche autour ;
- la pipette sur le trait violet ; `C` puis `Ctrl` ne prend rien ;
- un trait noir à 50 % tracé en zoomant, 7 sections : un seul gris (127) d'un bout à l'autre ;
- un trait bleu opaque et un rouge à 50 %, sélectionnés : 2 px de liseré, l'encre intacte dessous ;
- `B.C.scroll` : page noire ; un trait blanc dessus, et le cadre hachuré lisible quand il devient un fond ;
- `F.V` miroite toujours la vue ; la pastille suit le pointeur ;
- le temps d'une image avec 300 traits de 80 points qui traversent l'écran : 25 ms opaques, 24 ms translucides d'une section, 129 ms translucides de deux sections chacun ;
- aucune erreur.

**À savoir** : chaque trait translucide de plusieurs sections coûte un calque à chaque image. 300 grands traits de ce genre à l'écran font 129 ms par image.

**Contrôle par mutation** : 72 modifications volontaires, 71 tuées. Celle qui survit est équivalente : la borne basse de la luminosité, puisqu'une luminosité négative donne déjà du noir quand les canaux sont bornés. Au premier passage, 12 survivaient : une couleur sans ancres (`#ff00001`), un même trait recopié, un fond assez proche pour être dessiné tel quel, un point sur le bord, une luminosité loin d'un dixième, un noir translucide, un groupe sélectionné, deux touches de l'encre tenues ensemble, l'encre changée sans les touches pendant un trait, et le tour de la liste des pages. Les tests les couvrent maintenant. Le rendu n'a pas de tests unitaires : il est vérifié dans le navigateur.

**Précisions du 2026-11-15** (deux encres, la preview, le survol, `C.rmb^`) :
- `editor.ts` : `generalInk` à côté de `ink` (le pinceau), chacune avec sa place dans la liste ; `inkChange` dit ce qu'un cran fait à une encre. `pageFirst` retient que `B` était tenu au premier appui d'une touche de l'encre : c'est ce qui fait que `B.C.scroll` règle la page et pas `C.B.scroll`. Sans sélection, `changeObjectInRun` change l'objet sous le pointeur, une suite de crans sur le même objet étant une action. `paint` est `C.rmb^`. `pickInk` dit quelle encre a pris la couleur.
- `render.ts` : `Scene.brush` (le disque du pinceau) et `Scene.swatch` (la pastille, à 20 px à droite et en dessous du pointeur), à la place de `brushOutline`.
- `fabric-renderer.ts` : deux disques de l'encre, avec un contour gris de 1 px.
- `main.ts` : un bouton pressé pendant que `C` est tenu empêche aussi la pipette ; les messages « brush ink », « ink » et « page » ; l'encre générale retenue (`zveceditor.generalInk`).

**Vérifié dans le navigateur** (événements synthétiques passant par `main.ts`, pixels lus) :
- en mode dessin, le disque noir de 20 px autour du pointeur et la pastille à côté ; `².C.scroll` vers l'écran quatre crans : rouge, message « brush ink: red, 100% » ; après `C^`, le disque et la pastille restent rouges ;
- hors mode dessin, rien sans touche ; avec `C`, la pastille de l'encre générale ;
- `C.scroll↓` au-dessus d'un trait noir, sans sélection : le trait devient orange, rien n'est sélectionné, la vue ne zoome pas, le pinceau reste noir ;
- `C.rmb^` sur ce trait avec une encre générale rouge : le trait devient rouge, la vue ne bouge pas ; sur la page vide, la page devient rouge ;
- `B.C^` ne prend rien ; `C^` prend pour l'encre générale (« ink: white, 100% » sur la page blanche), `².C^` pour le pinceau ;
- aucune erreur.

**Contrôle par mutation**, refait sur tout le code de la couleur : 98 modifications volontaires, 97 tuées ; la survivante est la même borne équivalente. Au premier passage, 10 survivaient. Deux conditions étaient inutiles et ont été retirées. Une a montré un vrai défaut : `B.C^` aurait pris la couleur, parce que la page disait `C` relâché avant de demander la pipette ; elle la demande maintenant avant. Les autres étaient des trous dans les tests : les deux encres chacune à sa place dans la liste, `C.B.X.scroll`, `B.C.W.C^.scroll`, `V.rmb`, `C.mmb`, le pointeur sorti pendant `C.rmb`, une touche relâchée pendant qu'une autre reste tenue.

## Le dégradé d'encre : livraison (2026-11-22)

Décisions dans « La couleur : décisions » (« En traçant, l'encre glisse »).

- **Modèle et format** : `PlacedStroke.inks`, l'encre de chaque point de chaque section, seulement quand elle change le long du trait ; `ink` reste celle du premier point. Dans le format, `inks` est la liste des changements `[section, point, couleur, opacité]` le long du trait, lue strictement (rangée, dans les bornes). Le document `eurekanvas/stroke` ne change pas. `withPointInks` revient à une encre unie quand toutes sont pareilles ; `mixInks` mélange deux encres (rouge, vert, bleu et opacité en ligne droite ; un bout transparent prend la couleur de l'autre, sans opacité).
- **Recorder** : `addPoint` dit ce qu'il a fait (`ignored`, `added`, `newSection`), pour que l'éditeur garde une encre par point, la jonction d'une nouvelle section reprenant l'encre du point d'avant. Il reste de la géométrie.
- **Éditeur** : `startInkGlide` et `glidedStrokeInk`, sur le modèle de l'épaisseur ; `record` note l'encre de chaque point ; la coupe a disparu. `reinked` change chaque point d'un dégradé.
- **Moteur** : `farPieces` coupe le contour lointain capsule par capsule ; `farAxis` donne l'axe d'une capsule près de l'écran, et où le milieu de l'écran est le long d'elle, exactement, pour un dégradé en petits nombres à toute profondeur. `inkAt` mélange les encres de la capsule touchée.
- **Rendu** : un trait à dégradé est fait de morceaux, chaque suite de points de même encre d'une seule forme, chaque capsule entre deux encres avec un dégradé linéaire le long de son axe. Trois façons de les poser :
  - opaque partout : directement sur la page, chaque morceau sur le précédent ;
  - la même opacité partout : opaques sur un calque, posé avec cette opacité ;
  - une opacité qui change : deux calques opaques, ce que la page garde (gris `1 − a` sur blanc, posé en « multiply ») et ce que l'encre ajoute (`couleur × a` sur noir, posé en « lighter ») : `page × (1 − a) + couleur × a`. Les morceaux se remplacent l'un l'autre au lieu d'additionner leur opacité, et les bords se mélangent bien.
  - Un premier essai dessinait chaque morceau avec « copy » dans sa forme : à l'intérieur, l'opacité ne s'additionnait pas, mais au bord de chaque morceau les pixels perdaient de l'opacité, d'où des coutures plus claires et un dégradé de couleur à 89 %. Abandonné.
  - Chaque capsule entre deux encres est posée deux fois : d'abord entière, son dégradé prolongé au-delà de ses points (ses bouts arrondis ont l'encre de leur point), puis son corps seul, le trapèze entre ses deux points, par-dessus. Sans ça, avec une brosse épaisse, le bout arrondi de chaque capsule recouvrait le dégradé de la précédente : un escalier (à 20 px, des points tous les 10 px et un rayon de 10 px). Le trapèze est toujours dans la capsule ; de loin, le morceau coupé à l'écran est recoupé en flottants entre les deux droites. Une découpe (`clip`) du canvas faisait la même chose, mais plus lentement.
  - Les formes des morceaux et leurs dégradés sont gardés d'une image à l'autre.

**Vérifié dans le navigateur** (événements synthétiques passant par `main.ts`, pixels lus) :
- `².lmb.C.scroll` avec une brosse de 20 px : du noir à l'orange sur 60 px, régulier, le bleu à 0 partout ;
- `².lmb.C.scroll` et `².lmb.V.scroll` ensemble, brosse de 20 px : noir à x = 300 (le point du cran), l'encre exacte du point suivant à x = 310, entre les deux à x = 305, aucun pas en arrière au milieu du trait comme près de son bord, et l'orange à 50 % sur blanc (`255,211,128`) au bout du glissement ;
- un glissement de couleur dans un angle droit : aucun trou dans le coude ;
- `².lmb.V.scroll` cinq crans, puis un zoom d'un niveau pendant le glissement (deux sections) : de 100 % à 50 % sans aucun creux, au milieu du trait comme à côté, puis un gris uniforme (128) ;
- à 24 niveaux de profondeur, au milieu d'un glissement vers le violet : tout l'écran a la couleur exacte du point visé (`#400040`) ; au milieu d'un glissement vers l'orange à 50 % : `160,126,64`, l'orange à 75 % sur blanc ;
- le temps d'une image, 100 traits de 80 points qui traversent l'écran : une encre, 8 ms ; deux glissements de couleur opaques chacun, 8 ms. Avec un calque, les mesures varient beaucoup d'un appel à l'autre, le panneau Browser étant caché : deux glissements de couleur à 50 %, 12 à 26 ms ; un glissement d'opacité et un de couleur, 20 à 120 ms. Pire cas, l'encre changeant à chaque point de chaque trait : 110 ms opaques, 265 à 313 ms quand l'opacité change. À juger à la main ;
- aucune erreur.

**Contrôle par mutation** : 67 modifications volontaires, toutes tuées. Au premier passage, 14 survivaient. Certaines ont montré du code inutile, retiré : une garde à l'écriture, les indices négatifs (l'ordre des changements les refuse déjà), la borne de section (celle du point la couvre), un cas de section d'un seul point, une branche du glissement et sa remise à zéro au début d'un trait. Les autres étaient des trous dans les tests : `inks` sans couleur, une entrée de 5 éléments, l'axe d'une capsule en diagonale, une capsule épaisse à côté d'une fine, un dégradé qui redevient noir et opaque, une brosse de 20 px, l'encre changée sans glissement avant le premier déplacement, un point que les flottants ne distinguent pas du précédent (à un million de pixels du début du trait), deux traits à la suite. Le rendu n'a pas de tests unitaires : il est vérifié dans le navigateur.

**Pas vérifié** : Firefox, à essayer à la main (la pose en « multiply » et « lighter »).

## `C.scroll` plus doux et `W` qui garde la couleur : livraison (2026-11-22)

Décisions dans « La couleur : décisions » (« `C.scroll` en traçant glisse plus longtemps », « `W` garde la couleur de base »).

- **`ink.ts`** : `inkGap(a, b)`, l'écart de deux encres de 0 à 1 ; `Tint` (teinte et saturation) et `tintOf` ; `lighter` et `turnedHue` prennent une teinte gardée.
- **Éditeur** : `COLOR_GLIDE_STRETCH = 8` ; `startInkGlide(stretch)`, avec `colorGlideStretch()` pour `C` et la pipette, mesuré depuis l'encre du bout du trait. Chaque touche de l'encre est une étape `(encre, teinte) → (encre, teinte)` : `W` et `V` gardent la teinte, `C` et `X` prennent celle de la nouvelle couleur. Le pinceau, l'encre générale et la page ont chacun leur teinte ; les traits changés gardent la leur dans une `WeakMap` (une par trait d'une encre, une par point d'un dégradé, même quand tous ses points sont devenus blancs). `C.rmb^` donne aussi la teinte de l'encre générale.
- **Stockage** : l'encre gardée par le navigateur s'écrit `{"color":"#ffffff","opacity":1,"hue":0,"saturation":1}` ; `parseStoredTint` la relit, et une encre gardée avant n'a pas de teinte : elle prend celle de sa couleur.

**Vérifié dans le navigateur** (événements synthétiques, pixels lus) :
- page noire, `².lmb.C.scroll` du noir au blanc : le rouge monte d'environ 21 par 20 px, régulier, sur environ 240 px. Le glissement commence au bout du trait, en retard sur le pointeur à cause de la corde ;
- `².W.scroll` du rouge jusqu'au blanc (6 crans), puis 5 crans dans l'autre sens : « brush ink: red, 100% » ;
- la même chose avec un rechargement de la page au blanc : de retour au rouge ;
- aucune erreur.

**Contrôle par mutation** : 56 modifications volontaires, 55 tuées. Au premier passage, 10 survivaient, toutes des trous dans les tests : l'écart avec une encre transparente d'un côté, le glissement de `C` depuis une autre encre que le noir, `V` qui garde la teinte, la teinte de la page après `B.C.scroll` et `B.X.scroll`, `C.rmb^` qui la donne à l'objet, la pipette de l'encre générale, un trait rendu blanc d'un seul cran, une saturation enregistrée qui n'est pas un nombre. La survivante est équivalente : `typeof hue === "number"`, que `Number.isFinite` couvre, ne sert qu'au typage.

**Pas vérifié** : à la main.

## Des intervalles de couleur unie : livraison (2026-11-22)

Décisions dans « La couleur : décisions » (« Des intervalles de couleur unie »). Le format ne change pas ; sa spécification dit maintenant comment dessiner `inks` (chaque partie de l'encre de son second point, par-dessus les précédentes).

- **Rendu** : `piecesOf` donne, pour chaque suite d'intervalles de même encre, une seule forme de cette encre, dans l'ordre du trait. Les trois façons de poser les morceaux restent (directement, un calque, deux calques « multiply » et « lighter ») : les morceaux se remplacent l'un l'autre, sans additionner leur opacité. Retirés : les dégradés linéaires et leur mémoire, la pose en deux temps (capsules entières, puis leurs corps), la découpe des corps vus de loin, et `farAxis` dans le moteur.
- **Vu de loin** : `farPieces` gardait, quand tout l'écran est dans une capsule, la première qui le contient ; il garde maintenant la dernière, posée par-dessus. De loin, l'écran avait la couleur d'un intervalle plus ancien que celui qu'on voit de près.
- **Pipette** : `inkAt` prend l'encre du dernier intervalle qui couvre le point, celle qu'on voit, ou celle du plus proche quand le bord le laisse juste dehors.

**Vérifié dans le navigateur** (événements synthétiques, pixels lus) :
- brosse de 35 px, `².lmb.C.scroll` du noir à l'orange : des marches de 4 niveaux tous les 9 à 10 px, unies, leur limite en arc (plus tôt au bord du trait qu'au milieu) ;
- même brosse, `².lmb.V.scroll` de 100 % à 50 % : des marches d'environ 12 niveaux, sans aucun recouvrement plus foncé, puis un gris uniforme (128) ;
- zoomé de 130 crans au milieu du glissement : tout l'écran a la couleur vue de près (`113,77,0`), après la correction de `farPieces` ;
- aucune erreur.

**Contrôle par mutation** (lignes changées du moteur) : 6 modifications, 5 tuées. La survivante retire le repli de la pipette sur l'intervalle le plus proche : il ne sert qu'à la limite des arrondis, quand le point visé est compté dans le trait mais juste hors de chaque capsule. Gardé par prudence, pas testé. Le rendu n'a pas de tests unitaires.

**Pas vérifié** : à la main, ni dans Firefox.

**Puis la limite droite, essayée et abandonnée** (le même jour, à sa demande ; il a préféré les tampons) :
- **Rendu** : chaque suite d'intervalles de même encre est posée entière, puis, par-dessus toutes, les corps de ses intervalles (les trapèzes entre deux points, en une seule forme par suite). Vu de loin, chaque capsule coupée à l'écran a aussi son corps, `FarPiece.body`.
- **Moteur** : `bodyPlanes`, les deux demi-plans en travers de l'axe d'une capsule à ses deux points, calculés exactement comme les bords de la capsule : la limite reste à la même place à toute profondeur. `farPieces` garde toutes les capsules qui touchent l'écran, dans l'ordre (le corps d'une capsule plus ancienne peut passer sur une capsule qui couvre tout l'écran) ; `FarPiece.whole` dit qu'une capsule couvre tout l'écran, et `farOutline` n'en rend alors qu'un polygone.
- **Pipette** : l'encre du dernier corps qui couvre le point ; sinon, à un bout rond, celle de la dernière capsule qui le couvre ; sinon, de la plus proche.
- **Vérifié dans le navigateur** : brosse de 35 px, les limites tombent au même x au milieu du trait et près de son bord ; le glissement d'opacité n'a aucun recouvrement plus foncé (au plus un pixel d'antialiasing de 2 niveaux sur une limite) ; de près puis à 130 crans de profondeur au même endroit, la même couleur ; à 140 crans, sur une limite rattrapée pas à pas, une droite verticale à la même place en haut, au milieu et en bas de l'écran, la bonne couleur de chaque côté ; aucune erreur.
- **Contrôle par mutation** : 15 modifications des lignes changées du moteur, toutes tuées (le repli de la pipette sur la capsule la plus proche aussi, grâce au test du bout rond).

**Retour au dégradé** (le même jour) : en traçant un arc noir uni et un arc qui glisse vers l'orange de la même façon, les bords extérieur et intérieur sont au même rayon au demi-pixel près : le contour n'avait pas changé, seules les marches de couleur donnaient l'aspect bosselé. Le code est revenu exactement au rendu de « Le dégradé d'encre : livraison » (capsules entières, dégradé prolongé, puis leurs corps ; `farAxis` ; `inkAt` qui mélange) ; le glissement plus long de `C` et la mémoire de `W` restent. Les 67 mutations du dégradé ont été relancées : 62 tuées, les 5 autres visaient des lignes de l'éditeur réécrites depuis (couvertes par les mutations de la mémoire de `W`). En fait, ce qu'il voyait « bumpy » venait du stylo brut (`S`), pas de la couleur.

**Les coutures entre les corps** (le même jour, d'après sa capture : de fines lignes plus orange en travers d'un trait épais qui glisse du jaune vers l'orange) : là où deux corps se touchent, chacun ne couvre qu'une partie des pixels de leur bord commun (l'antialiasing), et ce qui est dessous transparaît : avec une brosse épaisse, le bout rond d'une capsule plus loin dans le glissement, d'une encre plus avancée. Chaque corps déborde maintenant d'environ un pixel (`BODY_OVERLAP`) sur ses voisins, le long de son axe, là où les dégradés se rejoignent ; pas aux bouts d'une section, où il dépasserait de l'encre. De près, le pixel est pris en puissances de deux des unités de la section, pour garder les formes pendant un zoom ; de loin, il est ajouté à la bande coupée en flottants.
- **Vérifié dans le navigateur** : brosse de 107 px, du jaune en tournant la teinte tous les 5 points, le long de 6 droites parallèles au trait : avant, 250 pics de plus de 3 niveaux (jusqu'à 8,5) sur 6 222 mesures ; après, aucun (au plus 1,5), opaque comme à 50 %. Vu à 130 crans de profondeur : uni, sans erreur.
- **Les rayons dans les virages** (déjà là avant, réglés ensuite à sa demande) : dans un virage serré, avec une brosse épaisse et une encre qui change vite, le coin extérieur montrait des rayons. Aucun corps ne couvre ce coin : on y voyait les bouts ronds des capsules suivantes, chacun de son encre. À chaque point entre deux capsules dont l'une change d'encre, le coin est maintenant posé de l'encre du point, entre les deux corps, dans l'ordre du trait : le secteur de son disque entre les droites en travers des deux capsules, chacune décalée d'environ un pixel dans son corps (`cornerShape`). L'encre du point est aussi celle des bouts des deux corps qui l'encadrent : pas de couture. De loin, le même coin est le bout rond de la capsule suivante, coupé en flottants derrière la droite en travers d'elle et au-delà de celle en travers de la précédente.
- **Vérifié dans le navigateur** : un V de 107 px de brosse, la teinte tournant tous les 4 points, mesuré à 8, 16, 24 et 32 px à l'intérieur du bord extérieur : avant, 80 pics (jusqu'à 11 niveaux) sur 948 mesures ; après, aucun (au plus 1,5), opaque comme à 50 %. Le trait droit de la capture reste sans couture. Zoomé dans le coin jusqu'à voir le bord du trait de loin : un dégradé régulier, sans erreur. Le temps d'une image n'a pas été mesuré : un coin ajoute une forme par point dans les traits qui changent d'encre.
- **Reste** : sur le côté intérieur d'un V, les deux branches se recouvrent : on voit la limite où la seconde passe sur la première, comme avec un vrai pinceau.

## Critères de réussite du tronçon

- `packages/engine` : tests Vitest qui passent. En particulier :
  - aller-retour écran ↔ monde à de grandes profondeurs (par exemple ±1000 niveaux de zoom) sans dérive ;
  - un trait tracé en changeant de zoom garde la même forme quand on le regarde à l'échelle de départ ;
  - les sections successives partagent exactement leur point de jonction ;
  - un point tracé à un niveau profond ne se « téléporte » pas quand on dézoome.
- `apps/zveceditor` : une page dans le navigateur où l'on trace en zoomant (molette pendant que le bouton est enfoncé), sans artefact visible, jusqu'à au moins 200 niveaux de profondeur. **Fait pour 130 niveaux** (voir les résultats) ; 200 niveaux n'ont pas été essayés.
- Un document de mesure simple : nombre de points et de sections par trait, et temps d'une image, pour savoir si les décisions 2 et 3 tiennent. **Fait** pour les points, les sections et le temps de traitement des événements ; le temps d'une image dans un navigateur n'a pas été mesuré.

## Hors périmètre de ce tronçon

Objets et slots, maths, défis, sauvegarde, sélection, pixels parfaits (zpixeleditor), serveur et déploiement.

## Les poignées : décisions (2026-12-06)

Sébastien voulait des poignées pour tourner les objets, comme fabric ou paint.net. La sélection avait été décidée « sans poignées » le 2026-10-25 ; la rotation passait par `R.lmb`, l'échelle par `1.scroll`.

**Décisions de Sébastien** :
- **Rotation et coins** : une rotation, et l'échelle par les coins, sans déformer (les objets gardent des similitudes : pas d'étirement dans un seul sens, qui demanderait des transformations affines partout).
- **Rotation juste hors des coins**, comme paint.net, et **autour du centre du cadre**, pour la rotation comme pour l'échelle.
- **Les repères ne s'affichent qu'avec une touche tenue**, fidèle à « plus de menus » : `R` tenu montre la croix du centre et une flèche courbe hors de chaque coin ; ce n'est qu'un repère, `R.lmb` tourne toujours où l'on clique, et l'angle s'affiche pendant qu'on tourne (« 37.5° »).
- **Tout ce que faisait `1` passe sur `S`** : `S.scroll` change l'échelle de la sélection (`Maj` : par 2), `S` tapé en traçant change l'épaisseur pour ce trait seulement. `S` tenu montre des carrés sur les coins et la croix ; **`S.lmb` partout**, comme `R.lmb` : l'échelle suit la distance du pointeur au centre (deux fois plus loin, deux fois plus grand), `Maj` par puissances de 2, le facteur affiché (« ×1.5 »).
- **`P` change de stylo** (brut, corde fixe, corde-vitesse), au lieu de `S`. **`1` est libre.**
- **`F` tenu montre des doubles flèches** : ↔ hors des côtés gauche et droit, ↕ au-dessus et au-dessous ; `F.lmb` sur l'une retourne la sélection autour du centre.

**Mes choix, à juger** :
- les repères suivent le cadre tel qu'on le voit : celui d'un objet tourné seul, sinon les axes du dessin ; `F.lmb` sur une double flèche retourne selon les axes du cadre (un objet tourné de 30° se retourne sur ses propres axes, son cadre ne bouge pas), alors que `F.H` et `F.V` retournent selon l'écran ;
- en bleu, la couleur de la sélection, sur un trait blanc plus large, pour se voir sur une page sombre ; les flèches de `R` à 12 px des coins, le long de la diagonale, sur le cercle autour du centre ; celles de `F` à 16 px des côtés, prises à 12 px ;
- avec plusieurs touches tenues : les repères de `R`, sinon de `S`, sinon de `F` ; aucun en mode dessin ;
- `S.lmb` sans sélection ne fait rien, pas même sélectionner ; pressé trop près du centre (8 px), la distance compte depuis l'endroit où le pointeur en sort ; un geste sans changement n'est pas une action ; `Échap` remet tout ;
- `F.lmb` loin des flèches est un clic ordinaire.

**Précisé ensuite** (le même jour) : avec une sélection, `R.move` ne fait plus tourner la vue ; `R` tenu ne montre que les repères, et seul `R.lmb` tourne la sélection. Sans sélection, `R.move` tourne la vue comme avant ; pour tourner la vue avec une sélection, on désélectionne d'abord (son choix, plutôt que `R.Maj.move`). Une exception, à sa demande : en portant un objet (bouton gauche tenu dessus), `R.move` tourne encore la vue autour de lui, qui reste à l'écran et se retrouve tourné dans le dessin.

## Les poignées : livraison (2026-12-06)

Décisions dans « Les poignées : décisions ».

- **Moteur** : `Scene.handles` (`SelectionHandles` : sorte, centre, angle à l'écran, positions des repères) et `SELECTION_FRAME_PADDING` (4 px), partagé par l'éditeur et le rendu.
- **Éditeur** : `handles` calcule les repères à partir du cadre à l'écran ; `scalingSelection` sur le modèle de `turningSelection` (depuis les objets du début, une seule action, `Échap`) ; `mirrorHandleAt` et `mirrorSelectionAlongFrame` ; `selectionGesture` pour le message. Les côtés d'un `OrientedRectangle` suivent des axes tournés de `-angle` : la droite du miroir est à `-angle + 90°` (une première version, à `+angle`, retournait mal un objet tourné : le test l'a montré).
- **Page** : `S` lu par sa place (`KeyS`) comme l'était `1` ; `P` pour le stylo ; `R`, `S`, `F` redessinent à l'appui et au relâchement ; le message suit le geste ; l'aide est à jour.
- **Rendu** : `handleMarks` fait les traits (croix, flèches courbes en arc autour du centre, doubles flèches, pointes) et les carrés ; trois `Path` (un trait blanc de 4 px, le trait bleu de 1,5 px, les carrés blancs bordés de bleu).

**Vérifié** :
- **Tests** : 15 nouveaux (`editor-handles.test.ts`) : les repères de chaque touche et leur ordre, ceux d'un objet tourné d'un quart de tour, `S.lmb` libre, par puissances de 2, depuis le centre, `Échap`, sans changement, sans sélection, la molette ; l'angle affiché, par crans avec `Maj` ; `F.lmb` sur chaque flèche comme `F.H` / `F.V`, sur un objet tourné, et loin des flèches.
- **Contrôle par mutation** : 27 modifications ; au premier passage, 9 survivaient : 3 lignes inutiles retirées (une garde, un test de sélection vide, un `return`), 5 trous dans les tests bouchés, et une survivante équivalente (la sorte des repères vérifiée par `mirrorHandleAt`, déjà garantie par l'ordre des gestes : `R` et `S` passent avant).
- **Navigateur** (événements synthétiques) : les trois repères autour d'une sélection, ceux de `F` sur un objet tourné ; `F.lmb` sur ↔ retourne de gauche à droite ; `S.lmb` donne « ×1.5 » puis « ×2 » avec `Maj` ; `R.lmb` affiche l'angle ; aucune erreur.
- **Pas vérifié** : à la main.

## Les finitions de l'exploration (2026-12-06)

Après l'exploration en dessinant (`docs/exploration-2026-12-06.md`), Sébastien a choisi ces finitions :

- **Maj + glisser trace toujours un rectangle**, comme Inkscape, même en partant d'un objet : rien n'est pris ni porté à l'appui, et le rectangle ajoute ce qu'il prend à la sélection. Maj + clic sans bouger ajoute ou retire l'objet (Ctrl en plus : celui du dessous), comme avant ; avec une partie de groupe sélectionnée, l'objet entier revient. Avant, Maj + appui ajoutait l'objet dès l'appui et glisser déplaçait tout : il n'y avait aucun moyen de commencer un rectangle sur un objet dans un dessin chargé. Sébastien avait oublié s'il y avait une touche pour ça ; il n'y en avait pas.
- **La bande des fonds** ne s'affiche plus quand seule la boîte d'un trait épais touche l'écran : de près, un fond doit aussi avoir son encre à l'écran (`farOutline` non vide), comme de loin. Le centre vide d'un anneau épais n'en montre plus.
- **`P` dit le stylo** (« pen: raw »), comme `[` et `]` ; **le miroir est dit**, par `F.H`, `F.V` et `F.lmb` (« mirrored from left to right ») ; **les doubles flèches de `F`** sont plus grandes (24 px au lieu de 16, à 20 px du cadre, prises à 16 px).
- **Le vert et le violet de la liste** passent à `#00cc00` et `#cc00cc` (40 % de luminosité au lieu de 25 %) : trois crans de `W` ne les mènent plus au noir.
- **`Maj` + molette, rien n'étant porté, zoome la vue par 2 exactement** : un cran avant puis un cran arrière reviennent exactement à la même caméra. Avec un objet porté, `Maj` garde son rôle (l'objet par puissances de 2).

**Pour plus tard**, son idée : enregistrer la couleur de la page comme un rectangle conteneur au `zIndex` le plus profond, à voir avec le chantier du `zIndex`. Aujourd'hui, `Ctrl+O` ajoute les objets d'un fichier sans changer la couleur de la page, qui est pourtant enregistrée dans le fichier.

**Vérifié** : 567 tests (dont un anneau épais vu du centre, `Maj` + glisser depuis un trait, `Ctrl` + `Maj`, le retour à l'objet entier, le miroir dit une fois, `Maj.scroll` aller-retour exact) ; 13 mutations, toutes tuées (une survivait avant le test du retour à l'objet entier) ; dans le navigateur, `P` dit le stylo, `Maj` + glisser depuis un trait sélectionne deux traits sans rien déplacer, les flèches agrandies, « mirrored from left to right », deux crans de `Maj.scroll` agrandissent la vue de 4 ; aucune erreur.

## Le pivot et le zoom animé (2026-12-06)

Deux gênes de l'exploration, choisies par Sébastien (le remplissage attendra).

**Décisions de Sébastien** :
- **Une croix déplaçable**, comme Inkscape : avec `R`, `S` ou `F` tenu, la croix du centre se prend au bouton gauche et se pose ailleurs. **Tous les gestes** de la sélection se font autour d'elle : `R.lmb`, `R.H` / `R.G`, `S.lmb`, `S.scroll`, les miroirs de `F` (touches et doubles flèches). Elle reste au même point du dessin tant que la sélection est la même, même tournée ou déplacée, et **revient au centre avec une autre sélection**, ou par un double-clic sur elle.
- **Deux modes de zoom, comme pour le stylo** : le zoom d'un coup (celui d'iC legacy) et le zoom animé ; **`M`** passe de l'un à l'autre (il a écarté `1`, `Q`, `T`, `Z`, `E`, `D`). En mode animé, les crans rapides **s'ajoutent** : la vue glisse en 150 ms jusqu'à l'endroit exact où les crans d'un coup l'auraient mise.

**Mes choix, à juger** :
- la croix se prend à 10 px ; deux appuis à moins de 400 ms la remettent au centre ; déplacer la croix n'est pas une action à annuler, et `Échap` pendant qu'on la tire la laisse où elle était ;
- la croix s'affiche aussi avec `F` (elle sert aux miroirs) ;
- le zoom animé ralentit en arrivant (`1 − (1 − t)³`), autour d'un point de l'écran calculé pour aller de la vue du moment à la vue visée par un seul zoom ; la dernière image est exactement la vue visée ;
- si autre chose bouge la vue pendant une glissade (un déplacement, une rotation), elle va aussi loin, sans sauter à la fin ; un saut de la vue (`0`, un dessin rechargé, `Échap` en portant) l'arrête ; changer de mode la finit d'un coup ; le mode est gardé par le navigateur ;
- un cran qui ne zoome pas (un défilement latéral) ne touche plus du tout à la vue.

**Livraison** :
- **Éditeur** : `pivot`, `pivotDrag`, `pivotOrCenter` ; `select(items, samePivot)` : une resélection après un geste, un retour par `Échap` et le passage intermédiaire de `setItems` gardent le pivot. L'appui de `S.lmb` à moins de 10 px du centre prend désormais la croix : le cas « appuyé au centre » de l'échelle est retiré. `ZoomMode`, `animateZoom`, `tick(time)`, `zoomView` (l'ancien corps de la molette, appelé à chaque pas), `finishZoom`.
- **Page** : `M` (message « zoom: animated » ou « zoom: at once », gardé dans `zveceditor.zoomMode`) ; la boucle d'images appelle `editor.tick(now)` et redemande une image tant que la vue glisse, puis enregistre la vue où elle s'arrête.
- **Défaut trouvé par un test** : un cran donné après un déplacement de la vue pendant une glissade perdait le reste du cran précédent (×1,36 au lieu de ×1,44). Il repart maintenant de la vue du moment avec ce reste.

**Vérifié** : 583 tests ; une trentaine de mutations sur le pivot et le zoom, toutes tuées (six survivaient au premier passage : des trous dans les tests, bouchés, qui ont aussi montré le défaut du cran après déplacement et un défilement latéral qui touchait à la vue) ; dans le navigateur, la croix déplacée en (450, 500), un quart de tour de `R.lmb` autour d'elle met le trait exactement où le calcul le prévoit, `M` dit le mode et le garde, aucune erreur. **Pas vu** : la glissade elle-même, image par image (le panneau Browser était caché, la page ne dessinait pas) ; à essayer à la main.

## Le remplissage : décisions (2026-12-06)

Sébastien : remplir pose des questions neuves (changer la couleur d'objets existants, ou créer des objets de la couleur du remplissage, qui peuvent s'étendre sur un nombre quelconque de niveaux de zoom). Plutôt que de tout mélanger, **des outils de remplissage différents**, pour lever les ambiguïtés une à une (« par une ontogenèse »).

**Les quatre outils** : recolorer un objet (une mutation) ; remplir l'intérieur d'un trait (une propriété du trait, à ses niveaux) ; le seau dans une zone bordée de traits (un nouvel objet, qui peut traverser des niveaux) ; remplir la vue (un fond posé à une profondeur et à un endroit). **On commence par remplir un trait** ; les autres s'ajouteront.

**Le geste** : **`².F`**, en mode dessin, puisque le remplissage prend l'encre du pinceau (`F` comme *fill* en mode dessin, comme *flip* hors mode dessin ; l'ordre des touches départage : `².lmb.F` met toujours le trait en pause). `².F.scroll` choisit l'outil (une touche et la molette, l'esprit « plus de menus »), `².F.lmb` l'applique. Dans la liste, seulement les outils qui marchent.

**Remplir un trait** :
- **seulement les traits fermés** : ses deux bouts se touchent à l'écran, au moment du remplissage, à 8 px près ; sinon rien, et un message dit l'écart (« not closed: its ends are 23 px apart ») ;
- le trait rempli est **celui qui entoure le clic** (le plus petit, le plus haut s'il y en a plusieurs embrassés) ; `².F` tenu montre en aperçu, à moitié transparent, ce qui serait rempli ;
- l'encre est **celle du pinceau**, son opacité comprise ; un nouveau `².F.lmb` la remplace, un pinceau transparent retire le remplissage ;
- un trait qui se croise : la **règle pair-impair** (une spirale fermée donne des anneaux alternés) ;
- le remplissage se dessine **sous la ligne** ; il est **exact à toute profondeur**, comme la ligne ;
- l'intérieur **compte comme de l'encre partout** : un clic dedans prend l'objet, le rectangle et `Ctrl+A` le prennent, la pipette y lit la couleur, et un remplissage qui couvre l'écran est un fond.

**Le seau, plus tard** : ses bords sont **ce qu'on voit, avec une tolérance** (les fentes de moins de N pixels sont fermées, comme la tolérance des logiciels de peinture).

**Le dégradé de remplissage, plus tard** : les quatre formes l'intéressent : linéaire ou radial (classique) ; **en profondeur** (la couleur change avec le niveau de zoom à l'intérieur du remplissage, propre à eurekanvas) ; le long du trait (le remplissage reprend le dégradé de la ligne qui le borde) ; selon la distance au bord.

**Pour plus tard aussi**, son idée : la couleur de la page comme un rectangle conteneur au `zIndex` le plus profond, avec le chantier du `zIndex`.

## Le remplissage, étape 1 : le moteur (2026-12-06)

- **Modèle et format** : `PlacedStroke.fill` (une encre), `withFill` ; dans le format, une clé `fill: { color, opacity }` sur un trait, lue strictement, ignorée par un lecteur plus ancien (la version reste 3). Les sections placées portent le `fill` de leur trait.
- **`fill.ts`** : `fillOutline` donne l'intérieur d'un trait à l'écran : ses points, toutes les sections dans l'ordre, refermés du dernier au premier, en un polygone à remplir par la règle pair-impair. De près, chaque point est placé en flottants par la projection de sa section ; dès qu'un point n'est pas un petit nombre (une section si profonde que son échelle vaut 0 en flottants, un trait placé très loin, une section qui s'étend au-delà de ~4 millions de pixels), tous sont placés exactement, le polygone est coupé au bord de l'écran en nombres exacts (chaque croisement calculé à partir des deux bouts exacts), puis passé en flottants. `insideFill` (pair-impair), `coversScreen` (le milieu de l'écran dedans, aucun bord n'y entre : un fond), `selectDrawableFills` (un intérieur par trait rempli, avec la place de sa première section), `endGap` (l'écart entre les bouts à l'écran, d'un bord d'encre à l'autre, calculé exactement).
- **Rendu** : chaque intérieur se dessine juste avant la première section de son trait, donc sous sa ligne, d'une seule couche, à son opacité ; ceux dont le trait n'est pas à l'écran (vus de l'intérieur) aussi. Un intérieur qui couvre l'écran fait apparaître la bande des fonds.

**Vérifié** : 594 tests (11 nouveaux pour le remplissage : le format, les sections placées, un carré, un arc refermé, un 8 et un anneau, un trait sur deux niveaux, hors de l'écran, une vue tournée ou retournée, le bord exact à 20, 60, 300 et 1 000 niveaux, l'écran couvert, une queue plongée de 1 100 niveaux, un trait placé à 2^1100, l'écart des bouts). **Contrôle par mutation** : 37 modifications ; au premier passage, 17 survivaient : des trous dans les tests, bouchés, qui ont aussi montré un vrai défaut (une section d'échelle nulle en flottants vidait tout le remplissage : le calcul passe maintenant au chemin exact), et du code inutile retiré (un choix préalable du chemin exact, un contrôle en double) ; restent 6 modifications sans effet visible (un point pile sur un bord de coupe, la marge de coupe, le sens du rayon du test pair-impair, des cas limites d'une arête sur le bord de l'écran, une mémoire déjà assurée par le propriétaire du trait). **Navigateur** : un trait fermé, rempli à 70 % (son `fill` ajouté au texte copié, puis collé), sous sa ligne noire ; vu de l'intérieur à 40 niveaux, tout l'écran de sa couleur et la bande des fonds ; aucune erreur. Le bord du remplissage, sous la ligne, ne se voit pas à part en profondeur : son exactitude est vérifiée par les tests.

## Le remplissage, étape 2 : le geste `².F` (2026-12-06)

- **Le mode** : `F` enfoncé pendant que `²` est tenu, sans trait en cours, ouvre le remplissage jusqu'à ce que l'une des deux touches soit relâchée (`Editor.isFilling`). L'ordre départage comme prévu : `².lmb.F` met le trait en pause, `F` puis `²` n'est pas le remplissage. Pendant `².F`, `F+H` et `F+V` ne retournent rien.
- **Le trait visé** : parmi tous les traits, groupes compris, ceux dont la ligne refermée entoure le pointeur à l'écran (pair-impair) ; le plus petit à l'écran (son aire, segment de fermeture compris), et parmi ceux d'aire égale (deux traits qui couvrent l'écran, deux traits superposés) le plus haut. Un trait ouvert peut être visé : c'est lui qui reçoit le message.
- **`².F.lmb`** : si les bouts du trait visé sont à plus de 8 px (`FILL_CLOSING_PIXELS`, d'un bord d'encre à l'autre), rien ne change et le message dit « not closed: its ends are N px apart » ; sinon le trait prend l'encre du pinceau (`withFill`), en une action que `Ctrl+Z` annule, sans casser son groupe (le trait est remplacé à sa place, les transformations des groupes ne sont pas touchées). Un pinceau transparent retire le remplissage ; la même encre une deuxième fois ne fait pas d'action. Hors de tout trait : « no stroke around the pointer to fill ». La sélection reste sur l'objet rempli.
- **Au milieu d'un appui sur `²`** : comme toute autre action, le remplissage fait d'abord un objet des traits déjà tracés ; les traits suivants forment un autre objet. (À revoir si cela gêne : garder un seul objet demanderait que l'appui compte ses remplissages à part dans l'historique.)
- **L'aperçu** : `².F` tenu, le pointeur sur le dessin, l'intérieur que remplirait le clic est dessiné par-dessus le dessin, dans l'encre du pinceau à la moitié de son opacité ; rien si le trait n'est pas fermé, s'il n'y a pas de trait autour, ou si le pinceau est transparent. Il est calculé à chaque image (tous les traits sont essayés : à surveiller sur de gros dessins).
- **`².F.scroll`** : passe d'un outil de remplissage au suivant, sans zoomer ; il n'y en a qu'un (`stroke`), le message dit « fill: stroke ». En appuyant sur `F`, le message rappelle le clic.

**Vérifié** : 13 tests (`editor-fill.test.ts`). **Contrôle par mutation** : 23 modifications ; au premier passage, 4 survivaient, des trous dans les tests, bouchés (un trait fermé sur plusieurs niveaux, le segment de fermeture dans l'aire, un carré tracé dans l'autre sens, `F` seul sans `²`) ; aucune ne survit. **Navigateur** : un grand carré, un petit dedans et un U ; l'aperçu orange à demi transparent sur le petit carré, le petit rempli en orange à 80 %, le grand en bleu à 50 % sous sa ligne et sous le petit, le U refusé (« not closed: its ends are 157 px apart » : 160 px d'un centre à l'autre, moins l'épaisseur de 3 px), la molette ne zoome pas ; aucune erreur.

## Le remplissage, étape 3 : l'intérieur compte comme de l'encre (2026-12-06)

Dans le moteur (`hit.ts`), donc partout où l'éditeur cherche des objets :
- **Le clic** (`itemsAt`, et `pathAt` pour une partie de groupe) : un point dans l'intérieur d'un trait rempli, tel qu'il est dessiné à l'écran (pair-impair, coupé exactement en profondeur), prend l'objet, sans la tolérance du clic (elle reste pour la ligne). Un trou ne le prend pas. Le survol (le curseur de main) suit.
- **La pipette** (`inkAt`) : elle lit l'encre dessinée au-dessus : la ligne d'un trait, puis son remplissage, puis les traits d'avant, dans l'ordre du rendu, groupes compris. Un remplissage qui couvre l'écran se lit aussi (comme les fonds).
- **Le rectangle** (`itemsInRectangle`, mode « touche ») : un rectangle qui touche l'intérieur prend l'objet, exactement, à toute profondeur. Comme toutes les arêtes de l'intérieur sont sous l'encre de la ligne, sauf le segment qui referme le trait (dont les deux bouts sont sous l'encre), le rectangle touche l'intérieur quand il croise ce segment, ou sinon quand un de ses coins est dedans (pair-impair), le tout en nombres exacts dans les axes du rectangle. Le mode « dedans » ne change pas : un objet est dedans quand sa ligne l'est, et son intérieur avec.
- **Les fonds** : un intérieur qui couvre l'écran ne se prend ni au clic ni par `Espace` + `Ctrl+A` (le rectangle de l'écran). `Ctrl+A` ne change pas : il prend tout objet dont la ligne n'est pas un fond, intérieur compris.
- `strokeRuns` (dans `fill.ts`) coupe les sections placées par trait ; `strokePoints` est exporté pour le rectangle.

**Vérifié** : 9 tests (`fill-hit.test.ts` dans le moteur, et un dans `editor-fill.test.ts` : clic, pipette, `Espace` + `Ctrl+A` dans l'éditeur). **Contrôle par mutation** : 21 modifications ; au premier passage, 7 survivaient : 3 étaient du code inutile, retiré (un point du segment de fermeture dans le rectangle : ses bouts ont de l'encre ; un contrôle du nombre de points ; le milieu du rectangle, quand n'importe quel coin suffit) ; 3 étaient des trous dans les tests, bouchés (une arête en biais, un trait retourné, un trait loin de l'origine) ; restent sans effet visible le sens du rayon pair-impair et un rejet rapide (le rectangle hors de la boîte de l'encre), qui ne sert qu'à aller plus vite. **Navigateur** : un carré rempli de vert à 60 % ; un clic dedans le sélectionne, la pipette lit « #33aa55, 60% » ; zoomé de 10 crans à l'intérieur, l'écran est vert avec la bande des fonds, et ni le clic ni `Espace` + `Ctrl+A` ne prennent rien ; aucune erreur.

## Le seau : décisions (2026-12-06)

Deuxième outil de `².F.scroll` : remplir une zone, comme le seau d'un logiciel de peinture.
- **Les bords** : **les couleurs vues à l'écran**, transparences mélangées (comme un paint). Deux tolérances : les fentes plus étroites qu'une largeur sont fermées, et une couleur proche de celle du clic est dans la zone. Elles se règlent **à la molette** : `².F.B.scroll` pour la largeur des fentes (0 à 32 px), `².F.C.scroll` pour l'écart de couleur (0 à 100 %, par 5 %) ; le message montre la valeur, la page les retient ; dans `².F`, ces deux gestes ne changent plus le pinceau.
- **L'aperçu** : `².F` tenu, la partie de la zone qui est à l'écran, à demi transparente.
- **La croissance** : au clic, le seau explore au zoom du clic, **sans limite**, au-delà de l'écran, et le remplissage grandit à l'écran à mesure. **`Échap`** l'arrête : on garde l'objet tel qu'il a grandi. Pendant ce temps, **tout reste permis** : bouger la vue, dessiner (un trait fait pendant la croissance devient un bord si le seau ne l'a pas encore dépassé)…
- **L'objet créé** : une **zone**, dans l'encre du pinceau ; d'abord au-dessus de tout le dessin (étapes A), puis **sous ce qu'elle touche** (révisé le 2026-12-06, voir « Le seau parfait : décisions »).
- **En deux temps** (« ontogenèse ») : **A**, la zone trouvée sur les pixels, son contour tracé puis lissé au demi-pixel ; **B**, le contour exact, qui suit le bord exact de l'encre des traits (segments et arcs) et va droit à travers les fentes fermées.
- Choix faits sans lui, sauf objection : la zone est un nouveau type d'objet, le format passe en version 4 ; elle se comporte comme un trait rempli (clic, rectangle, pipette, fond) ; `Ctrl+Z` pendant la croissance l'arrête et l'enlève.
- **Les étapes** : A1, la zone dans le moteur ; A2, le seau à l'écran (zone, tolérances, contour, aperçu) ; puis B (le bord exact), **avant** A3 (la croissance), révisé le 2026-12-06.

## Le seau, étape A1 : la zone dans le moteur (2026-12-06)

- **Modèle et format** : `Area` (`drawing.ts`) : une ancre exacte, un niveau, des contours (au moins un, chacun d'au moins 3 points, des flottants locaux comme ceux d'une section) et une encre (`fill`), avec une transformation possible ; `isArea`, `withAreaFill`. Un objet est un trait, une zone ou un groupe. Format **version 4** (`{ "area": { "anchor", "zLevel", "contours" }, "fill" }`), lu strictement ; les versions 1 à 3 se lisent toujours. Une zone n'a pas de trait (`itemStrokes`).
- **Placement** : chaque contour devient une section (refermée par son premier point, sans épaisseur), marquée `area`, d'encre `NO_LINE`, avec le `fill` de la zone : tout le reste (transformations, groupes, cadre, déplacements, copier-coller, parties de groupe) la traite comme un trait. Elle n'a pas de ligne : `selectDrawableSections` et `drawableProjection` laissent ses sections de côté (ni dessin ni clic sur le bord).
- **L'intérieur** : `fillOutline` fait un polygone par contour pour une zone (un seul pour un trait) ; `insideFill` et `coversScreen` lisent plusieurs polygones (pair-impair) : un contour dans un autre fait un trou, deux contours séparés deux îles. Exact à toute profondeur, comme l'intérieur d'un trait ; dessiné à sa place dans l'ordre du dessin.
- **Comme de l'encre** : un clic dedans prend la zone (pas dans un trou, pas à côté de son bord), la pipette y lit sa couleur, le rectangle la touche par son intérieur ou ses contours, et elle est un fond quand elle couvre l'écran.
- **Dans l'éditeur** : les touches de l'encre changent son `fill` (avec la mémoire de teinte de `W`, comme un trait) ; `².F.lmb` sur une zone lui donne l'encre du pinceau, même transparente (une zone n'est que son intérieur : elle reste, invisible).
- **Un défaut corrigé au passage** (du moteur de l'étape 3) : un trait fermé qui finit là où il commence a un segment de fermeture réduit à un point ; le test de croisement avec le rectangle le croyait dedans dès que ce point était sur la droite d'un côté, même loin du rectangle. Le croisement de deux segments traite maintenant les cas alignés et réduits à un point.

**Vérifié** : 17 tests (`area.test.ts` : le format, la lecture stricte, le placement, les trous et les îles, une zone tournée, retournée, à un autre niveau, le bord exact à 20, 60, 300 et 1 000 niveaux, une zone faite à 1 000 niveaux, le clic, la pipette, le rectangle ; `editor-area.test.ts` : sélection, déplacement, encre, `².F`, teinte, copier-coller), et un test du défaut corrigé. **Contrôle par mutation** : 30 modifications de la zone et 10 du croisement de segments ; au premier passage, 9 survivaient pour la zone : 3 étaient du code inutile, retiré (un contrôle de `fill` déjà fait par sa lecture, un cache des contours et sa comparaison) ; 5 étaient des trous dans les tests, bouchés (une zone `null`, une vue profonde, deux îles dont le passage de l'une à l'autre traverse la boîte de la première, vider deux fois, la teinte gardée) ; et le cinquième a montré le défaut du croisement. Restent sans effet visible : le nom testé par `isArea`, le saut des contours dans `selectDrawableSections` (ils n'y donneraient rien, mais au prix d'un calcul exact à chaque image), et des cas limites du croisement de segments (un bout pile sur un côté, des segments alignés) que l'encre aux deux bouts couvre déjà. **Navigateur** : un fichier de deux zones ouvert (un carré rose à 80 % percé d'un triangle, un triangle bleu à 50 %), dessinées justes ; elles reviennent après rechargement (sauvegarde automatique) ; un clic dans le trou ne prend rien, un clic dans le carré le sélectionne (son cadre), la pipette lit « #cc3366, 80% » ; aucune erreur. Une zone sélectionnée n'a pas l'anneau de couleur des traits sélectionnés, seulement son cadre.

## Le seau, étape A2 : le seau à l'écran (2026-12-06)

- **Les pixels** : `FabricRenderer.pixels(scene)` dessine le dessin seul (sans sélection, repères, aperçus, ni bande des fonds) sur le canvas et en lit les pixels, à la résolution du canvas (`devicePixelRatio` compris) ; la page redessine toute la scène juste après, dans la même image, donc rien ne clignote. L'éditeur les demande par une source injectée (`setPixelSource`), une seule fois tant que le dessin, la vue, la taille et la page ne changent pas.
- **La zone** (`apps/zveceditor/src/bucket.ts`, pur, testé sur des images faites à la main) : les pixels dont aucun canal (rouge, vert, bleu, alpha) ne s'écarte de plus de la tolérance de couleur de celui du clic sont la zone possible, les autres sont les bords. Pour fermer les fentes, les bords sont épaissis de la moitié de la largeur choisie (distance exacte de chaque pixel au bord le plus proche, algorithme de Felzenszwalb et Huttenlocher) ; la zone est remplie (4-voisins) dans ce qui reste, puis reprend vers les bords sur autant de pas, sans entrer dans un bord : elle revient contre eux partout, sauf à travers une fente fermée, où elle s'arrête vers son milieu (un ou deux pixels au-delà d'un trait fin). Un clic trop près d'un bord pour que les fentes soient fermées autour de lui remplit sans les fermer.
- **La largeur des fentes** : mesurée des milieux des pixels, une largeur paire ferme les fentes aussi larges, une largeur impaire en ferme aussi d'un pixel plus larges (1 ferme 1 et 2, 2 ferme 2, 3 ferme 3 et 4). Elle est en pixels de l'écran : sur un écran à `devicePixelRatio` 2, 2 px d'écran sont 4 pixels du canvas.
- **Le contour** : suivi le long des bords des pixels, la zone à sa droite (horaire autour de la zone, antihoraire autour d'un trou) ; deux pixels de la zone qui ne se touchent que par un coin sont séparés. Ses points sont les milieux des bords des pixels (un coin coupé d'un quart de pixel carré), puis simplifiés (Douglas et Peucker) au demi-pixel d'écran, en gardant les coins vrais (deux virages de même sens de suite) : un côté le long des pixels reste droit, un escalier devient sa pente.
- **La zone créée** : ses contours, de l'écran au dessin, ancrés au centre exact de la vue, au niveau de la vue (comme `worldOffset` : tournés, retournés, divisés par le facteur), dans l'encre du pinceau, au-dessus de tout, en une action (`Ctrl+Z` l'enlève). Le message dit si elle touche le bord de l'écran (« cut at the edge of the screen ») : c'est là que A3 la fera grandir. Un pinceau transparent ne fait rien (une zone invisible), un message le dit. Comme pour tout geste au milieu d'un appui sur `²`, les traits déjà faits deviennent d'abord leur objet.
- **Les gestes** : `².F.scroll` passe du trait au seau ; `².F.B.scroll` règle les fentes (0 à 32 px, par 1, 4 au départ ; vers soi, plus large), `².F.C.scroll` les couleurs (0 à 100 %, par 5 %, 10 % au départ) ; le message montre l'outil et les deux valeurs, la page les retient (`zveceditor.bucket`). Dans `².F`, ces deux gestes ne changent ni le pinceau ni la vue, et `C` relâché après la molette n'est pas la pipette.
- **L'aperçu** : la zone, dans l'encre du pinceau à demi-opacité ; elle n'est cherchée à nouveau que si le pointeur en sort, si les tolérances changent, ou si les pixels changent.
- **Temps** : 1 ms pour lire les pixels d'un écran de 500 × 340 ; la zone, 20 à 30 ms ; sur un écran de 2 400 × 1 350 pixels (3,2 millions, encombré), 160 à 370 ms par nouvelle zone, ce qu'on sent dans l'aperçu quand le pointeur passe d'une zone à l'autre. À améliorer si ça gêne (le travail se fait sur tout l'écran, même pour une petite zone). Chrome signale qu'une lecture répétée des pixels serait plus rapide avec `willReadFrequently`, qui ralentirait le dessin courant : laissé ainsi.

**Vérifié** : 25 tests (`bucket.test.ts` : l'intérieur et l'extérieur d'un contour, un trou, le clic sur un trait, hors de l'image, les fentes de 0 à 32, un trait fin, le clic près d'un bord, un écran deux fois plus fin, la tolérance de couleur et d'alpha, chaque bord de l'écran, le tracé des contours et des coins, le lissage ; `editor-bucket.test.ts` : l'outil à la molette, la zone créée et annulée, dans une vue zoomée, tournée, retournée, à 200 niveaux, le bord de l'écran, le pinceau transparent, l'aperçu, les pixels redemandés seulement quand ils changent, la zone recherchée, l'appui sur `²`, les deux tolérances et leurs bornes ; la lecture des tolérances retenues). **Contrôle par mutation** : 39 modifications ; au premier passage, 16 survivaient : un vrai défaut (une largeur de 1 px ne fermait rien), corrigé ; 2 bouts de code inutiles, retirés (une condition de fin du tracé : le premier coin d'un contour n'est jamais un croisement ; le cas d'un seul coin : les coins vont par deux) ; 9 trous dans les tests, bouchés. Restent sans effet visible : deux inégalités de l'enveloppe inférieure (égalités sans conséquence), la garde des contours de moins de 3 points (le tracé n'en donne pas, mais une zone en exige 3), et la limite de la reprise vers les bords aux pixels proches d'un bord (sans elle, la zone pourrait passer une fente fermée en biais ; aucun test ne le montre). **Navigateur** : un cercle ouvert (fente d'environ 40 px), un carré, un petit cercle ouvert (fente d'environ 10 px) ; le seau dans le grand cercle remplit tout l'écran autour des traits (« cut at the edge of the screen »), le carré restant un trou ; dans le carré, une zone bleue nette ; à 16 px, le petit cercle se remplit, la zone s'arrêtant au milieu de sa fente ; `².F.C.scroll` passe à 25 % sans changer le pinceau ; dans une vue tournée de 30°, la zone créée tourne avec le dessin ; `Ctrl+Z` l'enlève ; les tolérances reviennent après rechargement ; aucune erreur.

## Le seau parfait : décisions (2026-12-06)

Après A2, une réflexion sur le seau « parfait » : **peindre le fond d'une zone sans rien abîmer, juste à toute profondeur**. Ce qu'il doit être : juste 2¹⁰⁰ fois plus près (le bord épouse le trait) ; sans liseré entre la zone et son trait ; rien de ce qui se voyait n'est caché ; les fentes fermées en ligne droite, au plus étroit ; l'aperçu est le résultat, vite ; partout, au-delà de l'écran, en sachant tout de suite si la zone est infinie. Le principe : **les pixels pour trouver** (ce qui est dans la zone : couleurs vues, transparences, fentes), **la géométrie pour tracer** (chaque morceau du contour en pixels longe un objet : on le remplace par cet objet).

Ses décisions :
- **Sous ce qu'elle touche, jusqu'au milieu des traits** (révise « au-dessus de tout ») : arrêtée pile au bord de l'encre, une zone au-dessus laisserait un liseré clair (l'anticrénelage laisse passer environ 25 % de la page sur le rang de pixels du bord, à tout zoom) ; peinte dessous, l'encre couvre la jointure, comme dans les logiciels de coloriage. Son bord le long d'un trait est la ligne qui passe par ses points (une ligne brisée), le long d'un remplissage ou d'une zone leur bord : pas d'arcs, pas de nouvelle version du format pour ça ; une erreur d'arrondi reste sous l'encre, à tout zoom (environ 2⁻⁴³ fois l'épaisseur du trait). Sa place dans l'ordre du dessin : juste au-dessus de ce qui fait sa couleur (un fond, un grand remplissage), sous ses bords et ses détails ; si les deux se contredisent (un bord dessiné sous le fond), ce bord y fait un trou à son contour exact. Conséquence acceptée : un trait clair, de couleur assez proche pour être dans la zone, reste visible par-dessus la peinture au lieu d'être recouvert.
- **Les fentes** : le pont va en ligne droite entre les deux points les plus proches des lignes du milieu des deux bords, là où la fente est la plus étroite (ses bouts, sous l'encre) ; les pixels disent où est la fente, le calcul exact où passe le pont.
- **Les détails trop petits pour être vus au clic** (un dessin caché des niveaux plus bas) ne font jamais bord. Deux façons, **au choix dans le logiciel**, par **deux outils de `².F.scroll`** (le seau, puis le seau à trous) : **par défaut, ils restent intacts par-dessus la zone** ; avec l'autre outil, la zone les évite par des trous à leur contour exact. Le seuil de « trop petit » reste à fixer.
- **Une zone infinie** (un clic sur la page vide autour de tout) : le dessin est fini et sa boîte exacte se calcule, donc une zone qui en sort est infinie, sans rien explorer. Le seau fait alors **une zone infinie exacte** : « tout, sauf l'intérieur de ses bords », marquée comme telle dans le format (une version de plus).
- **Indépendante de ses bords, pour l'instant** : déplacer ou changer un trait ne change pas la zone (la règle du format : un objet ne renvoie pas à un autre). Une zone liée à ses bords, comme la peinture dynamique d'Illustrator, viendra plus tard.
- **L'ordre** : **B d'abord** (le bord exact, à l'écran), **puis A3** (la croissance au-delà de l'écran et la zone infinie), parce que ce que A3 fait grandir dépend de ces choix.
- **La précision** : une zone posée au niveau du clic, en flottants locaux comme une section, est juste à environ 2⁻⁴² px ; cela suffit, puisque les détails invisibles ne font pas bord : pas besoin de zones découpées par niveau.

## Le seau, étape B : décisions (2026-12-06)

Le principe : **les pixels désignent les bords, la géométrie trace la zone**. Les bords sont les objets dont l'encre touche la zone trouvée sur les pixels (A2), et dont la couleur vue est hors tolérance. Le contour exact passe par les lignes du milieu de ces bords, avec des ponts : un bout de trait qui en touche un autre sans que leurs lignes du milieu se rejoignent est prolongé jusqu'à l'autre ; là où la zone en pixels s'arrête dans un rétrécissement, un segment va d'une ligne du milieu à l'autre, au plus étroit. Il doit coïncider avec la zone en pixels, sauf sous l'encre des bords et aux ponts. La zone se place juste au-dessus de ce qui lui donne sa couleur, sous ses bords et ses détails.

Ses décisions :
- **Trop petit pour faire bord** : ce que les pixels ne montrent pas d'une couleur hors tolérance. Pas de seuil de taille.
- **Un trait rempli dont la ligne borde son propre remplissage** (un clic dans un trait rempli) : la zone va au-dessus du trait, son bord suit exactement le bord intérieur de l'encre (des arcs) ; un léger liseré sur ce bord-là seulement.
- **Dans un groupe** : la zone va dans le plus petit groupe qui contient ses bords, sa couleur et ses détails, à sa place dans l'ordre : elle fait partie de l'objet et bouge avec lui.
- **Format** : des arcs, et chaque contour avec sa propre ancre et son propre niveau (version 5), pour les bords d'encre et les trous autour des détails profonds ; le drapeau de zone infinie (A3) viendra dans la même version.
- **Le seau à trous** : chaque trait d'un détail, à la moitié de son épaisseur (la peinture passe entre les traits, le bord du trou reste sous l'encre).
- **Le repli** : si le contour exact ne coïncide pas avec la zone en pixels, le seau garde le contour en pixels (A2), placé dans l'ordre de la même façon, et le message le dit.
- **Les étapes** : **B1**, le contour au milieu des traits, les ponts, le contrôle et le repli, la place dans l'ordre et dans les groupes ; **B2**, les contradictions (bord de l'encre, arcs, format version 5) ; **B3**, le seau à trous. Puis A3.
- **Au bord de l'encre** (révisé le 2026-12-13, après un essai : sous un trait rose translucide, la zone allait jusqu'au milieu et se voyait à travers l'encre, une bande d'une autre teinte de la moitié de l'épaisseur) : la zone s'arrête au **bord de l'encre** de ses traits, opaques comme translucides, et non plus à leur milieu. Ça ne surprend pas : effacer ou déplacer un trait ne montre aucune peinture cachée dessous, et rien ne se voit à travers un trait translucide. La zone reste indépendante de ses traits (une zone liée à ses bords, avec un masque au rendu, a été envisagée puis écartée : un masque est adouci lui aussi, donc pas parfait en canvas 2D, et inutile en WebGL). La jointure entre la zone et l'encre n'est parfaite qu'avec le rendu en WebGL multiéchantillonné (« Le rendu en WebGL : décisions »), et seulement si la zone et l'encre ont exactement le même bord : le bord de la zone se calcule sur les mêmes polygones que l'encre. Se fait dans B2, après le rendu en WebGL.

## Le seau, étape B1 : le contour au milieu des traits (2026-12-13)

- **Les formes** : l'éditeur décrit chaque trait et chaque zone du dessin tels qu'ils sont à l'écran (`shapeOf`, `apps/zveceditor/src/bucket-shapes.ts`) : la ligne qui passe par les points de ses sections, avec la demi-épaisseur de l'encre à chaque point, et son intérieur s'il est rempli d'une encre visible (les polygones de `fillOutline`). Un trait trop petit pour être dessiné (`selectDrawableSections`), ou un intérieur de moins d'un demi-pixel, n'est pas dessiné : il ne fait jamais bord. Calculées une fois tant que le dessin, la vue et la taille ne changent pas.
- **Les bords** (`apps/zveceditor/src/bucket-exact.ts`, pur) : chaque point du contour en pixels (A2) regarde vers l'extérieur, par pas d'un demi-pixel, jusqu'à la distance où la zone a pu s'arrêter en fermant les fentes ; la forme du dessus qu'il y trouve dit le long de quoi il passe : la ligne d'un trait, le bord d'un intérieur, le bord de l'écran, ou rien (une fente fermée). Une forme qui est aussi en haut juste à l'intérieur de la zone n'est pas un bord : elle a la couleur de la zone (une zone déjà peinte, sous l'anticrénelage du bord d'un trait). Quelques points isolés d'un autre bord, entre deux points du même, sont du bruit et suivent leurs voisins (utile pour les traits très fins, que l'anticrénelage brouille).
- **Le contour exact** : chaque morceau du contour en pixels est remplacé par le morceau de la ligne du milieu de son bord (ou du bord de l'intérieur) entre les mêmes endroits ; le bord de l'écran est un bord comme les autres (un rectangle), donc ses coins sont exacts. Un morceau est coupé là où il fait le tour du bout d'un trait ouvert, et là où il saute d'une partie d'un trait à une autre (un trait qui se croise, deux bouts qui se chevauchent). Deux morceaux se rejoignent là où leurs lignes se croisent, au plus près ; sinon (un trait arrêté contre un autre sans atteindre son milieu, une fente fermée) en ligne droite entre leurs points les plus proches. Un trait seul dans la zone, ouvert (un point, une rayure), n'y fait pas de trou : la zone passe dessous. Les points répétés, alignés, et les allers-retours sont retirés.
- **Le contrôle** : le contour exact doit prendre tous les pixels de la zone et rien d'autre que l'encre de ses bords, sauf près des bords (la distance de fermeture des fentes plus un pixel et demi) ; sinon, le seau garde le contour en pixels (A2), et le message le dit (« its edge along the pixels »).
- **Sa place** : ce qui donne sa couleur à la zone est la forme dessinée en haut sous le pointeur (la page s'il n'y en a pas). La zone va dans le groupe le plus profond qui contient cette forme, ses bords et ses détails (ce qui est au-dessus de sa couleur, dans la zone, sans la border), juste au-dessus de l'enfant de ce groupe qui contient sa couleur, avec la transformation inverse de celles des groupes (`insertedIn`) : elle y est où on la voit. Sur la page : sous tout le dessin. Si un bord se trouve alors sous la zone (dessiné sous sa couleur : la contradiction de B2), le seau garde le contour en pixels, à la même place. La sélection et la partie de groupe sélectionnées suivent.
- **Ce qui attend B2** : une zone bordée par le bord de ce qui lui donne sa couleur (un clic dans une zone ou un trait rempli entourés de la page, ou dans l'encre d'un trait épais) n'est pas expliquée : contour en pixels, au-dessus, avec un fin liseré de l'ancienne couleur. Un détail hors du groupe de la zone (invisible, dans la zone, au-dessus de sa couleur) l'oblige à sortir du groupe, au-dessus des bords qui y sont : contour en pixels aussi.
- **Temps** : sur un écran de 1 024 × 768, la zone en pixels (A2) prend 40 à 110 ms, le contour exact 30 à 95 ms de plus (jusqu'à 280 ms pour une zone qui couvre presque tout l'écran autour de traits épais), les formes 1 ms.

**Vérifié** : 45 tests (`bucket-exact.test.ts` : le milieu d'un trait fermé, un raster deux fois plus fin, trois traits qui se croisent, un trait arrêté dans l'encre d'un autre, une fente fermée sur un trait puis entre deux, ce qui entre dans la zone ou y est seul, l'intérieur d'un remplissage et le bord de l'écran, des cercles à main levée tremblés, aux bouts croisés ou écartés, des traits qui sortent de l'écran, un trait fermé laissé en trou, les bords adoucis, une zone déjà peinte, le trou d'une zone, deux croisements proches, le repli et les bords connus quand même ; `bucket-shapes.test.ts` : la ligne et l'épaisseur à l'écran, l'intérieur visible ou non, la taille minimale, la place dans l'ordre et les groupes, les contradictions ; `editor-bucket-exact.test.ts`, avec des pixels dessinés à partir de la scène : sous le trait, l'aperçu exact, au-dessus de sa couleur et sous les détails, dans un groupe tourné et réduit, la sélection gardée, les deux replis, un détail hors du groupe, une vue tournée ; et les tests de A2 mis à jour : sa place sous ce qu'elle touche). **Contrôle par mutation** : 60 modifications au premier passage, 38 survivaient : du code inutile retiré (des gardes jamais atteintes, la coupe au bout d'un trait ouvert et le drapeau de pont, que le retrait des allers-retours et les sauts rendent superflus), des trous bouchés (les bords adoucis, le trou d'une zone, deux croisements proches, un détail rempli, les formes et la place testées directement, un détail hors du groupe, la vue qui change). Au second passage, 20 survivent sur 51, sans effet visible : des raccourcis de calcul (passer les contours après un échec, la recherche des points proches quand un croisement est trouvé, le cache du plan), des cas du même trait dont les écarts deviennent des allers-retours retirés à la fin, des marges (les distances de recherche, la règle de fermeture d'un trait, la tolérance du contrôle), et le lissage des étiquettes (aucun test ne le montre ; dans le navigateur, sans lui, une zone autour de traits de 0,5 px passait aux pixels). **Navigateur** : le navigateur a montré un vrai défaut, corrigé (une zone déjà peinte prise pour un bord, sous l'anticrénelage) ; puis un cercle tremblé, un carré de quatre traits en un groupe, les bouts dans l'encre des autres, un huit et un C de 28 px d'épaisseur, des fentes de 28 px : toutes les zones exactes, sous leurs traits, sans liseré ; un clic dans l'encre épaisse la repeint, sur les pixels, au-dessus ; aucune erreur.

## Le rendu en WebGL : décisions (2026-12-13)

**Pourquoi** : le canvas 2D adoucit chaque forme seule, par la part du pixel qu'elle couvre. Là où deux formes se touchent (une zone et l'encre de son bord, deux zones, deux capsules d'un dégradé), le pixel à moitié dans chacune laisse passer la page : jusqu'à 25 % sous une encre opaque, α/4 sous une encre d'opacité α. Ni le milieu du trait, ni un masque n'y échappent (un masque est adouci lui aussi). Avec le multiéchantillonnage de WebGL, chaque pixel est fait de plusieurs sous-points, chacun entièrement dans une forme ou dans l'autre : la jointure est exacte, sous une encre opaque comme translucide. Sur la machine de Sébastien (RTX 3060, Chrome) : WebGL 2, 8 sous-points au plus.

- **Le moteur** : le nôtre, en WebGL 2 sans bibliothèque, dans un nouveau paquet à la place de `packages/renderer-fabric`, derrière la même interface `Renderer`. Les moteurs existants ne conviennent pas : PixiJS et three.js découpent les formes en triangles avec earcut, qui suppose des contours sans chevauchement, alors que le contour d'un trait est fait de capsules qui se chevauchent, remplies selon la règle « non nulle » ; CanvasKit (Skia) adoucit les bords par couverture, comme le canvas 2D. La technique : le remplissage par pochoir (*stencil*, puis on couvre), qui remplit n'importe quel contour selon la règle « non nulle » ou « pair-impair » sans le découper, et pose un trait translucide en une seule fois (ses capsules ne se foncent pas là où elles se chevauchent).
- **Les repères** (sélection, poignées, rectangle, pinceau, pastille, aperçu, bande hachurée) : en WebGL aussi ; Fabric disparaît.
- **Les sous-points** : le maximum de la carte (8 chez Sébastien, souvent 4 sur un téléphone).
- **Sans WebGL 2** (environ 3 % des navigateurs) : un message dit que ce navigateur ne peut pas dessiner ; pas de repli.
- **Pas de comparaison** avec l'ancien rendu : le WebGL le remplace directement, et l'application reste entière à chaque commit.
- **Les tests** : vitest en mode navigateur, dans un Chromium sans fenêtre (Playwright), pour des tests du rendu rejoués à chaque fois ; le calcul des triangles est testé comme le reste.
- **Les étapes** : **W1**, le moteur de remplissage et toute l'encre (traits, translucides, dégradés, intérieurs, zones, page, anneau de sélection, pixels du seau), branché tout de suite, Fabric dessinant encore les repères par-dessus ; **W2**, les repères en WebGL, Fabric retiré, le message sans WebGL 2 ; **W3**, la vitesse (triangles gardés d'une image à l'autre, mesures sur un gros dessin). Puis B2 au bord de l'encre, B3 et A3.

## Le rendu en WebGL, étape W1 : l'encre (2026-12-13)

Toute l'encre du dessin passe en WebGL 2 multiéchantillonné (`packages/renderer-webgl`) ; Fabric ne dessine plus que les repères, sur un canvas transparent posé par-dessus (`#marks`, option provisoire `marksOnly`), jusqu'à W2.

- **La géométrie** (`packages/engine/src/tessellate.ts`) : le contour d'un trait devient des polygones convexes, un par capsule ou un disque, avec les mêmes tangentes que `outline.ts`, les arcs remplacés par des cordes à moins de 1/16 px de l'écran. Ils sont gardés avec la section, un jeu par puissance de 2 de l'échelle : zoomer d'un cran ne recalcule rien. B2 devra faire le bord d'une zone avec les mêmes polygones.
- **Le pochoir** (`gl.ts`, `Painter`) : chaque objet reçoit un numéro (bits 0 à 6, de 1 à 127, le pochoir est vidé quand il n'y en a plus) ; un sous-point n'est peint que s'il n'a pas encore ce numéro. Un trait translucide se pose donc en une passe, sans foncer où ses capsules se chevauchent ; un dégradé se dessine de sa dernière pièce à la première, chacune couvrant les précédentes (`pieces.ts`, repris de Fabric). Les calques de Fabric, ses deux passes « multiply » et « lighter », et le chevauchement d'un pixel entre les corps d'un dégradé disparaissent. Le bit 7 remplit les intérieurs et les zones selon la règle pair-impair. L'anneau de sélection : l'encre sélectionnée marquée sans couleur, puis les capsules élargies de 2 px peintes autour.
- **La précision** : les points sont donnés à la carte dans les unités de leur section, placés par une matrice ; au-delà de 2²⁰ px de portée (erreur de la simple précision sous 0,06 px), la section est coupée à l'écran par `farOutline`, comme avant au-delà de 4 millions.
- **La résolution** : le canvas a la taille de la vue × `devicePixelRatio` (comme Fabric) ; sur un écran à 150 %, le seau lit 2,25 fois plus de pixels.
- **La 3D, plus tard** : le shader reçoit une matrice 4×4 et des points de z nul, et le tampon de pochoir est aussi un tampon de profondeur. Un dessin pourra devenir un plan posé dans une scène en perspective sans réécrire le rendu : seule la caméra changera, et l'origine de chaque objet, calculée en double précision par rapport à la caméra, est déjà la technique d'un zoom infini en 3D.
- **Les tests** : vitest en mode navigateur, dans un Chromium sans fenêtre (Playwright), gardé dans `node_modules` (297 Mo ; `npm run browsers -w @eurekanvas/renderer-webgl` après une installation neuve) ; le WebGL y tourne sur le processeur (SwiftShader, 4 sous-points).

**Vérifié** : 8 tests de la géométrie (sous Node : convexité, coins sur le vrai contour, cordes dans la tolérance, disque contenu, nombre de cordes) et 10 tests du rendu (dans Chromium : la page, un trait et son bord adouci, un trait translucide qui se croise, **deux zones qui se touchent sans fuite de la page**, une zone à trou, l'intérieur d'un trait sous sa ligne, un dégradé de couleur et un dégradé d'opacité, l'anneau de sélection et les pixels du seau sans lui, un objet tourné et retourné, un écran à 200 %, un trait coupé à l'écran au-delà de 2²⁰ px, l'ordre des lignes). Quatre pannes provoquées sont toutes détectées : peindre un sous-point plusieurs fois, ne pas multiéchantillonner, dessiner les pièces d'un dégradé dans l'ordre, poser les intérieurs par-dessus. **Navigateur** : le dessin de référence (traits opaques, translucides, dégradé, trait rempli, zones du seau, sélection) est rendu comme avec Fabric, 8 sous-points chez Sébastien ; le seau reste exact sur les pixels du WebGL ; la rotation d'un quart de tour, l'anneau, la bande hachurée d'un fond ; un zoom jusqu'à 2⁶⁰ sur le bord d'un trait translucide le montre droit et à sa place à chaque niveau ; aucune erreur. **Temps** : 150 traits de 9 150 points, 5,2 ms par image contre 10 ms avec Fabric. **Traits fins** (mesure demandée par Sébastien, une ligne penchée vue de plus en plus loin) : WebGL et canvas 2D se valent ; tous deux deviennent pointillés sous 0,15 px environ (à 0,075 px, 60 à 80 % des colonnes vides des deux côtés) ; à 1 px, le WebGL montre des paliers de gris un peu plus visibles (9 niveaux par pixel contre 256). Le choix d'une règle pour les traits fins reste à faire.

## Le rendu en WebGL, étape W2 : décisions (2026-12-13)

W2 dessine les repères en WebGL et retire Fabric (le paquet `renderer-fabric` et la dépendance `fabric`) : le cadre et les cadres des groupes en pointillés, les poignées de `R`, `S` et `F` (traits bleus sur un halo blanc, carrés), le rectangle de sélection (plein ou en pointillés selon le sens), le disque du pinceau et la pastille, l'aperçu du remplissage et du seau, la bande hachurée d'un fond.

- **Plus nets sur un écran dense** (choix de Sébastien) : les mêmes repères qu'aujourd'hui, mais leurs lignes ont une largeur d'un nombre entier de pixels de l'écran (1 px CSS devient `round(devicePixelRatio)` pixels, au moins 1) et les lignes droites horizontales ou verticales tombent sur des pixels entiers. À 100 %, rien ne change ; à 150 %, un trait de 1 px n'est plus étalé flou sur deux pixels. Les pointillés, le halo et les tailles des poignées suivent le même facteur.
- **Sans WebGL 2** : un message sur toute la page, en anglais comme les autres messages, qui dit qu'il faut un navigateur récent ; rien d'autre ne démarre.
- **Contexte perdu** (pilote qui redémarre, mise en veille) : la page repart toute seule. Elle attend que le navigateur rende le contexte, refait ses tampons et redessine ; le dessin ne vit pas dans la carte, rien n'est perdu.
- **Les traits fins** : rien pour l'instant, ils restent comme avec Fabric ; on y reviendra si ça gêne en dessinant.

## Le rendu en WebGL, étape W2 : les repères (2026-12-13)

Les repères sont dessinés par le WebGL, à la suite de l'encre (`packages/renderer-webgl/src/marks.ts`), et Fabric est retiré : le paquet `renderer-fabric`, la dépendance `fabric`, le canvas `#marks`.

- **En pixels de l'écran** : les repères sont calculés en pixels CSS puis multipliés par `devicePixelRatio`. Une ligne d'un pixel CSS fait `max(1, round(ratio))` pixels de l'écran ; les lignes droites (le cadre droit ou tourné d'un quart de tour, le rectangle de sélection, les cadres des groupes) sont des rectangles dont les bords tombent sur des pixels entiers, donc pleins, sans voisin gris ; les pointillés font 6 et 4 fois cette épaisseur. À 100 %, chaque ligne est au même pixel qu'avec Fabric ; les bouts des pointillés sont nets (Fabric les étalait d'un pixel gris). Un cadre tourné, les poignées (des capsules du moteur, halo blanc de 4 px puis ligne bleue de 1,5 px), les disques et les hachures restent adoucis par le multiéchantillonnage.
- **Le pochoir** : chaque repère a son numéro, son fond translucide et son halo ne foncent pas où leurs morceaux se chevauchent ; l'aperçu du remplissage, le bord des disques et des carrés se remplissent par la règle pair-impair.
- **Sans WebGL 2** : `WebGL2Unavailable`, et `apps/zveceditor/src/unsupported.ts` remplace la page par un message.
- **Contexte perdu** : le rendu empêche le navigateur de l'abandonner (`preventDefault`), ne dessine rien et n'a pas de pixels (`null` : le seau ne trouve pas de zone, sans le garder en mémoire) ; au retour, il refait son `Painter` et demande une image (`onRestored`). Les triangles gardés sont dans la mémoire du processeur, rien n'est recalculé.
- **Une panne trouvée en chemin** : dans Chrome, un canvas WebGL déjà affiché qui ne reçoit que la copie de l'image restait noir quand rien n'était dessiné (seulement la page). L'écran est maintenant effacé juste avant la copie ; le test qui le vérifie échoue sans cet effacement, même sous SwiftShader.

**Vérifié** : 16 tests de plus dans Chromium (26 en tout) : la géométrie (des bords entiers et `k` pixels d'épaisseur à 100, 125, 150, 200 et 300 %, un quart de tour, les pointillés, un côté lointain ramené près de l'écran, un cadre tourné, les poignées des trois touches) ; à l'écran, le cadre net à 100 % et à 150 % (pixels bleus purs, voisins blancs), le rectangle des deux sens, le halo des poignées, le pinceau et la pastille transparente, l'aperçu à trou, la bande d'un fond présente à l'écran et absente des pixels du seau, une page vide image après image, la perte et le retour du contexte, l'erreur sans WebGL 2. Cinq pannes provoquées sont toutes détectées : une épaisseur non arrondie, des bords non alignés, pas de `preventDefault`, des repères sans numéro, pas d'effacement avant la copie. **Navigateur** : douze états (cadre, poignées de `R`, `S`, `F`, sélection tournée, rectangle des deux sens, pinceau, fond hachuré, aperçu du trait et du seau, cadre d'un groupe) capturés avec Fabric avant son retrait, puis avec le WebGL : mêmes formes, mêmes places ; les seules différences sont les bouts des pointillés et l'adoucissement des poignées. À 150 % (`devicePixelRatio` forcé), le cadre et le rectangle ont des lignes de 2 pixels d'un bleu pur. Perte du contexte dans la page : elle redessine seule, l'image est la même, le seau marche ensuite. Le message sans WebGL 2 regardé dans un onglet. Aucune erreur dans la console.

## Le rendu en WebGL, étape W3 (la vitesse) : décisions (2026-12-13)

**La mesure de départ** : un dessin de test de 1 000 traits, 81 000 points, épaisseur médiane 15 px (de 1,7 à 128), gardé dans le navigateur du panneau sous la clé `big`. Avec la RTX 3060 de Sébastien, une image prend 32 à 44 ms, soit environ 25 images par seconde ; 60 images par seconde demandent moins de 16 ms.
- **Le processeur** : 19 ms par image, dont 13,6 ms pour envoyer les triangles à la carte : 7,2 millions de sommets, 57 Mo à chaque image, en 5 092 appels. Choisir les sections ne prend que 1,4 ms.
- **La carte** : 44 ms avec 8 sous-points, 24 ms avec 4, 20 ms sans. La différence vient du nombre de triangles et de leurs recouvrements, car chaque capsule refait ses deux bouts ronds.
- **Un changement de niveau** (un cran de `Maj` + molette) recalcule tous les triangles : 187 ms d'arrêt sur ce dessin, une saccade à chaque cran.

Décisions de Sébastien :
- **Les triangles restent dans la carte**, par section et par niveau : ils ne sont plus renvoyés à chaque image.
- **Une géométrie plus légère** :
  - un quadrilatère par segment, tangent aux deux disques ;
  - un morceau de disque seulement du côté extérieur des virages, et les deux bouts ronds ;
  - soit 0,83 million de sommets au lieu de 7,2 (9 fois moins), pour la même forme.
  
  On réécrit `strokePolygons` dans le moteur ; B2 bordera ses zones avec ces mêmes polygones.
- **La tolérance des cordes passe de 1/16 à 1/8 px** (29 % de sommets en moins), à vérifier sur des captures.
- **Plus de saccade au zoom** :
  - en zoomant, on garde les triangles du niveau d'avant (cordes à 1/4 px au lieu de 1/8), et on recalcule par petits morceaux, quelques millisecondes par image ;
  - en dézoomant, on réutilise un niveau plus fin déjà calculé.
- **Toujours 8 sous-points**, même en mouvement : on y reviendra si un gros dessin rame.
- **Le panneau `H`** affiche le temps moyen d'une image (processeur et carte) et le nombre de triangles.

## Le rendu en WebGL, étape W3 : la vitesse (2026-12-13)

Fait. Les mesures avant et après sont prises dans les mêmes conditions : le dessin `big`, la RTX 3060 de Sébastien, le panneau Browser affiché, 777 × 889 pixels, 8 sous-points.

| | avant W3 | après W3 |
|---|---|---|
| une image (le dessin fixe) | 17,1 ms, dont 16,9 de processeur | 6,0 ms, la cadence de l'écran (processeur 2,7 ms, carte 2 à 6 ms) |
| sommets dessinés | 7,2 millions, renvoyés à chaque image | 1,03 million, envoyés une fois |
| appels de dessin | 5 092 | 904 |
| 10 crans de zoom avant, à froid : le pire rendu | 379 ms (médiane 128) | 16 ms (médiane 7,5) |
| 10 crans de zoom arrière : le pire rendu | 22,8 ms | 9,2 ms |
| premier rendu du dessin | — | 100 ms |

- **La géométrie** (`strokePolygons`, `packages/engine/src/tessellate.ts`) :
  - un quadrilatère par segment, entre les tangentes extérieures des deux disques ;
  - en chaque point, ce que les deux corps voisins laissent du disque : le polygone inscrit par leurs quatre points de tangence et par les cordes des arcs que personne ne couvre (0, 1 ou 2 arcs, intersection de deux arcs) ; rien sur un trait droit d'épaisseur constante ;
  - aux bouts, l'arc fermé par la corde du corps.
  
  Les pièces voisines partagent exactement les mêmes sommets là où elles se touchent : aucun sous-point ne passe entre elles. La forme est l'union des capsules, comme avant. Les tests vérifient sur des traits de toutes sortes (zigzag, demi-tour, renflement, disque avalé, points confondus) que chaque pièce est convexe et dans l'encre, et que l'encre est couverte à la tolérance près ; à l'écran, qu'aucun pixel à plus d'un pixel du bord n'est autre que noir pur.
- **La tolérance passe à 1/8 px.** À vue égale, sur le dessin de référence, 79 pixels changent sur 690 000, d'un sous-point sur 8 au plus (32 sur 255). Sur le huit vu de près, c'est 63 pixels. Les deux autres vues sont identiques.
- **Les triangles restent dans la carte** (`meshes.ts`) : un maillage par section et par niveau, dessiné sans rien renvoyer.
  - Un maillage qui n'a pas servi depuis 600 images (environ 10 s de dessin) est libéré ; ses triangles restent en mémoire, prêts à repartir.
  - Un maillage qui n'a servi qu'à l'image où il est né est libéré dès la suivante. C'est le cas du trait en cours de tracé, refait à chaque mouvement : 7 maillages au plus pendant un tracé, au lieu de 128.
  - Après une perte de la carte, les triangles sont renvoyés sans rien recalculer.
- **Ajouts en route**, trouvés par la mesure :
  - **Les dégradés en un appel.** Les pièces d'un trait dont l'encre change (`pieces.ts`) font un seul maillage par section, chaque sommet portant sa peinture : 4 100 appels de dessin en moins sur `big`, pour 40 traits en dégradé.
  - **Le mélange des couleurs seulement pour l'encre translucide.** Une encre opaque couvre entièrement chaque sous-point qu'elle touche : ne pas mélanger rend la carte environ trois fois plus rapide là où l'encre se recouvre (28 fois la surface de l'écran sur `big`).
- **Plus de saccade au zoom.** Une section dont le niveau n'est pas encore fait est dessinée avec le niveau voisin le plus proche : jusqu'à 2 niveaux plus grossier, jusqu'à 3 plus fin ; à égalité, le plus fin. Après chaque image, `render` fait les bons niveaux pendant 4 ms (`refine`), et `busy` demande une autre image à la boucle de zveceditor. Les pixels du seau (`pixels`) sont toujours faits au bon niveau.
- **Le panneau `H`** a une ligne « image » : le temps du processeur et celui de la carte (moyennes sur 30 images, la carte par `EXT_disjoint_timer_query_webgl2`), les triangles, les appels, les sommets envoyés, les maillages gardés, et « refining » pendant le travail.
- **Ce qui reste.**
  - Tout au fond d'un zoom, un trait en dégradé très large peut coûter une dizaine de millisecondes à recalculer d'un coup, ses pièces étant encore des capsules.
  - Pendant le zoom, une image de l'appli est montée à 33 ms alors que tous les rendus restaient sous 16 ms. C'est peut-être l'enregistrement automatique du gros dessin, mais ce n'est pas vérifié.

## Le seau, étape B2 : décisions (2026-12-13)

Le but, décidé avant (« Le seau, étape B : décisions », révisé le 2026-12-13) : la zone s'arrête **au bord de l'encre** de ses traits, opaques comme translucides, avec une jointure parfaite en WebGL, à tout niveau de zoom. Il faut pour cela que la zone et l'encre aient exactement le même bord, c'est-à-dire les mêmes triangles.

Ses décisions :
- **Une copie de l'encre, pas des arcs** (révise « Format : des arcs ») :
  - la zone garde son contour au milieu des traits (B1) ;
  - elle emporte une copie des points de ses bords (positions, épaisseurs, avec l'ancre et le niveau de leur section), et elle retire l'encre de cette copie.
  
  Le rendu découpe la copie comme le trait (`strokePolygons`, même niveau, mêmes points) : ce sont les mêmes triangles, donc pas de liseré, et rien sous un trait translucide. Avec des arcs, les cordes de la zone et celles de l'encre ne seraient pas tombées aux mêmes points : un sous-point sur 8 aurait montré la page au bord, ou la zone serait passée 1/8 px sous l'encre. Et le bord exact d'une union de capsules aurait été plus dur à calculer.
- **Juste au-dessus de sa couleur** : la zone va au-dessus de ce qui lui donne sa couleur, sous ses détails. Ses bords peuvent être au-dessus ou en dessous d'elle, puisque leur encre est retirée. Les contradictions de B1 (un bord dessiné sous la couleur, un détail hors du groupe) ne retombent donc plus sur le contour en pixels.
- **Le morceau qui la borde** : de chaque trait, la zone copie les points qui la longent, plus quelques-uns de chaque côté pour que l'encre retirée dépasse les jonctions. Un long trait qui ne la borde que sur 20 points ajoute environ 1 Ko (un trait de 240 points en ajouterait 17). Dans le dessin de référence, une zone de 4 Ko passerait à 5 à 21 Ko selon ses bords.

Déjà décidé, et fait dans B2 :
- **Les zones bordées par ce qui leur donne leur couleur**, qui restaient en pixels en B1 :
  - un clic dans un trait rempli : la zone suit le bord intérieur de son encre ;
  - un clic dans une zone entourée de la page : la zone reprend son contour ;
  - un clic dans l'encre d'un trait épais : la zone est une copie de cette encre, moins celle des traits qui la croisent.
  
  Toutes deviennent exactes, sans liseré.
- **Le format version 5** :
  - chaque contour a sa propre ancre et son propre niveau ;
  - les copies d'encre, retirées ou ajoutées ;
  - le drapeau de zone infinie (pour A3).
  
  Les versions 1 à 4 se lisent toujours.

Choix faits sans lui, sauf objection :
- les zones déjà faites (format 4, jusqu'au milieu des traits) restent telles quelles : une zone ne connaît pas ses bords ;
- l'aperçu montre la zone exacte, comme en B1 ;
- si le contour exact n'explique pas les pixels, le repli garde le contour en pixels, comme en B1.


## Le seau, étape B2a : la copie de l'encre dans le moteur et le rendu (2026-12-13)

Fait (le seau ne fait pas encore de copies : c'est B2b) :
- **Le modèle** (`drawing.ts`) : une zone peut porter des copies d'encre (`InkCopy`). Une copie est une suite de points d'une section d'un trait, tels quels, avec l'ancre et le niveau de cette section, donc son premier point n'est pas à son ancre. Elle peut aussi porter :
  - l'encre de chaque point, quand celle du trait change le long de lui ;
  - `add`, si elle ajoute au lieu de retirer ;
  - une transformation, si le trait n'est pas placé comme la zone.
  
  Un contour peut avoir sa propre ancre et son propre niveau (`PlacedContour`).
- **Le format version 5** (`docs/drawing-format.md`) : `area.copies`, les contours en objet `{ anchor, zLevel, points }`. La lecture est stricte, et la version 4 se lit toujours (elle ignore `copies`, et refuse un contour en objet). Le drapeau de la zone infinie viendra avec A3.
- **Le placement** : les copies ne sont pas des sections du dessin. Le premier contour placé d'une zone les porte (`PlacedSection.copies`), placées par la transformation de la zone puis la leur, et `DrawableFill.copies` les passe au rendu.
- **Le clic et la pipette** (`insideDrawnFill`) : un point est dans la zone s'il est dans ses contours, dans l'encre d'une copie qui ajoute (s'il y en a une), et hors de l'encre de toute copie qui retire. Le rectangle et le fond regardent toujours les seuls contours : une copie qui retire est sous l'encre d'un trait, et ce qu'elle retire est déjà pris par lui.
- **Le rendu** : le pair-impair se fait en gestes (`invertParity`, `clearParity`, `coverParity`). Une zone avec des copies :
  1. inverse le bit sous ses contours ;
  2. l'efface sous chaque copie qui retire, avec les triangles et la matrice mêmes du trait (ses morceaux, quand son encre change) ;
  3. peint là où il reste, ou seulement sous les copies qui ajoutent, puis l'efface partout.

Vérifié dans le Chromium des tests :
- une zone au-dessus de son bord, avec la copie, donne la même image, octet pour octet, qu'au-dessous sans copie ;
- c'est vrai aussi pour un zigzag en dégradé qui s'épaissit et s'amincit (sans ses morceaux, la copie laissait 12 octets d'écart) ;
- pas un pixel de page dans la zone, à 1 et zoomé 2⁸ et 2²⁰ fois, dans un groupe tourné, et avec le trait dans un groupe tourné mais pas la zone ;
- sous un trait translucide, on voit la page à travers le trait, pas la zone ;
- une copie coupée en deux morceaux qui se chevauchent retire la même encre qu'une copie d'un seul tenant.

Le contrôle par mutation attrape tout, sauf une mutation : donner aux copies la taille minimale des traits. Elle ne change rien tant que la copie n'est pas plus petite qu'un pixel.

Pendant un zoom, le trait et sa copie peuvent être dessinés à deux niveaux voisins différents. Ils sont faits dans les mêmes images, donc en général au même niveau, et le bon niveau arrive en quelques images.

## Le seau, étape B2b : le seau retire l'encre de ses bords (2026-12-13)

Fait :
- **Ce que la zone copie** (`inkRuns`, `bucket-exact.ts`). Dans chaque section d'un bord, elle copie les points des segments dont l'encre passe à moins de 2 px de son contour, ou dedans, plus un point de chaque côté. Les bouts ronds de la copie ne sont pas découpés comme le trait à cet endroit, alors on les tient loin de la zone. Une section finit là où le trait est coupé : son bout se copie tel quel.
- **Les copies** (`inkCopies`, `bucket-shapes.ts`) : la section du trait, découpée à la suite des points copiés, avec la même ancre, le même niveau et les mêmes nombres. Elles gardent l'encre de chaque point quand elle change le long du trait, et la transformation du trait et de ses groupes, calculée comme le fait `placedSections`.
- **La place** (`bucketPlace`) : juste au-dessus de ce qui donne sa couleur, dans le groupe le plus profond qui le contient avec les détails. Les bords ne comptent plus. Un bord dessiné sous la couleur, ou un détail hors du groupe, ne retombent donc plus sur le contour en pixels.
- **L'aperçu** montre la zone exacte avec ses copies : le rendu la dessine avec le dessin, pas parmi les repères.
- **Le seau voit les copies des zones déjà faites** (`Shape.cuts`, `Shape.adds`) : une zone ne couvre pas l'encre qu'elle retire. On peut donc remplir à nouveau une zone faite par le seau, exactement.

Vérifié dans le panneau, avec 8 sous-points, sur un dessin d'essai : un anneau rose translucide, un anneau noir, un huit, un anneau en dégradé qui s'épaissit, un C épais fermé par un trait fin. Le dessin enregistré de Sébastien a été gardé de côté puis remis, identique.
- Les cinq seaux sont exacts.
- Une zone au-dessus de son trait opaque, avec sa copie, donne la même image, octet pour octet, que sans copie au-dessous, en vue d'ensemble et zoomée 2⁴, 2⁸ et 2²⁰ fois. C'est vrai pour l'anneau noir comme pour le dégradé.
- Sous le rose translucide, la page se voit à travers l'encre, sans jaune dessous. La zone donne la même image au-dessus ou au-dessous du trait, et aucun pixel du bord n'est plus clair qu'un mélange du jaune et du rose.
- La bouche du C et le croisement du huit, zoomés 8 fois, n'ont pas de liseré.
- Enregistré puis relu en version 5 : identique. Une zone pèse de 2,7 à 4,9 Ko, dont environ la moitié pour ses copies.

Le contrôle par mutation attrape les 10 mutations essayées, une fois ajoutés quatre tests :
- l'intérieur d'une zone sans l'encre de ses copies ;
- l'encre d'un bord en dégradé ;
- deux morceaux qui se rejoignent ;
- un nouveau seau dans une zone déjà faite.

Reste en pixels, comme en B1 : un bord vu à travers ce qui donne sa couleur (un voile translucide par-dessus).

## Le seau, étape B2c : les zones bordées par ce qui leur donne leur couleur (2026-12-13)

Fait (`exactZone` reçoit la forme sous le clic, la source) :
- **Une zone, ou un trait rempli, entourés de la page.** Vers l'extérieur, on ne trouve que la source. Le bord est celui de son intérieur : les contours de la zone, ou la ligne du milieu du trait, dont l'encre est copiée et retirée.
- **L'encre épaisse.** Depuis l'intérieur de l'encre de la source, le bord est le dehors de cette encre. Le contour suit les pixels, poussés de 2 px vers l'extérieur, et la zone ajoute une copie de l'encre de la source (`add`). Elle n'est peinte que là. Les traits qui croisent l'encre restent des bords, au milieu, et leur encre est retirée.
- **Un nouveau seau dans une zone** qui suit ses contours reprend toutes ses copies, ajoutées et retirées, placées là où cette zone est placée. Sans elles, une zone faite dans l'encre épaisse déborderait de 2 px.

Ce qui fait tenir l'encre épaisse :
- La copie ajoutée limite la peinture à l'encre. Le contour n'a donc qu'à contenir l'encre sans jamais y entrer, et un morceau de page qu'il prend en trop ne se peint pas.
- **Un point poussé dans l'encre, ou à moins d'un demi-pixel**, est retiré du contour. C'est le bout d'un creux étroit de la page, poussé vers son fond. Un petit trou de page dont tous les points sont dans ce cas disparaît : la zone passe dessus sans le peindre.
- **Au bout d'un creux**, l'encre d'en face est trop près pour dire où est le bord. Jusqu'à 8 points sans étiquette entre deux points le long de la même encre la suivent aussi.
- Là où le contour poussé se replie sur lui-même dans un creux, la boucle n'enferme que de la page. Je retirais d'abord ces boucles ; une fois les points dans l'encre retirés, cela ne changeait plus rien, alors ce code est parti.

Vérifié dans le panneau, avec 8 sous-points, sur un dessin d'essai (le dessin enregistré de Sébastien gardé de côté puis remis, identique) :
- six traits épais : un zigzag, une étoile à dix branches, un anneau, un gribouillis qui se croise, une spirale et un zigzag très serré ;
- remplis au seau dans trois vues (de 0,3 à 1 pixel d'écran par unité), ils donnent la même image, octet pour octet, que le trait repeint en jaune ;
- c'est vrai en vue d'ensemble, et zoomé 2⁴, 2⁸ et 2¹⁶ fois là où le contour passe le plus près de l'encre ;
- le C épais coupé d'un trait rouge s'arrête sous le trait, net ;
- un second seau dans un voile translucide rempli reste sur son encre ;
- enregistré puis relu : identique.

Tests :
- une propriété sur des pixels lissés comme à l'écran (une étoile, un trait qui se croise, un zigzag) : le contour n'entre jamais dans l'encre, et toute l'encre est dedans ;
- les trois cas dans l'éditeur ;
- le second seau sur une zone, dans un groupe tourné, ou tournée elle-même, ou passée au-dessus de son bord.

Le contrôle par mutation attrape 10 des 12 mutations essayées. Les deux autres ne changent rien de visible :
- fermer explicitement le contour d'un seul tenant, que le polygone ferme déjà ;
- la marge d'un demi-pixel autour de l'encre (sans elle, les essais restent justes ; je la garde, car les sous-points du bord tombent là).

Reste en pixels, comme avant :
- un bord vu à travers ce qui donne sa couleur (un voile translucide par-dessus) ;
- une encre épaisse en dégradé quand la tolérance n'en prend qu'une partie.


## Le seau, étape B3 : décisions (2026-12-13)

Depuis B2, la zone s'arrête au bord de l'encre : un trou à l'encre exacte d'un détail ne change l'image que sous un détail translucide, ou si l'on déplace ce détail après coup. Décisions de Sébastien :
- **Les trous suivent l'encre exacte** (révise « à la moitié de son épaisseur ») : chaque trait d'un détail est retiré par une copie de son encre, toutes ses sections, comme les bords en B2. L'intérieur d'un trait rempli fait un trou à sa ligne du milieu (sous son encre), et une zone de détail un trou à ses contours. Une zone de détail qui ajoute de l'encre (faite dans l'encre épaisse) fait un trou de cette encre.
- **Tous les détails de la zone font un trou** : tout ce qui est au-dessus de sa couleur, dans la zone, sans la border ; un point visible comme un dessin caché dix niveaux plus bas.
- **Tout est copié**, quel que soit le poids (environ 41 octets par point : un dessin caché de 5 000 points ajoute environ 200 Ko) ; au-delà de 10 000 points copiés, le message du seau le dit.
- **L'outil** : le troisième de `².F.scroll`, après le trait et le seau.

Ce que ça demande au moteur (B3a) : un trou à la ligne d'un détail placé dans un groupe tourné doit être placé comme lui. Un contour de zone à ancre propre (`PlacedContour`) peut donc porter sa propre transformation, comme une copie d'encre : une clé facultative du format version 5, comme le drapeau de zone infinie à venir. Un trait rempli de plusieurs sections fait un seul trou : ses points sont pris dans le repère de sa section la plus profonde (une erreur relative de 2⁻⁵², sous son encre).

### B3 fait

- **Moteur (B3a)** : `PlacedContour.transform`, facultative, écrite seulement quand elle existe. `placement.ts` la compose après celle de la zone (et de ses groupes). Le format le décrit (`docs/drawing-format.md`).
- **Éditeur (B3b)** : `FILL_TOOLS` gagne `"holes"`. Dans `bucketPlanAt`, chaque détail passe par `detailHoles` (`bucket-shapes.ts`) :
  - un trait : une copie retirée de toutes ses sections, entières ;
  - un trait rempli : en plus, un trou à son intérieur ;
  - une zone : ses contours, chacun avec sa propre ancre ;
  - une zone qui ajoute de l'encre : ses copies ajoutées, devenues retirées.
- **Placement des trous** : ils sont placés par la transformation du détail (`transformAt`), puis par l'inverse de celle de la zone au moment de l'insertion, comme les copies.
- **Quand l'intérieur fait un trou** : seulement si l'intérieur du détail est tout dans la zone (`polygonsWithin` : tous ses sommets dedans, et aucun côté qui croise le contour). Sinon le trou peindrait hors de la zone, par la règle pair-impair ; le détail ne garde alors que sa copie d'encre.
- **L'aperçu et les messages** :
  - l'aperçu montre les trous ;
  - le plan gardé pour un pointeur immobile change avec l'outil ;
  - le message dit le nombre de détails, et le nombre de points copiés au-delà de 10 000.
- **Vérifié** :
  - un essai dans le panneau Browser (un point, un triangle rempli, une zone à trou, un groupe tourné et réduit) : en tout pixel, zone seule + détails seuls = 1 exactement (écart 0,00), à 2³, 2⁸ et 2¹⁶, droit et à ×1,37 ;
  - l'aller-retour JSON est identique ;
  - une spirale de 12 000 points donne le message « 12,027 points of their ink copied » ;
  - toutes les mutations sont attrapées : 5 sur 5 pour B3a, 16 sur 16 pour B3b.

## Le seau, étape A3 : décisions (2026-12-13)

La croissance au-delà de l'écran et la zone infinie, décidées le 2026-12-06 (« Le seau : décisions », « Le seau parfait : décisions ») ; restait le comment. Décisions de Sébastien :
- **Par carreaux** de la taille de l'écran, au zoom du clic, rendus sans être montrés, **à la finesse de l'écran** (×1,5 chez lui : 1 536 × 1 152 pixels par carreau), pour qu'un trait qui borde la zone à l'écran la borde partout pareil.
- **Exacte à chaque carreau** : l'objet existe dès le clic, et à chaque carreau ajouté il reprend son contour exact (B), jamais de liseré, même pendant la croissance.
- **Le coût, mesuré** sur son dessin et son écran : par carreau, 5 à 8 ms pour les pixels, 35 à 125 ms pour la zone en pixels, 45 à 150 ms pour le contour exact et les copies, soit 0,1 à 0,3 s ; une zone de 100 écrans prend 10 à 30 s. (L'estimation donnée avant la mesure, 30 à 40 ms, était trop basse.) Le contour exact se fait carreau par carreau, et les carreaux sont recousus le long de leurs bords : être exact à chaque carreau coûte au total autant qu'être exact à la fin, et non deux fois plus comme annoncé.
- **Dans un Web Worker** : les pixels sont rendus sur la page par la carte graphique ; la zone et le contour exact se calculent à côté, donc la vue reste fluide pendant toute la croissance.
- **La zone infinie : longer le dessin seul**. Un carreau où aucun objet ne passe est de la page : il est sauté, sans rendu. Seuls les carreaux qui touchent de l'encre sont rendus, si bien que le coût suit le tour du dessin, pas la surface. Jusqu'à la fin, la zone grandit comme une zone finie ; quand le tour est fait, elle devient infinie (« tout, sauf l'intérieur de ses bords »). `Échap` avant : on garde la partie trouvée.
- **Les étapes** :
  - **A3a**, la croissance d'une zone finie : les carreaux, `Échap`, `Ctrl+Z`, la vue libre ;
  - **A3b**, la zone infinie : le drapeau du format version 5, le rendu, le clic, la pipette ;
  - **A3c**, dessiner pendant la croissance : un trait neuf devient un bord si le seau ne l'a pas dépassé.

### A3a fait : la croissance d'une zone finie

- **Les carreaux** (`bucket-growth.ts`) : de la taille de l'écran, vus par la caméra du clic, décalée d'un nombre entier de pixels (`pan`).
  - Seul leur cœur compte : l'écran moins une marge de 48 px d'écran sur chaque côté, que les voisins voient aussi. Ainsi, une fente près d'une couture se ferme comme ailleurs.
  - Un carreau part des graines que ses voisins lui envoient : les pixels de la zone juste hors de leur cœur.
  - Un carreau déjà fait n'est refait que si une graine tombe hors de ce qu'il a atteint sur le pourtour de son cœur.
  - La croissance ne va pas hors de la boîte exacte du dessin, agrandie d'un écran : une zone qui en sort s'arrête là, et le message dit qu'elle continuerait (A3b).
- **Un carreau** (`bucket-tile.ts`, `growTile`, dans un Web Worker, `bucket-worker.ts`) :
  - `tileZone` (`bucket.ts`) étend le seau des pixels à plusieurs graines, à une couleur donnée (celle du clic), coupé au cœur. Elle dit si la zone ferme les fentes ; c'est décidé au premier carreau, comme le faisait le seau à l'écran.
  - `exactZone` travaille sur le cœur, sans changement : son bord « écran » est le bord du cœur.
  - Il renvoie les contours dans les coordonnées du clic, s'ils sont exacts, les bords, les encres qui tiennent la zone, les détails (par leur place dans le dessin), et les graines des voisins.
- **La couture** (`stitched`) :
  - les points à moins de 10⁻⁶ px d'une couture y sont ramenés ;
  - les morceaux de contour le long d'une couture s'annulent quand ils vont dans les deux sens, et ce qui reste (une zone coupée là) demeure ;
  - les chaînes se raccordent par leurs bouts, à 10⁻⁶ px près ;
  - un bout qui ne trouve rien (un carreau en pixels à côté d'un carreau exact) va au départ libre le plus proche.
- **L'éditeur** :
  - le clic du seau crée la zone de l'écran comme avant ; si elle touche le bord de l'écran, la croissance démarre (`growthJob`, `growthResult`) ;
  - à chaque carreau, la zone est refaite à partir de tous les carreaux (contours, copies d'encre, trous, place), dans la même action ;
  - la zone de l'écran reste jusqu'à ce que les carreaux autour du clic soient faits, pour ne pas montrer la marge vide ;
  - `Échap` arrête la croissance et garde la zone (« stopped before its end ») ; `Ctrl+Z` l'enlève ; tout autre changement du dessin l'arrête en la gardant ;
  - un carreau d'une croissance finie est ignoré (les croissances sont numérotées).
- **La page** : un carreau est rendu par image, juste avant le dessin de l'écran, puis calculé par le worker ; le message dit le nombre d'écrans à mesure.
- **Vérifié** :
  - les tests : `tileZone`, la grille, la couture (deux et quatre carreaux, un anneau dont le trou traverse une couture, des bouts presque confondus), la croissance (graines, retours, limites), et l'éditeur (un cadre de plus de 30 carreaux rempli exactement, `Échap`, `Ctrl+Z`, la vue bougée, un trait ajouté, le seau à trous hors de l'écran, une zone qui sort du dessin) ;
  - le panneau Browser, sur un cadre de 2 600 × 2 000 px avec un mur, une fente fermée, des points et une vague :
    - la zone remplit tout à gauche du mur ;
    - zone seule + bords seuls = 1 exactement sur les coutures où passent les bords, à 2⁰, 2³, 2⁸ et 2¹⁶ ;
    - 12 écrans en 1,45 s, sans image de plus de 9 ms pendant la croissance (le panneau visible) ;
    - `Échap`, `Ctrl+Z` et l'aller-retour du fichier sont justes.
  - **Contrôle par mutation** : 24 modifications. Au premier passage, 8 survivaient :
    - 7 venaient de trous dans les tests, bouchés : les graines venues de la bande reprise vers les bords, le raccord des bouts trop serré, le recalage sur la couture, un carreau d'une croissance finie, la zone de l'écran gardée, les carreaux en pixels comptés, et l'exactitude d'un carreau ;
    - 1 était du code inutile, retiré : l'écart des restes de couture plus courts que 10⁻⁶ px, que le raccord des bouts efface déjà.

