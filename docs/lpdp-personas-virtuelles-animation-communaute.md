# Personas virtuelles & animation temporaire de la Communauté LPDP

> **Projet :** La Plateforme du Portable (LPDP)  
> **Sujet :** Décision produit concernant l’usage de personas virtuelles pour amorcer temporairement l’activité de la Communauté.  
> **Date :** 18 août 2026  
> **Contexte :** complément du dossier principal « Content Engine & Community Automation ».

## 1. Situation actuelle

Le projet est déjà arrivé à la phase de création du **Content Engine**. La communication entre le Content Engine local et le projet Laravel via l’**Automation Gateway** fonctionne : un premier contenu texte de test a été déposé avec succès dans la vraie Communauté.

Le test est actuellement présenté avec un compte nommé :

```text
LPDP Actu (agent automatisé)
```

Le prochain chantier envisagé est l’intégration du LLM local.

Avant cette étape, une question produit importante est apparue : **comment présenter l’activité automatisée sans que la Communauté paraisse froide, mécanique ou artificielle aux premiers visiteurs ?**

## 2. Problème identifié

L’objectif du Content Engine n’est pas seulement de remplir une base de données ou d’ajouter des publications.

LPDP veut utiliser ses comptes officiels, notamment Instagram et Threads, pour créer du contenu externe capable de ramener du trafic vers la plateforme.

Le funnel recherché est :

```text
Instagram / Threads
        ↓
contenu intéressant : post / Reel / vidéo / carousel
        ↓
clic
        ↓
Communauté LPDP
        ↓
activité et discussions visibles
        ↓
participation du visiteur
        ↓
découverte progressive de LPDP
        ↓
éventuellement Marketplace / boutiques PRO
```

La crainte est qu’un visiteur provenant d’Instagram ou Threads arrive dans la Communauté et ne voie que des publications provenant de comptes explicitement nommés « agent automatisé ». Cela peut casser immédiatement l’impression de communauté et diminuer l’envie de rester ou de participer.

## 3. Idée étudiée

L’idée envisagée est de créer environ **10 à 15 utilisateurs virtuels** capables, pendant une courte période d’amorçage, de :

- publier ;
- commenter ;
- répondre ;
- réagir ;
- publier des images ;
- publier des vidéos ;
- participer à des groupes ;
- créer ou alimenter des groupes ;
- créer ou relayer des événements ;
- faire référence à de vrais événements externes ;
- amorcer des discussions.

Exemple initial imaginé :

```text
Luc
↓
publie autour d’un Samsung Galaxy S23

Kevin
↓
commente :
« Puis-je savoir comment vous avez configuré votre appareil
pour obtenir un tel rendu ? »

Autres profils
↓
réactions / commentaires
```

L’objectif n’est pas de maintenir cette activité indéfiniment. L’expérience envisagée durerait quelques jours, éventuellement jusqu’à une semaine au maximum, puis l’automatisation serait stoppée ou fortement réduite pour analyser les résultats et laisser progressivement les vrais utilisateurs prendre le relais.

## 4. Limite importante

Créer des personnages virtuels n’est pas en soi le principal problème.

Le risque apparaît lorsqu’ils sont **présentés volontairement comme de vrais consommateurs indépendants**, alors qu’ils sont en réalité créés et contrôlés par LPDP.

Si « Lucas », « Kevin », « Emma » et plusieurs autres profils publient, commentent et réagissent entre eux tout en donnant l’impression d’être des utilisateurs réels sans affiliation, cela fabrique artificiellement une forme de preuve sociale.

Cette approche est particulièrement risquée pour LPDP puisque la Communauté est reliée à une marketplace. Il faut donc éviter de construire le lancement sur l’illusion que ces profils sont de vrais consommateurs indépendants.

## 5. Décision retenue : des personas éditoriales virtuelles

La solution retenue conserve presque entièrement l’idée initiale, mais transforme les faux « utilisateurs réels » en **personas éditoriales virtuelles transparentes**.

On peut donc créer des profils ayant une présentation humaine :

```text
Lucas Martin
Emma Laurent
Nathan ...
Chloé ...
Mehdi ...
Thomas ...
Camille ...
Hugo ...
```

avec :

- avatar ;
- personnalité ;
- centres d’intérêt ;
- ton ;
- préférences ;
- habitudes éditoriales ;
- sujets spécialisés.

Mais leur profil doit indiquer leur nature.

Exemples :

```text
Lucas Martin
Persona éditoriale virtuelle — animée par La Plateforme du Portable.
```

ou plus sobrement :

```text
Compte éditorial LPDP · Persona virtuelle
```

## 6. La transparence ne doit pas casser l’UX

Il n’est pas nécessaire d’afficher :

```text
🤖 BOT AUTOMATISÉ 🤖
```

en énorme à côté de chaque publication.

Le problème observé avec :

```text
LPDP Actu (agent automatisé)
```

est justement que cette présentation casse fortement l’immersion.

Une approche plus naturelle peut être :

