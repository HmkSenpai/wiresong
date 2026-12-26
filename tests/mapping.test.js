"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../web/mapping.js");

const ev = (over) => Object.assign({
  t: 0, proto: "TLS", size: 100, src: "192.168.1.20", dst: "93.184.216.34",
  sport: 43648, dport: 443, flags: "PA", payload: 500, anomaly: [],
}, over);

test("degré : les deux sens d'une conversation donnent la même note (§1)", () => {
  const aller = ev({ sport: 43648, dport: 443, payload: 500 });
  const retour = ev({ sport: 443, dport: 43648, payload: 500 });
  assert.equal(M.midiFor(aller, "minor_pent"), M.midiFor(retour, "minor_pent"));
  assert.equal(M.degreeFor(aller), 443 % 5);
});

test("octave bornée selon la taille utile (§1)", () => {
  const base = M.midiFor(ev({ payload: 500 }), "minor_pent");
  assert.equal(M.midiFor(ev({ payload: 1000 }), "minor_pent"), base - 12);
  assert.equal(M.midiFor(ev({ payload: 100 }), "minor_pent"), base + 12);
  assert.equal(M.midiFor(ev({ payload: 120 }), "minor_pent"), base);
});

test("toute note normale reste dans la gamme choisie", () => {
  for (const [name, scale] of Object.entries(M.SCALES)) {
    for (let port = 50; port < 90; port++) {
      const midi = M.midiFor(ev({ sport: port, dport: 443, payload: 500 }), name);
      assert.ok(scale.offsets.includes(((midi - scale.root) % 12 + 12) % 12),
        `${name} port ${port} -> midi ${midi} hors gamme`);
    }
  }
});

test("ACK pur : visible mais pas de note mélodique (§1)", () => {
  const s = M.buildSchedule([
    ev({ t: 0, flags: "A", payload: 0, size: 54 }),
    ev({ t: 0.2, flags: "PA", payload: 400 }),
  ]);
  assert.equal(s.visuals.length, 2);
  assert.equal(s.notes.filter((n) => n.kind === "note").length, 1);
});

test("fusion : paquets normaux même case même protocole = 1 note (§2)", () => {
  const s = M.buildSchedule([
    ev({ t: 0.001, payload: 300 }),
    ev({ t: 0.010, payload: 900 }),
    ev({ t: 0.020, payload: 200 }),
  ]);
  const notes = s.notes.filter((n) => n.kind === "note");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].count, 3);
});

test("les anomalies ne sont jamais fusionnées (§2)", () => {
  const s = M.buildSchedule([
    ev({ t: 0.001, proto: "TCP", flags: "S", sport: 51000, dport: 22, payload: 0, anomaly: ["syn", "scan"] }),
    ev({ t: 0.010, proto: "TCP", flags: "S", sport: 51000, dport: 23, payload: 0, anomaly: ["syn", "scan"] }),
    ev({ t: 0.020, proto: "TCP", flags: "S", sport: 51000, dport: 24, payload: 0, anomaly: ["syn", "scan"] }),
  ]);
  const sounding = s.notes.filter((n) => n.kind !== "pad"); // §7 : la nappe s'ajoute
  assert.equal(sounding.length, 3);
  assert.deepEqual(sounding.map((n) => n.scanIndex), [0, 1, 2]);
});

test("un RST sans données produit quand même une note (§4)", () => {
  const s = M.buildSchedule([
    ev({ t: 0, proto: "TCP", flags: "RA", sport: 80, dport: 51000, payload: 0, anomaly: ["reset"] }),
  ]);
  const sounding = s.notes.filter((n) => n.kind !== "pad");
  assert.equal(sounding.length, 1);
  assert.equal(sounding[0].kind, "note");
});

test("compression des silences : intervalle > 2 s ramené à 2 s (§2)", () => {
  assert.deepEqual(M.compressTimes([ev({ t: 0 }), ev({ t: 10 }), ev({ t: 10.5 })]), [0, 2, 2.5]);
});

test("tension : calme = 0, scan massif -> proche de 1, < 10 paquets = 0 (§5)", () => {
  const calm = Array.from({ length: 30 }, (_, i) => ev({ t: i * 0.03 }));
  assert.ok(M.tensionSeries(calm).every((p) => p.s === 0));

  const few = Array.from({ length: 9 }, (_, i) =>
    ev({ t: i * 0.01, anomaly: ["scan"] }));
  assert.ok(M.tensionSeries(few).every((p) => p.s === 0));

  const attack = Array.from({ length: 60 }, (_, i) =>
    ev({ t: 1 + i * 0.01, anomaly: ["scan"] }));
  const series = M.tensionSeries(attack);
  // Lissage alpha=0.5 par pas de 0,25 s (§5) : brut=1 dès le scan,
  // S monte progressivement (0 -> 0.5 -> 0.75 -> …) plutôt que de sauter.
  assert.equal(series[series.length - 1].brut, 1);
  assert.ok(series[series.length - 1].s > 0.7, JSON.stringify(series.slice(-3)));
});

test("distortion : seuil 0.2 (§5)", () => {
  assert.equal(M.distortionWet(0.19), 0);
  assert.ok(Math.abs(M.distortionWet(0.6) - 0.5) < 1e-9);
  assert.equal(M.distortionWet(1), 1);
});

test("scan : décalage hors gamme, déterministe (§4)", () => {
  const a = M.scanDetuneSemitones("minor_pent", 7);
  const b = M.scanDetuneSemitones("minor_pent", 7);
  assert.equal(a, b);
  assert.ok(!M.SCALES.minor_pent.offsets.includes(a % 12));
});

