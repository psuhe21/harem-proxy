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

const state = {
  source: "baslatiliyor",
  updatedAt: null,
  lastSocketPush: 0,
  lastSpot: null, // { alis, satis, onsBid, onsAsk, usdMid, eurMid }
  dailyFark: 0,
  manualCalibrated: false,
  mult: { alis: 1.0046, satis: 1.0060 }, // Turkiye ic piyasa prim carpani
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

function buildAllRates(ha, hs, df, spot) {
  const map = {};
  map.ALTIN = { alis: r2(ha), satis: r2(hs), fark: df };
  map.KULCEALTIN = { alis: r2(ha * 0.995), satis: r2(hs * 1.004), fark: df };
  map.AYAR22 = { alis: r2(ha * 0.9097), satis: r2(hs * 0.9368), fark: df };
  map.AYAR14 = { alis: r2(ha * 0.550), satis: r2(hs * 0.728), fark: df };

  map.CEYREK_YENI = { alis: r2(ha * 1.625), satis: r2(hs * 1.640), fark: df };
  map.CEYREK_ESKI = {
    alis: r2(map.CEYREK_YENI.alis * 0.991),
    satis: r2(map.CEYREK_YENI.satis * 0.992),
    fark: df,
  };
  map.YARIM_YENI = {
    alis: r2(map.CEYREK_YENI.alis * 2),
    satis: r2(map.CEYREK_YENI.satis * 2),
    fark: df,
  };
  map.YARIM_ESKI = {
    alis: r2(map.CEYREK_ESKI.alis * 2),
    satis: r2(map.CEYREK_ESKI.satis * 2),
    fark: df,
  };
  map.TEK_YENI = {
    alis: r2(map.CEYREK_YENI.alis * 4),
    satis: r2(map.CEYREK_YENI.satis * 4),
    fark: df,
  };
  map.TEK_ESKI = {
    alis: r2(map.CEYREK_ESKI.alis * 4),
    satis: r2(map.CEYREK_ESKI.satis * 4),
    fark: df,
  };
  map.ATA_YENI = { alis: r2(ha * 6.658), satis: r2(hs * 6.767), fark: df };
  map.ATA_ESKI = {
    alis: r2(map.ATA_YENI.alis * 0.992),
    satis: r2(map.ATA_YENI.satis * 0.992),
    fark: df,
  };

  if (spot) {
    map.ONS = { alis: r2(spot.onsBid), satis: r2(spot.onsAsk), fark: df };
    if (spot.usdMid > 0) {
      const usdkg = Math.round((ha * 1000) / spot.usdMid);
      map.USDKG = { alis: usdkg, satis: usdkg + 450, fark: df };
    }
    if (spot.eurMid > 0) {
      const eurkg = Math.round((ha * 1000) / spot.eurMid);
      map.EURKG = { alis: eurkg, satis: eurkg + 550, fark: df };
    }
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
    state.data = { ...state.data, ...payload.data };
    state.source = "harem-socket";
    state.updatedAt = new Date().toISOString();
    state.lastSocketPush = Date.now();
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

async function fetchSwissquoteSpot() {
  const [xauArr, usdArr, eurArr] = await Promise.all([
    fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD", {}, 3500),
    fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/USD/TRY", {}, 3500),
    fetchJson("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/EUR/TRY", {}, 3500).catch(() => null),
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
  if (!xau || !usd) return null;

  const usdMid = (usd.bid + usd.ask) / 2;
  const eurMid = eur ? (eur.bid + eur.ask) / 2 : usdMid * 1.08;

  return {
    alis: (xau.bid / 31.1034768) * usd.bid,
    satis: (xau.ask / 31.1034768) * usd.ask,
    onsBid: xau.bid,
    onsAsk: xau.ask,
    usdMid,
    eurMid,
  };
}

// Kapalicarsi kaynaklarindan gunluk % fark ve otomatik ic piyasa primi alma
async function syncKapalicarsiReference() {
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
        const it = raw.HAS || raw["has-altin"] || raw.GRA || raw["gram-altin"];
        if (it) {
          const f = parseNum(it.Change ?? it["Değişim"] ?? 0);
          if (Number.isFinite(f)) state.dailyFark = r2(f);

          if (!state.manualCalibrated && state.lastSpot) {
            const a = parseNum(it.Buying ?? it["Alış"] ?? it.alis);
            const s = parseNum(it.Selling ?? it["Satış"] ?? it.satis);
            if (a > 0 && s > 0) {
              state.mult.alis = a / state.lastSpot.alis;
              state.mult.satis = s / state.lastSpot.satis;
            }
          }
          return;
        }
      }
    } catch (_) {}
  }
}

let isTicking = false;
async function updateLiveTick() {
  if (isTicking) return;
  isTicking = true;
  try {
    // 1) Harem dogrudan yanit verirse onu kullan
    try {
      const json = await fetchJson(
        "https://canlipiyasalar.haremaltin.com/tmp/altin.json?dil_kodu=tr",
        { method: "GET", headers: HAREM_HEADERS },
        2500
      );
      const kurlar = json?.data || json;
      if (kurlar && typeof kurlar === "object" && (kurlar.ALTIN || kurlar.AYAR22)) {
        state.data = { ...state.data, ...kurlar };
        state.source = "harem-http";
        state.updatedAt = new Date().toISOString();
        return;
      }
    } catch (_) {}

    // 2) Saniyelik canli spot akisi + ic piyasa prim carpani
    const spot = await fetchSwissquoteSpot();
    if (spot) {
      state.lastSpot = spot;
      const ha = spot.alis * state.mult.alis;
      const hs = spot.satis * state.mult.satis;
      state.data = buildAllRates(ha, hs, state.dailyFark, spot);
      state.source = state.manualCalibrated ? "harem-kalibreli-canli" : "kapalicarsi-spot-canli";
      state.updatedAt = new Date().toISOString();
    }
  } finally {
    isTicking = false;
  }
}

(async () => {
  await updateLiveTick();
  await syncKapalicarsiReference();
  await updateLiveTick();
})();

// Her 1.5 saniyede anlik fiyat guncellemesi
setInterval(() => {
  if (Date.now() - state.lastSocketPush > 10000) {
    updateLiveTick();
  }
}, 1500);

// Her 30 saniyede gunluk % fark guncellemesi
setInterval(syncKapalicarsiReference, 30000);

// Harem Altin Has Altin alis/satis rakamina oransal kilitleme
app.get("/kalibre", async (req, res) => {
  if (req.query.sifirla === "1") {
    state.manualCalibrated = false;
    state.mult = { alis: 1.0046, satis: 1.0060 };
    await syncKapalicarsiReference();
    await updateLiveTick();
    return res.json({ ok: true, mesaj: "Otomatik piyasa moduna donuldu", mult: state.mult });
  }

  const hedefAlis = parseNum(req.query.alis);
  const hedefSatis = parseNum(req.query.satis);
  if (!state.lastSpot) await updateLiveTick();

  if (state.lastSpot) {
    if (Number.isFinite(hedefAlis) && hedefAlis > 0) {
      state.mult.alis = hedefAlis / state.lastSpot.alis;
      state.manualCalibrated = true;
    }
    if (Number.isFinite(hedefSatis) && hedefSatis > 0) {
      state.mult.satis = hedefSatis / state.lastSpot.satis;
      state.manualCalibrated = true;
    }
  }

  await updateLiveTick();
  res.json({
    ok: true,
    mesaj: "Canli saniyelik akis Harem Altin oranina kilitlendi",
    carpan: {
      alis: Number(state.mult.alis.toFixed(6)),
      satis: Number(state.mult.satis.toFixed(6)),
    },
    guncelHasAltin: state.data.ALTIN,
  });
});

app.get("/", (req, res) => {
  res.json({
    durum: "calisiyor",
    kaynak: state.source,
    sonGuncelleme: state.updatedAt,
    kalibrasyonModu: state.manualCalibrated ? "harem-kilitli" : "otomatik",
    ornekHasAltin: state.data.ALTIN || null,
  });
});

app.get("/api/kurlar", async (req, res) => {
  if (Object.keys(state.data).length === 0) {
    await updateLiveTick();
  }
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.json({
    ok: Object.keys(state.data).length > 0,
    source: state.source,
    updatedAt: state.updatedAt,
    meta: { time: Date.now() },
    data: state.data,
  });
});

app.listen(PORT, () => {
  console.log(`Altin Koprusu hazir -> http://localhost:${PORT}/api/kurlar`);
});
