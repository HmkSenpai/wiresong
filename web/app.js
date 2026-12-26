/*
 * app.js — un seul geste principal : « Écouter ».
 * Le clic charge les données si besoin, débloque l'audio (Tone.start()
 * exige un geste utilisateur) puis lance la lecture. Charger un fichier
 * ne lance jamais la lecture tout seul.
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

  function startPlayback(offset) {
    window.WiresongAudio.play(state.schedule, state.tension, function (t, s) {
      $("tensionbar").style.width = Math.round(s * 100) + "%";
      $("tensionval").textContent = s.toFixed(2);
    }, function () {
      state.playing = false;
      state.paused = false;
      refreshButton();
      setStatus("Terminé. À ~8 s, c'était le scan — tout le reste sonnait juste.");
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
    refreshButton();
    return true;
  }

  // Démo versionnée dans samples/ : deux chemins selon l'hébergement
  // (racine du dépôt en local, racine du site sur GitHub Pages).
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
      // Ordre : données d'abord si elles manquent (rapide), sinon audio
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

  function wire() {
    $("playbtn").addEventListener("click", onPlayClick);

    $("fileinput").addEventListener("change", function (ev) {
      var file = ev.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var doc;
        try { doc = JSON.parse(reader.result); }
        catch (err) {
          setStatus("Fichier illisible : ce n'est pas du JSON valide.");
          return;
        }
        if (loadDocument(doc, "file")) {
          state.paused = false;
          refreshButton();
          setStatus("Capture chargée, rien ne joue encore. Clique sur « Écouter ma capture ».");
        }
      };
      reader.readAsText(file);
    });

    // Tempo / gamme / vitesse : reconstruit le planning. En lecture,
    // on repart du début pour entendre l'effet immédiatement.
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
