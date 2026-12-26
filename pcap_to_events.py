#!/usr/bin/env python3
"""Wiresong - extraction .pcap/.pcapng -> events.json (voir AGENTS.md §5).

Usage :
    python pcap_to_events.py capture.pcap [-o events.json]
    python pcap_to_events.py --demo demo.pcap [-o events.json]

Le mode --demo génère un trafic synthétique déterministe (calme, puis scan
de ports) sans avoir besoin de capture réseau ni de scapy pour le JSON.
Si scapy est installé, --demo écrit aussi le .pcap demandé.
La lecture d'une vraie capture requiert scapy :  pip install -r requirements.txt
"""

import argparse
import json
import os
import random
import sys
from collections import Counter, deque

SCAN_DISTINCT_PORTS = 15   # ports distincts / 1 s / même source -> scan
SCAN_WINDOW_S = 1.0
DEMO_SEED = 42


# --------------------------------------------------------------------------
# Détection (utilisée sur les vraies captures)
# --------------------------------------------------------------------------
def classify_proto(pkt):
    """Retourne (proto, sport, dport, flags, payload, icmp_type)."""
    from scapy.all import ICMP, TCP, UDP

    sport = dport = None
    flags = ""
    payload = 0
    icmp_type = None

    if TCP in pkt:
        seg = pkt[TCP]
        sport, dport = int(seg.sport), int(seg.dport)
        payload = len(bytes(seg.payload))
        bits = int(seg.flags)
        flags = "".join(
            letter for letter, mask in
            (("S", 0x02), ("A", 0x10), ("F", 0x01), ("R", 0x04),
             ("P", 0x08), ("U", 0x20), ("E", 0x40), ("C", 0x80))
            if bits & mask
        )
        service = min(sport, dport)
        if service in (443, 8443):
            proto = "TLS"
        elif service in (80, 8080):
            proto = "HTTP"
        else:
            proto = "TCP"
    elif UDP in pkt:
        seg = pkt[UDP]
        sport, dport = int(seg.sport), int(seg.dport)
        payload = len(bytes(seg.payload))
        proto = "DNS" if 53 in (sport, dport) else "UDP"
    elif ICMP in pkt:
        proto = "ICMP"
        icmp_type = int(pkt[ICMP].type)
    else:
        proto = "OTHER"
    return proto, sport, dport, flags, payload, icmp_type


def packets_to_events(packets):
    """Liste de paquets scapy -> dict events.json (format AGENTS.md §5)."""
    from scapy.all import ICMP, IP, IPv6

    events = []
    t0 = None
    seen_seq = set()                 # (src,dst,sport,dport,seq,len) vus
    recent_ports = {}                # src -> deque[(t, dport)]

    for pkt in packets:
        if IP not in pkt and IPv6 not in pkt:
            continue
        layer = pkt[IP] if IP in pkt else pkt[IPv6]
        t_abs = float(pkt.time)
        if t0 is None:
            t0 = t_abs
        t = round(t_abs - t0, 4)

        proto, sport, dport, flags, payload, icmp_type = classify_proto(pkt)
        anomaly = []

        if "S" in flags and "A" not in flags:
            anomaly.append("syn")
        if "F" in flags:
            anomaly.append("fin")
        if "R" in flags:
            anomaly.append("reset")
        if proto == "ICMP" and icmp_type == 3:
            anomaly.append("unreachable")

        if proto in ("TCP", "TLS", "HTTP") and payload > 0:
            from scapy.all import TCP
            key = (str(layer.src), str(layer.dst), sport, dport,
                   int(pkt[TCP].seq), payload)
            if key in seen_seq:
                anomaly.append("retransmission")
            seen_seq.add(key)

        if dport is not None:
            # Fenêtre par source avec compteur de ports distincts en O(1)
            # (reconstruire l'ensemble à chaque paquet coûtait O(fenêtre)).
            window, counts = recent_ports.setdefault(str(layer.src), (deque(), {}))
            window.append((t, dport))
            counts[dport] = counts.get(dport, 0) + 1
            while window and window[0][0] < t - SCAN_WINDOW_S:
                _, old = window.popleft()
                counts[old] -= 1
                if counts[old] == 0:
                    del counts[old]
            if len(counts) >= SCAN_DISTINCT_PORTS:
                anomaly.append("scan")

        events.append({
            "t": t, "proto": proto, "size": len(pkt),
            "src": str(layer.src), "dst": str(layer.dst),
            "sport": sport, "dport": dport, "flags": flags,
            "payload": payload, "anomaly": anomaly,
        })

    return build_document(events)


