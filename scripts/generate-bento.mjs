import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_CONFIG_PATH = 'bento.config.json';
const DEFAULT_OUTPUT_PATH = 'assets/bento.svg';

const LANG_META = {
  JavaScript: { code: 'JS', color: '#F7DF1E' },
  TypeScript: { code: 'TS', color: '#3178C6' },
  Python: { code: 'PY', color: '#3776AB' },
  'C++': { code: 'C++', color: '#00599C' },
  C: { code: 'C', color: '#A8B9CC' },
  Java: { code: 'JAVA', color: '#ED8B00' },
  Go: { code: 'GO', color: '#00ADD8' },
  Rust: { code: 'RS', color: '#DEA584' },
  HTML: { code: 'HTML', color: '#E34F26' },
  CSS: { code: 'CSS', color: '#1572B6' },
  Shell: { code: 'SH', color: '#89E051' },
  Dart: { code: 'DART', color: '#0175C2' },
  Kotlin: { code: 'KT', color: '#7F52FF' },
  Jupyter: { code: 'NB', color: '#F37626' },
  'Jupyter Notebook': { code: 'NB', color: '#F37626' },
  Solidity: { code: 'SOL', color: '#627EEA' },
};

function escapeXml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncate(text = '', maxLen = 20) {
  const str = String(text).trim();
  if (str.length <= maxLen) return str;
  return `${str.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function wrapText(text = '', maxChars = 42, maxLines = 4) {
  const words = String(text).trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }

  if (current && lines.length < maxLines) {
    const remainingStart = words.slice(lines.join(' ').split(/\s+/).filter(Boolean).length);
    const tail = remainingStart.join(' ');
    lines.push(tail.length > maxChars ? truncate(tail, maxChars) : tail);
  }

  return lines.slice(0, maxLines);
}

function formatCompact(num) {
  const n = Number(num) || 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

function getLangMeta(name) {
  if (!name) return { code: 'CODE', color: '#9CA3AF' };
  if (LANG_META[name]) return LANG_META[name];
  const short = name.replace(/[^a-zA-Z0-9+#]/g, '').slice(0, 4).toUpperCase() || 'CODE';
  return { code: short, color: '#A78BFA' };
}

function normalizeWeeks(weeks, targetWeeks = 18) {
  const sliced = weeks.slice(-targetWeeks);
  while (sliced.length < targetWeeks) {
    sliced.unshift(Array.from({ length: 7 }, () => 0));
  }
  return sliced.map((week) => {
    const days = week.slice(0, 7);
    while (days.length < 7) days.push(0);
    return days;
  });
}

async function fetchAvatarDataUri(avatarUrl) {
  if (!avatarUrl) return null;
  try {
    const res = await fetch(avatarUrl, { headers: { 'User-Agent': 'bento-readme-generator' } });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/png';
    const buf = Buffer.from(await res.arrayBuffer());
    return `data:${contentType};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function fetchViaGraphQL(username, token) {
  const query = `
    query($login: String!) {
      user(login: $login) {
        name
        login
        bio
        avatarUrl(size: 460)
        followers { totalCount }
        repositories(
          first: 100
          ownerAffiliations: OWNER
          privacy: PUBLIC
          orderBy: { field: STARGAZERS, direction: DESC }
        ) {
          totalCount
          nodes {
            name
            description
            stargazerCount
            forkCount
            isFork
            pushedAt
            primaryLanguage { name color }
            languages(first: 6, orderBy: { field: SIZE, direction: DESC }) {
              edges {
                size
                node { name color }
              }
            }
          }
        }
        pinnedItems(first: 4, types: REPOSITORY) {
          nodes {
            ... on Repository {
              name
              description
              stargazerCount
              forkCount
              primaryLanguage { name color }
            }
          }
        }
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                contributionLevel
              }
            }
          }
        }
      }
    }
  `;

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'bento-readme-generator',
    },
    body: JSON.stringify({ query, variables: { login: username } }),
  });

  if (!res.ok) {
    throw new Error(`GraphQL HTTP ${res.status}`);
  }

  const json = await res.json();
  if (json.errors?.length || !json.data?.user) {
    throw new Error(json.errors?.[0]?.message || 'GraphQL returned no user data');
  }

  const user = json.data.user;
  const repos = user.repositories.nodes || [];
  const totalStars = repos.reduce((sum, r) => sum + (r.stargazerCount || 0), 0);

  const langSizes = new Map();
  for (const repo of repos) {
    if (repo.isFork) continue;
    for (const edge of repo.languages?.edges || []) {
      const langName = edge.node?.name;
      if (!langName) continue;
      langSizes.set(langName, (langSizes.get(langName) || 0) + (edge.size || 0));
    }
  }

  const topLanguages = [...langSizes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name]) => name);

  const pinned = (user.pinnedItems?.nodes || []).filter((n) => n?.name);
  const ownedNonForks = repos.filter((r) => !r.isFork && r.name.toLowerCase() !== username.toLowerCase());
  const fallbackRepos = (ownedNonForks.length ? ownedNonForks : repos)
    .slice()
    .sort((a, b) => (b.stargazerCount - a.stargazerCount) || new Date(b.pushedAt) - new Date(a.pushedAt));

  const featuredRepos = [...pinned];
  for (const repo of fallbackRepos) {
    if (featuredRepos.length >= 4) break;
    if (!featuredRepos.some((r) => r.name === repo.name)) {
      featuredRepos.push(repo);
    }
  }

  const levelMap = {
    NONE: 0,
    FIRST_QUARTILE: 1,
    SECOND_QUARTILE: 2,
    THIRD_QUARTILE: 3,
    FOURTH_QUARTILE: 4,
  };

  const cal = user.contributionsCollection.contributionCalendar;
  const rawWeeks = (cal.weeks || []).map((w) =>
    (w.contributionDays || []).map((d) => levelMap[d.contributionLevel] ?? 0)
  );

  const avatarDataUri = await fetchAvatarDataUri(user.avatarUrl);

  return {
    source: 'github-graphql',
    username: user.login,
    name: user.name || user.login,
    bio: user.bio || '',
    avatarDataUri,
    stats: {
      stars: totalStars,
      contributions: cal.totalContributions || 0,
      repos: user.repositories.totalCount || repos.length,
      followers: user.followers?.totalCount || 0,
    },
    topLanguages,
    featuredRepos: featuredRepos.slice(0, 4).map((r) => ({
      name: r.name,
      description: r.description || 'Built on GitHub',
      stars: r.stargazerCount || 0,
      forks: r.forkCount || 0,
      language: r.primaryLanguage?.name || 'Code',
      languageColor: r.primaryLanguage?.color || getLangMeta(r.primaryLanguage?.name).color,
    })),
    weeks: normalizeWeeks(rawWeeks, 18),
  };
}

