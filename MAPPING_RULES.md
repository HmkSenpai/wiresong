# MAPPING_RULES.md — Wiresong : gammes, rythme, voix, anomalies

Version corrigée. Ce document détaille la section 6 de `AGENTS.md` et sert de spécification directe pour `web/mapping.js` et `web/audio.js`. Aucune connaissance de solfège n'est nécessaire.

Les valeurs numériques (seuils, poids, volumes) sont des **points de départ**, à régler à l'oreille sur le trafic de démonstration (`python pcap_to_events.py --demo demo.pcap`).

---

## 0. Champs utilisés dans `events.json`

`t`, `proto`, `size`, `src`, `dst`, `sport`, `dport`, `flags`, `payload`, `anomaly[]`.

- `payload` : taille des données utiles. **ACK pur** = `payload == 0` et `flags == "A"`.
- `syn` et `fin` sont des **marqueurs rythmiques** (début et fin de connexion). Ce ne sont **pas** des erreurs.
- Les vraies anomalies sont : `retransmission`, `reset`, `unreachable`, `scan`.

---

## 1. Hauteur des notes

Tous les paquets normaux sont forcés dans une **gamme pentatonique** (5 notes par octave, aucune combinaison ne sonne faux).

### Gammes du MVP

Chaque gamme = une note de base (`root`, en numéro MIDI) + 5 décalages en demi-tons.

| Nom dans l'interface | Ambiance | `root` (MIDI) | Décalages |
|---|---|---|---|
| **Pentatonique mineure (La)** *(défaut)* | Posée, technologique | 69 (A4) | `[0, 3, 5, 7, 10]` |
| **Pentatonique majeure (Do)** | Claire, calme | 60 (C4) | `[0, 2, 4, 7, 9]` |
| **Hirajoshi (La)** | Tendue, cinématographique | 69 (A4) | `[0, 2, 3, 7, 8]` |

Avec Tone.js : `Tone.Frequency(midi, "midi").toNote()`.

### Choix de la note (degré)

Utiliser le **port de service**, pas le port destination. Dans une conversation, le client envoie vers le port 443 mais le serveur répond vers un port éphémère aléatoire. Avec `dport` seul, la moitié du trafic aurait des notes au hasard.

```
port_service = min(sport, dport)      // si les deux ports existent
degre        = port_service % 5
```

Les deux sens d'une même conversation jouent alors la **même note**, et chaque service (DNS, HTTPS...) garde sa signature. Un balayage de ports consécutifs monte naturellement dans la gamme.

Si `sport` / `dport` sont absents (ICMP, autres) : `degre = hash(src) % 5`.

### Choix de l'octave (taille du paquet)

Décalage d'octave **borné à -1 / 0 / +1** autour de `root`, donc la mélodie reste entre A3 et A5 (ou C3 et C5).

| Condition | Décalage |
|---|---|
| `payload > 800` | -1 (grave, volume +) |
| `payload` entre 120 et 800 | 0 |
| `0 < payload < 120` | +1 (aigu, note courte) |

```
midi = root + decalages[degre] + 12 * decalage_octave
```

### ACK purs : ne pas les jouer en mélodie

Dans une vraie capture, une grande partie des paquets sont des ACK purs (54-66 octets, sans données). Avec la règle « petit paquet = aigu », ils noieraient la mélodie.

- **Pas de note mélodique** pour un ACK pur.
- Ils comptent quand même pour le **débit** et pour le **visuel** (petit point discret).

---

## 2. Rythme et temps

### Grille

- Tempo global réglable dans l'interface (défaut **`BPM = 110`**).
- Le temps est découpé en doubles-croches (`16n`), soit environ 136 ms à 110 BPM.
- Chaque événement est placé sur la **case `16n` la plus proche** de son `t`.

### Fusion anti-saturation (paquets normaux seulement)

Si plusieurs paquets **normaux** du même protocole tombent dans la même case, on ne joue **qu'une note**, avec un volume légèrement augmenté.

**Les anomalies ne sont jamais fusionnées.** Sinon un scan de 100 paquets se réduirait à 2-3 notes et l'effet disparaîtrait. Leur polyphonie est plafonnée (par exemple 8 notes simultanées) pour protéger l'oreille.