def build_document(events):
    proto_counts = Counter(e["proto"] for e in events)
    anomaly_counts = Counter(a for e in events for a in e["anomaly"])
    duration = events[-1]["t"] if events else 0.0
    return {
        "summary": {
            "packets": len(events),
            "duration_s": round(duration, 2),
            "protocols": dict(sorted(proto_counts.items())),
            "anomalies": dict(sorted(anomaly_counts.items())),
        },
        "events": events,
    }


def read_pcap(path):
    try:
        from scapy.all import rdpcap
    except ImportError:
        sys.exit("scapy est requis pour lire une capture :\n"
                 "  pip install -r requirements.txt")
    return packets_to_events(rdpcap(path))


# --------------------------------------------------------------------------
# Mode démo : trafic synthétique déterministe (même sortie à chaque fois)
# --------------------------------------------------------------------------
def make_demo_events():
    rng = random.Random(DEMO_SEED)
    events = []

    def add(t, proto, src, dst, sport, dport, flags, payload, anomaly=(),
            size=None):
        events.append({
            "t": round(t, 4), "proto": proto,
            "size": size if size is not None else payload + 40,
            "src": src, "dst": dst, "sport": sport, "dport": dport,
            "flags": flags, "payload": payload, "anomaly": list(anomaly),
        })

    client, server = "192.168.1.20", "93.184.216.34"
    dns_server = "8.8.8.8"

    # --- trafic normal (0 -> ~8 s) : DNS + TLS, quelques retransmissions
    sport = 43000
    t = 0.03
    flow_end = 8.0
    while t < flow_end:
        sport += rng.randint(1, 40)
        add(t, "TLS", client, server, sport, 443, "S", 0, ("syn",), 54)
        t += rng.uniform(0.02, 0.09)
        add(t, "TLS", server, client, 443, sport, "SA", 0, (), 60)
        t += rng.uniform(0.01, 0.05)
        add(t, "TLS", client, server, sport, 443, "A", 0, (), 54)
        last_payload = 512
        for _ in range(rng.randint(3, 7)):                     # données TLS
            t += rng.uniform(0.01, 0.18)
            payload = rng.choice([80, 200, 512, 900, 1400])
            last_payload = payload
            add(t, "TLS", client, server, sport, 443, "PA", payload)
            if rng.random() < 0.15:                            # ACK pur retour
                t += rng.uniform(0.005, 0.03)
                add(t, "TLS", server, client, 443, sport, "A", 0, (), 54)
        if rng.random() < 0.35:                                # retransmission
            t += rng.uniform(0.1, 0.3)
            add(t, "TLS", client, server, sport, 443, "PA", last_payload,
                ("retransmission",))
        t += rng.uniform(0.05, 0.2)
        add(t, "TLS", client, server, sport, 443, "FA", 0, ("fin",), 54)
        t += rng.uniform(0.3, 1.0)

        # une requête DNS de temps en temps
        if rng.random() < 0.8:
            dns_sport = rng.randint(33000, 60000)
            add(t, "DNS", client, dns_server, dns_sport, 53, "", rng.randint(28, 70))
            add(t + 0.02, "DNS", dns_server, client, 53, dns_sport, "", rng.randint(60, 160))

    # --- scan de ports (~8 s) : 100 SYN vers des ports consécutifs
    attacker, victim = "10.0.0.66", "192.168.1.20"
    scan_start = 8.0
    for i, dport in enumerate(range(1, 101)):
        t = scan_start + i * 0.01
        add(t, "TCP", attacker, victim, 51000, dport, "S", 0,
            ("syn", "scan"), 54)
        if i % 2 == 0:                                         # RST en réponse
            add(t + 0.004, "TCP", victim, attacker, dport, 51000, "RA", 0,
                ("reset",), 54)
    t = scan_start + 1.1
    add(t, "ICMP", "10.0.0.1", attacker, None, None, "", 0, ("unreachable",), 70)
    t = scan_start + 1.3
    add(t, "ICMP", "10.0.0.1", attacker, None, None, "", 0, ("unreachable",), 70)

    # --- retour au calme (~9,5 -> ~14 s) : assez long pour que S redescende
    # sous 0,2 (descente lente, alpha=0.1 par pas de 0,25 s - §5)
    t = scan_start + 1.5
    for k in range(4):
        flow_sport = 44000 + k * 13
        add(t, "TLS", client, server, flow_sport, 443, "S", 0, ("syn",), 54)
        t += 0.4
        add(t, "TLS", client, server, flow_sport, 443, "PA", 700)
        t += 0.3
        add(t, "TLS", server, client, 443, flow_sport, "A", 0, (), 54)
        t += 0.2
        add(t, "TLS", client, server, flow_sport, 443, "FA", 0, ("fin",), 54)
        t += 0.9

    events.sort(key=lambda e: e["t"])
    return build_document(events)