test("plafond 40 notes/seconde après fusion (§2)", () => {
  const flood = Array.from({ length: 200 }, (_, i) =>
    ev({ t: i * 0.002, proto: i % 2 ? "UDP" : "TLS", payload: 300 }));
  const s = M.buildSchedule(flood, { bpm: 110 });
  const perSecond = {};
  // Le plafond (§2) compte les notes de paquets ; la nappe (§7) est lit harmonique, hors plafond.
  for (const n of s.notes.filter((x) => x.kind !== "pad")) perSecond[Math.floor(n.time)] = (perSecond[Math.floor(n.time)] || 0) + 1;
  for (const count of Object.values(perSecond)) assert.ok(count <= 40, `bucket=${count}`);
});

test("vitesse : les temps de lecture sont divisés (§2)", () => {
  const events = [ev({ t: 0 }), ev({ t: 4, payload: 300 })];
  const s1 = M.buildSchedule(events, { speed: 1 });
  const s16 = M.buildSchedule(events, { speed: 16 });
  assert.ok(Math.abs(s16.duration - s1.duration / 16) < 1e-9);
});

// --- Musicalisation (§7) ---------------------------------------------------

test("grille : les temps de lecture sont quantifiés sur les 16n (§7)", () => {
  const bpm = 110;
  const sec16 = 60 / bpm / 4;
  const s = M.buildSchedule([
    ev({ t: 0.01 }), ev({ t: 0.23, payload: 200 }), ev({ t: 1.7, payload: 900 }),
  ], { bpm });
  for (const n of s.notes) {
    const steps = n.time / sec16;
    assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9, `temps ${n.time} hors grille`);
  }
});

test("conduite de voix : aucun saut mélodique au-delà d'une quinte (§7)", () => {
  // Ports et tailles variés = cibles brutes (§1) très dispersées.
  const events = Array.from({ length: 40 }, (_, i) =>
    ev({ t: i * 0.17, sport: 40000 + i * 37, payload: i % 3 === 0 ? 1400 : i % 3 === 1 ? 60 : 400 }));
  const s = M.buildSchedule(events, { bpm: 110 });
  const mel = s.notes.filter((n) => n.kind === "note" && !M.hasTrueAnomaly(n.event));
  assert.ok(mel.length > 20);
  for (let i = 1; i < mel.length; i++) {
    assert.ok(Math.abs(mel[i].midi - mel[i - 1].midi) <= 7,
      `saut ${mel[i - 1].midi} -> ${mel[i].midi}`);
  }
});

test("accords : la majorité des notes normales sont des tones de l'accord (§7)", () => {
  const events = Array.from({ length: 60 }, (_, i) =>
    ev({ t: i * 0.13, sport: 43000 + i * 91, payload: [80, 300, 900, 1400][i % 4] }));
  for (const scaleName of Object.keys(M.SCALES)) {
    const s = M.buildSchedule(events, { scale: scaleName });
    const root = M.SCALES[scaleName].root;
    const mel = s.notes.filter((n) => n.kind === "note" && !M.hasTrueAnomaly(n.event));
    const share = mel.filter((n) =>
      M.chordForBar(scaleName, Math.floor(n.slot / 16)).tones
        .includes(((n.midi - root) % 12 + 12) % 12)).length / mel.length;
    assert.ok(share >= 0.55, `${scaleName} : ${(share * 100).toFixed(0)} % de tones d'accord`);
  }
});

test("nappe : une par mesure, sur les tones de la progression (§7)", () => {
  const s = M.buildSchedule([ev({ t: 0.2, payload: 300 }), ev({ t: 3.0, payload: 300 })]);
  const pads0 = s.notes.filter((n) => n.kind === "pad" && n.slot === 0);
  assert.equal(pads0.length, 3); // Am : A C E
  assert.deepEqual(pads0.map((n) => ((n.midi - 69) % 12 + 12) % 12).sort((a, b) => a - b), [0, 3, 7]);
});

test("basse UDP et percussion : tonique de l'accord (§7)", () => {
  const s = M.buildSchedule([
    ev({ t: 0.1, proto: "UDP", sport: 50000, dport: 5000, flags: "", payload: 300 }),
    ev({ t: 0.3, flags: "S", payload: 0, anomaly: ["syn"] }),
  ]);
  const bass = s.notes.find((n) => n.kind === "note" && n.proto === "UDP");
  assert.equal(((bass.midi - 69) % 12 + 12) % 12, M.chordForBar("minor_pent", 0).root);
  const perc = s.notes.find((n) => n.kind === "percussion");
  assert.equal(((perc.midi - 69) % 12 + 12) % 12, M.chordForBar("minor_pent", 0).root);
  assert.ok(perc.velocity <= 0.45, `percussion trop forte : ${perc.velocity}`);
});

test("les anomalies échappent à la musicalisation (§4/§7)", () => {
  const s = M.buildSchedule([
    ev({ t: 0.05, payload: 100 }),
    ev({ t: 0.2, proto: "TCP", flags: "RA", sport: 80, dport: 51000, payload: 0, anomaly: ["reset"] }),
    ev({ t: 0.35, payload: 100 }),
  ]);
  const rst = s.notes.find((n) => n.kind === "note" && n.event.anomaly.includes("reset"));
  // Hauteur brute du §1 (comme midiFor), pas recentrée par la conduite de voix
  assert.equal(rst.midi, M.midiFor(rst.event, "minor_pent"));
});
