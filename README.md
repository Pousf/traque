# Traque

Chasse à l'homme grandeur nature dans le navigateur : rôles, cercle autour des chassés, chat écrit des chasseurs.

## Mettre en ligne

1. Sur github.com : **New repository**, nomme-le `traque`, puis **uploading an existing file**.
2. Glisse tout le contenu du dossier décompressé (y compris le dossier `public`), puis **Commit changes**.
3. Sur render.com : connecte-toi avec GitHub, **New > Web Service**, choisis le dépôt `traque`.
4. Vérifie : Language `Node`, Build Command `npm install`, Start Command `npm start`, Instance Type `Free`. Valide.
5. Ouvre l'adresse en `https://….onrender.com` sur les téléphones.

Le fichier `render.yaml` permet aussi de passer par **New > Blueprint**.

## Jouer

- Le créateur est maître du jeu (★) : il distribue les rôles, règle la partie et la lance.
- Écran allumé et page ouverte pendant toute la partie.
- Le chassé attrapé appuie sur « Je suis pris ».
- Jouez dans une zone autorisée, et restez prudents en traversant les routes.

## En local

`npm install && npm start`, puis http://localhost:3000. Sur téléphone, le GPS exige une adresse en https.

## Limites

- Les parties sont en mémoire : un redémarrage ou un déploiement les efface.
- Le GPS du navigateur s'arrête si le téléphone est verrouillé.
- Un joueur peut truquer son GPS avec une appli tierce.