def write_demo_pcap(path, events):
    """Écrit un .pcap de démo si scapy est disponible (sinon avertissement)."""
    try:
        from scapy.all import Ether, IP, Raw, TCP, UDP, wrpcap
    except ImportError:
        print(f"Attention : scapy absent, {path} non généré "
              "(pip install -r requirements.txt). Le JSON est écrit.", file=sys.stderr)
        return
    pkts, seqs, last_seq = [], {}, {}
    base_time = 1735689600.0  # 2025-01-01, horloge fixe = démo reproductible
    for e in events:
        if e["proto"] == "ICMP":
            continue  # le .pcap de démo omet l'ICMP (le JSON le contient)
        payload = b"x" * e["payload"]
        if e["proto"] == "DNS" or e["sport"] == 53 or e["dport"] == 53:
            seg = UDP(sport=e["sport"] or 53, dport=e["dport"] or 53)
        else:
            key = (e["src"], e["dst"], e["sport"], e["dport"])
            if "retransmission" in (e.get("anomaly") or []) and key in last_seq:
                seq = last_seq[key]  # même séquence : vraie retransmission
            else:
                seq = seqs.get(key, 1000)
                seqs[key] = seq + max(1, e["payload"])
                last_seq[key] = seq
            seg = TCP(sport=e["sport"], dport=e["dport"], flags=e["flags"] or "PA", seq=seq)
        pkt = Ether() / IP(src=e["src"], dst=e["dst"]) / seg / Raw(payload)
        pkt.time = base_time + e["t"]
        pkts.append(pkt)
    ensure_parent(path)
    wrpcap(path, pkts)


# --------------------------------------------------------------------------
def ensure_parent(path):
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Wiresong : .pcap -> events.json")
    parser.add_argument("input", nargs="?", help="capture .pcap / .pcapng")
    parser.add_argument("--demo", nargs="?", const="demo.pcap", metavar="PCAP",
                        help="générer le trafic de démo (écrit aussi le .pcap si scapy est là)")
    parser.add_argument("-o", "--output", default="events.json",
                        help="fichier JSON de sortie (défaut : events.json)")
    parser.add_argument("--pcap", metavar="PCAP",
                        help="en mode --demo, chemin du .pcap à écrire")
    args = parser.parse_args(argv)

    if args.demo:
        document = make_demo_events()
        ensure_parent(args.output)
        with open(args.output, "w", encoding="utf-8") as fh:
            json.dump(document, fh, indent=1)
        pcap_path = args.pcap or (args.demo if args.demo.endswith(".pcap") else None)
        if pcap_path:
            write_demo_pcap(pcap_path, document["events"])
        s = document["summary"]
        print(f"Démo : {s['packets']} paquets, {s['duration_s']} s - "
              f"protocoles {s['protocols']}, anomalies {s['anomalies']}")
        print(f"Écrit : {args.output}" + (f" (+ {pcap_path})" if pcap_path else ""))
        return 0

    if not args.input:
        parser.error("il faut une capture en entrée, ou --demo")

    document = read_pcap(args.input)
    ensure_parent(args.output)
    with open(args.output, "w", encoding="utf-8") as fh:
        json.dump(document, fh, indent=1)
    s = document["summary"]
    print(f"{s['packets']} paquets, {s['duration_s']} s - "
          f"protocoles {s['protocols']}, anomalies {s['anomalies']}")
    print(f"Écrit : {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