async function fetchPublicContributions(username) {
  try {
    const res = await fetch(`https://github.com/users/${encodeURIComponent(username)}/contributions`, {
      headers: { 'User-Agent': 'bento-readme-generator' },
    });
    if (!res.ok) return null;
    const html = await res.text();

    const totalMatch = html.match(/([\d,]+)\s+contributions?\s+in\s+the\s+last\s+year/i);
    const total = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : 0;

    const cells = [];
    const cellRegex = /data-date="(\d{4}-\d{2}-\d{2})"[^>]*data-level="(\d)"|data-level="(\d)"[^>]*data-date="(\d{4}-\d{2}-\d{2})"/g;
    let match;
    while ((match = cellRegex.exec(html)) !== null) {
      const date = match[1] || match[4];
      const level = Number(match[2] ?? match[3] ?? 0);
      cells.push({ date, level });
    }

    if (!cells.length) return null;
    cells.sort((a, b) => a.date.localeCompare(b.date));

    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) {
      weeks.push(cells.slice(i, i + 7).map((c) => c.level));
    }

    return {
      totalContributions: total,
      weeks: normalizeWeeks(weeks, 18),
    };
  } catch {
    return null;
  }
}

async function fetchViaRest(username) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'bento-readme-generator',
  };

  const userRes = await fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, { headers });
  if (!userRes.ok) throw new Error(`REST user HTTP ${userRes.status}`);
  const user = await userRes.json();

  const reposRes = await fetch(
    `https://api.github.com/users/${encodeURIComponent(username)}/repos?per_page=100&sort=updated`,
    { headers }
  );
  const repos = reposRes.ok ? await reposRes.json() : [];

  const totalStars = repos.reduce((sum, r) => sum + (r.stargazers_count || 0), 0);
  const langCounts = new Map();
  for (const r of repos) {
    if (r.fork || !r.language) continue;
    langCounts.set(r.language, (langCounts.get(r.language) || 0) + 1);
  }
  const topLanguages = [...langCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([lang]) => lang);

  const owned = repos.filter((r) => !r.fork && r.name.toLowerCase() !== username.toLowerCase());
  const sortedRepos = (owned.length ? owned : repos)
    .slice()
    .sort((a, b) => (b.stargazers_count - a.stargazers_count) || new Date(b.pushed_at) - new Date(a.pushed_at));

  const [contrib, avatarDataUri] = await Promise.all([
    fetchPublicContributions(username),
    fetchAvatarDataUri(user.avatar_url),
  ]);

  return {
    source: 'github-rest',
    username: user.login || username,
    name: user.name || username,
    bio: user.bio || '',
    avatarDataUri,
    stats: {
      stars: totalStars,
      contributions: contrib?.totalContributions ?? 0,
      repos: user.public_repos ?? repos.length,
      followers: user.followers ?? 0,
    },
    topLanguages,
    featuredRepos: sortedRepos.slice(0, 4).map((r) => ({
      name: r.name,
      description: r.description || 'Built on GitHub',
      stars: r.stargazers_count || 0,
      forks: r.forks_count || 0,
      language: r.language || 'Code',
      languageColor: getLangMeta(r.language).color,
    })),
    weeks: contrib?.weeks ?? normalizeWeeks([], 18),
  };
}

