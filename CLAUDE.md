# eurekanvas : notes de travail pour Claude

## Le projet

Un moteur de canevas infini (pas de limite en largeur, hauteur ni profondeur, on peut zoomer pendant qu'on dessine), et les applis construites dessus :

- `packages/engine/` : le moteur (nombres exacts, caméra, traits en sections, choix de ce qu'on dessine, format JSON). Pur : testable sous Node, ne connaît aucune bibliothèque de dessin.
- `packages/renderer-fabric/` : le rendu avec fabric.js 7 (implémente l'interface `Renderer` du moteur).
- `apps/mathgame/` : des activités maths par manipulation d'objets, comme des niveaux d'un jeu de logique (façon sokoban). L'élève se trompe beaucoup, puis comprend, et progresse en s'amusant. En ligne sur https://mathgame.fr.
- `apps/zpixeleditor/` : un éditeur pixel (un bon vieux paint) avec des pixels parfaits à n'importe quel niveau de zoom. Pour https://zpixeleditor.com.
- `apps/zveceditor/` : un éditeur vectoriel « 2,5D » : on peut changer le niveau de zoom pendant le tracé d'une courbe à main levée.
- `docs/ideas/` : les idées du projet, classées.

## Décisions (2026-10-18)

- **Approche** : noyau neuf + portage par morceaux. On ne refactore pas l'ancien monolithe : on réécrit le noyau (caméra à zoom infini, coordonnées, zones de rendu, dessin) avec des tests, puis on porte le contenu maths au besoin. Voir `docs/audit-ancien-moteur.md`.
- **Langage et outillage** : TypeScript, Vite, Vitest, workspaces npm (`packages/*`, `apps/*`).
- **Premier tronçon** : le zoom pendant le tracé (cœur de zveceditor). Conception et décisions dans `docs/noyau.md` :
  - rendu avec **fabric.js 7.4.0**, derrière une petite interface de rendu (un Canvas 2D direct reste possible plus tard) ;
  - positions et zoom en **rationnels dyadiques `BigInt`** (`n / 2^e`), repli sur decimal.js si le prototype échoue ;
  - un trait qui traverse plusieurs niveaux de zoom est **découpé en sections**, une par niveau entier (ancrage exact + points en flottants locaux) ;
  - chaque point porte son **épaisseur**, choisie pour être constante à l'écran au moment du tracé, et le trait est dessiné en capsules effilées : dégradé continu, pas de coupure par cran de molette (contrairement à l'ancien code).
- **Stylo de zveceditor** : lisse par défaut, avec une « corde » (`apps/zveceditor/src/rope.ts`) dont la longueur suit la vitesse de la main (la distance parcourue en 50 ms, entre 4 et 128 px d'écran). `P` passe du stylo brut à la corde fixe (16 px), puis à la corde-vitesse ; `[` et `]` règlent la longueur ou le retard. Au relâchement, rien n'est ajouté : le trait s'arrête au pinceau (ce qu'on voit pendant le tracé est ce qu'on obtient). `²` + `B` + molette règle l'épaisseur du pinceau, comme le ferait un zoom (plus épais vers soi), même pendant un trait ; taper `S` en dessinant la change pour ce trait seulement. Un cran de zoom ou de pinceau fait glisser l'épaisseur sur 30 px de tracé, ou 3 fois la brosse au-delà de 10 px, ce qui évite les bosses. Le bouton droit ou du milieu déplace la vue même pendant un tracé, bouton gauche enfoncé. Les boutons se lisent dans le masque `event.buttons` (un second bouton ne produit pas de `pointerdown`).
- **Dessins de zveceditor** : enregistrés automatiquement dans le navigateur (IndexedDB, avec la vue). `Ctrl+S` télécharge un fichier `.zvec.json` (format `eurekanvas/drawing` version 3, `docs/drawing-format.md`), `Ctrl+O` ajoute les objets d'un fichier, `K` efface tout, et `Ctrl+Z` annule la dernière action (un trait, un ajout ou un effacement). `Maj` + molette zoome la vue par 2 exactement : un cran avant puis un cran arrière reviennent à la même vue.
- **Dessiner et sélectionner, comme l'ancienne version** : on dessine en tenant `²` (touche `Backquote`) puis le bouton gauche ; tous les traits d'un même appui sur `²` forment un objet (un groupe). Sans `²`, le bouton gauche sélectionne (clic, Maj, Ctrl pour l'objet du dessous, rectangle selon le sens comme AutoCAD, depuis le vide, ou de n'importe où avec Maj, qui ajoute) et, sur un objet, le tient : glisser le déplace, la molette l'emporte en profondeur, `Échap` remet tout, la vue comprise. Les flèches déplacent la sélection, ou la caméra sans sélection ; `S` + molette change l'échelle de la sélection, `S.lmb` aussi (la distance au centre du cadre). `Ctrl+A`, `Espace` + `Ctrl+A`, `Suppr`, Maj+G et Maj+B s'appliquent à la sélection. L'altération modifie une partie d'un groupe sans le casser : Alt + clic descend d'un niveau, Maj + Alt + clic remonte (`packages/engine/src/part.ts`). `Ctrl+C`, `Ctrl+X` et `Ctrl+V` passent par le presse-papiers du système ; `Ctrl+Alt+V` colle la dernière copie dans le groupe de la sélection. Chantier en quatre étapes, terminé ; les décisions sont dans `docs/noyau.md`, « La sélection : décisions ». L'interface n'affiche que le dessin : `H` montre le panneau, et les messages passent en bas de l'écran.
- **Rotation** (décisions dans `docs/noyau.md`, « La rotation : décisions ») : la vue tourne (`R` + souris autour du milieu de l'écran, seulement sans sélection ou en portant un objet, Maj par crans de 15°, `R`+Maj+`H`/`G`, ou `R`+`H`/`G` sans sélection, pour un quart de tour, `R` + relâcher `Espace` pour revenir droit). Chaque objet peut garder une transformation (`packages/engine/src/transform.ts` : similitude, pivot exact près de l'objet, position exacte), et tout ce qui dessine ou trouve les objets passe par leurs sections placées (`placement.ts`). La sélection tourne avec `R`+`H`/`G` et `R` + bouton gauche, se retourne avec `F`+`H`/`V`, et se redresse avec `R` + relâcher `Espace`. Sans sélection (ou avec Maj), `F`+`H`/`V` retournent la vue (la caméra porte un miroir) ; `F` + relâcher `Espace` remet la vue, ou chaque objet sélectionné, à l'endroit et droit. Les angles sont en degrés, exacts pour les quarts de tour. `R`, `S` ou `F` tenus montrent des repères autour de la sélection (flèches courbes hors des coins, carrés sur les coins, doubles flèches hors des côtés) ; `F.lmb` sur une double flèche retourne la sélection selon les axes de son cadre. La touche `1` est libre.
- **Un trait à tout niveau de zoom** (décisions dans `docs/noyau.md`, « Voir un trait à tout niveau de zoom ») : le canvas d'un navigateur calcule en simple précision, donc une section qui s'étend à plus de ~4 millions de pixels ne lui est pas donnée telle quelle. Son contour est calculé exactement et coupé à l'écran (`packages/engine/src/far.ts`) : un trait ne disparaît plus, à aucune profondeur. Une encre plus épaisse que le plus petit côté de la fenêtre est un fond : elle ne se prend ni au clic, ni au rectangle, ni par `Ctrl+A`, et une bande hachurée sur les bords de l'écran la signale.
- **Couleur** (décisions dans `docs/noyau.md`, « La couleur : décisions ») : `C.scroll` parcourt les couleurs d'iC legacy, `X.scroll` tourne la teinte (15° par cran), `W.scroll` (la touche à gauche de `X`) règle la luminosité et `V.scroll` l'opacité, par 10 % ; `C` seul est la pipette. Deux encres : en mode dessin, ces gestes règlent le pinceau, montré par une preview (disque de sa taille et pastille à côté du pointeur) ; en traçant, l'encre glisse vers la nouvelle comme l'épaisseur, en dégradé (après `C` ou la pipette, jusqu'à 8 fois plus longtemps selon l'écart des deux encres), et un dégradé d'opacité ne fonce nulle part. `W` garde la teinte de chaque encre et de chaque trait changé : du blanc ou du noir, on revient à la couleur, pas au gris. Hors mode dessin, ils règlent une encre générale et la donnent à la sélection, ou sinon à l'objet sous le pointeur ; `C.rmb^` la donne à l'objet sous le pointeur. `B.C.scroll`, `B.X.scroll` et `B.W.scroll` règlent la page (`B` d'abord : l'ordre compte). Chaque trait porte son encre (couleur, opacité), dessinée d'une seule couche. La saisie de nombres d'iC legacy passera sur `N` avec mathgame.
- **Notation des gestes** (celle de Sébastien ; à employer dans les questions et les docs) : elle garde l'ordre des appuis, la première touche désignant le sujet et le dernier élément étant l'événement qui agit. `C.scroll` = la molette pendant que `C` est tenu ; `R.H` = `H` relâché pendant que `R` est tenu ; `C^` = `C` relâché ; `C` seul = `C` relâché sans rien d'autre pendant l'appui ; `^` au milieu d'une chaîne pour un relâchement qui compte (`².C.²^.B.scroll`) ; `scroll↓` vers soi, `scroll↑` vers l'écran ; `lmb`, `rmb`, `mmb` pour les boutons de la souris. L'ancienne version (`3DRoom+ic.html`) s'appelle **iC** ou **iC legacy**.

## Commandes

Depuis la racine : `npm install`, `npm test` (Vitest, tous les workspaces), `npm run build`, et `npm run dev --workspace @eurekanvas/zveceditor` pour lancer la page jouable (http://localhost:5173).

## Workflow git

- **Ne jamais commit ni pousser sans demande explicite** (« commit », « pousse », « commit et pousse »). Avant un commit, montrer les fichiers concernés et le message.
- Messages de commit en français, courts, à l'impératif (« Ajoute le zoom molette »).
- **Code en anglais pur** : identifiants, commentaires, noms de tests, clés JSON et noms de fichiers de code, sans mots français ni franglais, pour que des gens qui récupèrent le code ne soient pas surpris. Les notes de travail dans `docs/` restent en français, sauf les spécifications destinées à des lecteurs tiers (`docs/stroke-format.md`, en anglais). Une partie d'un trait dessinée à un niveau de zoom s'appelle `Section` (pas « bout » : Sébastien employait ce mot au sens anglais de *round*, comme dans `DrawingBout` de l'ancien code).
- On travaille sur `main`. Pour un gros chantier : une branche et une PR, si Sébastien veut relire avant de fusionner.
- L'email de commit est réglé localement dans ce repo (`sebastien_hugot@protonmail.com`). Ne pas modifier la config git globale.

## Références (lecture seule, ne jamais y écrire)

- `C:\DEV\infiniteCanvas-main\3DRoom+ic.html` : **version la plus récente** de l'ancien moteur (mai 2025, en avance sur GitHub, pas sous git).
- `C:\DEV\__SHUCLAUDE\a-user-interface` : ancien moteur + mathgame (fabric.js, `3DRoom+ic.html` ~127 000 lignes, `lib/`). Les défis maths se lancent avec `3DRoom+ic.html?challenge=...`, depuis `index.html`.
- `C:\DEV\__SHUCLAUDE\zpsite` : ancien serveur express de zpixeleditor.com (sert `3DRoom+ic.html` en injectant une sauvegarde `.shu`).
- `C:\DEV\__SHUCLAUDE\iC__recherche` : recherches autour du canevas infini.
- Les idées : `still_shute.txt`, `programmashute.txt`, `_book/still_book.md` dans `a-user-interface`.
- Repères de lignes (zoom, dessin, maths, défis, slots) dans `3DRoom+ic.html` : tableau « Repères pour le portage » de `docs/audit-ancien-moteur.md`.

## Hébergement

- mathgame.fr : hébergement Apache (fichiers statiques), sert une ancienne version du moteur.
- zpixeleditor.com : VPS OVH (`51.91.255.236`), node/express derrière nginx et pm2. Hors ligne depuis 2025.
