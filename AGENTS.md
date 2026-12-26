# AGENTS.md - Wiresong

Ce fichier cadre le projet pour toute personne ou tout agent IA qui travaille dessus. Lis-le en entier avant de coder ou de proposer des changements.

## 1. Le projet en une phrase

**Wiresong** transforme une capture réseau (fichier `.pcap` de Wireshark) en musique et en visuel génératif : un réseau sain sonne harmonieux, une anomalie (scan de ports, resets, retransmissions) devient une dissonance que l'on entend et que l'on voit.

Inspiration : avant les câbles et TCP/IP, les tambours de signal (comme le *nkul* des Beti) faisaient déjà circuler l'information par le rythme. Wiresong redonne une voix au réseau.

## 2. Contexte : le hackathon

- **Événement** : InnovArt 2027 - Art and Technology Hack Day (Devpost), réservé aux étudiants.
- **Thème** : utiliser la technologie pour aider ou transformer la façon dont on crée, analyse, partage ou vit l'art.
- **Dates (heure du Cameroun)** :
  - Soumission Devpost : **2 janvier 2027 à 18h00** (12h00 New York).
  - Formulaire d'inscription à la présentation : même échéance.
  - Présentation en ligne : **3 janvier 2027**, 10 minutes dont environ 3 de questions.
- **Jugement** : impact, créativité et innovation, qualité de l'exécution (ça marche et ça se démontre), clarté de la présentation.
- **Règle d'originalité** : le projet doit être nouveau. Il ne doit pas avoir été soumis à un autre hackathon ou concours. Tout le code est écrit pour InnovArt.
- **Livrable minimum** : un lien public vers un résultat réel (démo en ligne ou dépôt GitHub avec README clair), une vidéo de secours, et une présentation de 10 minutes.

## 3. Utilisation de l'IA (transparence)

Le projet est développé avec l'aide d'outils d'IA (assistant de code). Cela doit être **déclaré** dans le README et dans la présentation. Le règlement fourni ne l'interdit pas.

Règles pour les agents IA qui contribuent :

1. Explique ce que fait le code produit, de façon à ce que l'auteur puisse le défendre en questions-réponses.
2. Préfère un code simple et lisible à un code astucieux.
3. Fais de petits changements testables, un sujet par commit.
4. N'ajoute pas de dépendance sans la justifier.
5. Ne modifie pas le périmètre (section 7) sans accord explicite.

## 4. Pipeline

```
capture.pcap ──► pcap_to_events.py ──► events.json ──► web/ (Tone.js + p5.js) ──► son + visuel
   (Wireshark)      (Python, scapy)      (données)         (navigateur)
```

1. **Source** : fichier `.pcap` / `.pcapng` exporté de Wireshark.
2. **Extraction** (`pcap_to_events.py`, déjà fait et testé) : un événement JSON par paquet IP, avec détection d'anomalies.
3. **Mapping** : les données réseau deviennent des paramètres musicaux (section 6).
4. **Rendu** : le navigateur joue le son et dessine le visuel, synchronisés.

## 5. Format des données (`events.json`)

```json
{
  "summary": { "packets": 333, "duration_s": 12.06,
               "protocols": {"DNS": 20, "TLS": 113},
               "anomalies": {"scan": 100, "reset": 100} },
  "events": [
    { "t": 0.0365, "proto": "TLS", "size": 54,
      "src": "192.168.1.20", "dst": "93.184.216.34",
      "sport": 43648, "dport": 443, "flags": "S",
      "payload": 0, "anomaly": ["syn"] }
  ]
}
```

- `proto` : `DNS`, `TLS`, `HTTP`, `TCP`, `UDP`, `ICMP`, `OTHER`.
- `payload` : taille des données utiles (0 pour un ACK pur ou un SYN).
- `anomaly` : liste parmi `syn`, `fin`, `reset`, `retransmission`, `unreachable`, `scan`. `syn` et `fin` sont des marqueurs rythmiques, pas des erreurs.
- `t` : secondes depuis le premier paquet.