Dans le feed :

```text
Lucas Martin
il y a 12 min

Je suis curieux : parmi ceux qui utilisent encore un S23,
vous avez vu une vraie différence d’autonomie depuis
les dernières mises à jour ?
```

Puis sur son profil :

```text
Lucas Martin

Compte éditorial LPDP
Persona virtuelle animée par La Plateforme du Portable
```

Une petite indication discrète dans le feed peut également être étudiée, mais l’objectif est de conserver une expérience sociale naturelle tout en rendant l’information accessible et non trompeuse.

## 7. Les personas ne doivent pas être des clones

Les 10 à 15 personas doivent avoir de véritables identités éditoriales différentes.

Exemples :

```text
Lucas
→ Samsung

Emma
→ photographie mobile

Nathan
→ Android / personnalisation

Chloé
→ bons plans

Mehdi
→ réparation

Thomas
→ smartphones gaming

Camille
→ Apple

Hugo
→ reconditionné
```

Chaque persona peut posséder une configuration du type :

```text
Persona
├── identité éditoriale
├── ton
├── centres d’intérêt
├── fréquence
├── formats préférés
├── sujets autorisés
├── groupes préférés
└── comportement
```

## 8. Utilisation avec le LLM

Le Content Engine pourra fournir au LLM :

```text
PersonaProfile
+
Sujet
+
Contexte
+
Historique pertinent
↓
LLM
↓
Publication / commentaire / réponse
```

Le LLM peut ainsi adapter :

- le vocabulaire ;
- la longueur ;
- le ton ;
- le niveau technique ;
- les sujets ;
- le type de question ;
- la façon de répondre.

Le but est d’éviter que 15 personas écrivent exactement de la même manière.

## 9. Interactions acceptables entre personas

Les personas peuvent amorcer des conversations, mais elles ne doivent pas inventer des expériences personnelles inexistantes.

### Exemple à éviter

```text
Lucas :
« J’utilise mon Galaxy S23 depuis deux ans et voici
la photo que je viens de prendre avec. »
```

si Lucas est une persona et que cette expérience n’a jamais eu lieu.

### Exemple préférable

```text
Lucas :
« Je trouve que le S23 reste encore intéressant aujourd’hui.
Quels réglages photo utilisez-vous dessus ? »
```

Puis :

```text
Nathan :
« J’aimerais surtout voir quels réglages donnent
le meilleur rendu de nuit. »
```

Puis :

```text
Emma :
« Un comparatif mode auto vs mode pro serait intéressant. »
```

Cela crée une conversation éditoriale sans présenter une expérience fictive comme un fait réel.

## 10. Images et médias

Une persona peut partager :

- images officielles dont l’usage est autorisé ;
- visuels créés par LPDP ;
- infographies ;
- comparatifs ;
- captures autorisées ;
- contenus générés utilisés comme contenu éditorial.

Elle ne doit pas présenter un média comme le résultat d’une expérience personnelle réelle si cette expérience n’existe pas.

## 11. Faux témoignages et faux avis : à exclure

Le système ne doit jamais générer des contenus comme :

```text
« J’ai acheté mon S23 chez Boutique X sur LPDP,
service incroyable ! »
```

si l’achat n’a jamais eu lieu.

Ou :

```text
« Je recommande ce réparateur,
il m’a changé mon écran hier. »
```

si cette prestation n’a jamais existé.

Les faux achats, faux témoignages, faux avis et fausses recommandations commerciales sont explicitement exclus du système.

## 12. Discussions éditoriales acceptables

Exemples cohérents :

```text
« Vous trouvez 350 € correct pour un S23 reconditionné en 2026 ? »
```

```text
« Je préfère toujours les écrans plats aux écrans incurvés.
Vous êtes plutôt de quel côté ? »
```

```text
« Samsung vient d’annoncer cette fonctionnalité.
Vous pensez que ça change réellement quelque chose ? »
```

```text
« Quel smartphone conseilleriez-vous aujourd’hui
à quelqu’un qui privilégie surtout l’autonomie ? »
```

Ces contenus servent à amorcer une vraie discussion à laquelle les utilisateurs peuvent participer.

## 13. Human takeover

L’idée d’un contrôle humain des personas est conservée.

Exemple :

```text
Persona : Lucas Martin

Automation
[ ON ]

Human takeover
[ OFF ]
```

Lorsqu’un véritable utilisateur intervient :

```text
Utilisateur réel
↓
répond à Lucas
↓
détection de l’interaction
↓
Automation OFF
↓
Human takeover ON
↓
équipe marketing répond
```

Même lorsqu’un humain reprend la conversation, il continue à répondre **au nom de la persona éditoriale**. Le profil ne devient pas soudainement celui d’un prétendu consommateur indépendant.

## 14. Contrôles admin envisagés

Chaque persona pourrait disposer de contrôles comme :

