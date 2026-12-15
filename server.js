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

const socket = io("https://socketweb.haremaltin.com", {
  transports: ["websocket", "polling"],
  reconnection: true,
  reconnectionDelay: 2000,
  extraHeaders: {
    Origin: "https://www.haremaltin.com",
    Referer: "https://www.haremaltin.com/",
    "User-Agent": HAREM_HEADERS["User-Agent"],
  },
});

socket.on("connect", () => {
  console.log("[Socket] Harem Altin canli akisina baglandi:", socket.id);
});

socket.on("price_changed", (payload) => {
  if (payload && payload.data && typeof payload.data === "object") {
    liveCache.data = { ...liveCache.data, ...payload.data };
    liveCache.source = "harem-socket";
    liveCache.updatedAt = new Date().toISOString();
    liveCache.lastSocketPush = Date.now();
  }
});

socket.on("connect_error", (err) => {
  console.warn("[Socket] Baglanti hatasi (HTTP yedek devrede):", err.message);
});

async function fetchHaremHttp() {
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
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);

      const res = await fetch(ep.url, {
        ...ep.options,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!res.ok) continue;

      const json = await res.json();
      const kurlar = json?.data || json;

      if (kurlar && typeof kurlar === "object" && (kurlar.ALTIN || kurlar.AYAR22)) {
        liveCache.data = { ...liveCache.data, ...kurlar };
        liveCache.source = "harem-http";
        liveCache.updatedAt = new Date().toISOString();
        console.log("[HTTP] Kurlar guncellendi:", Object.keys(kurlar).length, "kalem");
        return true;
      }
    } catch (err) {}
  }
  return false;
}

fetchHaremHttp();

setInterval(() => {
  const socketSessiz = Date.now() - liveCache.lastSocketPush > 10000;
  if (socketSessiz) {
    fetchHaremHttp();
  }
}, 3000);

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
    await fetchHaremHttp();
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
  console.log(`Harem Altin Koprusu hazir -> http://localhost:${PORT}/api/kurlar`);
});
