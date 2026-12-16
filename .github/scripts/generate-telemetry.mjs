import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "anasmujahid65-crypto";
const TOKEN = process.env.GITHUB_TOKEN || "";
const OUT_DIR = path.resolve(process.cwd(), "assets");

const headers = {
  "User-Agent": `${USERNAME}-profile-telemetry`,
  Accept: "application/vnd.github+json",
};
if (TOKEN) {
  headers.Authorization = `Bearer ${TOKEN}`;
}

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function fetchJson(url) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.json();
}

async function fetchContributionData() {
  if (TOKEN) {
    const query = `
      query($login: String!) {
        user(login: $login) {
          contributionsCollection {
            contributionCalendar {
              totalContributions
              weeks {
                contributionDays {
                  date
                  contributionCount
                  contributionLevel
                }
              }
            }
          }
        }
      }
    `;
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables: { login: USERNAME } }),
    });
    if (res.ok) {
      const json = await res.json();
      const cal = json?.data?.user?.contributionsCollection?.contributionCalendar;
      if (cal) {
        const levelMap = {
          NONE: 0,
          FIRST_QUARTILE: 1,
          SECOND_QUARTILE: 2,
          THIRD_QUARTILE: 3,
          FOURTH_QUARTILE: 4,
        };
        const days = cal.weeks.flatMap((w) =>
          w.contributionDays.map((d) => ({
            date: d.date,
            count: d.contributionCount,
            level: levelMap[d.contributionLevel] ?? 0,
          }))
        );
        return { total: cal.totalContributions, days };
      }
    }
  }

  // Public fallback when running locally without GITHUB_TOKEN
  const htmlRes = await fetch(`https://github.com/users/${USERNAME}/contributions`, {
    headers: { "User-Agent": `${USERNAME}-profile-telemetry` },
  });
  if (!htmlRes.ok) {
    throw new Error(`HTTP ${htmlRes.status} fetching public contributions`);
  }
  const html = await htmlRes.text();
  const totalMatch = html.match(/(\d[\d,]*)\s+contributions?\s+in\s+the\s+last\s+year/i);
  const total = totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : 0;

  const cellRegex = /data-date="(\d{4}-\d{2}-\d{2})"[^>]*data-level="(\d)"/g;
  const days = [];
  let match;
  while ((match = cellRegex.exec(html)) !== null) {
    days.push({
      date: match[1],
      level: Number(match[2]),
      count: null,
    });
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  return { total, days };
}

function computeStats(user, repos, contrib) {
  const ownRepos = repos.filter((r) => !r.fork);
  const totalStars = ownRepos.reduce((acc, r) => acc + (r.stargazers_count || 0), 0);
  const totalForks = ownRepos.reduce((acc, r) => acc + (r.forks_count || 0), 0);

  const langCounts = new Map();
  for (const r of ownRepos) {
    if (r.language) {
      langCounts.set(r.language, (langCounts.get(r.language) || 0) + 1);
    }
  }
  const totalLangRepos = [...langCounts.values()].reduce((a, b) => a + b, 0) || 1;
  const languages = [...langCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([name, count]) => ({
      name,
      count,
      pct: Math.round((count / totalLangRepos) * 1000) / 10,
    }));

  const recentRepos = ownRepos
    .slice()
    .sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at))
    .slice(0, 4)
    .map((r) => ({
      name: r.name,
      lang: r.language || "Markdown",
      updated: String(r.pushed_at || r.updated_at).slice(0, 10),
    }));

  const activeDays = contrib.days.filter((d) => d.level > 0).length;
  let longestStreak = 0;
  let curStreak = 0;
  for (const d of contrib.days) {
    if (d.level > 0) {
      curStreak += 1;
      if (curStreak > longestStreak) longestStreak = curStreak;
    } else {
      curStreak = 0;
    }
  }

  return {
    publicRepos: user.public_repos ?? ownRepos.length,
    contributions1Y: contrib.total,
    totalStars,
    totalForks,
    followers: user.followers ?? 0,
    languages,
    recentRepos,
    activeDays,
    longestStreak,
    days: contrib.days,
    syncedDate: new Date().toISOString().slice(0, 10),
  };
}

