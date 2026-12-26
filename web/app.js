/*
 * app.js — contrôleur de la page : chargement des données, contrôles,
 * synchronisation audio/visuel (MAPPING_RULES §2, §5).
 */
(function () {
  "use strict";
  var M = window.WiresongMapping;
  var state = {
    document: null,     // events.json chargé
    schedule: null,
    tension: [],
    playing: false,
    started: false,     // Tone.start() a été appelé (clic « Démarrer »)
  };

  var $ = function (id) { return document.getElementById(id); };

  function params() {
    return {
      bpm: parseInt($("bpm").value, 10) || M.DEFAULT_BPM,
      scale: $("scale").value,
      speed: parseFloat($("speed").value) || 1,
    };
  }

  function rebuild(fromOffset) {
    if (!state.document) return;
    var p = params();
    state.schedule = M.buildSchedule(state.document.events || [], p);
    state.tension = M.tensionSeries(state.document.events || []);
    window.WiresongVisual.setSchedule(state.schedule, state.tension);
    $("status").textContent =
      state.schedule.notes.length + " notes après fusion, durée de lecture " +
      state.schedule.duration.toFixed(1) + " s (×" + p.speed + ").";
    if (state.playing) startPlayback(fromOffset || 0);
  }

  function startPlayback(offset) {
    window.WiresongAudio.play(state.schedule, state.tension, function (t, s) {
      $("tensionbar").style.width = Math.round(s * 100) + "%";
      $("tensionval").textContent = s.toFixed(2);
    }, function () {
      state.playing = false;
      $("playbtn").textContent = "Lecture";
      $("status").textContent = "Lecture terminée — un réseau sain sonne juste, le scan détonne.";
    }, offset || 0);
    state.playing = true;
    $("playbtn").textContent = "Pause";
  }

  function showSummary(doc) {
    var s = doc.summary || {};
    var lines = [];
    if (s.packets != null) lines.push(s.packets + " paquets");
    if (s.duration_s != null) lines.push(s.duration_s + " s de capture");
    if (s.protocols) {
      lines.push(Object.keys(s.protocols).map(function (k) {
        return k + " : " + s.protocols[k];
      }).join(" · "));
    }
    if (s.anomalies) {
      lines.push("anomalies — " + Object.keys(s.anomalies).map(function (k) {
        return k + " : " + s.anomalies[k];
      }).join(" · "));
    }
    $("summary").textContent = lines.join("\n");
  }

  function loadDocument(doc, label) {
    if (!doc || !Array.isArray(doc.events)) {
      $("status").textContent = "Fichier invalide : champ « events » absent.";
      return;
    }
    state.document = doc;
    showSummary(doc);
    $("status").textContent = label + " chargée (" + doc.events.length + " événements).";
    rebuild(0);
  }

  // La démo vit dans samples/ : chemin relatif selon l'hébergement
  // (racine du dépôt en local, racine du site sur GitHub Pages).
  function loadDemo() {
    var candidates = ["samples/events.json", "../samples/events.json"];
    var tryNext = function (i) {
      if (i >= candidates.length) {
        $("status").textContent = "Démo introuvable (samples/events.json). " +
          "Sers le dépôt avec un serveur local, ex. : python -m http.server";
        return;
      }
      fetch(candidates[i])
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (doc) { loadDocument(doc, "Démo"); })
        .catch(function () { tryNext(i + 1); });
    };
    tryNext(0);
  }

  function wire() {
    $("startbtn").addEventListener("click", function () {
      window.WiresongAudio.init().then(function () {
        state.started = true;
        $("startbtn").textContent = "Audio démarré ✓";
        $("startbtn").disabled = true;
        $("status").textContent = "Audio prêt. Clique sur Lecture.";
        if (state.document && !state.playing) startPlayback(window.WiresongAudio.now());
      }).catch(function (err) {
        $("status").textContent = "Erreur audio : " + err.message;
      });
    });

    $("playbtn").addEventListener("click", function () {
      if (!state.started) {
        $("status").textContent = "Clique d'abord sur « Démarrer » (le navigateur exige un clic pour le son).";
        return;
      }
      if (!state.document) { loadDemo(); return; }
      if (state.playing) {
        window.WiresongAudio.pause();
        state.playing = false;
        $("playbtn").textContent = "Lecture";
      } else {
        startPlayback(window.WiresongAudio.now());
      }
    });

    $("demobtn").addEventListener("click", loadDemo);

    $("fileinput").addEventListener("change", function (ev) {
      var file = ev.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try { loadDocument(JSON.parse(reader.result), "Fichier"); }
        catch (err) { $("status").textContent = "JSON illisible : " + err.message; }
      };
      reader.readAsText(file);
    });

    // Tempo / gamme / vitesse : reconstruit le planning (repart du début si en lecture)
    ["bpm", "scale", "speed"].forEach(function (id) {
      $(id).addEventListener("change", function () {
        $("bpmval").textContent = $("bpm").value + " BPM";
        rebuild(state.playing ? 0 : window.WiresongAudio.now());
      });
    });
    $("bpmval").textContent = $("bpm").value + " BPM";
  }

  document.addEventListener("DOMContentLoaded", wire);
})();