function buildOfflineFallback(config) {
  const demoWeeks = Array.from({ length: 18 }, (_, col) =>
    Array.from({ length: 7 }, (__, row) => ((col * 3 + row * 2) % 5))
  );

  return {
    source: 'offline-preview',
    username: config.username,
    name: config.displayName || config.username,
    bio: config.bio || '',
    avatarDataUri: null,
    stats: {
      stars: 24,
      contributions: 312,
      repos: 18,
      followers: 15,
    },
    topLanguages: config.fallbackStack || ['JavaScript', 'Python', 'TypeScript', 'C++', 'HTML'],
    featuredRepos: [
      {
        name: 'hackathon-starter',
        description: 'Rapid full-stack boilerplate for 24h hackathon sprints.',
        stars: 12,
        forks: 3,
        language: 'TypeScript',
        languageColor: '#3178C6',
      },
      {
        name: 'smart-url-shortener',
        description: 'Fast analytics-enabled link shortener API.',
        stars: 7,
        forks: 2,
        language: 'JavaScript',
        languageColor: '#F7DF1E',
      },
      {
        name: 'algo-visualizer',
        description: 'Interactive graph and sorting playground in the browser.',
        stars: 5,
        forks: 1,
        language: 'Python',
        languageColor: '#3776AB',
      },
      {
        name: 'cloud-labs-notes',
        description: 'CLI scripts and architecture notes for cloud labs.',
        stars: 3,
        forks: 1,
        language: 'Shell',
        languageColor: '#89E051',
      },
    ],
    weeks: demoWeeks,
  };
}

function renderSocialIcon(iconName, cx, cy) {
  const fill = '#141518';
  switch (iconName) {
    case 'github':
      return `<path transform="translate(${cx - 10}, ${cy - 10}) scale(0.833)" fill="${fill}" d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>`;
    case 'linkedin':
      return `<path transform="translate(${cx - 9}, ${cy - 9}) scale(0.75)" fill="${fill}" d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z"/>`;
    case 'x':
      return `<path transform="translate(${cx - 8.5}, ${cy - 8.5}) scale(0.708)" fill="${fill}" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>`;
    case 'mail':
      return `<path transform="translate(${cx - 9}, ${cy - 9}) scale(0.75)" fill="none" stroke="${fill}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline transform="translate(${cx - 9}, ${cy - 9}) scale(0.75)" fill="none" stroke="${fill}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" points="22,6 12,13 2,6"/>`;
    default:
      return `<path transform="translate(${cx - 9}, ${cy - 9}) scale(0.75)" fill="none" stroke="${fill}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M16 18l6-6-6-6M8 6l-6 6 6 6"/>`;
  }
}

