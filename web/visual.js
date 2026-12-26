/*
 * visual.js - carte du réseau en flux animé (p5.js).
 *
 * Motif adapté de projets ouverts de visualisation de trafic :
 *  - zz85/packet_radar : paquets animés voyageant entre hôtes
 *  - 1ultimat3/PcapViz + webpro255/network-traffic-visualization :
 *    graphe de nœuds (hôtes) et liens, couleur par protocole
 *  - eric-rolph/packet-highway : paquets de contrôle signalés (SYN/RST…)
 * Code original, écrit pour le format events.json de Wiresong.
 *
 * Un nœud = une IP (les ports éphémères ne créent pas de nœud) ; le
 * service dominant (443, 53…) est déduit par vote et ajouté à l'étiquette.
 * Les paquets voyagent le long des liens ; les ACK purs sont de petits
 * points discrets. Les anomalies cassent le motif (§4).
 *
 * Deux rendus partagent le même planning d'événements :
 *  - "map"      : la carte ci-dessus, nœuds étiquetés et liens ;
 *  - "abstract" : champ de flux génératif — poussière en suspension,
 *                 paquets-comètes qui laissent des traînées colorées,
 *                 anneaux d'arrivée, éclats rouges sur anomalie.
 *                 Motif inspiré des moteurs visuels temps réel du web
 *                 (Hydra, simulations de fluide en WebGL), réécrit ici
 *                 en p5 pour rester synchronisé au sample près.
 */
