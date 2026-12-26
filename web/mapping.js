/*
 * mapping.js - règles réseau -> musique (MAPPING_RULES.md, qui fait foi).
 * Fonctions pures, sans DOM ni Tone.js : testables sous Node (tests/).
 * Dans le navigateur, exposées via window.WiresongMapping.
 */
(function (global) {
  "use strict";

  var SCALES = {
    minor_pent: { label: "Pentatonique mineure (La)", root: 69, offsets: [0, 3, 5, 7, 10] },
    major_pent: { label: "Pentatonique majeure (Do)", root: 60, offsets: [0, 2, 4, 7, 9] },
    hirajoshi:  { label: "Hirajoshi (La)",            root: 69, offsets: [0, 2, 3, 7, 8] },
  };

  var TRUE_ANOMALIES = ["retransmission", "reset", "unreachable", "scan"];
  var DEFAULT_BPM = 110;          // MAPPING_RULES §2
  var SILENCE_CAP_S = 2;          // §2 : tout silence > 2 s ramené à 2 s
  var MAX_NOTES_PER_SEC = 40;     // §2 : plafond après fusion
  var MAX_ANOMALY_POLYPHONY = 8;  // §2 : plafond simultané des anomalies (par case)

  function isPureAck(e) {
    return e.payload === 0 && e.flags === "A"; // §0
  }

  function hashString(str) {
    var h = 0;
    str = String(str || "");
    for (var i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h);
  }

  // §1 : degré = port de service (min des deux ports) % 5 ; sinon hash(src) % 5.
  function degreeFor(e) {
    if (e.sport != null && e.dport != null) return Math.min(e.sport, e.dport) % 5;
    if (e.sport != null) return e.sport % 5;
    if (e.dport != null) return e.dport % 5;
    return hashString(e.src) % 5;
  }

  // §1 : octave bornée -1/0/+1 selon la taille utile.
  function octaveOffset(payload) {
    if (payload > 800) return -1;
    if (payload > 0 && payload < 120) return 1;
    return 0;
  }

  function midiFor(e, scaleName) {
    var scale = SCALES[scaleName] || SCALES.minor_pent;
    return scale.root + scale.offsets[degreeFor(e)] + 12 * octaveOffset(e.payload || 0);
  }

  function hasTrueAnomaly(e) {
    return (e.anomaly || []).some(function (a) { return TRUE_ANOMALIES.indexOf(a) >= 0; });
  }

  function isPercussion(e) {
    var a = e.anomaly || [];
    return a.indexOf("syn") >= 0 || a.indexOf("fin") >= 0;
  }

  // §2 : case 16n la plus proche de t.
  function slotFor(t, bpm) {
    var secPer16n = 60 / (bpm || DEFAULT_BPM) / 4;
    return Math.round(t / secPer16n);
  }

  // §2 : compression des silences (> 2 s -> 2 s), appliquée avant la vitesse.
  function compressTimes(events) {
    var out = [], prevT = null, acc = 0;
    events.forEach(function (e) {
      if (prevT !== null) acc += Math.min(e.t - prevT, SILENCE_CAP_S);
      out.push(acc);
      prevT = e.t;
    });
    return out;
  }

  // §5 : score de tension S - fenêtre glissante 1 s, min. 10 paquets,
  // lissage alpha 0.5 (montée) / 0.1 (descente), pas de 0,25 s.
  // Fenêtre maintenue en deux curseurs (ajouts/retraits) : O(événements +
  // pas) au lieu de O(événements × pas) — indispensable sur les grosses
  // captures, où l'ancienne boucle quadratique gelait la page.
  function tensionSeries(events) {
    if (!events.length) return [];
    var sorted = events.slice().sort(function (a, b) { return a.t - b.t; });
    var duration = sorted[sorted.length - 1].t;
    var series = [], s = 0;
    var left = 0, right = 0, n = 0, nScan = 0, nErr = 0;
    function add(e, delta) {
      n += delta;
      var a = e.anomaly || [];
      if (a.indexOf("scan") >= 0) nScan += delta;
      if (a.indexOf("reset") >= 0 || a.indexOf("retransmission") >= 0 ||
          a.indexOf("unreachable") >= 0) nErr += delta;
    }
    for (var t = 0; t <= duration + 1e-9; t += 0.25) {
      while (right < sorted.length && sorted[right].t <= t) { add(sorted[right], 1); right++; }
      while (left < right && sorted[left].t < t - 1) { add(sorted[left], -1); left++; }
      var brut = n < 10 ? 0 : Math.min(1, Math.max(0, (nScan / n) * 1.0 + (nErr / n) * 1.5));
      var alpha = brut > s ? 0.5 : 0.1;
      s = s + alpha * (brut - s);
      series.push({ t: Math.round(t * 1000) / 1000, s: s, brut: brut });
    }
    return series;
  }

  function tensionAt(series, t) {
    if (!series.length) return 0;
    var v = 0;
    for (var i = 0; i < series.length; i++) {
      if (series[i].t <= t) v = series[i].s; else break;
    }
    return v;
  }

  // §5 : seuil 0.2 -> distortion.wet = (S - 0.2) / 0.8
  function distortionWet(s) {
    return s < 0.2 ? 0 : Math.min(1, (s - 0.2) / 0.8);
  }

  // Graine fixe (§4) : déterministe, la démo sonne pareil à chaque lancement.
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var r = Math.imul(a ^ (a >>> 15), 1 | a);
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  // §4 scan : demi-tons hors gamme, choisis avec une graine fixe (index = 42).
  function scanDetuneSemitones(scaleName, index) {
    var scale = SCALES[scaleName] || SCALES.minor_pent;
    var rng = mulberry32(42);
    var outOfScale = [1, 6, 11].filter(function (st) {
      return scale.offsets.indexOf(st % 12) < 0;
    });
    var v = 0;
    for (var i = 0; i <= index; i++) {
      v = outOfScale[Math.floor(rng() * outOfScale.length)];
    }
    return v;
  }

  // §2 : durée selon l'espacement (secondes de lecture, ajustées par la vitesse).
  function durationForGap(gapPlaybackS) {
    if (gapPlaybackS > 0.5) return 0.9;
    if (gapPlaybackS >= 0.1) return 0.35;
    return 0.12;
  }

  /*
   * §7 Musicalisation - le système derrière le « vent » des paquets
   * (musique générative) : une progression d'accords guide la mélodie.
   * Chaque accord = racine + tones (demi-tons relatifs à la tonique de la
   * gamme). Les tones pentatoniques sont des tones d'accord ou des
   * extensions consonantes : jamais à un demi-ton d'un tone d'accord,
   * donc jamais faux sur l'accord.
   *   mineure (La) : Am – F – C – G
   *   majeure (Do) : C – G – Am – F
   *   hirajoshi (La) : dyades tenses Am⁵ – F – E – C
   */
  var CHORDS = {
    minor_pent: [
      { root: 0, tones: [0, 3, 7] }, { root: 8, tones: [8, 0, 3] },
      { root: 3, tones: [3, 7, 10] }, { root: 10, tones: [10, 2, 5] },
    ],
    major_pent: [
      { root: 0, tones: [0, 4, 7] }, { root: 7, tones: [7, 11, 2] },
      { root: 9, tones: [9, 0, 4] }, { root: 5, tones: [5, 9, 0] },
    ],
    hirajoshi: [
      { root: 0, tones: [0, 7] }, { root: 8, tones: [8, 0] },
      { root: 7, tones: [7, 3] }, { root: 3, tones: [3, 8] },
    ],
  };

  function chordForBar(scaleName, bar) {
    var prog = CHORDS[scaleName] || CHORDS.minor_pent;
    return prog[((bar % prog.length) + prog.length) % prog.length];
  }

  function relPc(midi, root) { return ((midi - root) % 12 + 12) % 12; }

  /*
   * Adoucit les notes normales (§7) - jamais les anomalies (§4) :
   * - mélodie : recentrée près de la note précédente (saut max une quinte,
   *   7 demi-tons), préférence pour les tones de l'accord de la mesure,
   *   petite pénalité de répétition ; la cible reste celle du §1
   *   (port de service, octave par taille) affaiblie par ces contraintes ;
   * - basse UDP : tonique de l'accord, une octave sous la gamme ;
   * - percussion syn/fin normale : tonique grave de l'accord, atténuée ;
   * - accents métriques : temps forts légèrement soulignés.
   * Ajoute ensuite la nappe d'accords : une par mesure présente.
   */
  function musicalize(notes, scaleName, secPer16n, speed) {
    var scale = SCALES[scaleName] || SCALES.minor_pent;
    var prevMidi = scale.root;
    var firstMelody = true;

    notes.forEach(function (note) {
      var bar = Math.floor(note.slot / 16);
      var chord = chordForBar(scaleName, bar);
      if (note.kind === "percussion") {
        if (!hasTrueAnomaly(note.event)) {
          note.midi = scale.root + chord.root - 24;
          note.velocity = 0.38;
        }
        return;
      }
      if (note.kind !== "note" || hasTrueAnomaly(note.event)) return;

      var desired = note.proto === "UDP"
        ? scale.root + chord.root - 12
        : note.midi;
      var candidates = [];
      for (var m = scale.root - 12; m <= scale.root + 24; m++) {
        if (scale.offsets.indexOf(relPc(m, scale.root)) < 0) continue;
        if (!firstMelody && Math.abs(m - prevMidi) > 7) continue; // saut max : quinte
        candidates.push(m);
      }
      if (!candidates.length) candidates = [desired];
      var best = candidates[0], bestCost = Infinity;
      candidates.forEach(function (cand) {
        var isChord = chord.tones.indexOf(relPc(cand, scale.root)) >= 0;
        var cost = Math.abs(cand - desired) * 0.6
          + Math.abs(cand - prevMidi) * 0.3
          + (isChord ? 0 : 1.4)
          + (cand === prevMidi && !firstMelody ? 5.0 : 0); // répéter coûte cher : on marche
        if (cost < bestCost) { bestCost = cost; best = cand; }
      });
      note.midi = best;
      prevMidi = best;
      firstMelody = false;

      if (note.slot % 16 === 0) note.velocity = Math.min(0.95, note.velocity * 1.12);
      else if (note.slot % 4 === 0) note.velocity = Math.min(0.95, note.velocity * 1.05);
    });

    // Nappe : les tones de l'accord, une mesure par mesure avec du trafic.
    var bars = {};
    notes.forEach(function (n) { bars[Math.floor(n.slot / 16)] = true; });
    var barSecs = 16 * secPer16n / speed;
    Object.keys(bars).forEach(function (barStr) {
      var bar = parseInt(barStr, 10);
      var chord = chordForBar(scaleName, bar);
      var base = scale.root - 12 + chord.root;
      chord.tones.forEach(function (tonePc) {
        var rel = ((tonePc - chord.root) % 12 + 12) % 12;
        notes.push({
          time: bar * 16 * secPer16n / speed, slot: bar * 16,
          proto: "PAD", kind: "pad", midi: base + rel,
          velocity: 0.17, duration: barSecs,
          event: null, anomaly: [], count: 1, scanIndex: -1,
        });
      });
    });
    return notes;
  }

  /*
   * Construit le planning de lecture (§2 + §7) :
   * - temps compressés (silences), quantifiés sur la grille 16n (§7),
   *   puis divisés par la vitesse ;
   * - entrée "visual" pour chaque paquet (ACK purs inclus) ;
   * - entrée "percussion" pour syn/fin ;
   * - entrée "note" mélodique (ACK purs exclus), fusionnée par case 16n
   *   et protocole pour les paquets normaux, jamais pour les anomalies ;
   * - plafond 40 notes/s après fusion (anomalies d'abord, puis gros paquets).
   */
  function buildSchedule(events, opts) {
    opts = opts || {};
    var bpm = opts.bpm || DEFAULT_BPM;
    var speed = opts.speed || 1;
    var scaleName = opts.scale || "minor_pent";
    var sorted = events.slice().sort(function (a, b) { return a.t - b.t; });
    var times = compressTimes(sorted);

    var visuals = [], notes = [], scanIndex = 0;
    var fused = {}; // clé "slot|proto" -> note (paquets normaux seulement)
    var secPer16n = 60 / bpm / 4;

    sorted.forEach(function (e, i) {
      var slot = slotFor(times[i], bpm);
      var playT = slot * secPer16n / speed; // §7 : temps quantifié sur la grille
      var anomaly = (e.anomaly || []).slice();

      visuals.push({ time: playT, slot: slot, event: e });

      var isScan = anomaly.indexOf("scan") >= 0;
      var thisScanIndex = isScan ? scanIndex++ : -1;

      if (isPercussion(e)) {
        notes.push({
          time: playT, slot: slot, proto: e.proto, kind: "percussion",
          midi: midiFor(e, scaleName), velocity: 0.7,
          duration: 0.15, event: e, anomaly: anomaly, count: 1,
          scanIndex: thisScanIndex,
        });
      }

      // Pas de mélodie pour les ACK purs ni les paquets sans données (§1) -
      // sauf les vraies anomalies sans percussion (RST, unreachable…,
      // souvent payload 0), qui doivent quand même sonner (§4).
      // Un SYN de scan est déjà porté par l'entrée percussion ci-dessus.
      if (isPureAck(e)) return;
      if (e.payload === 0 && !(hasTrueAnomaly(e) && !isPercussion(e))) return;

      var gap = i + 1 < times.length
        ? (Math.min(times[i + 1] - times[i], SILENCE_CAP_S) / speed) : 1;
      var note = {
        time: playT, slot: slot, proto: e.proto, kind: "note",
        midi: midiFor(e, scaleName),
        velocity: Math.min(1, 0.45 + (e.payload || 0) / 1600),
        duration: durationForGap(gap),
        event: e, anomaly: anomaly, count: 1,
        scanIndex: thisScanIndex,
      };

      if (!hasTrueAnomaly(e)) {
        var key = slot + "|" + e.proto;
        if (fused[key]) { // §2 fusion anti-saturation, volume légèrement augmenté
          fused[key].count++;
          fused[key].velocity = Math.min(1, fused[key].velocity + 0.08);
          if ((e.payload || 0) > (fused[key].event.payload || 0)) fused[key].event = e;
          return;
        }
        fused[key] = note;
      }
      notes.push(note);
    });

    notes = applyRateCap(notes);
    notes.sort(function (a, b) { return a.time - b.time; });
    notes = musicalize(notes, scaleName, secPer16n, speed); // §7 (pads inclus)
    notes.sort(function (a, b) { return a.time - b.time; });
    visuals.sort(function (a, b) { return a.time - b.time; });

    var duration = notes.length ? notes[notes.length - 1].time : 0;
    if (visuals.length) duration = Math.max(duration, visuals[visuals.length - 1].time);
    return { notes: notes, visuals: visuals, duration: duration, bpm: bpm, speed: speed, scale: scaleName };
  }

  // §2 : 40 notes/s max - anomalies d'abord, puis plus gros paquets.
  function applyRateCap(notes) {
    var kept = [], perSecond = {};
    function tryKeep(note) {
      var bucket = Math.floor(note.time);
      if ((perSecond[bucket] || 0) >= MAX_NOTES_PER_SEC) return false;
      perSecond[bucket] = (perSecond[bucket] || 0) + 1;
      kept.push(note);
      return true;
    }
    var anomalies = notes.filter(function (n) {
      return hasTrueAnomaly(n.event) || n.kind === "percussion";
    });
    var normals = notes.filter(function (n) {
      return !hasTrueAnomaly(n.event) && n.kind !== "percussion";
    }).sort(function (a, b) {
      return (b.event.payload || 0) - (a.event.payload || 0);
    });
    anomalies.forEach(tryKeep);
    var dropped = normals.filter(function (n) { return !tryKeep(n); });
    // polyphonie simultanée des anomalies plafonnée (§2) : même case 16n.
    var bySlot = {};
    return kept.filter(function (n) {
      if (!hasTrueAnomaly(n.event)) return true;
      bySlot[n.slot] = (bySlot[n.slot] || 0) + 1;
      return bySlot[n.slot] <= MAX_ANOMALY_POLYPHONY;
    }).concat(dropped.filter(function () { return false; }));
  }

  var api = {
    SCALES: SCALES, TRUE_ANOMALIES: TRUE_ANOMALIES, DEFAULT_BPM: DEFAULT_BPM,
    MAX_NOTES_PER_SEC: MAX_NOTES_PER_SEC, MAX_ANOMALY_POLYPHONY: MAX_ANOMALY_POLYPHONY,
    isPureAck: isPureAck, hashString: hashString, degreeFor: degreeFor,
    octaveOffset: octaveOffset, midiFor: midiFor, hasTrueAnomaly: hasTrueAnomaly,
    isPercussion: isPercussion, slotFor: slotFor, compressTimes: compressTimes,
    tensionSeries: tensionSeries, tensionAt: tensionAt, distortionWet: distortionWet,
    mulberry32: mulberry32, scanDetuneSemitones: scanDetuneSemitones,
    durationForGap: durationForGap, buildSchedule: buildSchedule,
    CHORDS: CHORDS, chordForBar: chordForBar, musicalize: musicalize,
  };

  global.WiresongMapping = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
