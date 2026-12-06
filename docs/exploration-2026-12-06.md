# Exploration de zveceditor en dessinant (2026-12-06)

Pendant un tour de vélo de Sébastien : dessiner avec zveceditor pour en explorer les possibilités, librement, puis préparer le prochain chantier. Les dessins ont été faits dans le panneau Browser de l'appli, avec des événements synthétiques (clavier, souris, molette) passant par `main.ts`, comme le ferait une main : le code n'a pas été modifié. Chaque dessin est enregistré dans `docs/exploration-2026-12-06/`, en `.zvec.json` (à ouvrir avec `Ctrl+O`) et en image.

Pour enregistrer sans ouvrir de fenêtre chez Sébastien, la page garde le fichier que prépare `Ctrl+S` sans suivre son lien de téléchargement, et l'envoie à un petit récepteur local (`drawings-receiver` dans `.claude/launch.json`, un script node du scratchpad). Les trois premiers essais de `Ctrl+S` ont ouvert la fenêtre d'enregistrement chez lui : c'est ce qui a fait changer de méthode.

## Les dessins

| Fichier | Ce que c'est | Ce qu'il exerce |
|---|---|---|
| `01-maison-de-nuit` | Une maison, une colline, des étoiles, la lune, une page bleue | traits droits, couleurs de la liste, épaisseurs, page `B.C` |
| `02-spirale-en-dents-de-scie` | Une spirale tracée en zoomant par crans entiers pendant le trait | le zoom pendant le tracé, par crans |
| `03-spirale-qui-plonge`, `03b-…-vue-de-pres` | La même, avec un zoom fin à chaque point : une spirale logarithmique qui descend d'environ 25 niveaux, la teinte tournant | zoom fin pendant le tracé, glissement de teinte, vue profonde |
| `04a-paysage` → `04b-dans-la-mare` → `04c-dans-l-oeil-du-poisson` | Un paysage ; un poisson dessiné au fond de la mare (30 crans plus bas) ; une galaxie dans l'œil du poisson (32 crans plus bas encore). Du paysage, rien ne se voit | dessins dans des dessins, fonds, vues successives |
| `05-fleur` | Huit pétales copiés-collés, tournés de 45° en 45°, portés à leur place ; un pétale recoloré par l'altération ; la fleur agrandie (`S.lmb`) et retournée (`F.lmb`) | copier-coller, `R.lmb` avec `Maj`, porter, groupes, altération, les nouvelles poignées |
| `06-tourbillon-arc-en-ciel` | Une spirale vers l'extérieur pendant que la vue recule : le trait s'épaissit tour après tour, la teinte fait le tour du cercle, l'opacité baisse | dézoom pendant le tracé, teinte et opacité qui glissent |
| `07-arbre-fractal`, `07b-arbre-de-pres` | Un arbre de 1 022 branches sur 9 générations : avant chaque nœud, la vue plonge (×1,54) et se déplace au bouton du milieu, si bien que chaque génération est dessinée à la même taille à l'écran et deux fois plus fine dans le dessin. Écorce, feuilles, fleurs de cerisier aux pointes | beaucoup d'objets, zoom et déplacement de la vue, temps (10,7 s pour tout dessiner) |
| `08a`, `08b`, `08c` : le dessin non prévu | Voir plus bas | un jeu à règles, sans image en tête |

### Le dessin non prévu

Sébastien demandait un dessin dont je n'aurais pas prévu le résultat. Je me suis donné une règle de jeu avant de commencer, sans image en tête, et le hasard venait de l'horloge (graine 25 599 501 : page bleue, encre violette au départ) :

- un seul fil : chaque trait part de là où le précédent s'est arrêté ;
- avant chaque trait, le fil « regarde » 40 px devant lui : s'il y a déjà de l'encre, il tourne de 120° ; sinon il dévie de 15° ;
- plus il y a d'encre autour de lui, plus le trait est long ; la parité de cette densité donne le sens de sa courbure ;
- la teinte avance de 15° à chaque trait, l'épaisseur suit un cycle de 3 à 21 px ;
- tous les dix traits, la vue plonge de deux crans là où se trouve le fil ; s'il sort de l'écran, la vue le suit.