### Durée des notes selon l'espacement

| Espacement des paquets (`Δt`) | Durée | Ambiance |
|---|---|---|
| > 0,5 s | `4n` ou `8n` | Aérée |
| 0,1 à 0,5 s | `8n` ou `16n` | Arpège fluide |
| < 0,1 s | `32n` | Rafale, percussion rapide (clin d'œil au *nkul*) |

### Vitesse de lecture (indispensable pour les vraies captures)

Une capture réelle peut durer des minutes ou des heures.

- Contrôle de vitesse : **×1, ×4, ×16** (le temps de lecture devient `t / vitesse`).
- **Compression des silences** : tout intervalle sans paquet supérieur à 2 s est ramené à 2 s.
- **Plafond d'événements** : 40 notes par seconde maximum après fusion. Au-delà, ne garder que les plus informatifs (anomalies d'abord, puis gros paquets).
- Navigateur : prévoir un bouton **« Démarrer »** qui appelle `Tone.start()`, car l'audio est bloqué avant un clic.

---

## 3. Voix (instruments)

### MVP : 4 voix + effets d'anomalie

| Voix | Déclencheur | Rôle | Synthé Tone.js conseillé | Couleur (p5.js) |
|---|---|---|---|---|
| **Nappe** | `TLS` avec `payload > 0` | Mélodie et fond sain | `PolySynth` (`triangle` ou `sine`) | Bleu / cyan |
| **Basse** | `UDP` avec `payload > 0` | Flux continu | `MonoSynth` (filtre passe-bas) | Violet |
| **Clics** | `DNS` | Arpèges courts | `PluckSynth` ou `MembraneSynth` aigu | Jaune |
| **Percussion** | `syn` et `fin` | Pulse de connexions | `MembraneSynth`, tempo respecté | Anneau fin blanc |

Sur la percussion : si la proportion de `syn` monte, le pulse s'accélère naturellement.

### Bonus, seulement après le MVP

| Protocole | Rôle | Synthé |
|---|---|---|
| `HTTP` | Mélodie claire | `Synth` (`triangle`), vert |
| `TCP` (hors TLS) | Pulse sec | `Synth` court, gris acier |
| `ICMP` | Ping résonant isolé | `MetalSynth` doux, orange |
| `OTHER` | Texture de fond | `NoiseSynth` filtré, gris |

Aujourd'hui presque tout le trafic web est chiffré en TLS. C'est donc TLS, et non HTTP, qui porte la mélodie.

---

## 4. Anomalies : les seules à casser l'harmonie

**Principe** : les paquets normaux respectent la gamme et le tempo, seules les anomalies sonnent faux. Ce contraste permet au jury de comprendre l'état du réseau à l'oreille.

| Anomalie | Effet sonore | Effet visuel |
|---|---|---|
| **`retransmission`** | Note rejouée deux fois avec léger retard (jitter) et désaccord (`detune -30` cents) | Forme qui tremble, double image |
| **`reset`** | Silence brutal de 80 ms puis note hors gamme (triton, +6 demi-tons) | Flash rouge isolé, cassure de la géométrie |
| **`unreachable`** | Chute rapide de hauteur vers le grave + filtre passe-bas qui se ferme | Forme qui se rétracte et disparaît |
| **`scan`** | Distorsion progressive (`Tone.Distortion`, dosée par le score S) + notes hors gamme **avec une graine aléatoire fixe** | Couleur d'alerte qui envahit, formes qui se fragmentent |

La graine fixe garantit que la démo sonne **exactement pareil à chaque lancement**, ce qui est essentiel pour une présentation.

---

## 5. Score de tension S (distorsion et intensité visuelle)

S va de 0 (calme) à 1 (chaos) et pilote `distortion.wet` ainsi que l'intensité visuelle.

### Calcul sur une fenêtre glissante de 1 seconde

