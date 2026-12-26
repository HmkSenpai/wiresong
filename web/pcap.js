/*
 * pcap.js - lecture .pcap / .pcapng dans le navigateur.
 * Même format de sortie que pcap_to_events.py (AGENTS.md §5) et mêmes
 * règles de détection : syn/fin/reset (flags TCP), unreachable (ICMP 3),
 * retransmission (séquence TCP revue), scan (>= 15 ports distincts / 1 s).
 * Aucun envoi serveur : le fichier ne quitte pas la machine.
 */
(function (global) {
  "use strict";

  var SCAN_DISTINCT_PORTS = 15;
  var SCAN_WINDOW_S = 1.0;

  function parseCapture(buffer) {
    var bytes = new Uint8Array(buffer);
    if (bytes.length >= 4 && bytes[0] === 0x0a && bytes[1] === 0x0d && bytes[2] === 0x0d && bytes[3] === 0x0a) {
      return parsePcapng(bytes);
    }
    return parsePcap(bytes);
  }

  // ---------------------------------------------------------------- pcap --
  function parsePcap(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var m0 = bytes[0], m1 = bytes[1], m2 = bytes[2], m3 = bytes[3];
    var little = null, nano = false;
    if (m0 === 0xa1 && m1 === 0xb2 && m2 === 0xc3 && m3 === 0xd4) little = false;
    else if (m0 === 0xd4 && m1 === 0xc3 && m2 === 0xb2 && m3 === 0xa1) little = true;
    else if (m0 === 0xa1 && m1 === 0xb2 && m2 === 0x3c && m3 === 0x4d) { little = false; nano = true; }
    else if (m0 === 0x4d && m1 === 0x3c && m2 === 0xb2 && m3 === 0xa1) { little = true; nano = true; }
    else throw new Error("format pcap non reconnu");

    var linktype = dv.getUint32(20, little);
    var scale = nano ? 1e9 : 1e6;
    var frames = [];
    var off = 24;
    while (off + 16 <= bytes.length) {
      var tsSec = dv.getUint32(off, little);
      var tsFrac = dv.getUint32(off + 4, little);
      var incl = dv.getUint32(off + 8, little);
      off += 16;
      if (incl === 0 || off + incl > bytes.length) break;
      frames.push({ t: tsSec + tsFrac / scale, data: bytes.subarray(off, off + incl) });
      off += incl;
    }
    return framesToDocument(frames, linktype);
  }

  // -------------------------------------------------------------- pcapng --
  function parsePcapng(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var frames = [];
    var interfaces = []; // {linktype, tsScale (secondes par unité)}
    var little = true;
    var off = 0;

    function resetSection() { interfaces = []; }

    while (off + 12 <= bytes.length) {
      var type = dv.getUint32(off, little);
      var isSHB = bytes[off] === 0x0a && bytes[off + 1] === 0x0d &&
                  bytes[off + 2] === 0x0d && bytes[off + 3] === 0x0a;
      if (isSHB) {
        // Endianness de la section : magic d'ordre des octets à +8
        var bom0 = bytes[off + 8], bom1 = bytes[off + 9];
        if (bom0 === 0x1a && bom1 === 0x2b) little = false;
        else if (bom0 === 0x4d && bom1 === 0x3c) little = true;
        resetSection();
        type = 0x0a0d0d0a;
      }
      var totalLen = dv.getUint32(off + 4, little);
      if (totalLen < 12 || off + totalLen > bytes.length + 4) break;
      var body = off + 8, bodyEnd = off + totalLen - 4;

      if (type === 0x00000001) { // IDB
        var linktype = dv.getUint16(body, little);
        var tsScale = 1e-6;
        var o = body + 8;
        while (o + 4 <= bodyEnd) {
          var code = dv.getUint16(o, little), len = dv.getUint16(o + 2, little);
          if (code === 0) break;
          if (code === 9 && len >= 1) {
            var v = bytes[o + 4];
            tsScale = (v & 0x80) ? Math.pow(2, -(v & 0x7f)) : Math.pow(10, -v);
          }
          o += 4 + Math.ceil(len / 4) * 4;
        }
        interfaces.push({ linktype: linktype, tsScale: tsScale });
      } else if (type === 0x00000006) { // EPB
        var ifId = dv.getUint32(body, little);
        var ts = dv.getUint32(body + 4, little) * 4294967296 + dv.getUint32(body + 8, little);
        var capLen = dv.getUint32(body + 12, little);
        var iface = interfaces[ifId] || { linktype: 1, tsScale: 1e-6 };
        frames.push({
          t: ts * iface.tsScale,
          linktype: iface.linktype,
          data: bytes.subarray(body + 20, body + 20 + capLen),
        });
      } else if (type === 0x00000003) { // SPB
        var origLen = dv.getUint32(body, little);
        var cap2 = Math.min(origLen, bodyEnd - (body + 4));
        frames.push({
          t: frames.length ? frames[frames.length - 1].t : 0,
          linktype: interfaces.length ? interfaces[0].linktype : 1,
          data: bytes.subarray(body + 4, body + 4 + cap2),
        });
      }
      off += totalLen;
    }
    if (!frames.length) throw new Error("pcapng sans paquet lisible");
    return framesToDocument(frames, null);
  }

  // ------------------------------------------------------- décodage paquet --
  function ipv4Str(b, o) { return b[o] + "." + b[o + 1] + "." + b[o + 2] + "." + b[o + 3]; }
  function ipv6Str(b, o) {
    var parts = [];
    for (var i = 0; i < 8; i++) {
      var g = (b[o + i * 2] << 8) | b[o + i * 2 + 1];
      parts.push(g.toString(16));
    }
    return parts.join(":");
  }

  function decodeFrame(data, linktype) {
    var off = 0;
    if (linktype === 1) { // Ethernet
      if (data.length < 14) return null;
      var ethType = (data[12] << 8) | data[13];
      off = 14;
      if (ethType === 0x8100 && data.length >= 18) { // VLAN
        ethType = (data[16] << 8) | data[17];
        off = 18;
      }
      return decodeIP(data, off, ethType);
    }
    if (linktype === 113) { // Linux cooked (SLL)
      if (data.length < 16) return null;
      return decodeIP(data, 16, (data[14] << 8) | data[15]);
    }
    if (linktype === 0) { // boucle BSD : famille sur 4 octets
      if (data.length < 4) return null;
      return decodeIP(data, 4, (data[4] >> 4) === 6 ? 0x86dd : 0x0800);
    }
    if (linktype === 101 || linktype === 12) { // IP brut
      return decodeIP(data, 0, (data[0] >> 4) === 6 ? 0x86dd : 0x0800);
    }
    return null; // autres linktypes non pris en charge
  }

  function decodeIP(data, off, ethType) {
    if (ethType === 0x0800) {
      if (data.length < off + 20) return null;
      var ihl = (data[off] & 0x0f) * 4;
      var totalLen = (data[off + 2] << 8) | data[off + 3];
      var protoNum = data[off + 9];
      var ipPayloadLen = Math.max(0, totalLen - ihl);
      return decodeTransport(data, off + ihl, protoNum, ipPayloadLen,
        ipv4Str(data, off + 12), ipv4Str(data, off + 16), false);
    }
    if (ethType === 0x86dd) {
      if (data.length < off + 40) return null;
      var payloadLen = (data[off + 4] << 8) | data[off + 5];
      var next = data[off + 6];
      var toff = off + 40, remaining = payloadLen;
      var guard = 0;
      while ([0, 43, 44, 51, 60].indexOf(next) >= 0 && guard++ < 8) {
        if (toff + 2 > data.length) return null;
        var after = data[toff];
        var hlen = next === 44 ? 8 : next === 51 ? (data[toff + 1] + 2) * 4 : (data[toff + 1] + 1) * 8;
        toff += hlen; remaining -= hlen; next = after;
      }
      return decodeTransport(data, toff, next, remaining,
        ipv6Str(data, off + 8), ipv6Str(data, off + 24), true);
    }
    return null;
  }

  function tcpFlags(byte) {
    var map = [["S", 0x02], ["A", 0x10], ["F", 0x01], ["R", 0x04],
               ["P", 0x08], ["U", 0x20], ["E", 0x40], ["C", 0x80]];
    var out = "";
    map.forEach(function (pair) { if (byte & pair[1]) out += pair[0]; });
    return out;
  }

  function decodeTransport(data, off, protoNum, ipPayloadLen, src, dst, isV6) {
    var base = {
      src: src, dst: dst, sport: null, dport: null, flags: "",
      payload: 0, icmpType: null, seq: null,
    };
    if (protoNum === 6) { // TCP
      if (data.length < off + 20) return null;
      base.sport = (data[off] << 8) | data[off + 1];
      base.dport = (data[off + 2] << 8) | data[off + 3];
      base.seq = (data[off + 4] * 16777216 + (data[off + 5] << 16) +
                  (data[off + 6] << 8) + data[off + 7]) >>> 0;
      var hdrLen = (data[off + 12] >> 4) * 4;
      base.flags = tcpFlags(data[off + 13]);
      base.payload = Math.max(0, ipPayloadLen - hdrLen);
      var service = Math.min(base.sport, base.dport);
      base.proto = service === 443 || service === 8443 ? "TLS"
        : service === 80 || service === 8080 ? "HTTP" : "TCP";
      return base;
    }
    if (protoNum === 17) { // UDP
      if (data.length < off + 8) return null;
      base.sport = (data[off] << 8) | data[off + 1];
      base.dport = (data[off + 2] << 8) | data[off + 3];
      var udpLen = (data[off + 4] << 8) | data[off + 5];
      base.payload = Math.max(0, Math.min(udpLen - 8, ipPayloadLen - 8));
      base.proto = base.sport === 53 || base.dport === 53 ? "DNS" : "UDP";
      return base;
    }
    if (protoNum === 1 && !isV6) { // ICMPv4
      base.proto = "ICMP";
      base.icmpType = data[off];
      return base;
    }
    base.proto = "OTHER";
    return base;
  }

  // ------------------------------------------------- événements + résumé --
  function framesToDocument(frames, defaultLinktype) {
    var events = [];
    var t0 = null;
    var seenSeq = new Set();
    var recentPorts = {}; // src -> tableau [{t,dport}]

    frames.forEach(function (fr) {
      var linktype = fr.linktype != null ? fr.linktype : defaultLinktype;
      var pkt = decodeFrame(fr.data, linktype);
      if (!pkt) return;
      if (t0 === null) t0 = fr.t;
      var t = Math.round((fr.t - t0) * 10000) / 10000;
      var anomaly = [];

      if (pkt.flags.indexOf("S") >= 0 && pkt.flags.indexOf("A") < 0) anomaly.push("syn");
      if (pkt.flags.indexOf("F") >= 0) anomaly.push("fin");
      if (pkt.flags.indexOf("R") >= 0) anomaly.push("reset");
      if (pkt.proto === "ICMP" && pkt.icmpType === 3) anomaly.push("unreachable");

      if ((pkt.proto === "TCP" || pkt.proto === "TLS" || pkt.proto === "HTTP") && pkt.payload > 0) {
        var key = [pkt.src, pkt.dst, pkt.sport, pkt.dport, pkt.seq, pkt.payload].join("|");
        if (seenSeq.has(key)) anomaly.push("retransmission");
        seenSeq.add(key);
      }

      if (pkt.dport != null) {
        // Fenêtre glissante par source, ports comptés en O(1) par paquet
        // (l'ancien Set reconstruit à chaque paquet explosait en rafale).
        var w = recentPorts[pkt.src] ||
          (recentPorts[pkt.src] = { queue: [], head: 0, counts: {}, distinct: 0 });
        w.queue.push({ t: t, dport: pkt.dport });
        if ((w.counts[pkt.dport] = (w.counts[pkt.dport] || 0) + 1) === 1) w.distinct++;
        while (w.head < w.queue.length && w.queue[w.head].t < t - SCAN_WINDOW_S) {
          var old = w.queue[w.head++].dport;
          if (--w.counts[old] === 0) w.distinct--;
        }
        if (w.head > 1024) { w.queue = w.queue.slice(w.head); w.head = 0; }
        if (w.distinct >= SCAN_DISTINCT_PORTS) anomaly.push("scan");
      }

      events.push({
        t: t, proto: pkt.proto, size: fr.data.length,
        src: pkt.src, dst: pkt.dst, sport: pkt.sport, dport: pkt.dport,
        flags: pkt.flags, payload: pkt.payload, anomaly: anomaly,
      });
    });

    var protocols = {}, anomalies = {};
    events.forEach(function (e) {
      protocols[e.proto] = (protocols[e.proto] || 0) + 1;
      e.anomaly.forEach(function (a) { anomalies[a] = (anomalies[a] || 0) + 1; });
    });
    function sorted(obj) {
      var out = {};
      Object.keys(obj).sort().forEach(function (k) { out[k] = obj[k]; });
      return out;
    }
    return {
      summary: {
        packets: events.length,
        duration_s: Math.round((events.length ? events[events.length - 1].t : 0) * 100) / 100,
        protocols: sorted(protocols),
        anomalies: sorted(anomalies),
      },
      events: events,
    };
  }

  var api = { parseCapture: parseCapture, parsePcap: parsePcap, parsePcapng: parsePcapng, decodeFrame: decodeFrame };
  global.WiresongPcap = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
