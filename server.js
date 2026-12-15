const express = require("express");
const cors = require("cors");
const { io } = require("socket.io-client");

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors({ origin: "*" }));

const HAREM_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/javascript, */*; q=0.01",
  "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8",
  Origin: "https://www.haremaltin.com",
  Referer: "https://www.haremaltin.com/",
  "X-Requested-With": "XMLHttpRequest",
};

const liveCache = {
  source: "baslatiliyor",
  updatedAt: null,
  lastSocketPush: 0,
  lastError: null,
  rawHas: null,
  calibration: { alis: 0, satis: 0 },
  data: {},
};

function r2(n) {
  return Math.round(n * 100) / 100;
}

function parseNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (v === null || v === undefined) return NaN;
  let s = String(v).trim().replace(/[₺$€%\s]/g, "");
  if (!s) return NaN;
  if (/^-?\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : NaN;
}

function applyCalibrationAndComplete(baseMap, usdTry, eurTry) {
  const map = JSON.parse(JSON.stringify(baseMap));

  if (!map.ALTIN && map.KULCEALTIN) {
    map.ALTIN = {
      alis: r2(map.KULCEALTIN.alis * 1.005),
      satis: r2(map.KULCEALTIN.satis * 0.996),
      fark: map.KULCEALTIN.fark || 0,
    };
  }
  if (!map.ALTIN || !map.ALTIN.alis) return map;

  liveCache.rawHas = { alis: map.ALTIN.alis, satis: map.ALTIN.satis };

  const calAlis = liveCache.calibration.alis || 0;
  const calSatis = liveCache.calibration.satis || 0;
  if (calAlis !== 0 || calSatis !== 0) {
    map.ALTIN.alis = r2(map.ALTIN.alis + calAlis);
    map.ALTIN.satis = r2(map.ALTIN.satis + calSatis);
  }

  const ha = map.ALTIN.alis;
  const hs = map.ALTIN.satis;
  const df = map.ALTIN.fark || 0;

  // Harem Altin birebir carpan oranlari
  map.KULCEALTIN = { alis: r2(ha * 0.995), satis: r2(hs * 1.004), fark: df };
  map.AYAR22 = { alis: r2(ha * 0.9097), satis: r2(hs * 0.9368), fark: df };
  if (!map.AYAR14) {
    map.AYAR14 = { alis: r2(ha * 0.550), satis: r2(hs * 0.728), fark: df };
  }
  if (!map.CEYREK_YENI) {
    map.CEYREK_YENI = { alis: r2(ha * 1.625), satis: r2(hs * 1.640), fark: df };
  }
  if (!map.CEYREK_ESKI) {
    map.CEYREK_ESKI = {
      alis: r2(map.CEYREK_YENI.alis * 0.991),
      satis: r2(map.CEYREK_YENI.satis * 0.992),
      fark: df,
    };
  }
  if (!map.YARIM_YENI) {
    map.YARIM_YENI = {
      alis: r2(map.CEYREK_YENI.alis * 2),
      satis: r2(map.CEYREK_YENI.satis * 2),
      fark: df,
    };
  }
  if (!map.YARIM_ESKI) {
    map.YARIM_ESKI = {
      alis: r2(map.CEYREK_ESKI.alis * 2),
      satis: r2(map.CEYREK_ESKI.satis * 2),
      fark: df,
    };
  }
  if (!map.TEK_YENI) {
    map.TEK_YENI = {
      alis: r2(map.CEYREK_YENI.alis * 4),
      satis: r2(map.CEYREK_YENI.satis * 4),
      fark: df,
    };
  }
  if (!map.TEK_ESKI) {
    map.TEK_ESKI = {
      alis: r2(map.CEYREK_ESKI.alis * 4),
      satis: r2(map.CEYREK_ESKI.satis * 4),
      fark: df,
    };
  }
  if (!map.ATA_YENI) {
    map.ATA_YENI = { alis: r2(ha * 6.658), satis: r2(hs * 6.767), fark: df };
  }
  if (!map.ATA_ESKI) {
    map.ATA_ESKI = {
      alis: r2(map.ATA_YENI.alis * 0.992),
      satis: r2(map.ATA_YENI.satis * 0.992),
      fark: df,
    };
  }
  if (!map.ONS && usdTry > 0) {
    const ons = r2((ha * 31.1034768) / usdTry);
    map.ONS = { alis: ons, satis: r2(ons + 0.5), fark: df };
  }
  if (!map.USDKG && usdTry > 0) {
    const usdkg = Math.round((ha * 1000) / usdTry);
    map.USDKG = { alis: usdkg, satis: usdkg + 450, fark: df };
  }
  if (!map.EURKG && eurTry > 0) {
    const eurkg = Math.round((ha * 1000) / eurTry);
    map.EURKG = { alis: eurkg, satis: eurkg + 550, fark: df };
  }
  return map;
}

const socket = io("https://socketweb.haremaltin.com", {
  transports: ["websocket", "polling"],
  reconnection: true,
  reconnectionDelay: 10000,
  extraHeaders: {
    Origin: "https://www.haremaltin.com",
    Referer: "https://www.haremaltin.com/",
    "User-Agent": HAREM_HEADERS["User-Agent"],
  },
});

socket.on("price_changed", (payload) => {
  if (payload && payload.data && typeof payload.data === "object") {
    liveCache.data = { ...liveCache.data, ...payload.data };
    liveCache.source = "harem-socket";
    liveCache.updatedAt = new Date().toISOString();
    liveCache.lastSocketPush = Date.now();
  }
});

socket.on("connect_error", () => {});

async function fetchJson(url, options = {}, ms = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function tryHaremDirect() {
  try {
    const json = await fetchJson(
      "https://canlipiyasalar.haremaltin.com/tmp/altin.json?dil_kodu=tr",
      { method: "GET", headers: HAREM_HEADERS },
      3000
    );
    const kurlar = json?.data || json;
    if (kurlar && typeof kurlar === "object" && (kurlar.ALTIN || kurlar.AYAR22)) {
      liveCache.data = { ...liveCache.data, ...kurlar };
      liveCache.source = "harem-http";
      liveCache.updatedAt = new Date().toISOString();
      liveCache.lastError = null;
      return true;
    }
  } catch (e) {
    liveCache.lastError = "Harem: " + e.message;
  }
  return false;
}

async function tryKapalicarsiFeeds() {
  // 1) Truncgil Kapalicarsi
  for (const url of [
    "https://finans.truncgil.com/v4/today.json",
    "https://finans.truncgil.com/today.json",
  ]) {
    try {
      const raw = await fetchJson(
        url,
        { headers: { "User-Agent": HAREM_HEADERS["User-Agent"], Accept: "application/json" } },
        3500
      );
      if (raw && typeof raw === "object") {
        const pick = (keys) => {
          for (const k of keys) {
            const it = raw[k];
            if (!it || typeof it !== "object") continue;
            const a = parseNum(it.Buying ?? it["Alış"] ?? it.alis);
            const s = parseNum(it.Selling ?? it["Satış"] ?? it.satis);
            const f = parseNum(it.Change ?? it["Değişim"] ?? 0);
            if (a > 0 && s > 0) return { alis: r2(a), satis: r2(s), fark: Number.isFinite(f) ? r2(f) : 0 };
          }
          return null;
        };
        const map = {};
        const has = pick(["HAS", "has-altin", "gram-has-altin"]);
        const gra = pick(["GRA", "gram-altin"]);
        const a22 = pick(["22A", "YIA", "22-ayar-bilezik"]);
        const a14 = pick(["14A", "14-ayar-altin"]);
        const cey = pick(["CEYREK", "ceyrek-altin"]);
        const yar = pick(["YARIM", "yarim-altin"]);
        const tam = pick(["TAM", "CUMHURIYET", "tam-altin", "cumhuriyet-altini"]);
        const ata = pick(["ATA", "ata-altin"]);
        const ons = pick(["ONS", "ons"]);
        const usd = pick(["USD", "dolar"]);
        const eur = pick(["EUR", "euro"]);

        if (has) map.ALTIN = has;
        if (gra) map.KULCEALTIN = gra;
        if (a22) map.AYAR22 = a22;
        if (a14) map.AYAR14 = a14;
        if (cey) map.CEYREK_YENI = cey;
        if (yar) map.YARIM_YENI = yar;
        if (tam) map.TEK_YENI = tam;
        if (ata) map.ATA_YENI = ata;
        if (ons) map.ONS = ons;

        if (map.ALTIN || map.KULCEALTIN) {
          const usdMid = usd ? (usd.alis + usd.satis) / 2 : 0;
          const eurMid = eur ? (eur.alis + eur.satis) / 2 : 0;
          liveCache.data = applyCalibrationAndComplete(map, usdMid, eurMid);
          liveCache.source = "kapalicarsi-canli";
          liveCache.updatedAt = new Date().toISOString();
          liveCache.lastError = null;
          return true;
        }
      }
    } catch (_) {}
  }

  // 2) Genelpara Kapalicarsi
  try {
    const gp = await fetchJson(
      "https://api.genelpara.com/embed/altin.json",
      { headers: { "User-Agent": HAREM_HEADERS["User-Agent"] } },
      3500
    );
    if (gp && typeof gp === "object") {
      const pickGp = (k) => {
        const it = gp[k];
        if (!it) return null;
        const a = parseNum(it.alis);
        const s = parseNum(it.satis);
        const f = parseNum(it.degisim ?? 0);
        if (a > 0 && s > 0) return { alis: r2(a), satis: r2(s), fark: Number.isFinite(f) ? r2(f) : 0 };
        return null;
      };
      const map = {};
      if (pickGp("GA")) map.KULCEALTIN = pickGp("GA");
      if (pickGp("22A")) map.AYAR22 = pickGp("22A");
      if (pickGp("14A")) map.AYAR14 = pickGp("14A");
      if (pickGp("C")) map.CEYREK_YENI = pickGp("C");
      if (pickGp("Y")) map.YARIM_YENI = pickGp("Y");
      if (pickGp("T") || pickGp("CMR")) map.TEK_YENI = pickGp("T") || pickGp("CMR");
      if (pickGp("ATA")) map.ATA_YENI = pickGp("ATA");
      if (pickGp("ONS")) map.ONS = pickGp("ONS");

      if (map.KULCEALTIN || map.CEYREK_YENI) {
        liveCache.data = applyCalibrationAndComplete(map, 0, 0);
        liveCache.source = "kapalicarsi-genelpara";
        liveCache.updatedAt = new Date().toISOString();
        liveCache.lastError = null;
        return true;
      }
    }
  } catch (_) {}

  return false;
}

async function trySwissquoteLive() {
  try {
    const [xauArr, usdArr, eurArr] = await Promise.all([
      fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD", {}, 4000),
      fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/USD/TRY", {}, 4000),
      fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/EUR/TRY", {}, 4000).catch(() => null),
    ]);

    const extractBbo = (arr) => {
      if (!Array.isArray(arr)) return null;
      for (const item of arr) {
        const prices = item?.spreadProfilePrices;
        if (Array.isArray(prices)) {
          for (const p of prices) {
            if (p && Number(p.bid) > 0 && Number(p.ask) > 0) {
              return { bid: Number(p.bid), ask: Number(p.ask) };
            }
          }
        }
      }
      return null;
    };

    const xau = extractBbo(xauArr);
    const usd = extractBbo(usdArr);
    const eur = extractBbo(eurArr);

    if (!xau || !usd) return false;

    const onsBid = r2(xau.bid);
    const onsAsk = r2(xau.ask);
    const hasAlis = r2((xau.bid / 31.1034768) * usd.bid);
    const hasSatis = r2((xau.ask / 31.1034768) * usd.ask * 1.003);

    const map = {
      ALTIN: { alis: hasAlis, satis: hasSatis, fark: 0 },
      ONS: { alis: onsBid, satis: onsAsk, fark: 0 },
    };

    const eurMid = eur ? (eur.bid + eur.ask) / 2 : ((usd.bid + usd.ask) / 2) * 1.08;
    liveCache.data = applyCalibrationAndComplete(map, (usd.bid + usd.ask) / 2, eurMid);
    liveCache.source = "canli-piyasa-feed";
    liveCache.updatedAt = new Date().toISOString();
    liveCache.lastError = null;
    return true;
  } catch (e) {
    liveCache.lastError = "Swissquote: " + e.message;
  }
  return false;
}

let isUpdating = false;
async function updateAllRates() {
  if (isUpdating) return;
  isUpdating = true;
  try {
    if (await tryHaremDirect()) return;
    if (await tryKapalicarsiFeeds()) return;
    await trySwissquoteLive();
  } finally {
    isUpdating = false;
  }
}

updateAllRates();

setInterval(() => {
  const socketSessiz = Date.now() - liveCache.lastSocketPush > 10000;
  if (socketSessiz) {
    updateAllRates();
  }
}, 2000);

// Harem Altin Has Altin alis/satis rakamina tek tikla kalibrasyon ucu
app.get("/kalibre", async (req, res) => {
  if (req.query.sifirla === "1") {
    liveCache.calibration = { alis: 0, satis: 0 };
    await updateAllRates();
    return res.json({ ok: true, mesaj: "Kalibrasyon sifirlandi", calibration: liveCache.calibration });
  }
  const hedefAlis = parseNum(req.query.alis);
  const hedefSatis = parseNum(req.query.satis);
  if (!liveCache.rawHas) await updateAllRates();

  if (Number.isFinite(hedefAlis) && hedefAlis > 0 && liveCache.rawHas?.alis) {
    liveCache.calibration.alis = r2(hedefAlis - liveCache.rawHas.alis);
  }
  if (Number.isFinite(hedefSatis) && hedefSatis > 0 && liveCache.rawHas?.satis) {
    liveCache.calibration.satis = r2(hedefSatis - liveCache.rawHas.satis);
  }
  await updateAllRates();
  res.json({
    ok: true,
    mesaj: "Canli akis Harem Altin rakamina kilitlendi",
    calibration: liveCache.calibration,
    guncelHasAltin: liveCache.data.ALTIN,
  });
});

app.get("/", (req, res) => {
  res.json({
    durum: "calisiyor",
    kaynak: liveCache.source,
    sonGuncelleme: liveCache.updatedAt,
    kalibrasyon: liveCache.calibration,
    ornekHasAltin: liveCache.data.ALTIN || null,
  });
});

app.get("/api/kurlar", async (req, res) => {
  if (Object.keys(liveCache.data).length === 0) {
    await updateAllRates();
  }
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.json({
    ok: Object.keys(liveCache.data).length > 0,
    source: liveCache.source,
    updatedAt: liveCache.updatedAt,
    meta: { time: Date.now() },
    data: liveCache.data,
  });
});

app.listen(PORT, () => {
  console.log(`Altin Koprusu hazir -> http://localhost:${PORT}/api/kurlar`);
});