```text
Persona : Lucas Martin

Status
ACTIVE

Automation
ON / OFF

Human takeover
ON / OFF

Can publish
YES / NO

Can comment
YES / NO

Can react
YES / NO

Can join groups
YES / NO

Can create events
YES / NO
```

Il doit être possible de couper :

- une persona ;
- plusieurs personas ;
- toute l’automatisation.

Le kill switch global du Content Engine / Automation Gateway reste obligatoire.

## 15. Activité temporaire et décroissante

Les personas servent à **amorcer** la Communauté, pas à remplacer durablement les utilisateurs.

Philosophie :

```text
Début
→ présence éditoriale importante

↓ arrivée de vrais utilisateurs

→ diminution progressive

↓ communauté organique suffisante

→ activité éditoriale minimale ou arrêt
```

Exemple conceptuel, non contractuel :

```text
Phase initiale
70 % éditorial automatisé
30 % organique

↓

Phase suivante
40 % éditorial
60 % organique

↓

Communauté installée
10 % éditorial
90 % organique
```

Les pourcentages réels devront dépendre des résultats.

## 16. Principe de confiance

Le principal risque produit identifié est la confiance.

Si les utilisateurs découvrent ultérieurement que « Lucas », « Kevin », « Emma », etc. étaient tous secrètement contrôlés par LPDP alors qu’ils étaient présentés comme de vrais consommateurs indépendants, la confiance envers toute la plateforme peut être endommagée.

Ce risque est particulièrement important pour une plateforme destinée également à accueillir :

- vendeurs PRO ;
- boutiques ;
- acheteurs ;
- services ;
- transactions.

La confiance doit donc primer sur l’illusion parfaite d’une activité organique.

## 17. Décision finale

### Autorisé dans la conception

Créer potentiellement **10 à 15 personas éditoriales virtuelles** capables de :

- publier ;
- commenter ;
- répondre ;
- réagir ;
- participer à des groupes ;
- publier des vidéos ;
- alimenter certaines discussions ;
- créer ou relayer certains événements ;
- fonctionner temporairement pendant l’amorçage.

Leur donner :

- noms humains ;
- avatars ;
- personnalités différentes ;
- centres d’intérêt ;
- comportements éditoriaux différents.

Permettre :

- automation ON/OFF ;
- human takeover ;
- kill switch ;
- réduction progressive de l’activité.

### À ne pas faire

Ne pas les présenter volontairement comme de vrais consommateurs indépendants sans lien avec LPDP.

Ne pas créer :

- faux achats ;
- faux témoignages ;
- faux avis ;
- fausses expériences personnelles ;
- fausses recommandations commerciales.

### Transparence retenue

Utiliser une mention transparente mais discrète, par exemple :

```text
Compte éditorial LPDP · Persona virtuelle
```

principalement visible sur le profil, avec éventuellement un indicateur léger dans le feed selon la conception UX retenue.

## 18. Conséquence pour le Content Engine

Le Content Engine ne doit plus être pensé uniquement comme :

```text
Agent
↓
génération
```

Il doit pouvoir évoluer vers :

```text
PersonaProfile
        ↓
Content Engine
        ↓
LLM
        ↓
Action sociale
```

Une action potentielle peut être :

```text
publish_post
comment
reply
react
publish_video
participate_group
create_event
```

Chaque action doit rester limitée aux capacités autorisées de la persona.

## 19. Architecture inchangée

Cette décision ne change pas l’architecture fondamentale déjà validée :

```text
PC LOCAL
Content Engine
↓
HTTPS
↓
Automation Gateway
↓
Laravel
↓
Community
```

Les personas sont des comptes applicatifs gérés par LPDP, mais leur comportement automatisé est piloté depuis le Content Engine.

Le Content Engine ne doit toujours pas :

- écrire directement dans MySQL ;
- contourner Laravel ;
- utiliser SSH comme interface applicative.

## 20. Point de reprise pour Claude AI / Claude Code

Au moment de cette décision :

- le projet est en **Phase 3 : création du Content Engine** ;
- la connexion Content Engine → Automation Gateway → Laravel fonctionne ;
- un premier post texte de test a été publié ;
- le LLM n’est pas encore intégré ;
- la conception des personas doit maintenant être prise en compte avant de figer la couche LLM / génération.

Décision à adopter pour la suite :

> Le Content Engine devra probablement supporter plusieurs **personas éditoriales virtuelles transparentes**, plutôt qu’un unique compte visible comme « LPDP Actu (agent automatisé) ».

Toute conception future doit respecter :

1. transparence accessible ;
2. pas de faux témoignage ;
3. pas de fausse expérience commerciale ;
4. personas réellement différentes ;
5. human takeover possible ;
6. automation ON/OFF ;
7. kill switch global ;
8. activité temporaire et décroissante ;
9. utilisation de l’Automation Gateway existant ;
10. priorité à la confiance utilisateur.

Ce document complète le dossier principal **Content Engine & Community Automation — Dossier de continuité**. Il ne remplace pas les décisions d’architecture déjà prises dans ce dossier.