```
n       = nombre de paquets dans la fenêtre
si n < 10 :  S_brut = 0            // trop peu de paquets, on ne conclut rien
sinon :
  r_scan = (paquets marqués scan) / n
  r_err  = (paquets marqués reset, retransmission ou unreachable) / n
  S_brut = clip(1.0 * r_scan + 1.5 * r_err, 0, 1)
```

Deux différences importantes avec la première version :
- **Le minimum de 10 paquets** évite qu'un seul paquet isolé donne une proportion de 100 %.
- **`syn` n'entre plus dans le score** : un SYN est un événement normal, un vrai scan est déjà détecté par `scan`.

### Lissage (obligatoire)

Sans lissage, S sauterait de 0 à 1 d'un coup au lieu de « monter progressivement ». On met à jour S à chaque pas de 0,25 s :

```
alpha = (S_brut > S) ? 0.5 : 0.1     // montée rapide, descente lente
S     = S + alpha * (S_brut - S)
```

### Seuil

- `S < 0,2` : distorsion à 0, son purement harmonieux.
- `S >= 0,2` : `distortion.wet = (S - 0,2) / 0,8`, et la couleur d'alerte monte avec S.

### Valeurs obtenues sur le trafic de démo

Mesurées avec `--demo` : en trafic calme S reste à **0**, pendant le scan il monte à environ **1**, et il redescend sous 0,2 en quelques secondes après la fin du scan. Si tes captures réelles donnent trop ou pas assez de tension, ajuste d'abord les poids 1.0 et 1.5.

---

## 6. Son global et présentation en visio

- Ajouter un **limiteur** (`Tone.Limiter`) sur la sortie générale pour éviter les pics.
- Les plateformes de visio compressent l'audio partagé : les timbres subtils et la distorsion peuvent s'écrasser. Partager l'écran **avec le son de l'ordinateur**, tester avant le 3 janvier, et garder une **vidéo de secours** avec le son déjà enregistré.

---

## 7. Musicalisation (ajoutée après écoute : le trafic brut sonnait « bruit »)

Les sections 1-5 décrivent la matière première (hauteurs cibles, anomalies, tension). Sans cadre musical, des notes justes mais sans rapport entre elles restent du bruit. La musicalisation ajoute le *système* — les paquets décident **quand** les notes sonnent, ces règles décident **quoi** (musique générative : on compose les contraintes, pas la mélodie).

- **Quantification stricte** : le temps de lecture effectif d'un événement est sa case 16n × la durée de la case (`60/BPM/4`), divisé par la vitesse. Le pouls devient audible ; la compression des silences (§2) reste appliquée avant.
- **Progression d'accords, une par mesure** (16 cases) : mineure = Am–F–C–G, majeure = C–G–Am–F, hirajoshi = dyades tenses. Les notes d'une gamme pentatonique anhémitonique sont des tones d'accord ou des extensions consonantes : jamais à un demi-ton d'un tone, donc jamais fausses sur l'accord.
- **Conduite de voix** : la hauteur cible des §1 (port, octave par taille) est affinée par coût — proximité avec la cible + proximité avec la note précédente (saut maximal : une quinte, 7 demi-tons) + préférence pour les tones de l'accord du moment + pénalité de répétition. Résultat mesuré sur la démo : 0 répétition, 76-88 % de tones d'accord selon la gamme.
- **Nappe d'accords** : à chaque mesure contenant du trafic, les tones de l'accord sont joués en `pad` lent (attaque 0,6 s) à faible vélocité — le lit harmonique sous la mélodie.
- **Basse et percussion recentrées** : l'UDP joue la tonique de l'accord (octave grave) ; SYN/FIN normaux jouent la tonique deux octaves plus bas, atténués (vélocité 0,38).
- **Accents métriques** : temps fort de mesure ×1,12, temps de battement ×1,05 (plafond 0,95).
- **Réverbération** en send parallèle (environ 1/3 du signal, decay 3,2 s) et enveloppes TLS/HTTP adoucies : les notes soudées en un espace, au lieu de sons secs juxtaposés.
- **Anomalies exclues** : reset, retransmission, unreachable et scan gardent leurs hauteurs brutes et leurs effets (§4). La musicalisation ne concerne que le trafic normal.
