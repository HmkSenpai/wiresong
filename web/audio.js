/*
 * audio.js — voix Tone.js (MAPPING_RULES §3, §4, §5, §6).
 * À n'appeler qu'après un clic utilisateur : Tone.start() (voir app.js).
 * Chaîne globale : synthés -> duckGain -> distortion -> limiter -> destination.
 */
(function (global) {
  "use strict";
  var M = global.WiresongMapping;

  function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
  function midiToNote(midi) { return Tone.Frequency(midi, "midi").toNote(); }

  var AudioEngine = {
    ready: false,
    synths: null,
    timer: null,
    // État de lecture partagé avec le visuel (app.js).
    playhead: { playing: false, startedAt: 0, offset: 0, duration: 0 },

    async init() {
      if (this.ready) return;
      await Tone.start(); // requis par le navigateur avant tout son (§2)

      this.limiter = new Tone.Limiter(-3).toDestination();          // §6
      this.distortion = new Tone.Distortion(0.6);
      this.distortion.wet.value = 0;
      this.duck = new Tone.Gain(1);
      this.duck.connect(this.distortion);
      this.distortion.connect(this.limiter);
      // §7 : réverbération en send parallèle — elle soude les notes
      // détachées en un même espace, au lieu de sons secs juxtaposés.
      this.reverb = new Tone.Reverb({ decay: 3.2, wet: 1 });
      this.reverbSend = new Tone.Gain(0.32);
      this.duck.connect(this.reverbSend);
      this.reverbSend.connect(this.reverb);
      this.reverb.connect(this.limiter);

      var out = this.duck;
      this.synths = {
        // Nappe d'accords (§7) : attaque lente, longue tenue — le lit harmonique
        pad: new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: "sine" },
          envelope: { attack: 0.6, decay: 0.8, sustain: 0.55, release: 1.6 },
        }).connect(out),
        // Nappe TLS : mélodie qui chante, enveloppe douce (§3 + §7)
        TLS: new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: "triangle" },
          envelope: { attack: 0.04, decay: 0.35, sustain: 0.3, release: 0.9 },
        }).connect(out),
        // HTTP : mélodie claire (bonus §3, même famille que TLS)
        HTTP: new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: "triangle" },
          envelope: { attack: 0.03, decay: 0.3, sustain: 0.25, release: 0.7 },
        }).connect(out),
        // TCP hors TLS : pulse sec (bonus §3)
        TCP: new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: "square" },
          envelope: { attack: 0.005, decay: 0.12, sustain: 0.05, release: 0.15 },
        }).connect(out),
        // Basse UDP : flux continu, filtre passe-bas (§3)
        UDP: new Tone.MonoSynth({
          oscillator: { type: "sine" },
          filter: { Q: 2, type: "lowpass", rolloff: -24 },
          envelope: { attack: 0.01, decay: 0.3, sustain: 0.4, release: 0.5 },
          filterEnvelope: { attack: 0.001, decay: 0.2, sustain: 0.3, baseFrequency: 300, octaves: 2 },
        }).connect(out),
        // Clics DNS : arpèges courts (§3). PluckSynth monophonique direct :
        // il n'hérite pas de Monophonic, donc PolySynth le refuse
        // (« Voice must extend Monophonic class ») — vérifié sous Tone 15.
        DNS: new Tone.PluckSynth({
          attackNoise: 1.5, dampening: 4000, resonance: 0.7,
        }).connect(out),
        // ICMP : ping résonant doux (bonus §3)
        ICMP: new Tone.MetalSynth({ envelope: { attack: 0.001, decay: 0.4, release: 0.2 }, harmonicity: 5.1, resonance: 800 }).connect(out),
        // OTHER : texture filtrée (bonus §3)
        OTHER: new Tone.NoiseSynth({ noise: { type: "pink" }, envelope: { attack: 0.01, decay: 0.15, sustain: 0.1 } }).connect(out),
        // Percussion SYN/FIN (§3)
        percussion: new Tone.MembraneSynth({
          pitchDecay: 0.03, octaves: 6,
          envelope: { attack: 0.001, decay: 0.25, sustain: 0.01, release: 0.4 },
        }).connect(out),
        // Retransmission : même voix désaccordée -30 cents (§4)
        glitch: new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: "sawtooth", detune: -30 },
          envelope: { attack: 0.005, decay: 0.18, sustain: 0.1, release: 0.3 },
        }).connect(out),
        // Unreachable : chute de hauteur + filtre qui se ferme (§4)
        fall: new Tone.MonoSynth({
          oscillator: { type: "triangle" },
          filter: { Q: 4, type: "lowpass", rolloff: -24 },
          envelope: { attack: 0.005, decay: 0.35, sustain: 0.1, release: 0.4 },
          filterEnvelope: { attack: 0.001, decay: 0.25, sustain: 0.1, baseFrequency: 1800, octaves: -3 },
        }).connect(out),
      };
      this.synths.pad.maxPolyphony = 24;
      this.synths.TLS.maxPolyphony = 64;
      this.synths.HTTP.maxPolyphony = 32;
      this.ready = true;
    },

    synthFor(proto) {
      return this.synths[proto] || this.synths.OTHER;
    },

    // Joue une note du planning à l'instant absolu `when` (Tone.now()).
    playNote(note, when, scaleName) {
      var a = note.anomaly || [];
      var synth = this.synthFor(note.proto);
      var name = midiToNote(note.midi);
      var vel = note.velocity || 0.7;

      if (note.kind === "pad") {
        this.synths.pad.triggerAttackRelease(name, note.duration, when, vel);
        return;
      }
      if (note.kind === "percussion" && !M.hasTrueAnomaly(note.event)) {
        this.synths.percussion.triggerAttackRelease("C1", note.duration, when, vel);
        return;
      }
      if (a.indexOf("reset") >= 0) {
        // Silence brutal de 80 ms (duck), puis triton hors gamme (§4)
        var g = this.duck.gain;
        g.cancelScheduledValues(when);
        g.setValueAtTime(0.0001, when);
        g.linearRampToValueAtTime(1, when + 0.08);
        this.synths.glitch.triggerAttackRelease(
          midiToNote(note.midi + 6), note.duration, when + 0.08, vel);
        return;
      }
      if (a.indexOf("unreachable") >= 0) {
        // Chute rapide vers le grave (§4)
        var f = midiToFreq(note.midi);
        var fallSynth = this.synths.fall;
        fallSynth.triggerAttack(name, when, vel);
        fallSynth.frequency.setValueAtTime(f, when);
        fallSynth.frequency.exponentialRampToValueAtTime(Math.max(30, f / 3), when + 0.3);
        fallSynth.triggerRelease(when + 0.3);
        return;
      }
      if (a.indexOf("retransmission") >= 0) {
        // Rejouée avec retard (jitter léger) et désaccord -30 cents (§4)
        synth.triggerAttackRelease(name, note.duration, when, vel);
        this.synths.glitch.triggerAttackRelease(
          name, note.duration, when + 0.12, vel * 0.9);
        return;
      }
      if (a.indexOf("scan") >= 0) {
        // Note hors gamme, graine fixe (§4) — la distortion suit S (§5)
        var shifted = note.midi + M.scanDetuneSemitones(scaleName, Math.max(0, note.scanIndex || 0));
        this.synths.glitch.triggerAttackRelease(midiToNote(shifted), note.duration, when, vel);
        return;
      }
      if (note.proto === "ICMP") {
        synth.triggerAttackRelease(name, Math.max(0.2, note.duration), when, vel * 0.5);
        return;
      }
      if (note.proto === "OTHER") {
        // NoiseSynth n'a pas de hauteur : triggerAttackRelease(durée, temps, vélocité)
        synth.triggerAttackRelease(note.duration, when, vel * 0.6);
        return;
      }
      synth.triggerAttackRelease(name, note.duration, when, Math.min(1, vel));
    },

    /*
     * Lecture du planning. Scheduler à fenêtre courte (25 ms / 90 ms) :
     * pause = arrêt du timer, les notes déjà déclenchées (< 90 ms) s'éteignent.
     * onTick(tempsDeLecture, tensionS) permet au visuel et aux jauges de suivre.
     */
    play(schedule, tension, onTick, onEnd, startOffset) {
      this.stop();
      var notes = schedule.notes;
      var idx = 0;
      var offset = startOffset || 0;
      while (idx < notes.length && notes[idx].time < offset) idx++;
      this.playhead = {
        playing: true,
        startedAt: Tone.now() + 0.06 - offset, // époque de t=0 (now() = now-startedAt)
        offset: offset,
        duration: schedule.duration,
      };
      var self = this;
      this.timer = setInterval(function () {
        var now = Tone.now();
        var t = now - self.playhead.startedAt;
        while (idx < notes.length && notes[idx].time <= t + 0.09) {
          var when = self.playhead.startedAt + notes[idx].time;
          if (when >= now - 0.02) self.playNote(notes[idx], Math.max(now, when), schedule.scale);
          idx++;
        }
        var s = M.tensionAt(tension || [], t);
        self.distortion.wet.rampTo(M.distortionWet(s), 0.1); // §5 seuil 0.2
        if (onTick) onTick(t, s);
        if (t >= schedule.duration + 0.3) {
          self.stop();
          if (onEnd) onEnd();
        }
      }, 25);
    },

    pause() {
      if (!this.playhead.playing) return;
      this.playhead.offset = this.now();
      this.playhead.playing = false;
      this.clearTimer();
      // Éteindre les voix longues pour une pause nette.
      Object.keys(this.synths).forEach(function (k) {
        var s = this.synths[k];
        if (s && typeof s.releaseAll === "function") s.releaseAll();
      }, this);
      this.distortion.wet.rampTo(0, 0.1);
    },

    stop() {
      this.clearTimer();
      this.playhead.playing = false;
      this.playhead.offset = 0;
      if (this.ready) this.distortion.wet.rampTo(0, 0.1);
    },

    clearTimer() {
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
    },

    // Temps de lecture courant (secondes, échelle du planning) pour le visuel.
    now() {
      if (!this.ready || !this.playhead.playing) return this.playhead.offset;
      return Math.max(0, Tone.now() - this.playhead.startedAt);
    },
  };

  global.WiresongAudio = AudioEngine;
})(typeof window !== "undefined" ? window : globalThis);
