/*
 * visual.js — visuel p5.js synchronisé (MAPPING_RULES §3 couleurs, §4 effets).
 * Une forme par paquet ; les ACK purs sont de petits points discrets (§1).
 * Lecture pilotée par window.WiresongAudio.now() (app.js règle le planning).
 */
(function (global) {
  "use strict";
  var M = global.WiresongMapping;

  var COLORS = { // §3
    TLS: [56, 189, 248], HTTP: [74, 222, 128], TCP: [148, 163, 184],
    UDP: [167, 139, 250], DNS: [250, 204, 21], ICMP: [251, 146, 60],
    OTHER: [120, 120, 128],
  };
  var ALERT = [239, 68, 68];

  var V = {
    schedule: null,
    tension: [],
    tensionNow: 0,
    particles: [],
    spawned: 0,
    flash: 0,

    setSchedule: function (schedule, tension) {
      this.schedule = schedule;
      this.tension = tension || [];
      this.particles = [];
      this.spawned = 0;
      this.flash = 0;
    },

    positionFor: function (e) { // déterministe : même flux = même zone
      var h = M.hashString((e.src || "") + "->" + (e.dst || ""));
      var h2 = M.hashString((e.dst || "") + ":" + (e.dport == null ? "" : e.dport));
      return {
        x: 0.08 + 0.84 * ((h % 1000) / 1000),
        y: 0.15 + 0.7 * ((h2 % 1000) / 1000),
      };
    },

    spawnDue: function (t) {
      if (!this.schedule) return;
      var visuals = this.schedule.visuals;
      while (this.spawned < visuals.length && visuals[this.spawned].time <= t) {
        var e = visuals[this.spawned].event;
        var pos = this.positionFor(e);
        var a = e.anomaly || [];
        this.particles.push({
          event: e,
          xFrac: pos.x, yFrac: pos.y,
          born: global.millis(),
          pureAck: M.isPureAck(e),
          isReset: a.indexOf("reset") >= 0,
          isScan: a.indexOf("scan") >= 0,
          isRetrans: a.indexOf("retransmission") >= 0,
          isUnreach: a.indexOf("unreachable") >= 0,
          ring: a.indexOf("syn") >= 0 || a.indexOf("fin") >= 0,
          seed: M.hashString(JSON.stringify(e)) % 10000,
        });
        if (a.indexOf("reset") >= 0) this.flash = 1; // §4 flash rouge isolé
        this.spawned++;
      }
    },
  };

  global.WiresongVisual = V;

  // --- p5, mode global (attaché au conteneur #visual) -----------------------
  global.setup = function () {
    var holder = document.getElementById("visual");
    var c = createCanvas(holder.clientWidth || 960, holder.clientHeight || 420);
    c.parent("visual");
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

    background(10, 12, 18);
    // La couleur d'alerte envahit avec S (§4 scan / §5)
    if (s > 0.02) {
      noStroke();
      fill(ALERT[0], ALERT[1], ALERT[2], 26 * s);
      rect(0, 0, width, height);
    }
    if (V.flash > 0.02) {
      noStroke();
      fill(255, 40, 40, 90 * V.flash);
      rect(0, 0, width, height);
      V.flash *= 0.88;
    }

    var nowMs = millis();
    V.particles = V.particles.filter(function (p) { return nowMs - p.born < 2600; });

    V.particles.forEach(function (p) {
      var age = (nowMs - p.born) / 1000;
      var life = Math.max(0, 1 - age / 2.6);
      var e = p.event;
      var col = COLORS[e.proto] || COLORS.OTHER;
      if (p.isScan || p.isReset) {
        col = [
          col[0] + (ALERT[0] - col[0]) * Math.max(s, p.isReset ? 1 : 0),
          col[1] + (ALERT[1] - col[1]) * Math.max(s, p.isReset ? 1 : 0),
          col[2] + (ALERT[2] - col[2]) * Math.max(s, p.isReset ? 1 : 0),
        ];
      }
      var x = p.xFrac * width, y = p.yFrac * height;
      var size = p.pureAck ? 3 : 4 + Math.min(26, (e.payload || 0) / 60 + (e.size || 0) / 120);

      stroke(col[0], col[1], col[2], 220 * life);
      fill(col[0], col[1], col[2], p.pureAck ? 70 * life : 150 * life);
      strokeWeight(1.2);

      if (p.ring) { // syn/fin : anneau fin blanc qui s'étend (§3)
        noFill();
        stroke(255, 255, 255, 200 * life);
        var r = 6 + age * 46;
        ellipse(x, y, r * 2, r * 2);
      } else if (p.isRetrans) { // double image qui tremble (§4)
        var jx = sin(nowMs / 18 + p.seed) * 3, jy = cos(nowMs / 21 + p.seed) * 3;
        ellipse(x + jx, y + jy, size, size);
        noFill();
        ellipse(x - jx * 2, y - jy * 2, size * 1.3, size * 1.3);
      } else if (p.isUnreach) { // se rétracte et disparaît (§4)
        var shrink = Math.max(0.5, size * (1 - age * 1.4));
        ellipse(x, y, shrink, shrink * 0.6);
      } else if (p.isReset) { // cassure de la géométrie (§4)
        var off = sin(p.seed) * 14 * life;
        line(x - size, y + off, x + size, y - off);
        line(x - size, y - off, x + size, y + off);
      } else if (p.isScan) { // formes fragmentées (§4)
        for (var i = 0; i < 4; i++) {
          var a = p.seed + i * 1.7;
          rect(x + cos(a) * size * 0.7, y + sin(a) * size * 0.7,
               size * 0.45, size * 0.45);
        }
      } else if (p.pureAck) {
        point(x, y);
      } else if (e.proto === "UDP") {
        rect(x - size / 2, y - size / 2, size, size * 0.7);
      } else if (e.proto === "DNS") {
        triangle(x, y - size / 2, x - size / 2, y + size / 2, x + size / 2, y + size / 2);
      } else {
        ellipse(x, y, size, size);
      }
    });

    // Jauge de tension en surimpression (§5)
    noStroke();
    fill(255);
    textSize(11);
    textAlign(LEFT, TOP);
    text("tension S = " + s.toFixed(2), 12, 10);
    fill(40, 40, 48);
    rect(12, 28, 150, 6);
    fill(239, 68, 68);
    rect(12, 28, 150 * s, 6);
    fill(180);
    text("paquets affichés : " + V.spawned + " / " +
         (V.schedule ? V.schedule.visuals.length : 0), 12, 42);

    if (!V.schedule) {
      fill(200);
      textAlign(CENTER, CENTER);
      textSize(16);
      text("Clique sur « Écouter » sous le visuel pour lancer la lecture.", width / 2, height / 2);
    }
  };
})(typeof window !== "undefined" ? window : globalThis);