function renderTelemetrySvg(stats) {
  const langColors = ["#10B981", "#D4AF37", "#38BDF8", "#94A3B8"];
  const metrics = [
    { label: "PUBLIC REPOS", value: String(stats.publicRepos), accent: "#10B981" },
    { label: "CONTRIBUTIONS (1Y)", value: String(stats.contributions1Y), accent: "#D4AF37" },
    { label: "STARS EARNED", value: String(stats.totalStars), accent: "#38BDF8" },
    { label: "FOLLOWERS", value: String(stats.followers), accent: "#34D399" },
  ];

  const metricCards = metrics
    .map((m, i) => {
      const x = 44 + i * 302;
      return `
    <g transform="translate(${x}, 106)">
      <rect x="0" y="0" width="284" height="92" rx="14" fill="#131922" stroke="#25303D" stroke-width="1.2"/>
      <rect x="18" y="16" width="24" height="3" rx="1.5" fill="${m.accent}"/>
      <text class="serif" x="18" y="54" font-size="34" fill="#F8FAFC">${escapeXml(m.value)}</text>
      <text class="mono" x="18" y="76" font-size="10.5" font-weight="700" fill="#94A3B8" letter-spacing="1.4">${escapeXml(m.label)}</text>
    </g>`;
    })
    .join("");

  const langBars = stats.languages
    .map((l, i) => {
      const y = 62 + i * 36;
      const color = langColors[i % langColors.length];
      const barWidth = Math.max(8, Math.round((l.pct / 100) * 320));
      return `
      <g transform="translate(20, ${y})">
        <circle cx="6" cy="-4" r="4.5" fill="${color}"/>
        <text class="sans" x="20" y="0" font-size="13" font-weight="600" fill="#E2E8F0">${escapeXml(l.name)}</text>
        <text class="mono" x="540" y="0" text-anchor="end" font-size="12" font-weight="700" fill="${color}">${l.pct.toFixed(1)}% (${l.count})</text>
        <rect x="150" y="-10" width="320" height="8" rx="4" fill="#0B1117"/>
        <rect x="150" y="-10" width="${barWidth}" height="8" rx="4" fill="${color}">
          <animate attributeName="width" from="0" to="${barWidth}" dur="0.9s" begin="${(0.15 + i * 0.1).toFixed(2)}s" fill="freeze" calcMode="spline" keySplines="0.23 1 0.32 1"/>
        </rect>
      </g>`;
    })
    .join("");

  const repoRows = stats.recentRepos
    .map((r, i) => {
      const y = 58 + i * 36;
      return `
      <g transform="translate(20, ${y})">
        <circle cx="5" cy="-4" r="3" fill="#10B981"/>
        <text class="mono" x="18" y="0" font-size="12.5" font-weight="700" fill="#F1F5F9">${escapeXml(r.name)}</text>
        <text class="mono" x="380" y="0" text-anchor="end" font-size="11" fill="#34D399">${escapeXml(r.lang)}</text>
        <text class="mono" x="540" y="0" text-anchor="end" font-size="11" fill="#94A3B8">${escapeXml(r.updated)}</text>
      </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 432" width="1280" height="432" role="img" aria-label="GitHub Telemetry — ${escapeXml(USERNAME)}">
  <title>GitHub Telemetry — ${escapeXml(USERNAME)}</title>
  <desc>Automated GitHub telemetry updated by GitHub Actions: ${stats.publicRepos} public repos, ${stats.contributions1Y} contributions in the last year, ${stats.totalStars} stars, ${stats.followers} followers.</desc>
  <defs>
    <style>
      .serif { font-family: 'Cinzel', 'Palatino Linotype', 'Book Antiqua', Georgia, serif; font-weight: 700; }
      .sans  { font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif; }
      .mono  { font-family: 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Consolas, monospace; }
      @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.25; } }
      .liveDot { animation: pulse 2s ease-in-out infinite; }
      @media (prefers-reduced-motion: reduce) { * { animation: none !important; opacity: 1 !important; transform: none !important; } }
    </style>
    <linearGradient id="tBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#090C10"/>
      <stop offset="100%" stop-color="#0E141B"/>
    </linearGradient>
    <linearGradient id="tEdge" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#10B981" stop-opacity="0.6"/>
      <stop offset="50%" stop-color="#27323F"/>
      <stop offset="100%" stop-color="#D4AF37" stop-opacity="0.6"/>
    </linearGradient>
    <clipPath id="tClip"><rect width="1280" height="432" rx="20"/></clipPath>
  </defs>
  <g clip-path="url(#tClip)">
    <rect width="1280" height="432" fill="url(#tBg)"/>

    <!-- Header -->
    <text class="mono" x="44" y="46" font-size="12" font-weight="700" fill="#10B981" letter-spacing="2.4">// SECTION 04 · CITADEL TELEMETRY</text>
    <text class="serif" x="44" y="84" font-size="30" fill="#F8FAFC" letter-spacing="1.1">REAL GITHUB ARCHIVE</text>

    <!-- Action Synced Pill -->
    <g transform="translate(972, 54)">
      <rect x="0" y="-16" width="264" height="30" rx="15" fill="#064E3B" fill-opacity="0.4" stroke="#10B981" stroke-opacity="0.5"/>
      <circle class="liveDot" cx="18" cy="-1" r="4" fill="#34D399"/>
      <text class="mono" x="32" y="3" font-size="11" font-weight="700" fill="#6EE7B7" letter-spacing="1.1">ACTION SYNC · ${escapeXml(stats.syncedDate)}</text>
    </g>

    ${metricCards}

    <!-- Bottom Left: Repo Language Breakdown -->
    <g transform="translate(44, 214)">
      <rect x="0" y="0" width="584" height="186" rx="14" fill="#131922" stroke="#25303D" stroke-width="1.2"/>
      <text class="mono" x="20" y="28" font-size="11.5" font-weight="700" fill="#D4AF37" letter-spacing="1.5">PUBLIC REPO LANGUAGES (BY REPO COUNT)</text>
      ${langBars}
    </g>

    <!-- Bottom Right: Recent Public Repositories -->
    <g transform="translate(652, 214)">
      <rect x="0" y="0" width="584" height="186" rx="14" fill="#131922" stroke="#25303D" stroke-width="1.2"/>
      <text class="mono" x="20" y="28" font-size="11.5" font-weight="700" fill="#34D399" letter-spacing="1.5">RECENTLY UPDATED PUBLIC REPOSITORIES</text>
      ${repoRows}
    </g>

    <rect x="1" y="1" width="1278" height="430" rx="19" fill="none" stroke="url(#tEdge)" stroke-width="1.8"/>
  </g>
</svg>`;
}

function renderContributionSvg(stats) {
  const palette = ["#141B23", "#064E3B", "#059669", "#10B981", "#D4AF37"];
  const days = stats.days;

  // Group into 7-day Sunday-Saturday weeks
  const weeks = [];
  if (days.length > 0) {
    const firstDow = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
    const padded = Array.from({ length: firstDow }, () => null).concat(days);
    for (let i = 0; i < padded.length; i += 7) {
      weeks.push(padded.slice(i, i + 7));
    }
  }
  const visibleWeeks = weeks.slice(-53);
  const cellSize = 17;
  const gap = 5;
  const gridLeft = 48;
  const gridTop = 98;

  const rects = [];
  visibleWeeks.forEach((week, wIdx) => {
    week.forEach((cell, dIdx) => {
      if (!cell) return;
      const x = gridLeft + wIdx * (cellSize + gap);
      const y = gridTop + dIdx * (cellSize + gap);
      const fill = palette[Math.min(4, Math.max(0, cell.level))];
      const stroke = cell.level > 0 ? "#10B981" : "#1E293B";
      const strokeOp = cell.level === 4 ? "0.85" : cell.level > 0 ? "0.35" : "0.6";
      rects.push(
        `<rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="4" fill="${fill}" stroke="${stroke}" stroke-opacity="${strokeOp}" stroke-width="1"/>`
      );
    });
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 320" width="1280" height="320" role="img" aria-label="Contribution Lattice — ${escapeXml(USERNAME)}">
  <title>Contribution Lattice — ${escapeXml(USERNAME)}</title>
  <desc>52-week GitHub contribution matrix updated by GitHub Actions: ${stats.contributions1Y} contributions across ${stats.activeDays} active days.</desc>
  <defs>
    <style>
      .serif { font-family: 'Cinzel', 'Palatino Linotype', 'Book Antiqua', Georgia, serif; font-weight: 700; }
      .sans  { font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif; }
      .mono  { font-family: 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Consolas, monospace; }
      @keyframes sweepX {
        0%   { transform: translateX(-120px); opacity: 0; }
        10%  { opacity: 0.9; }
        90%  { opacity: 0.9; }
        100% { transform: translateX(1240px); opacity: 0; }
      }
      .beam { animation: sweepX 6.8s linear infinite; }
      @media (prefers-reduced-motion: reduce) { * { animation: none !important; opacity: 1 !important; transform: none !important; } }
    </style>
    <linearGradient id="mBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#090C10"/>
      <stop offset="100%" stop-color="#0E141B"/>
    </linearGradient>
    <linearGradient id="mEdge" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#D4AF37" stop-opacity="0.55"/>
      <stop offset="50%" stop-color="#27323F"/>
      <stop offset="100%" stop-color="#10B981" stop-opacity="0.6"/>
    </linearGradient>
    <linearGradient id="beamGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#10B981" stop-opacity="0"/>
      <stop offset="50%" stop-color="#D4AF37" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#10B981" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="mClip"><rect width="1280" height="320" rx="20"/></clipPath>
    <clipPath id="gridClip"><rect x="44" y="94" width="1192" height="162" rx="8"/></clipPath>
  </defs>
  <g clip-path="url(#mClip)">
    <rect width="1280" height="320" fill="url(#mBg)"/>

    <text class="mono" x="44" y="44" font-size="12" font-weight="700" fill="#D4AF37" letter-spacing="2.4">// CITADEL FORGE LATTICE · 52 WEEKS</text>
    <text class="serif" x="44" y="76" font-size="25" fill="#F8FAFC" letter-spacing="0.8">${stats.contributions1Y} Contributions in the Last Year</text>

    <!-- Legend -->
    <g transform="translate(1038, 62)">
      <text class="mono" x="0" y="12" font-size="10.5" fill="#94A3B8">LESS</text>
      <rect x="38" y="1" width="13" height="13" rx="3" fill="${palette[0]}" stroke="#1E293B"/>
      <rect x="56" y="1" width="13" height="13" rx="3" fill="${palette[1]}"/>
      <rect x="74" y="1" width="13" height="13" rx="3" fill="${palette[2]}"/>
      <rect x="92" y="1" width="13" height="13" rx="3" fill="${palette[3]}"/>
      <rect x="110" y="1" width="13" height="13" rx="3" fill="${palette[4]}"/>
      <text class="mono" x="132" y="12" font-size="10.5" fill="#94A3B8">PEAK</text>
    </g>

    <!-- Matrix Frame -->
    <rect x="40" y="90" width="1200" height="166" rx="12" fill="#0B0F14" stroke="#222C38"/>
    <g clip-path="url(#gridClip)">
      ${rects.join("\n      ")}
      <rect class="beam" x="0" y="90" width="90" height="166" fill="url(#beamGrad)"/>
    </g>

    <!-- Footer Stats -->
    <text class="mono" x="44" y="286" font-size="11.5" fill="#94A3B8">ACTIVE DAYS: <tspan fill="#34D399" font-weight="700">${stats.activeDays}</tspan>   ·   LONGEST STREAK: <tspan fill="#F5D061" font-weight="700">${stats.longestStreak} DAYS</tspan></text>
    <text class="mono" x="1236" y="286" text-anchor="end" font-size="11.5" fill="#64748B">AUTO-UPDATED DAILY VIA GITHUB ACTIONS (${escapeXml(stats.syncedDate)})</text>

    <rect x="1" y="1" width="1278" height="318" rx="19" fill="none" stroke="url(#mEdge)" stroke-width="1.8"/>
  </g>
</svg>`;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const [user, repos, contrib] = await Promise.all([
    fetchJson(`https://api.github.com/users/${USERNAME}`),
    fetchJson(`https://api.github.com/users/${USERNAME}/repos?per_page=100&sort=updated`),
    fetchContributionData(),
  ]);

  const stats = computeStats(user, repos, contrib);
  fs.writeFileSync(path.join(OUT_DIR, "stats-telemetry.svg"), renderTelemetrySvg(stats), "utf8");
  fs.writeFileSync(path.join(OUT_DIR, "contribution-matrix.svg"), renderContributionSvg(stats), "utf8");

  console.log(
    `Generated telemetry for ${USERNAME}: ${stats.publicRepos} repos, ${stats.contributions1Y} contributions (1Y), ${stats.activeDays} active days.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
