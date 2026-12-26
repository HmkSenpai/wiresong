# Wiresong - le réseau devient musique

**Wiresong** transforme une capture réseau (fichier `.pcap` exporté de Wireshark) en musique et en visuel génératif : un réseau sain sonne harmonieux, une anomalie (scan de ports, resets, retransmissions) devient une dissonance que l'on entend et que l'on voit.

> Avant les câbles et TCP/IP, les tambours de signal - comme le *nkul* des Beti - faisaient déjà circuler l'information par le rythme. Wiresong redonne une voix au réseau.

**Démo en ligne : https://wiresong.vercel.app** (Vercel — secours : https://hmksenpai.github.io/wiresong/, voir « Hébergement »)

Projet créé pour **InnovArt 2027 - Art and Technology Hack Day** (soumission le 2 janvier 2027).

![pipeline](https://img.shields.io/badge/pipeline-pcap%20%E2%86%92%20events.json%20%E2%86%92%20Tone.js%20%2B%20p5.js-blue)

## Écouter la démo (rien à installer)

1. Ouvre la [démo en ligne](https://hmksenpai.github.io/wiresong/).
2. Clique **« Écouter la démo »** - un seul clic : la démo se charge, le son se débloque (le navigateur l'exige) et la lecture démarre.
3. Tu entends d'abord un trafic TLS/DNS calme et harmonieux. À ~8 s, un **scan de 100 ports** casse l'harmonie : notes hors gamme, distorsion qui monte avec le score de tension S, couleur d'alerte à l'écran. Puis retour au calme.

Contrôles : tempo (défaut 110 BPM), choix de la gamme (pentatonique mineure/majeure, hirajoshi), vitesse de lecture ×1/×4/×16, mode d'affichage (carte réseau ou abstrait), barre de progression sous le visuel (cliquable pour se déplacer dans la capture).

## Ta propre capture

**Directement dans la page (recommandé)** : glisse ton fichier `.pcap` ou `.pcapng` sur le visuel, ou clique « Ouvrir un .pcap ». Il est lu **dans ton navigateur** (`web/pcap.js`, mêmes règles de détection que le script Python) - rien n'est envoyé sur un serveur. Clique ensuite sur « Écouter ma capture ».

**Via le script Python** (pour archiver le JSON ou traiter un gros fichier) :

```bash
pip install -r requirements.txt   # scapy (Python 3.10+)
python pcap_to_events.py capture.pcap            # -> events.json
python -m http.server 8000        # à la racine du dépôt
# ouvre http://localhost:8000/web/ et charge ton events.json
```

Le mode démo génère le trafic synthétique versionné dans `samples/events.json` :

```bash
python pcap_to_events.py --demo demo.pcap   # déterministe : même sortie à chaque fois
# (le .pcap n'est écrit que si scapy est installé ; le JSON, toujours)
```

## Comment ça marche

```
capture.pcap ──► pcap_to_events.py ──► events.json ──► web/ (Tone.js + p5.js) ──► son + visuel
   (Wireshark)      (Python, scapy)      (données)         (navigateur)
```

| Donnée réseau | Paramètre musical |
|---|---|
| Protocole (TLS, UDP, DNS…) | Instrument / timbre et couleur |
| Taille du paquet (`payload`) | Hauteur (octave bornée −1/0/+1) et volume |
| Intervalle entre paquets | Rythme : rafales = notes courtes |
| Port de service (`min(sport, dport)`) | Degré cible dans la gamme, adouci par la conduite de voix (§7 de `MAPPING_RULES.md`) |
| Mesure (16 doubles-croches) | Accord de la progression (Am–F–C–G…) : nappe lente + mélodie recentrée sur ses tones |
| SYN / FIN | Percussions (marqueurs rythmiques, pas des erreurs) |
| `retransmission`, `reset`, `unreachable` | Dissonance : note désaccordée, triton après silence, chute de hauteur |
| `scan` | Notes hors gamme (graine fixe) + distorsion pilotée par la tension S |

**Règle d'or** : le trafic normal est toujours quantifié sur une **gamme pentatonique** et un **tempo** (case 16n la plus proche). Seules les anomalies ont le droit de sonner faux - c'est ce contraste qui rend l'état du réseau lisible à l'oreille. Les ACK purs ne jouent pas de mélodie (ils noieraient tout) mais comptent pour le débit et apparaissent en petits points dans le visuel.

La spécification complète et normative (gammes exactes, fusion anti-saturation, score de tension S lissé, plafond de 40 notes/s, compression des silences > 2 s) est dans [`MAPPING_RULES.md`](MAPPING_RULES.md) ; le cadrage du projet dans [`AGENTS.md`](AGENTS.md).

Détection d'anomalies dans `pcap_to_events.py` : `syn`/`fin` (flags TCP), `reset` (flag R), `unreachable` (ICMP type 3), `retransmission` (même séquence TCP + même taille revus), `scan` (≥ 15 ports distincts touchés par une même source en 1 s).

## Structure

```
wiresong/
├── AGENTS.md               # cadrage du projet (à lire avant de contribuer)
├── MAPPING_RULES.md        # spécification du mapping musical (fait foi)
├── README.md
├── pcap_to_events.py       # extraction .pcap/.pcapng -> events.json (+ --demo)
├── requirements.txt        # scapy
├── samples/events.json     # démo synthétique versionnée (calme puis scan)
├── tests/                  # mapping + parseur pcap (Node, aucune dépendance)
└── web/
    ├── index.html          # page + contrôles
    ├── mapping.js          # règles §§1-5 : gammes, fusion, tension (pur, testé)
    ├── audio.js            # voix Tone.js, effets d'anomalies, limiter (§§3-6)
    ├── visual.js           # deux rendus : carte du réseau + mode abstrait (§3 couleurs, §4 effets)
    ├── pcap.js             # lecture .pcap/.pcapng dans le navigateur
    └── app.js              # chargement (démo, .pcap, .json), glisser-déposer, lecture
```

## Tests

```bash
node --test tests/    # 16 tests : degrés/octaves, fusion, tension S, parseur pcap/pcapng (parité avec scapy)
```

## Confidentialité

**Ne publie jamais une capture d'un réseau réel** (école, entreprise, domicile) : elle contient des adresses IP et parfois des données sensibles. Le fichier de `samples/` est synthétique. Ne lance des scans que sur un réseau de test qui t'appartient. (AGENTS.md §9)

## Remerciements et usage de l'IA

Développé pour InnovArt 2027. **Déclaration d'utilisation de l'IA** : ce projet a été codé avec l'aide d'un assistant IA (agent de code), conformément aux règles du projet (`AGENTS.md` §3) ; la conception du mapping (`MAPPING_RULES.md`), le choix des règles musicales et la soutenance restent humains. Bibliothèques : [Tone.js](https://tonejs.github.io/) (audio), [p5.js](https://p5js.org/) (visuel), [scapy](https://scapy.net/) (extraction) - toutes sous leurs licences respectives, chargées depuis CDN pour le web.

Inspirations pour la visualisation (motifs adaptés, code original) : [packet_radar](https://github.com/zz85/packet_radar) (paquets animés entre hôtes), [packet-highway](https://github.com/eric-rolph/packet-highway) (paquets de contrôle signalés, classes de service), [PcapViz](https://github.com/1ultimat3/PcapViz) et [network-traffic-visualization](https://github.com/webpro255/network-traffic-visualization) (graphes de nœuds/liens, couleur par protocole). Le mode **Abstrait** (champ de flux, traînées, anneaux) s'inspire des moteurs visuels temps réel du navigateur — [Hydra](https://github.com/hydra-synth/hydra) (synthèse vidéo live) et [WebGL-Fluid-Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation) (particules influencées dans un champ) — réécrit en p5 pour rester synchronisé au paquet près ; le sélecteur **Affichage** bascule entre les deux modes, y compris en pleine lecture, et le choix est mémorisé.

## Hébergement

Trois voies, toutes automatiques à chaque push sur `main` :

- **GitHub Pages** (`.github/workflows/pages.yml`) : https://hmksenpai.github.io/wiresong/ — le domaine `*.github.io` est injoignable depuis le réseau utilisé pour développer (timeout confirmé, aussi sur d'autres sites github.io) alors que `github.com` répond : c'est un problème de routage local, pas du dépôt. Le lien reste valable ailleurs.
- **Vercel** (`vercel.json` à la racine : assemble `web/` + `samples/events.json` dans `dist/`, `"framework": null` pour empêcher la détection Python due à `requirements.txt`) : https://wiresong.vercel.app — projet importé depuis le dépôt `HmkSenpai/wiresong`, chaque push redéploie.
- **Serveur local** : `python -m http.server 8000` à la racine, puis http://localhost:8000/web/ — la démo de secours, celle qui marche toujours (et la vidéo de secours reste le dernier recours, cf. `AGENTS.md` §11).

Les CDN de fichiers GitHub (jsDelivr, Statically…) ne sont **pas** une alternative pour la page : ils servent le HTML en texte brut, l'application ne se lance pas.

## Licence

MIT - voir [`LICENSE`](LICENSE).
