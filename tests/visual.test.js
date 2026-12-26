"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");

// visual.js parle à p5 via des globaux (millis, width, height) : on les
// simule avant le chargement, le temps reste figé sauf manipulation explicite.
global.WiresongMapping = require("../web/mapping.js");
let fakeMillis = 1000;
global.millis = () => fakeMillis;
global.width = 800;
global.height = 400;
const V = require("../web/visual.js").WiresongVisual || global.WiresongVisual;

function demoSchedule() {
  const M = global.WiresongMapping;
  const ev = (over) => Object.assign({
    t: 0, proto: "TLS", size: 200, src: "10.0.0.1", dst: "10.0.0.2",
    sport: 51000, dport: 443, flags: "PA", payload: 300, anomaly: [],
  }, over);
  return M.buildSchedule([
    ev({ t: 0.1 }),
    ev({ t: 0.4, flags: "S", sport: 51001, payload: 0, anomaly: ["syn"] }),
    ev({ t: 0.8, proto: "TCP", flags: "RA", sport: 80, payload: 0, anomaly: ["reset"] }),
  ], {});
}

test("relance : restartPlayback réarme la diffusion des paquets", () => {
  const s = demoSchedule();
  V.setSchedule(s, []);
  V.spawnDue(s.duration + 1);
  assert.ok(V.spawned > 0 && V.particles.length > 0, "première diffusion muette");

  V.restartPlayback();
  assert.equal(V.spawned, 0);
  assert.equal(V.particles.length, 0);
  assert.equal(V.arrivals.length, 0);

  fakeMillis += 5000;
  V.spawnDue(1.0);
  assert.ok(V.spawned > 0 && V.particles.length > 0,
    "après redémarrage, le visuel ne respawn rien (bug « son sans image »)");
});

test("seekTo : le curseur saute au nouvel instant sans rafale de paquets", () => {
  const s = demoSchedule();
  V.setSchedule(s, []);
  V.seekTo(0.5); // après les 2 premiers événements quantifiés (0.136, 0.409)
  assert.equal(V.spawned, 2);
  assert.equal(V.particles.length, 0);
  fakeMillis += 5000;
  V.spawnDue(0.5);
  assert.equal(V.spawned, 2, "aucun paquet écoulé ne doit réapparaître après un saut");
  V.spawnDue(s.duration + 1);
  assert.ok(V.spawned > 2 && V.particles.length > 0, "la diffusion reprend après le saut");
});

test("modes : map par défaut, abstract accepté, valeur inconnue ignorée", () => {
  V.setMode("map");
  assert.equal(V.mode, "map");
  V.setMode("abstract");
  assert.equal(V.mode, "abstract");
  assert.ok(V.dust.length > 0, "poussière du champ de flux initialisée");
  V.setMode("nimporte-quoi");
  assert.equal(V.mode, "abstract");
  V.setMode("map");
});

test("chaque paquet diffusé porte sa géométrie abstraite", () => {
  V.setMode("abstract");
  const s = demoSchedule();
  V.setSchedule(s, []);
  V.spawnDue(s.duration + 1);
  assert.ok(V.particles.length > 0);
  for (const p of V.particles) {
    assert.ok(p.abs, "particule sans géométrie abstraite");
    for (const k of ["sx", "sy", "tx", "ty", "cx", "cy"]) {
      assert.ok(Number.isFinite(p.abs[k]), `abs.${k} non fini`);
    }
    assert.ok(p.abs.sx >= 0 && p.abs.sx <= 1 && p.abs.sy >= 0 && p.abs.sy <= 1);
  }
  V.setMode("map");
});
