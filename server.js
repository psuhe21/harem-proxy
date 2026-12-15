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

// 1) CANLI SOCKET.IO AKISI (Erisim aciksa anlik calisir)
const socket = io("https://socketweb.haremaltin.com", {
  transports: ["websocket", "polling"],
  reconnection: true,
  reconnectionDelay: 5000,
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

// 2) COK KAYNAKLI CANLI VERI CEKICI
async function fetchWithTimeout(url, options = {}, ms = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function tryHaremDirect() {
  const endpoints = [
    {
      url: "https://canlipiyasalar.haremaltin.com/tmp/altin.json?dil_kodu=tr",
      options: { method: "GET", headers: HAREM_HEADERS },
    },
    {
      url: "https://www.haremaltin.com/dashboard/ajax/doviz",
      options: {
        method: "POST",
        headers: {
          ...HAREM_HEADERS,
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
        body: "dil_kodu=tr",
      },
    },
  ];

  for (const ep of endpoints) {
    try {
      const res = await fetchWithTimeout(ep.url, ep.options, 4000);
      if (!res.ok) continue;
      const json = await res.json();
      const kurlar = json?.data || json;
      if (kurlar && typeof kurlar === "object" && (kurlar.ALTIN || kurlar.AYAR22)) {
        liveCache.data = { ...liveCache.data, ...kurlar };
        liveCache.source = "harem-http";
        liveCache.updatedAt = new Date().toISOString();
        return true;
      }
    } catch (_) {}
  }
  return false;
}

async function tryTruncgil() {
  const urls = [
    "https://finans.truncgil.com/v4/today.json",
    "https://finans.truncgil.com/today.json",
  ];

  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(
        url,
        { headers: { "User-Agent": HAREM_HEADERS["User-Agent"], Accept: "application/json" } },
        5000
      );
      if (!res.ok) continue;
      const raw = await res.json();
      if (!raw || typeof raw !== "object") continue;

      const pick = (keys) => {
        for (const k of keys) {
          const item = raw[k];
          if (!item || typeof item !== "object") continue;
          const a = parseNum(item.Buying ?? item["Alış"] ?? item.alis);
          const s = parseNum(item.Selling ?? item["Satış"] ?? item.satis);
          const f = parseNum(item.Change ?? item["Değişim"] ?? item.fark ?? 0);
          if (Number.isFinite(a) && Number.isFinite(s) && a > 0 && s > 0) {
            return { alis: r2(a), satis: r2(s), fark: Number.isFinite(f) ? r2(f) : 0 };
          }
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
      const usd = pick(["USD"]);
      const eur = pick(["EUR"]);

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
        completeGoldMap(map, usd ? usd.satis : 0, eur ? eur.satis : 0);
        liveCache.data = { ...liveCache.data, ...map };
        liveCache.source = "kapalicarsi-cdn";
        liveCache.updatedAt = new Date().toISOString();
        return true;
      }
    } catch (_) {}
  }
  return false;
}

async function tryGenelpara() {
  try {
    const res = await fetchWithTimeout(
      "https://api.genelpara.com/embed/altin.json",
      { headers: { "User-Agent": HAREM_HEADERS["User-Agent"] } },
      5000
    );
    if (!res.ok) return false;
    const raw = await res.json();
    if (!raw || typeof raw !== "object") return false;

    const pick = (k) => {
      const item = raw[k];
      if (!item) return null;
      const a = parseNum(item.alis);
      const s = parseNum(item.satis);
      const f = parseNum(item.degisim ?? 0);
      if (Number.isFinite(a) && Number.isFinite(s) && a > 0 && s > 0) {
        return { alis: r2(a), satis: r2(s), fark: Number.isFinite(f) ? r2(f) : 0 };
      }
      return null;
    };

    const map = {};
    const ga = pick("GA");
    const c = pick("C");
    const y = pick("Y");
    const t = pick("T");
    const cmr = pick("CMR");
    const ata = pick("ATA");
    const b22 = pick("22A");
    const a14 = pick("14A");
    const ons = pick("ONS");

    if (ga) map.KULCEALTIN = ga;
    if (b22) map.AYAR22 = b22;
    if (a14) map.AYAR14 = a14;
    if (c) map.CEYREK_YENI = c;
    if (y) map.YARIM_YENI = y;
    if (t || cmr) map.TEK_YENI = t || cmr;
    if (ata) map.ATA_YENI = ata;
    if (ons) map.ONS = ons;

    if (map.KULCEALTIN || map.CEYREK_YENI) {
      completeGoldMap(map, 0, 0);
      liveCache.data = { ...liveCache.data, ...map };
      liveCache.source = "genelpara-canli";
      liveCache.updatedAt = new Date().toISOString();
      return true;
    }
  } catch (_) {}
  return false;
}

async function trySpotLive() {
  try {
    const symbols = ["GC=F", "TRY=X", "EURTRY=X"];
    const results = await Promise.all(
      symbols.map(async (sym) => {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1m&range=1d`;
        const res = await fetchWithTimeout(url, { headers: { "User-Agent": HAREM_HEADERS["User-Agent"] } }, 4500);
        if (!res.ok) return null;
        const json = await res.json();
        const meta = json?.chart?.result?.[0]?.meta;
        if (!meta || !meta.regularMarketPrice) return null;
        const price = Number(meta.regularMarketPrice);
        const prev = Number(meta.chartPreviousClose || price);
        const pct = prev > 0 ? ((price - prev) / prev) * 100 : 0;
        return { price, pct };
      })
    );

    const [gc, usd, eur] = results;
    if (!gc || !usd || gc.price <= 0 || usd.price <= 0) return false;

    const ons = r2(gc.price);
    const usdTry = usd.price;
    const eurTry = eur ? eur.price : usdTry * 1.08;
    const fark = r2(gc.pct + usd.pct);

    const hasMid = (ons / 31.1034768) * usdTry;
    const map = {
      ALTIN: { alis: r2(hasMid * 0.997), satis: r2(hasMid * 1.003), fark },
      ONS: { alis: ons, satis: r2(ons + 0.5), fark: r2(gc.pct) },
    };

    completeGoldMap(map, usdTry, eurTry);
    liveCache.data = { ...liveCache.data, ...map };
    liveCache.source = "canli-spot-piyasa";
    liveCache.updatedAt = new Date().toISOString();
    return true;
  } catch (_) {}
  return false;
}

let isUpdating = false;
async function updateAllRates() {
  if (isUpdating) return;
  isUpdating = true;
  try {
    if (await tryHaremDirect()) return;
    if (await tryTruncgil()) return;
    if (await tryGenelpara()) return;
    await trySpotLive();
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
    meta: { time: Date.now() },
    data: liveCache.data,
  });
});

app.listen(PORT, () => {
  console.log(`Altin Koprusu hazir -> http://localhost:${PORT}/api/kurlar`);
});