## 6. Règles de mapping musical

Résumé ci-dessous. La spécification complète (gammes, rythme, voix, score de tension) est dans **`MAPPING_RULES.md`**, qui fait foi en cas de différence.

| Donnée réseau | Paramètre musical |
|---|---|
| Protocole | Instrument / timbre |
| Taille du paquet | Hauteur de note et volume |
| Intervalle entre paquets | Rythme (rafales = notes rapides) |
| Port ou IP source | Degré dans la gamme |
| SYN / FIN | Percussions |
| `retransmission`, `reset`, `unreachable` | Dissonance, note hors gamme, glitch visuel |
| `scan` | Montée d'intensité, texture saturée |

**Règle d'or** : toujours quantifier sur une **gamme pentatonique** et sur un **tempo**. Sans cela, le trafic sonne comme du bruit. Seules les anomalies ont le droit de sonner faux, c'est ce qui rend l'outil lisible à l'oreille.

## 7. Périmètre

**Dans le MVP :**
- Import d'un fichier `.pcap` / `.pcapng` (ou d'un `events.json`).
- Lecture audio avec Tone.js, gamme pentatonique, un instrument par protocole.
- Visuel synchronisé (p5.js ou canvas) : une forme par paquet, couleur par protocole, effet visible sur les anomalies.
- Contrôles : lecture/pause, tempo, choix de la gamme.
- Mode démo : trafic normal puis scan de ports.

**Bonus, seulement si le MVP est terminé :**
- Capture en direct.
- Export audio (WAV ou MIDI).

**Hors périmètre :** IPv6 avancé, déchiffrement TLS, base de données, comptes utilisateurs, détection d'intrusion « sérieuse ».

## 8. Stack et structure

- **Python 3.10+** avec `scapy` pour l'extraction.
- **Web** : HTML/CSS/JS sans framework lourd, Tone.js pour le son, p5.js pour le visuel. Hébergement statique (Vercel ou GitHub Pages).
- Structure cible :

```
wiresong/
├── AGENTS.md
├── README.md              # description, usage, déclaration d'usage de l'IA
├── MAPPING_RULES.md       # spécification du mapping musical
├── pcap_to_events.py      # extraction (fait)
├── samples/               # captures de démonstration (voir section 9)
└── web/
    ├── index.html
    ├── mapping.js         # règles de la section 6, isolées pour être modifiables
    ├── audio.js
    └── visual.js
```

## 9. Données et confidentialité

- Ne jamais publier une capture d'un réseau réel (école, entreprise, domicile) : elle contient des adresses IP et parfois des données sensibles.
- Les fichiers de `samples/` sont soit générés par `python pcap_to_events.py --demo`, soit des captures publiques de démonstration, soit anonymisées.
- Ne lancer des scans (Nmap) que sur un réseau de test qui t'appartient.

## 10. Plan jusqu'au 2 janvier

| Jours | Objectif |
|---|---|
| 1-3 | Extraction `.pcap` → `events.json` (fait), test sur une vraie capture |
| 4-7 | Page web : chargement du JSON, mélodie jouable (le MVP) |
| 8-11 | Visuel, contrôles, scénario de démo « calme puis attaque » |
| 12-14 | README, déclaration IA, vidéo de secours, présentation de 10 minutes, formulaire d'inscription |

## 11. Définition de « terminé »

- Un inconnu peut ouvrir le lien, charger la démo et entendre la différence entre trafic normal et scan, sans rien installer.
- Le README explique le projet, l'installation et l'usage de l'IA.
- Une vidéo de secours existe.
- L'auteur sait expliquer chaque partie du code et chaque règle de mapping.
- Les trois démarches Devpost (soumission, formulaire, présentation) sont faites avant l'échéance.
