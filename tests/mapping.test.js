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
  assert.equal(s.notes.length, 3);
  assert.deepEqual(s.notes.map((n) => n.scanIndex), [0, 1, 2]);
});

test("un RST sans données produit quand même une note (§4)", () => {
  const s = M.buildSchedule([
    ev({ t: 0, proto: "TCP", flags: "RA", sport: 80, dport: 51000, payload: 0, anomaly: ["reset"] }),
  ]);
  assert.equal(s.notes.length, 1);
  assert.equal(s.notes[0].kind, "note");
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
  for (const n of s.notes) perSecond[Math.floor(n.time)] = (perSecond[Math.floor(n.time)] || 0) + 1;
  for (const count of Object.values(perSecond)) assert.ok(count <= 40, `bucket=${count}`);
});

test("vitesse : les temps de lecture sont divisés (§2)", () => {
  const events = [ev({ t: 0 }), ev({ t: 4, payload: 300 })];
  const s1 = M.buildSchedule(events, { speed: 1 });
  const s16 = M.buildSchedule(events, { speed: 16 });
  assert.ok(Math.abs(s16.duration - s1.duration / 16) < 1e-9);
});
