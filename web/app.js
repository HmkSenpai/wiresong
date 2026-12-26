/*
 * app.js - un seul geste principal : « Écouter ».
 * Le clic charge les données si besoin, débloque l'audio (Tone.start()
 * exige un geste utilisateur) puis lance la lecture.
 * Un .pcap / .pcapng / events.json peut aussi être ouvert tel quel
 * (lu dans le navigateur par pcap.js) ou glissé sur le visuel ;
 * l'ouvrir ne lance jamais la lecture tout seul.
 */
(function () {
  "use strict";
  var M = window.WiresongMapping;
  var state = {
    document: null,
    schedule: null,
    tension: [],
    playing: false,
    paused: false,
    audioReady: false,
    source: null, // "demo" | "file"
    viewMode: "map", // "map" | "abstract"
  };

  var $ = function (id) { return document.getElementById(id); };
  function setStatus(text) { $("status").textContent = text; }

  function playLabel() {
    if (state.playing) return "Pause";
    if (state.paused) return "Reprendre";
    if (state.source === "file") return "Écouter ma capture";
    if (state.source === "demo") return "Réécouter la démo";
    return "Écouter la démo";
  }
  function refreshButton() { $("playbtn").textContent = playLabel(); }

  function params() {
    return {
      bpm: parseInt($("bpm").value, 10) || M.DEFAULT_BPM,
      scale: $("scale").value,
      speed: parseFloat($("speed").value) || 1,
    };
  }

  function rebuild(restart) {
    if (!state.document) return;
    var p = params();
    state.schedule = M.buildSchedule(state.document.events || [], p);
    state.tension = M.tensionSeries(state.document.events || []);
    window.WiresongVisual.setSchedule(state.schedule, state.tension);
    if (state.playing && restart) startPlayback(0);
  }

  function formatTicker(e) {
    if (!e) return "-";
    var a = (e.anomaly || []).filter(function (x) { return x !== "syn" && x !== "fin"; });
    var flags = e.flags ? " " + e.flags : "";
    var warn = a.length ? " · " + a.join(" + ") : "";
    return e.proto + flags + " · " + e.src + " → " + e.dst + " · " + (e.payload || 0) + " o" + warn;
  }

  function startPlayback(offset) {
    // Départ depuis le début (premier lancement ou réécoute après fin) :
    // le visuel doit repartir de zéro, sinon son curseur reste au bout
    // du planning et plus rien ne se dessine pendant que l'audio joue.
    if (!offset && window.WiresongVisual.restartPlayback) {
      window.WiresongVisual.restartPlayback();
    }
    var visuals = state.schedule.visuals;
    var vi = 0, lastEvent = null;
    window.WiresongAudio.play(state.schedule, state.tension, function (t, s) {
      $("tensionbar").style.width = Math.round(s * 100) + "%";
      var tv = $("tensionval");
      tv.textContent = s.toFixed(2);
      tv.style.color = s >= 0.2 ? "#f87171" : "";
      while (vi < visuals.length && visuals[vi].time <= t) {
        lastEvent = visuals[vi].event;
        vi++;
      }
      if (lastEvent) {
        var ticker = $("ticker");
        var text = formatTicker(lastEvent);
        if (ticker.textContent !== text) {
          ticker.textContent = text;
          ticker.classList.toggle("alert", M.hasTrueAnomaly(lastEvent));
        }
      }
    }, function () {
      state.playing = false;
      state.paused = false;
      refreshButton();
      setStatus("Terminé. À ~8 s, c'était le scan - tout le reste sonnait juste.");
    }, offset || 0);
    state.playing = true;
    state.paused = false;
    refreshButton();
    setStatus("Lecture en cours…");
  }

  function showSummary(doc) {
    var s = doc.summary || {};
    var lines = [];
    if (s.packets != null) lines.push(s.packets + " paquets · " + s.duration_s + " s");
    if (s.protocols) {
      lines.push(Object.keys(s.protocols).map(function (k) {
        return k + " " + s.protocols[k];
      }).join(" · "));
    }
    if (s.anomalies) {
      lines.push("anomalies : " + Object.keys(s.anomalies).map(function (k) {
        return k + " " + s.anomalies[k];
      }).join(" · "));
    }
    $("summary").textContent = lines.join("\n");
  }

  function loadDocument(doc, source) {
    if (!doc || !Array.isArray(doc.events)) {
      setStatus("Fichier illisible : il manque les données d'événements.");
      return false;
    }
    if (state.playing) { // nouveau fichier pendant la lecture : on arrête net
      window.WiresongAudio.stop();
      state.playing = false;
    }
    state.document = doc;
    state.source = source;
    showSummary(doc);
    rebuild(false);
    $("ticker").textContent = "-";
    $("ticker").classList.remove("alert");
    refreshButton();
    return true;
  }

  // Démo versionnée dans samples/ : deux chemins selon l'hébergement.
  function loadDemo() {
    var candidates = ["samples/events.json", "../samples/events.json"];
    var tryNext = function (i) {
      if (i >= candidates.length) return Promise.reject(new Error("introuvable"));
      return fetch(candidates[i])
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .catch(function () { return tryNext(i + 1); });
    };
    return tryNext(0);
  }

  async function ensureAudio() {
    if (state.audioReady) return;
    await window.WiresongAudio.init(); // Tone.start(), dans le clic
    state.audioReady = true;
  }

  async function onPlayClick() {
    if (state.playing) {
      window.WiresongAudio.pause();
      state.playing = false;
      state.paused = true;
      refreshButton();
      setStatus("Pause.");
      return;
    }
    try {
      // Données d'abord si elles manquent (rapide), sinon audio
      // immédiatement dans le geste pour ne pas le laisser expirer.
      if (!state.document) {
        setStatus("Chargement de la démo…");
        var doc = await loadDemo();
        if (!loadDocument(doc, "demo")) return;
      }
      await ensureAudio();
    } catch (err) {
      setStatus("Mauvaise passe : le son ou les données n'ont pas démarré. Reclique sur le bouton.");
      return;
    }
    startPlayback(state.paused ? window.WiresongAudio.now() : 0);
  }

  // Fichier choisi ou lâché : .pcap/.pcapng lu ici, .json (events.json) tel quel.
  async function loadCaptureFile(file) {
    if (!file) return;
    var name = (file.name || "").toLowerCase();
    try {
      var doc;
      if (name.endsWith(".json")) {
        doc = JSON.parse(await file.text());
      } else {
        doc = window.WiresongPcap.parseCapture(await file.arrayBuffer());
      }
      if (loadDocument(doc, "file")) {
        state.paused = false;
        refreshButton();
        setStatus(doc.summary.packets + " paquets chargés, rien ne joue encore. " +
          "Clique sur « Écouter ma capture ».");
      }
    } catch (err) {
      setStatus(name.endsWith(".json")
        ? "Ce fichier JSON est illisible."
        : "Ce .pcap n'a pas pu être lu ici. Essaie un .pcap exporté de Wireshark, " +
          "ou convertis-le avec pcap_to_events.py (voir le README).");
    }
  }

  function wireDrop() {
    var stage = $("stage");
    var depth = 0;
    ["dragenter", "dragover"].forEach(function (type) {
      stage.addEventListener(type, function (ev) {
        ev.preventDefault();
        depth++;
        stage.classList.add("dragging");
      });
    });
    stage.addEventListener("dragleave", function () {
      if (--depth <= 0) { depth = 0; stage.classList.remove("dragging"); }
    });
    stage.addEventListener("drop", function (ev) {
      ev.preventDefault();
      depth = 0;
      stage.classList.remove("dragging");
      var file = ev.dataTransfer && ev.dataTransfer.files[0];
      loadCaptureFile(file);
    });
    // Empêche le navigateur d'ouvrir le fichier lâché hors de la zone.
    window.addEventListener("dragover", function (ev) { ev.preventDefault(); });
    window.addEventListener("drop", function (ev) { ev.preventDefault(); });
  }

  function applyViewMode(mode) {
    if (mode !== "abstract") mode = "map";
    state.viewMode = mode;
    if (window.WiresongVisual.setMode) window.WiresongVisual.setMode(mode);
    document.querySelectorAll("[data-view-mode]").forEach(function (btn) {
      var active = btn.getAttribute("data-view-mode") === mode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    $("stageLabel").textContent = mode === "abstract"
      ? "Réseau abstrait - flux & tension"
      : "Carte du réseau";
    try { localStorage.setItem("wiresong.viewMode", mode); } catch (err) { /* mode éphémère */ }
  }

  function wire() {
    $("playbtn").addEventListener("click", onPlayClick);
    wireDrop();

    document.querySelectorAll("[data-view-mode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        applyViewMode(btn.getAttribute("data-view-mode"));
      });
    });
    var savedMode = null;
    try { savedMode = localStorage.getItem("wiresong.viewMode"); } catch (err) { /* ignore */ }
    applyViewMode(savedMode || "map");

    $("fileinput").addEventListener("change", function (ev) {
      loadCaptureFile(ev.target.files[0]);
      ev.target.value = ""; // permet de recharger le même fichier ensuite
    });

    ["bpm", "scale", "speed"].forEach(function (id) {
      $(id).addEventListener("change", function () {
        $("bpmval").textContent = $("bpm").value + " BPM";
        rebuild(true);
      });
    });

    refreshButton();
  }

  document.addEventListener("DOMContentLoaded", wire);
})();