(function (global) {
  "use strict";
  var M = global.WiresongMapping;

  var COLORS = { // §3 de MAPPING_RULES
    TLS: [56, 189, 248], HTTP: [74, 222, 128], TCP: [148, 163, 184],
    UDP: [167, 139, 250], DNS: [250, 204, 21], ICMP: [251, 146, 60],
    OTHER: [120, 120, 128],
  };
  var ALERT = [239, 68, 68];
  var SERVICE_PORTS = { 53: "DNS", 80: "HTTP", 443: "TLS", 8443: "TLS", 8080: "HTTP" };
  var MAX_NODES = 12;
  var MAX_PARTICLES = 110;
  var MAX_ARRIVALS = 36;

  var V = {
    schedule: null,
    tension: [],
    tensionNow: 0,
    nodes: [],
    nodeByKey: {},
    links: [],
    particles: [],
    arrivals: [],
    spawned: 0,
    mode: "map", // "map" | "abstract"
    dust: [],
    energy: 0,

    setSchedule: function (schedule, tension) {
      this.schedule = schedule;
      this.tension = tension || [];
      this.restartPlayback();
      this._buildTopology(schedule ? schedule.visuals : []);
    },

    // Remet le curseur de diffusion à zéro. Indispensable à chaque
    // redémarrage depuis le début : sans cela, spawned reste au maximum
    // après une première lecture complète et le visuel ne redessine plus
    // rien (l'audio, lui, repart de zéro — d'où « du son, pas d'image »).
    restartPlayback: function () {
      this.particles = [];
      this.arrivals = [];
      this.spawned = 0;
      this.energy = 0;
      this.nodes.forEach(function (n) { n.flash = 0; });
    },

    // Déplacement dans la lecture (barre de progression) : on repart du
    // curseur correspondant au nouvel instant, sans faire apparaître
    // en rafale tous les paquets écoulés pendant le saut.
    seekTo: function (t) {
      this.restartPlayback();
      if (!this.schedule) return;
      var visuals = this.schedule.visuals;
      var i = 0;
      while (i < visuals.length && visuals[i].time <= t) i++;
      this.spawned = i;
    },

    setMode: function (mode) {
      if (mode !== "map" && mode !== "abstract") return;
      if (mode === this.mode) return;
      this.mode = mode;
      this.arrivals = [];
      if (mode === "abstract") this._initDust();
    },

    _initDust: function () {
      if (this.dust.length) return;
      var rng = M.mulberry32(20270102);
      for (var i = 0; i < 90; i++) {
        this.dust.push({ x: rng(), y: rng(), s: 0.5 + rng() * 1.3, seed: rng() * 1000 });
      }
    },

    _buildTopology: function (visuals) {
      var counts = {}, protos = {}, portVotes = {}, pairs = {};
      function bump(ip, proto) {
        counts[ip] = (counts[ip] || 0) + 1;
        var bag = protos[ip] || (protos[ip] = {});
        bag[proto] = (bag[proto] || 0) + 1;
        return counts[ip];
      }
      function vote(ip, port) {
        if (port != null && SERVICE_PORTS[port]) {
          var bag = portVotes[ip] || (portVotes[ip] = {});
          bag[port] = (bag[port] || 0) + 1;
        }
      }
      visuals.forEach(function (v) {
        var e = v.event;
        bump(e.src, e.proto); bump(e.dst, e.proto);
        vote(e.src, e.sport); vote(e.dst, e.dport);
        var lk = e.src < e.dst ? e.src + "|" + e.dst : e.dst + "|" + e.src;
        pairs[lk] = (pairs[lk] || 0) + 1;
      });

      var ranked = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
      var kept = ranked.slice(0, MAX_NODES);
      this._kept = {};
      kept.forEach(function (k) { this._kept[k] = true; }, this);

      var self = this;
      function labelFor(ip) {
        var votes = portVotes[ip] || {}, topPort = null, best = 0;
        Object.keys(votes).forEach(function (p) {
          if (votes[p] > best) { best = votes[p]; topPort = p; }
        });
        // Service seulement s'il domine (>60 % des paquets du nœud)
        if (topPort && best / counts[ip] >= 0.6) {
          return SERVICE_PORTS[topPort] + " " + ip + ":" + topPort;
        }
        return ip;
      }
      this.nodes = kept.map(function (ip, i) {
        var top = null, best = -1;
        Object.keys(protos[ip]).forEach(function (p) {
          if (protos[ip][p] > best) { best = protos[ip][p]; top = p; }
        });
        return {
          key: ip, label: labelFor(ip), count: counts[ip],
          angle: -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, kept.length),
          flash: 0, topProto: top || "OTHER",
          radius: 5 + Math.min(12, Math.sqrt(counts[ip]) * 1.2),
        };
      });
      if (ranked.length > kept.length) {
        this.nodes.push({
          key: "autres", label: "autres hôtes",
          count: ranked.slice(kept.length).reduce(function (s, k) { return s + counts[k]; }, 0),
          angle: -Math.PI / 2 + (2 * Math.PI * kept.length) / Math.max(1, kept.length),
          flash: 0, topProto: "OTHER", radius: 7,
        });
      }
      this.nodeByKey = {};
      this.nodes.forEach(function (n) { self.nodeByKey[n.key] = n; });

      this.links = Object.keys(pairs).map(function (lk) {
        var parts = lk.split("|");
        return {
          a: self.nodeByKey[self._nodeKey(parts[0])],
          b: self.nodeByKey[self._nodeKey(parts[1])],
          count: pairs[lk],
        };
      }).filter(function (l) { return l.a && l.b && l.a !== l.b; });
    },

    _nodeKey: function (ip) { return this._kept[ip] ? ip : "autres"; },

    _pos: function (node) { // ellipse : remplit les canevas larges
      return {
        x: global.width / 2 + Math.cos(node.angle) * global.width * 0.37,
        y: global.height / 2 + Math.sin(node.angle) * global.height * 0.40,
      };
    },

    _travelMs: function (e) {
      if (M.isPureAck(e)) return 320;
      var a = e.anomaly || [];
      if (a.indexOf("scan") >= 0) return 420;
      return 550 + Math.min(350, (e.payload || 0) / 1400 * 350);
    },

    // Points de départ/arrivée du mode abstrait : deux positions sur une
    // ellipse (fractions du canevas), déduites des IP source/destination.
    // Même conversation = même géométrie, à chaque lecture.
    _abstractEndpoints: function (e) {
      function point(ip) {
        var h = M.hashString(ip);
        var ang = ((h % 1000) / 1000) * Math.PI * 2 - Math.PI / 2;
        var r = 0.55 + ((h >> 3) % 100) / 100 * 0.4;
        return {
          x: 0.5 + Math.cos(ang) * 0.42 * r,
          y: 0.5 + Math.sin(ang) * 0.42 * r,
        };
      }
      var s = point(e.src), d = point(e.dst);
      if (e.src === e.dst) { // boucle locale : la cible rentre vers le centre
        d = { x: 0.5 + (s.x - 0.5) * 0.35, y: 0.5 + (s.y - 0.5) * 0.35 };
      }
      var mx = (s.x + d.x) / 2, my = (s.y + d.y) / 2;
      var dx = d.x - s.x, dy = d.y - s.y;
      var h2 = M.hashString(JSON.stringify(e));
      var curve = ((h2 % 100) / 100 - 0.5) * 0.3;
      return {
        sx: s.x, sy: s.y, tx: d.x, ty: d.y,
        cx: mx - dy * curve, cy: my + dx * curve,
        px: s.x, py: s.y, seed: h2 % 10000,
      };
    },

    spawnDue: function (t) {
      if (!this.schedule) return;
      var visuals = this.schedule.visuals;
      while (this.spawned < visuals.length && visuals[this.spawned].time <= t) {
        var e = visuals[this.spawned].event;
        var a = e.anomaly || [];
        var from = this.nodeByKey[this._nodeKey(e.src)];
        var to = this.nodeByKey[this._nodeKey(e.dst)];
        if (from && to) {
          this.particles.push({
            event: e, from: from, to: to, born: global.millis(),
            travel: this._travelMs(e), arrived: false,
            pureAck: M.isPureAck(e),
            isScan: a.indexOf("scan") >= 0,
            isReset: a.indexOf("reset") >= 0,
            isRetrans: a.indexOf("retransmission") >= 0,
            isUnreach: a.indexOf("unreachable") >= 0,
            curve: ((M.hashString(JSON.stringify(e)) % 100) / 100 - 0.5) * 0.3,
            abs: this._abstractEndpoints(e),
          });
          this.energy = Math.min(1.5, this.energy +
            (M.isPureAck(e) ? 0.05 : 0.12 + (e.payload || 0) / 3000) +
            (a.some(function (x) { return x === "scan" || x === "reset"; }) ? 0.22 : 0));
        }
        this.spawned++;
      }
      if (this.particles.length > MAX_PARTICLES) {
        var drop = this.particles.length - MAX_PARTICLES;
        this.particles = this.particles.filter(function (p) {
          if (drop > 0 && p.pureAck) { drop--; return false; }
          return true;
        });
        if (this.particles.length > MAX_PARTICLES) {
          this.particles.splice(0, this.particles.length - MAX_PARTICLES);
        }
      }
    },

    _pointOnLink: function (p, k) {
      var A = this._pos(p.from), B = this._pos(p.to);
      if (p.from === p.to) {
        return { x: A.x, y: A.y - Math.sin(Math.PI * k) * 26 };
      }
      var mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
      var dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
      var cx = mx + (-dy / len) * p.curve * len * 0.5;
      var cy = my + (dx / len) * p.curve * len * 0.5;
      var u = 1 - k;
      return {
        x: u * u * A.x + 2 * u * k * cx + k * k * B.x,
        y: u * u * A.y + 2 * u * k * cy + k * k * B.y,
      };
    },

    _arrive: function (p) {
      p.to.flash = 1;
      var a = p.event.anomaly || [];
      var born = global.millis();
      var fx = p.abs ? p.abs.tx : 0.5, fy = p.abs ? p.abs.ty : 0.5;
      if (p.isReset) {
        this.arrivals.push({ node: p.to, xF: fx, yF: fy, born: born, kind: "reset", seed: born % 1000 });
      } else if ((a.indexOf("syn") >= 0 || a.indexOf("fin") >= 0) && !p.isScan) {
        // Anneau seulement pour les connexions normales : un scan ferait
        // 100 anneaux superposés sur la victime.
        this.arrivals.push({ node: p.to, xF: fx, yF: fy, born: born, kind: "ring", seed: born % 1000 });
      }
      while (this.arrivals.length > MAX_ARRIVALS) this.arrivals.shift();
    },

    _particleColor: function (p, s) {
      var col = COLORS[p.event.proto] || COLORS.OTHER;
      if (p.isScan || p.isReset) {
        var mix = Math.max(s, p.isReset ? 0.9 : 0.35);
        col = [
          col[0] + (ALERT[0] - col[0]) * mix,
          col[1] + (ALERT[1] - col[1]) * mix,
          col[2] + (ALERT[2] - col[2]) * mix,
        ];
      }
      return col;
    },

    _absPointAt: function (p, k) {
      var u = 1 - k;
      return {
        x: u * u * p.abs.sx + 2 * u * k * p.abs.cx + k * k * p.abs.tx,
        y: u * u * p.abs.sy + 2 * u * k * p.abs.cy + k * k * p.abs.ty,
      };
    },

    _flowAngle: function (x, y, nowMs, s) {
      return 2.0 * Math.sin(3.1 * x + nowMs * 0.00012)
        + 1.6 * Math.cos(2.6 * y - nowMs * 0.0001)
        + s * 2.2 * Math.sin(5 * x + 5 * y + nowMs * 0.0009);
    },

    _drawAbstract: function (nowMs, s) {
      var self = this;
      var reduced = global.matchMedia &&
        global.matchMedia("(prefers-reduced-motion: reduce)").matches;

      // Traînées : voile translucide au lieu d'un fond plein. Calme =
      // longues traînées, tension = voile plus fort (écriture plus courte).
      noStroke();
      fill(6, 8, 13, reduced ? 255 : 26 - 12 * (1 - s));
      rect(0, 0, width, height);

      this._initDust();
      this.dust.forEach(function (d) {
        if (!reduced) {
          var ang = self._flowAngle(d.x, d.y, nowMs, s);
          var sp = (0.00035 + 0.0009 * s) * d.s;
          d.x += Math.cos(ang) * sp;
          d.y += Math.sin(ang) * sp;
          if (d.x < -0.02) d.x += 1.04; else if (d.x > 1.02) d.x -= 1.04;
          if (d.y < -0.02) d.y += 1.04; else if (d.y > 1.02) d.y -= 1.04;
        }
        fill(160, 190, 220, 30);
        circle(d.x * width, d.y * height, d.s * 1.7);
      });

      // Anneaux centraux en rotation lente (la « respiration » de la scène) ;
      // un troisième, rouge, quand la tension dépasse le seuil de distorsion.
      var cx = width / 2, cy = height / 2;
      var baseR = Math.min(width, height);
      noFill();
      strokeWeight(1.2);
      stroke(56, 189, 248, 42 + 52 * s);
      var r1 = baseR * (0.30 + 0.02 * Math.sin(nowMs / 900));
      arc(cx, cy, r1 * 2, r1 * 2, nowMs / 7000, nowMs / 7000 + 4.0);
      stroke(148, 163, 184, 30 + 35 * s);
      var r2 = baseR * (0.20 + 0.015 * Math.cos(nowMs / 1100));
      arc(cx, cy, r2 * 2, r2 * 2, -nowMs / 9000, -nowMs / 9000 + 3.4);
      if (s > 0.2) {
        stroke(ALERT[0], ALERT[1], ALERT[2], 55 + 75 * s);
        var r3 = baseR * (0.40 + 0.03 * Math.sin(nowMs / 500));
        arc(cx, cy, r3 * 2, r3 * 2, nowMs / 2600, nowMs / 2600 + 2.2);
      }

      if (!this.schedule) {
        noStroke();
        fill(200);
        textAlign(CENTER, CENTER);
        textSize(14);
        text("Clique sur « Écouter » sous le visuel pour lancer la lecture.", width / 2, height / 2);
        return;
      }

      // Arrivées abstraites : anneau qui s'étend, ou éclat en rayons (reset).
      this.arrivals = this.arrivals.filter(function (ar) { return nowMs - ar.born < 650; });
      this.arrivals.forEach(function (ar) {
        var age = (nowMs - ar.born) / 1000;
        var fade = Math.max(0, 1 - age / 0.65);
        var ax = ar.xF * width, ay = ar.yF * height;
        if (ar.kind === "ring") {
          noFill();
          stroke(255, 255, 255, 170 * fade);
          strokeWeight(1.2);
          var rr = 6 + age * 58;
          ellipse(ax, ay, rr * 2, rr * 2);
        } else {
          stroke(ALERT[0], ALERT[1], ALERT[2], 225 * fade);
          strokeWeight(1.6);
          for (var i = 0; i < 7; i++) {
            var a = ar.seed + i * 0.9 + age * 2;
            var len = 8 + age * 42;
            line(ax, ay, ax + Math.cos(a) * len, ay + Math.sin(a) * len * 0.7);
          }
        }
      });

      // Paquets-comètes : traînée depuis la position précédente, tête lumineuse.
      this.particles = this.particles.filter(function (p) { return nowMs - p.born < p.travel + 60; });
      this.energy *= 0.985;
      this.particles.forEach(function (p) {
        if (!p.abs) p.abs = self._abstractEndpoints(p.event);
        var k = (nowMs - p.born) / p.travel;
        var cap = p.isUnreach ? 0.68 : 1;
        if (k >= cap && !p.arrived) {
          p.arrived = true;
          if (!p.isUnreach) self._arrive(p);
        }
        var kk = Math.min(k, cap);
        var pos = self._absPointAt(p, kk);
        if (!reduced) { // turbulence : calme = filet droit, tension = tremblement
          var turb = 0.35 + 1.6 * s;
          pos.x += Math.sin(nowMs / 300 + p.abs.seed) * 0.0035 * turb;
          pos.y += Math.cos(nowMs / 260 + p.abs.seed * 0.7) * 0.0035 * turb;
        }
        var col = self._particleColor(p, s);
        var fade = p.isUnreach ? Math.max(0, 1 - Math.max(0, k - 0.45) / 0.25)
                                : Math.min(1, (1 - kk) * 3 + 0.25);
        var r = p.pureAck ? 1.7 : 2.8 + Math.min(5, (p.event.payload || 0) / 260);
        if (p.isUnreach && k > 0.45) r *= Math.max(0.3, 1 - (k - 0.45));
        var px = p.abs.px * width, py = p.abs.py * height;
        var nx = pos.x * width, ny = pos.y * height;
        if (p.isRetrans) { // double traînée (§4)
          var gp = self._absPointAt(p, Math.max(0, kk - 0.07));
          stroke(col[0], col[1], col[2], 70 * fade);
          strokeWeight(Math.max(1, r * 0.5));
          line(gp.x * width, gp.y * height, nx, ny);
        }
        stroke(col[0], col[1], col[2], (p.pureAck ? 80 : 185) * fade);
        strokeWeight(Math.max(1, r * 0.55));
        line(px, py, nx, ny);
        noStroke();
        fill(col[0], col[1], col[2], (p.pureAck ? 130 : 230) * fade);
        circle(nx, ny, r * 2);
        if (!p.pureAck) {
          fill(255, 255, 255, 120 * fade);
          circle(nx, ny, r * 0.7);
        }
        p.abs.px = pos.x;
        p.abs.py = pos.y;
      });
    },
  };

  global.WiresongVisual = V;

  global.setup = function () {
    var holder = document.getElementById("visual");
    var c = createCanvas(holder.clientWidth || 960, holder.clientHeight || 420);
    c.parent("visual");
    background(6, 8, 13);
    textFont("monospace");
  };

  global.windowResized = function () {
    var holder = document.getElementById("visual");
    if (holder) resizeCanvas(holder.clientWidth, holder.clientHeight);
  };

  global.draw = function () {
    var t = global.WiresongAudio ? global.WiresongAudio.now() : 0;
    V.tensionNow = M.tensionAt(V.tension, t);
    var s = V.tensionNow;
    V.spawnDue(t);
    var nowMs = millis();

    if (V.mode === "abstract") {
      V._drawAbstract(nowMs, s);
      return;
    }

    background(10, 12, 18);
    if (s > 0.02) {
      noStroke();
      fill(ALERT[0], ALERT[1], ALERT[2], 16 * s);
      rect(0, 0, width, height);
    }

    if (!V.schedule) {
      fill(200);
      textAlign(CENTER, CENTER);
      textSize(14);
      text("Clique sur « Écouter » sous le visuel pour lancer la lecture.", width / 2, height / 2);
      return;
    }

    V.links.forEach(function (l) {
      var A = V._pos(l.a), B = V._pos(l.b);
      stroke(130, 150, 180, 55 + Math.min(75, l.count * 1.5));
      strokeWeight(1 + Math.min(1.6, l.count / 45));
      line(A.x, A.y, B.x, B.y);
    });

    V.particles = V.particles.filter(function (p) { return nowMs - p.born < p.travel + 60; });
    V.particles.forEach(function (p) {
      var k = (nowMs - p.born) / p.travel;
      var cap = p.isUnreach ? 0.68 : 1;
      if (k >= cap && !p.arrived) {
        p.arrived = true;
        if (!p.isUnreach) V._arrive(p, V._pos(p.to));
      }
      var kk = Math.min(k, cap);
      var col = COLORS[p.event.proto] || COLORS.OTHER;
      if (p.isScan || p.isReset) {
        var mix = Math.max(s, p.isReset ? 0.9 : 0.35);
        col = [
          col[0] + (ALERT[0] - col[0]) * mix,
          col[1] + (ALERT[1] - col[1]) * mix,
          col[2] + (ALERT[2] - col[2]) * mix,
        ];
      }
      var fade = p.isUnreach ? Math.max(0, 1 - Math.max(0, k - 0.45) / 0.25)
                              : Math.min(1, (1 - kk) * 3 + 0.25);
      var r = p.pureAck ? 1.8 : 3 + Math.min(5, (p.event.payload || 0) / 260);
      if (p.isUnreach && k > 0.45) r *= Math.max(0.3, 1 - (k - 0.45));
      noStroke();
      if (p.isRetrans) {
        fill(col[0], col[1], col[2], 90 * fade);
        var ghost = V._pointOnLink(p, Math.max(0, kk - 0.07));
        circle(ghost.x, ghost.y, r * 1.7);
      }
      fill(col[0], col[1], col[2], (p.pureAck ? 110 : 225) * fade);
      circle(V._pointOnLink(p, kk).x, V._pointOnLink(p, kk).y, r * 2);
    });

    V.arrivals = V.arrivals.filter(function (ar) { return nowMs - ar.born < 650; });
    V.arrivals.forEach(function (ar) {
      var age = (nowMs - ar.born) / 1000;
      var fade = Math.max(0, 1 - age / 0.65);
      var at = V._pos(ar.node);
      if (ar.kind === "ring") {
        noFill();
        stroke(255, 255, 255, 170 * fade);
        strokeWeight(1.2);
        var r = 6 + age * 52;
        ellipse(at.x, at.y, r * 2, r * 2);
      } else {
        stroke(ALERT[0], ALERT[1], ALERT[2], 230 * fade);
        strokeWeight(2);
        var d = 7;
        line(at.x - d, at.y - d, at.x + d, at.y + d);
        line(at.x - d, at.y + d, at.x + d, at.y - d);
      }
    });

    V.nodes.forEach(function (n) {
      var pos = V._pos(n);
      n.flash *= 0.94;
      var col = COLORS[n.topProto] || COLORS.OTHER;
      if (n.flash > 0.03) {
        noStroke();
        fill(col[0], col[1], col[2], 55 * n.flash);
        circle(pos.x, pos.y, (n.radius + 10 + (1 - n.flash) * 10) * 2);
      }
      fill(col[0], col[1], col[2], 52);
      stroke(col[0], col[1], col[2], 235);
      strokeWeight(2);
      circle(pos.x, pos.y, n.radius * 2);
      noStroke();
      fill(col[0], col[1], col[2], 210);
      circle(pos.x, pos.y, Math.max(3, n.radius * 0.55));
      textAlign(CENTER, CENTER);
      textSize(10.5);
      text(n.label, pos.x, pos.y + n.radius + 12);
    });

    if (s > 0.2) {
      V.nodes.forEach(function (n) {
        var scanning = V.particles.some(function (p) { return p.isScan && p.from === n; });
        if (!scanning) return;
        var pos = V._pos(n);
        noFill();
        stroke(ALERT[0], ALERT[1], ALERT[2], 120 + 100 * Math.sin(nowMs / 90));
        strokeWeight(1.5);
        circle(pos.x, pos.y, (n.radius + 9) * 2);
      });
    }
  };
})(typeof window !== "undefined" ? window : globalThis);
