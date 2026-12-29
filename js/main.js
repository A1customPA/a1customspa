/* A1 Customs PA — shared behavior */

// ---------- Where this visitor came from ----------
// Remembers the ad or link that brought the visitor to the site (kept on their
// own device for 30 days, nothing sent to anyone else). It is attached to a
// booking or inquiry so the shop can see which ads bring in clients.
// A newer ad click replaces an older one; plain visits never overwrite an ad.
window.A1_TRACK = (function () {
  var KEY = "a1-src", DAYS = 30;
  var read = function () {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "null");
      return v && Date.now() - v.at < DAYS * 86400000 ? v : null;
    } catch (e) { return null; }
  };
  try {
    var q = new URLSearchParams(location.search);
    var pick = function (k) { return (q.get(k) || "").slice(0, 100); };
    var host = "";
    try { host = document.referrer ? new URL(document.referrer).hostname.replace(/^www\./, "") : ""; } catch (e) {}
    if (host === location.hostname.replace(/^www\./, "")) host = ""; // moving around inside the site
    var now = {
      source: pick("utm_source"), medium: pick("utm_medium"), campaign: pick("utm_campaign"),
      content: pick("utm_content"), term: pick("utm_term"),
      google: Boolean(q.get("gclid") || q.get("gbraid") || q.get("wbraid")),
      meta: Boolean(q.get("fbclid")), tiktok: Boolean(q.get("ttclid")),
      referrer: host.slice(0, 100), landing: location.pathname.slice(0, 100), at: Date.now()
    };
    var tagged = now.source || now.campaign || now.google || now.meta || now.tiktok;
    var old = read();
    var oldTagged = old && (old.source || old.campaign || old.google || old.meta || old.tiktok);
    if (tagged || !old || (now.referrer && !oldTagged)) {
      localStorage.setItem(KEY, JSON.stringify(now));
    }
  } catch (e) {}
  return { get: read };
})();

// ---------- Google Analytics (visitor counts) ----------
// Loaded on every public page (this file is not used by the schedule page).
// Not loaded in the local preview, so test visits don't count.
window.dataLayer = window.dataLayer || [];
function gtag() { dataLayer.push(arguments); }
(function () {
  var GA_ID = "G-PJVJ3KNEKG";
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://www.googletagmanager.com/gtag/js?id=" + GA_ID;
  document.head.appendChild(s);
  gtag("js", new Date());
  gtag("config", GA_ID);
})();

// mobile nav
const burger = document.querySelector(".nav-burger");
const navLinks = document.querySelector(".nav-links");
if (burger) {
  burger.addEventListener("click", () => navLinks.classList.toggle("open"));
  navLinks.querySelectorAll("a").forEach((a) =>
    a.addEventListener("click", () => navLinks.classList.remove("open"))
  );
}

// reveal on scroll
const io = new IntersectionObserver(
  (entries) => {
    entries.forEach((e) => {
      if (e.isIntersecting) {
        e.target.classList.add("in");
        io.unobserve(e.target);
      }
    });
  },
  { threshold: 0.12 }
);
document.querySelectorAll(".reveal").forEach((el) => io.observe(el));

// starfield canvas (hero) — a nod to the starlight headliners
const canvas = document.getElementById("starfield");
if (canvas) {
  const ctx = canvas.getContext("2d");
  let stars = [];
  function resize() {
    canvas.width = canvas.offsetWidth * devicePixelRatio;
    canvas.height = canvas.offsetHeight * devicePixelRatio;
    stars = Array.from({ length: Math.min(160, Math.floor(canvas.width / 12)) }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      r: (Math.random() * 1.4 + 0.3) * devicePixelRatio,
      p: Math.random() * Math.PI * 2,
      s: Math.random() * 0.025 + 0.008,
    }));
  }
  resize();
  addEventListener("resize", resize);
  (function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const st of stars) {
      st.p += st.s;
      const a = 0.25 + Math.abs(Math.sin(st.p)) * 0.65;
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      ctx.fill();
    }
    requestAnimationFrame(draw);
  })();
}

// gallery lightbox
const lb = document.querySelector(".lightbox");
if (lb) {
  const slot = lb.querySelector(".lb-slot");
  document.querySelectorAll(".g-item").forEach((item) => {
    item.addEventListener("click", () => {
      slot.innerHTML = "";
      const vid = item.dataset.video;
      if (vid) {
        const v = document.createElement("video");
        v.src = vid;
        v.controls = true;
        v.autoplay = true;
        v.muted = false;
        v.playsInline = true;
        slot.appendChild(v);
      } else {
        const img = document.createElement("img");
        img.src = item.dataset.full || item.querySelector("img").src;
        slot.appendChild(img);
      }
      lb.classList.add("open");
      document.body.style.overflow = "hidden";
    });
  });
  function closeLb() {
    lb.classList.remove("open");
    slot.innerHTML = "";
    document.body.style.overflow = "";
  }
  lb.addEventListener("click", (e) => {
    if (e.target === lb || e.target.classList.contains("lightbox-close")) closeLb();
  });
  addEventListener("keydown", (e) => e.key === "Escape" && closeLb());
}

// hover-to-play videos in gallery grid
document.querySelectorAll(".g-item video").forEach((v) => {
  const item = v.closest(".g-item");
  item.addEventListener("mouseenter", () => v.play().catch(() => {}));
  item.addEventListener("mouseleave", () => { v.pause(); });
});
