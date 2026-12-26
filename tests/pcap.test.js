"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../web/pcap.js");

function parse(fixture) {
  const buf = fs.readFileSync(path.join(__dirname, "fixtures", fixture));
  return P.parseCapture(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}
function parseDemo() {
  const buf = fs.readFileSync(path.join(__dirname, "..", "samples", "demo.pcap"));
  return P.parseCapture(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

test("pcapng minimal : SYN, SYN-ACK et données dans l'ordre", () => {
  const doc = parse("tiny.pcapng");
  assert.equal(doc.summary.packets, 3);
  assert.deepEqual(doc.events.map((e) => e.flags), ["S", "SA", "AP"]);
  assert.deepEqual(doc.events[0].anomaly, ["syn"]);
  assert.equal(doc.events[2].payload, 100);
  assert.equal(doc.events[2].t, 0.1);
});

test("demo.pcap : parité exacte avec pcap_to_events.py (scapy)", () => {
  // Valeurs produites par `python pcap_to_events.py samples/demo.pcap`
  const doc = parseDemo();
  assert.deepEqual(doc.summary, {
    packets: 243,
    duration_s: 15.77,
    protocols: { DNS: 14, HTTP: 1, TCP: 147, TLS: 81 },
    anomalies: { fin: 11, reset: 49, retransmission: 1, scan: 86, syn: 110 },
  });
});

test("format inconnu : erreur claire plutôt que division par zéro", () => {
  assert.throws(() => P.parseCapture(new ArrayBuffer(16)), /non reconnu/);
});