Une première version lisait les pixels de la page pour « regarder », mais le panneau Browser était caché : la page ne se redessinait plus et le script attendait une image qui ne venait pas. La règle a gardé son principe, avec la mémoire des traits déjà faits au lieu des pixels.

Ce qui en est sorti, en 90 traits : d'abord un grand anneau perlé, parce qu'en tournant de 15° à chaque trait le fil ne rencontrait rien. Puis, à partir du trait 39, il a commencé à se cogner à lui-même (19 demi-tours en tout), et les plongées l'ont fait s'emmêler de plus en plus petit. Vu de loin, ça ressemble à un escargot, ou à une oreille, avec une pelote au cœur : `08a` la vue d'ensemble, `08b` la pelote de près, `08c` la fin du fil.

## Ce qui marche bien

- **Le zoom pendant le tracé** est vraiment le geste qui rend ce logiciel unique : une spirale qui s'enfonce de 25 niveaux en un seul trait, et qu'on peut ensuite explorer de près.
- **Les dessins cachés** : un monde dans la mare, une galaxie dans l'œil du poisson, invisibles du paysage. Ça donne envie de raconter des histoires.
- **La précision** : dix crans de 15° avec `Maj` donnent exactement 45°, le déplacement de la vue au bouton du milieu est exact au pixel aller et retour, et les fichiers rouvrent tels quels.
- **Les dégradés** en traçant sont doux, et les poignées font ce qu'elles annoncent : `S.lmb` (« ×1.26 »), `F.lmb`, `R.lmb` (« 45° »).
- **La tenue** : 1 023 objets dessinés en 10,7 s, aucune erreur dans la console de toute la séance.

## Bugs

1. **La bande hachurée des fonds s'affiche sans fond visible** (corrigé le jour même, voir `noyau.md`, « Les finitions de l'exploration »). Dans `03b`, la vue proche de la spirale montre la bande sur les bords, alors qu'aucune encre du grand tour extérieur n'est à l'écran (1 pixel rouge sur 45 000). Cause, dans `selectDrawableSections` (`render.ts`) : de près, une section est un fond dès que son encre est plus épaisse que l'écran et que sa boîte touche l'écran, même si son encre n'y est pas ; de loin, seul un contour réellement à l'écran compte, ce qui est juste. Pour reproduire : une spirale épaisse dont on regarde le centre vide. Vu une fois dans le navigateur, confirmé en lisant le code.

## Ce qui gêne

1. **`P` ne dit rien** : le stylo change sans message ; panneau caché, on ne sait pas lequel on a.
2. **`F.lmb` ne dit rien** non plus après un miroir ; `R.lmb` et `S.lmb` affichent l'angle et le facteur.
3. **Les doubles flèches de `F` sont petites** et fines à côté d'un dessin chargé (capture de la fleur).
4. **Le vert et le violet de la liste sont déjà sombres** (luminosité 25 %) : trois crans de `W` vers soi les mènent au noir. La tige de la fleur est devenue noire ainsi.
5. **Le zoom par crans laisse des marches dans le trait** : chaque cran agrandit le dessin d'un coup sous le pointeur, et le point suivant revient où est la main (`02`). Un zoom fin donne une courbe parfaite (`03`).
6. **Pas de remplissage** : une forme pleine demande des traits très épais, et la brosse s'arrête à 128 px ; le poisson et les pétales sont faits ainsi.
7. **Pas de pivot à choisir** : pour mettre des pétales autour d'un centre, il faut tourner chacun autour du sien, puis le porter à sa place.
8. **Un monde caché ne se retrouve pas** : sans savoir où il est, rien ne signale le poisson dans la mare.
9. **Revenir exactement en arrière** dans la vue est difficile : un cran avant (×1,2) et un cran arrière (×0,8) ne s'annulent pas, et l'écart s'accumule (l'arbre en garde une trace de 10 px au premier nœud).

## Idées