function renderArrowBadge(cx, cy, strokeColor = '#141518') {
  return `
    <g>
      <circle cx="${cx}" cy="${cy}" r="18" fill="none" stroke="${strokeColor}" stroke-width="1.4" opacity="0.85"/>
      <path d="M ${cx - 4.5} ${cy + 4.5} L ${cx + 4.5} ${cy - 4.5} M ${cx - 1.5} ${cy - 4.5} L ${cx + 4.5} ${cy - 4.5} L ${cx + 4.5} ${cy + 1.5}" fill="none" stroke="${strokeColor}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
  `;
}

function renderBentoSvg(data, config) {
  const fontSans = `'Inter', 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif`;
  const fontMono = `'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;

  const displayName = config.displayName || data.name || data.username;
  const bioSource = config.bio || data.bio || 'Building cool things on GitHub.';
  const bioLines = wrapText(bioSource, 43, 4);

  const stackItems = (data.topLanguages?.length ? data.topLanguages : config.fallbackStack || ['JS', 'PY', 'TS', 'C++', 'HTML']).slice(0, 5);
  const seenCodes = new Set(stackItems.map((l) => getLangMeta(l).code));
  const fallbackCandidates = [...(config.fallbackStack || ['JS', 'PY', 'TS', 'C++', 'HTML']), 'JS', 'TS', 'PY', 'C++', 'JAVA', 'GO', 'GIT'];
  for (const candidate of fallbackCandidates) {
    if (stackItems.length >= 5) break;
    const code = getLangMeta(candidate).code;
    if (!seenCodes.has(code)) {
      seenCodes.add(code);
      stackItems.push(candidate);
    }
  }

  const contribColors = ['#262934', '#1E4D3B', '#2D8A62', '#46C98E', '#6CE8B5'];
  let contribCellsSvg = '';
  for (let col = 0; col < 18; col++) {
    for (let row = 0; row < 7; row++) {
      const level = data.weeks[col]?.[row] ?? 0;
      const cellX = 367 + col * 15;
      const cellY = 74 + row * 15;
      contribCellsSvg += `<rect x="${cellX}" y="${cellY}" width="11" height="11" rx="3" fill="${contribColors[level] || contribColors[0]}"/>`;
    }
  }

  let stackTilesSvg = '';
  stackItems.forEach((lang, idx) => {
    const meta = getLangMeta(lang);
    const tileX = 689 + idx * 54.5;
    const tileY = 53;
    const fontSize = meta.code.length >= 4 ? 11 : 13.5;
    stackTilesSvg += `
      <g>
        <rect x="${tileX}" y="${tileY}" width="44" height="44" rx="12" fill="#141518"/>
        <circle cx="${tileX + 35}" cy="${tileY + 9}" r="3" fill="${meta.color}"/>
        <text x="${tileX + 22}" y="${tileY + 27}" text-anchor="middle" font-family="${fontMono}" font-size="${fontSize}" font-weight="800" fill="#F9FAFB">${escapeXml(meta.code)}</text>
      </g>
    `;
  });

  const socials = (config.socials || []).slice(0, 5);
  let socialsSvg = '';
  socials.forEach((item, idx) => {
    const cx = 711 + idx * 54.5;
    const cy = 185;
    socialsSvg += `
      <g>
        <circle cx="${cx}" cy="${cy}" r="20" fill="#FFFFFF" fill-opacity="0.88"/>
        ${renderSocialIcon(item.icon, cx, cy)}
      </g>
    `;
  });

  const avatarContent = data.avatarDataUri
    ? `<image href="${data.avatarDataUri}" x="27" y="247" width="226" height="206" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatarClip)"/>`
    : `
      <g clip-path="url(#avatarClip)">
        <rect x="27" y="247" width="226" height="206" fill="#181A20"/>
        <text x="48" y="305" font-family="${fontMono}" font-size="15" font-weight="700" fill="#A78BFA">main()</text>
        <text x="48" y="328" font-family="${fontMono}" font-size="15" fill="#9CA3AF">{</text>
        <text x="64" y="352" font-family="${fontMono}" font-size="15" fill="#F28B50">for(;;)</text>
        <text x="64" y="375" font-family="${fontMono}" font-size="15" fill="#9CA3AF">{</text>
        <text x="80" y="399" font-family="${fontMono}" font-size="14.5" font-weight="700" fill="#6CE8B5">printf(&quot;+1&quot;);</text>
        <text x="64" y="422" font-family="${fontMono}" font-size="15" fill="#9CA3AF">}</text>
      </g>
    `;

  const spotlight = data.featuredRepos[0] || {
    name: data.username,
    description: 'Building open-source projects on GitHub.',
    stars: 0,
    forks: 0,
    language: 'Code',
    languageColor: '#72E8F8',
  };
  const spotlightLines = wrapText(spotlight.description, 32, 2);

  let featuredGridSvg = '';
  const miniCards = data.featuredRepos.slice(0, 4);
  miniCards.forEach((repo, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const mx = 43 + col * 142;
    const my = 483 + row * 92;
    featuredGridSvg += `
      <g>
        <rect x="${mx}" y="${my}" width="132" height="82" rx="14" fill="#181A20"/>
        <text x="${mx + 12}" y="${my + 26}" font-family="${fontSans}" font-size="12.5" font-weight="700" fill="#F9FAFB">${escapeXml(truncate(repo.name, 14))}</text>
        <circle cx="${mx + 16}" cy="${my + 59}" r="4" fill="${escapeXml(repo.languageColor)}"/>
        <text x="${mx + 25}" y="${my + 63}" font-family="${fontSans}" font-size="10.5" font-weight="600" fill="#9CA3AF">${escapeXml(truncate(repo.language, 10))}</text>
        <text x="${mx + 120}" y="${my + 63}" text-anchor="end" font-family="${fontSans}" font-size="10.5" font-weight="700" fill="#FFF066">★ ${formatCompact(repo.stars)}</text>
      </g>
    `;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="700" viewBox="0 0 1000 700" role="img" aria-label="${escapeXml(displayName)} GitHub Bento Profile">
  <defs>
    <clipPath id="avatarClip">
      <rect x="27" y="247" width="226" height="206" rx="24"/>
    </clipPath>
    <linearGradient id="avatarScrim" x1="0" y1="0.4" x2="0" y2="1">
      <stop offset="0%" stop-color="#111216" stop-opacity="0"/>
      <stop offset="100%" stop-color="#111216" stop-opacity="0.82"/>
    </linearGradient>
    <radialGradient id="spotlightGlow" cx="0.85" cy="0.2" r="0.75">
      <stop offset="0%" stop-color="#F28B50" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#1B1D24" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <!-- Outer Bento Frame -->
  <rect x="6" y="6" width="988" height="688" rx="32" fill="#121318" stroke="#262832" stroke-width="1.5"/>

  <!-- ROW 1, COL 1: Yellow CTA Card -->
  <g>
    <rect x="27" y="27" width="306" height="206" rx="24" fill="#FFF066"/>
    <text x="51" y="66" font-family="${fontSans}" font-size="16" font-weight="700" fill="#141518">${escapeXml(config.ctaHeadline)}</text>
    <text x="51" y="90" font-family="${fontSans}" font-size="16" font-weight="700" fill="#141518">${escapeXml(config.ctaSubline)}</text>
    <rect x="51" y="112" width="144" height="34" rx="17" fill="none" stroke="#141518" stroke-width="1.3" opacity="0.85"/>
    <text x="123" y="133.5" text-anchor="middle" font-family="${fontSans}" font-size="12.5" font-weight="700" fill="#141518">${escapeXml(config.ctaPill)}</text>
    <text x="51" y="205" font-family="${fontSans}" font-size="11.5" font-weight="600" fill="#141518" opacity="0.72">${escapeXml(config.ctaFooter)}</text>
    ${renderArrowBadge(299, 199, '#141518')}
  </g>

  <!-- ROW 1, COL 2: Contribution Matrix Card -->
  <g>
    <rect x="347" y="27" width="306" height="206" rx="24" fill="#1B1D24" stroke="#2A2D38" stroke-width="1"/>
    <text x="367" y="54" font-family="${fontSans}" font-size="10.5" font-weight="700" letter-spacing="1.2" fill="#9CA3AF">CONTRIBUTIONS</text>
    <rect x="537" y="38" width="96" height="22" rx="11" fill="#252834"/>
    <text x="585" y="52.5" text-anchor="middle" font-family="${fontSans}" font-size="10.5" font-weight="700" fill="#6CE8B5">${formatCompact(data.stats.contributions)} / yr</text>
    ${contribCellsSvg}
    <text x="367" y="213" font-family="${fontSans}" font-size="10.5" font-weight="600" fill="#7C8293">Last 18 weeks</text>
    <text x="546" y="213" text-anchor="end" font-family="${fontSans}" font-size="10" font-weight="600" fill="#7C8293">Less</text>
    <rect x="552" y="204.5" width="8" height="8" rx="2" fill="#262934"/>
    <rect x="563" y="204.5" width="8" height="8" rx="2" fill="#1E4D3B"/>
    <rect x="574" y="204.5" width="8" height="8" rx="2" fill="#2D8A62"/>
    <rect x="585" y="204.5" width="8" height="8" rx="2" fill="#46C98E"/>
    <rect x="596" y="204.5" width="8" height="8" rx="2" fill="#6CE8B5"/>
    <text x="633" y="213" text-anchor="end" font-family="${fontSans}" font-size="10" font-weight="600" fill="#7C8293">More</text>
  </g>

  <!-- ROW 1, COL 3A: Mint Green Tech Stack Card -->
  <g>
    <rect x="667" y="27" width="306" height="96" rx="20" fill="#6CE8B5"/>
    ${stackTilesSvg}
  </g>

  <!-- ROW 1, COL 3B: Sky Blue Socials Card -->
  <g>
    <rect x="667" y="137" width="306" height="96" rx="20" fill="#6CB4F5"/>
    ${socialsSvg}
  </g>

  <!-- ROW 2, COL 1: Avatar Card -->
  <g>
    <rect x="27" y="247" width="226" height="206" rx="24" fill="#1B1D24" stroke="#2A2D38" stroke-width="1"/>
    ${avatarContent}
    <rect x="27" y="247" width="226" height="206" rx="24" fill="url(#avatarScrim)"/>
    <rect x="43" y="411" width="92" height="26" rx="13" fill="#141518" fill-opacity="0.82" stroke="#FFFFFF" stroke-opacity="0.16"/>
    <text x="89" y="428" text-anchor="middle" font-family="${fontSans}" font-size="11" font-weight="700" fill="#F9FAFB">${escapeXml(config.avatarBadge)}</text>
  </g>

  <!-- ROW 2, COL 2: Warm Orange Bio Card -->
  <g>
    <rect x="267" y="247" width="386" height="206" rx="24" fill="#F28B50"/>
    <text x="293" y="289" font-family="${fontSans}" font-size="24" font-weight="800" fill="#141518">${escapeXml(displayName)}</text>
    ${renderArrowBadge(621, 281, '#141518')}
    ${bioLines
      .map(
        (line, i) =>
          `<text x="293" y="${324 + i * 24}" font-family="${fontSans}" font-size="14.5" font-weight="500" fill="#1A1B1F">${escapeXml(line)}</text>`
      )
      .join('\n    ')}
  </g>

  <!-- ROW 2, COL 3: Dark Spotlight Repo Card -->
  <g>
    <rect x="667" y="247" width="306" height="206" rx="24" fill="#1B1D24" stroke="#2A2D38" stroke-width="1"/>
    <rect x="667" y="247" width="306" height="206" rx="24" fill="url(#spotlightGlow)"/>
    <circle cx="691" cy="273" r="4.5" fill="#F28B50"/>
    <circle cx="705" cy="273" r="4.5" fill="#FFF066"/>
    <circle cx="719" cy="273" r="4.5" fill="#6CE8B5"/>
    <text x="951" y="277" text-anchor="end" font-family="${fontSans}" font-size="10.5" font-weight="700" letter-spacing="1.1" fill="#F28B50">SPOTLIGHT</text>
    <rect x="687" y="293" width="266" height="140" rx="16" fill="#13151B" stroke="#272A35" stroke-width="1"/>
    <text x="705" y="324" font-family="${fontSans}" font-size="16" font-weight="800" fill="#F9FAFB">${escapeXml(truncate(spotlight.name, 22))}</text>
    ${spotlightLines
      .map(
        (line, i) =>
          `<text x="705" y="${350 + i * 19}" font-family="${fontSans}" font-size="12.5" font-weight="500" fill="#9CA3AF">${escapeXml(line)}</text>`
      )
      .join('\n    ')}
    <circle cx="710" cy="408" r="4.5" fill="${escapeXml(spotlight.languageColor)}"/>
    <text x="720" y="412" font-family="${fontSans}" font-size="11.5" font-weight="600" fill="#E5E7EB">${escapeXml(truncate(spotlight.language, 12))}</text>
    <text x="892" y="412" text-anchor="end" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#FFF066">★ ${formatCompact(spotlight.stars)}</text>
    <text x="935" y="412" text-anchor="end" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#9CA3AF">⑂ ${formatCompact(spotlight.forks)}</text>
  </g>

  <!-- ROW 3, COL 1: Lavender 2x2 Featured Repos Card -->
  <g>
    <rect x="27" y="467" width="306" height="206" rx="24" fill="#D1B3F8"/>
    ${featuredGridSvg}
  </g>

  <!-- ROW 3, COL 2: Pure White Toggle / Status Card -->
  <g>
    <rect x="347" y="467" width="226" height="206" rx="24" fill="#FFFFFF"/>
    <rect x="404" y="534" width="112" height="54" rx="27" fill="#1C1E26"/>
    <circle cx="425" cy="552" r="1.6" fill="#9CA3AF" opacity="0.7"/>
    <circle cx="439" cy="566" r="1.2" fill="#9CA3AF" opacity="0.5"/>
    <circle cx="428" cy="573" r="1.4" fill="#9CA3AF" opacity="0.6"/>
    <circle cx="448" cy="548" r="1.3" fill="#9CA3AF" opacity="0.6"/>
    <circle cx="487" cy="561" r="19" fill="#FFFFFF"/>
    <circle cx="480" cy="558" r="15" fill="#1C1E26"/>
    <text x="460" y="622" text-anchor="middle" font-family="${fontSans}" font-size="10.5" font-weight="700" letter-spacing="1.4" fill="#6B7280">${escapeXml(config.statusLabel)}</text>
  </g>

  <!-- ROW 3, COL 3: Electric Cyan 2x2 Stats Card -->
  <g>
    <rect x="587" y="467" width="386" height="206" rx="24" fill="#72E8F8"/>
    ${renderArrowBadge(941, 499, '#141518')}

    <text x="617" y="510" font-family="${fontSans}" font-size="13" font-weight="600" fill="#141518" opacity="0.82">Stars</text>
    <text x="617" y="544" font-family="${fontSans}" font-size="30" font-weight="800" fill="#141518">${formatCompact(data.stats.stars)}</text>

    <text x="777" y="510" font-family="${fontSans}" font-size="13" font-weight="600" fill="#141518" opacity="0.82">Contribs</text>
    <text x="777" y="544" font-family="${fontSans}" font-size="30" font-weight="800" fill="#141518">${formatCompact(data.stats.contributions)}</text>

    <text x="617" y="596" font-family="${fontSans}" font-size="13" font-weight="600" fill="#141518" opacity="0.82">Repositories</text>
    <text x="617" y="630" font-family="${fontSans}" font-size="30" font-weight="800" fill="#141518">${formatCompact(data.stats.repos)}</text>

    <text x="777" y="596" font-family="${fontSans}" font-size="13" font-weight="600" fill="#141518" opacity="0.82">Followers</text>
    <text x="777" y="630" font-family="${fontSans}" font-size="30" font-weight="800" fill="#141518">${formatCompact(data.stats.followers)}</text>
  </g>
</svg>
`;
}

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes('--offline');
  const configPath = args.includes('--config') ? args[args.indexOf('--config') + 1] : DEFAULT_CONFIG_PATH;
  const outPath = args.includes('--out') ? args[args.indexOf('--out') + 1] : DEFAULT_OUTPUT_PATH;

  const rawConfig = await fs.readFile(configPath, 'utf8');
  const config = JSON.parse(rawConfig);
  const username = process.env.GITHUB_USERNAME || config.username;
  const token = process.env.GITHUB_TOKEN || '';

  let data;
  if (offline) {
    data = buildOfflineFallback(config);
  } else if (token) {
    try {
      data = await fetchViaGraphQL(username, token);
    } catch (err) {
      console.warn(`GraphQL fetch failed (${err.message}); falling back to REST...`);
      try {
        data = await fetchViaRest(username);
      } catch (restErr) {
        console.warn(`REST fetch failed (${restErr.message}); using offline fallback.`);
        data = buildOfflineFallback(config);
      }
    }
  } else {
    try {
      data = await fetchViaRest(username);
    } catch (err) {
      console.warn(`REST fetch failed (${err.message}); using offline fallback.`);
      data = buildOfflineFallback(config);
    }
  }

  const svg = renderBentoSvg(data, config);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, svg, 'utf8');

  console.log(`Generated ${outPath} using source="${data.source}" for @${data.username}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
