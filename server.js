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
  data: {},
};

function parseNum(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
  if (val === null || val === undefined) return NaN;
  let s = String(val).trim().replace(/[₺$€%\s]/g, "");
  if (!s) return NaN;
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : NaN;
  }
  if (s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : NaN;
  }
  if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, "");
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : NaN;
}

function r2(n) {
  return Math.round(n * 100) / 100;
}

function completeGoldMap(map, usdTry, eurTry) {
  if (!map.ALTIN && map.KULCEALTIN) {
    map.ALTIN = {
      alis: r2(map.KULCEALTIN.alis * 1.005),
      satis: r2(map.KULCEALTIN.satis * 0.996),
      fark: map.KULCEALTIN.fark || 0,
    };
  }
  if (!map.ALTIN || !map.ALTIN.alis) return map;

  const ha = map.ALTIN.alis;
  const hs = map.ALTIN.satis;
  const df = map.ALTIN.fark || 0;

  if (!map.KULCEALTIN) {
    map.KULCEALTIN = { alis: r2(ha * 0.995), satis: r2(hs * 1.004), fark: df };
  }
  if (!map.AYAR22) {
    map.AYAR22 = { alis: r2(ha * 0.910), satis: r2(hs * 0.937), fark: df };
  }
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

// 1) HAREM SOCKET.IO (Erisim aciksa anlik dinler)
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

async function fetchJson(url, options = {}, ms = 4500) {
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

// KAYNAK A: Harem Altin HTTP
async function tryHaremDirect() {
  try {
    const json = await fetchJson(
      "https://canlipiyasalar.haremaltin.com/tmp/altin.json?dil_kodu=tr",
      { method: "GET", headers: HAREM_HEADERS },
      3500
    );
    const kurlar = json?.data || json;
    if (kurlar && typeof kurlar === "object" && (kurlar.ALTIN || kurlar.AYAR22)) {
      liveCache.data = { ...liveCache.data, ...kurlar };
      liveCache.source = "harem-http";
      liveCache.updatedAt = new Date().toISOString();
      return true;
    }
  } catch (e) {
    liveCache.lastError = "Harem: " + e.message;
  }
  return false;
}

// KAYNAK B: Swissquote Canli Kurumsal Piyasa (Saniyelik XAU/USD + USD/TRY + EUR/TRY)
async function trySwissquoteLive() {
  try {
    const [xauArr, usdArr, eurArr] = await Promise.all([
      fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD", {}, 4500),
      fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/USD/TRY", {}, 4500),
      fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/EUR/TRY", {}, 4500).catch(() => null),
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
    completeGoldMap(map, (usd.bid + usd.ask) / 2, eurMid);

    liveCache.data = { ...liveCache.data, ...map };
    liveCache.source = "canli-piyasa-feed";
    liveCache.updatedAt = new Date().toISOString();
    liveCache.lastError = null;
    return true;
  } catch (e) {
    liveCache.lastError = "Swissquote: " + e.message;
  }
  return false;
}

// KAYNAK C: BTCTurk Canli Altin (PAXG/TRY)
async function tryBtcturkLive() {
  try {
    const json = await fetchJson("https://api.btcturk.com/api/v2/ticker?pairSymbol=PAXGTRY", {}, 4500);
    const row = Array.isArray(json?.data) ? json.data[0] : null;
    if (!row || Number(row.bid) <= 0 || Number(row.ask) <= 0) return false;

    const hasAlis = r2(Number(row.bid) / 31.1034768);
    const hasSatis = r2(Number(row.ask) / 31.1034768);
    const fark = r2(Number(row.dailyPercent || 0));

    const map = {
      ALTIN: { alis: hasAlis, satis: hasSatis, fark },
    };
    completeGoldMap(map, 0, 0);

    liveCache.data = { ...liveCache.data, ...map };
    liveCache.source = "btcturk-altin-canli";
    liveCache.updatedAt = new Date().toISOString();
    liveCache.lastError = null;
    return true;
  } catch (e) {
    liveCache.lastError = "BTCTurk: " + e.message;
  }
  return false;
}

// KAYNAK D: jsDelivr Global CDN Doviz/Altin Yedegi
async function tryJsdelivrCdn() {
  try {
    const json = await fetchJson(
      "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xau.json",
      {},
      4500
    );
    const xau = json?.xau;
    if (!xau || Number(xau.try) <= 0) return false;

    const midGram = Number(xau.try) / 31.1034768;
    const usdTry = Number(xau.usd) > 0 ? Number(xau.try) / Number(xau.usd) : 0;
    const eurTry = Number(xau.eur) > 0 ? Number(xau.try) / Number(xau.eur) : 0;

    const map = {
      ALTIN: { alis: r2(midGram * 0.997), satis: r2(midGram * 1.003), fark: 0 },
      ONS: Number(xau.usd) > 0 ? { alis: r2(Number(xau.usd)), satis: r2(Number(xau.usd) + 0.5), fark: 0 } : undefined,
    };
    if (!map.ONS) delete map.ONS;

    completeGoldMap(map, usdTry, eurTry);
    liveCache.data = { ...liveCache.data, ...map };
    liveCache.source = "global-cdn-altin";
    liveCache.updatedAt = new Date().toISOString();
    liveCache.lastError = null;
    return true;
  } catch (e) {
    liveCache.lastError = "CDN: " + e.message;
  }
  return false;
}

let isUpdating = false;
async function updateAllRates() {
  if (isUpdating) return;
  isUpdating = true;
  try {
    if (await tryHaremDirect()) return;
    if (await trySwissquoteLive()) return;
    if (await tryBtcturkLive()) return;
    await tryJsdelivrCdn();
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

app.get("/", (req, res) => {
  res.json({
    durum: "calisiyor",
    kaynak: liveCache.source,
    sonGuncelleme: liveCache.updatedAt,
    sonHata: liveCache.lastError,
    kalemSayisi: Object.keys(liveCache.data).length,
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
    lastError: liveCache.lastError,
    meta: { time: Date.now() },
    data: liveCache.data,
  });
});

app.listen(PORT, () => {
  console.log(`Altin Koprusu hazir -> http://localhost:${PORT}/api/kurlar`);
});