- **Un zoom doux pendant le tracé** (animé, ou par petits pas quand on tient la molette), pour éviter les marches de la gêne 5 ; c'était dans la « suite possible » de `noyau.md` : « Animer le zoom ».
- **`Maj` + molette pour zoomer la vue par puissances de 2 exactes**, comme pour l'objet porté : revenir au même endroit devient possible, et les dessins à plusieurs niveaux se font sans dérive.
- **Un pivot** : `R.lmb` autour du point où l'on a cliqué avec une touche de plus, ou une copie répétée en cercle (« peigne » ou « réseau polaire »).
- **Un signe discret des mondes cachés** : un point qui scintille là où il y a du contenu trop petit pour être vu, ou un retour vers le contenu (« ne jamais se perdre dans le vide », feuille de route A2).
- **Le remplissage d'une forme fermée**, ou une brosse plus large en dézoomant automatiquement.
- **Des couleurs de la liste plus claires** (le vert et le violet à 50 % de luminosité), ou `W` qui s'arrête un cran avant le noir.

## Le prochain chantier : des pistes, et les questions à se poser

### Piste 1 : les finitions vues en dessinant (une demi-journée)

Les gênes 1 à 4 et 9, et le bug des fonds. Petit, sans risque, et tout de suite visible.

Questions :
1. Lesquelles ? Toutes (recommandé), ou seulement le bug et les messages ?
2. Pour revenir en arrière : `Maj.scroll` par puissances de 2 pour la vue (recommandé), ou un retour à la vue précédente (une pile de vues, `Échap` quand rien n'est sélectionné) ?
3. Les couleurs de la liste : éclaircir le vert et le violet (et garder l'ordre d'iC legacy), ou laisser la liste d'iC telle quelle ?

### Piste 2 : B1, le peigne et les pinceaux (deux ou trois jours)

La seule « ★★★★ » de B1 est le peigne (`pointerComb`, L11369) : plusieurs traits à la fois, la souris en guidant plusieurs. Avec `combSetup` (L10660), on clique les points de départ avant de dessiner. Avec la symétrie et la répétition en cercle, il donnerait la fleur en un seul geste. Viennent ensuite la pipette de tout le pinceau (`brushPicker`, L11309 : épaisseur, encre, stylo) et la pause du trait (L10601).

Questions :
1. Le peigne d'abord (recommandé), ou la pipette de pinceau, plus petite ?
2. Comment définir les dents : en cliquant leurs points de départ avant de tracer (`combSetup`), ou par des modèles (symétrie gauche-droite, N rayons autour d'un centre, une rangée) ?
3. Chaque dent est-elle un trait à part, ou les dents d'un même geste forment-elles un objet (un groupe), comme les traits d'un même appui sur `²` ?
4. Quelle touche tenue pour le peigne ?

### Piste 3 : A2, ne jamais se perdre (deux jours)

Le signe des mondes cachés (gêne 8), le retour vers le contenu quand on a trop dézoomé, et des points de vue enregistrés (`povs`) qu'on rappelle. Les « ★★★★ » d'A2 (`gotopov` le long d'un chemin, `cameraScroll`) demandent les usages d'A1 pour aller loin, mais les débuts n'en ont pas besoin.

Questions :
1. Que signaler d'un contenu trop petit : un point lumineux à sa place (recommandé), une flèche sur le bord de l'écran vers le contenu hors champ, ou les deux ?
2. Les points de vue : une touche pour en enregistrer un, et une molette pour passer de l'un à l'autre (comme `povScroll`) ?
3. Le retour vers le contenu : automatique quand l'écran est vide depuis un moment, ou sur une touche ?

### Piste 4 : A1, le socle des usages (une à deux semaines)

`icUse` et `useScroll` (L19603, L19625) : zveceditor, zpixeleditor et mathgame comme trois usages d'un même canevas, la molette passant de l'un à l'autre, « enfin la solution à l'absence de menus ». C'est la clé de toute la branche moteur, et de zpixeleditor comme usage. C'est aussi le plus gros chantier, et il demande d'abord une conception.

Questions :
1. Commencer par la conception seule (un document de décisions, sans code), ou par un prototype à deux usages (zveceditor et un zpixeleditor minimal) ?
2. Quelle touche pour `useScroll` ?
3. Les dessins de chaque usage dans un même fichier (un monde partagé), ou un fichier par usage (`document`, L20134) ?

**Mon avis** : la piste 1 d'abord, courte et utile tout de suite, puis la piste 2 ou la 4 selon l'envie. La 2 rendrait zveceditor bien plus riche à dessiner (la fleur en un geste) ; la 4 ouvre tout le reste, mais demande une conception à deux avant la moindre ligne.
