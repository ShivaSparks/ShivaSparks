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

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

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

function wrapText(text = '', maxChars = 44, maxLines = 4) {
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
    const usedCount = lines.join(' ').split(/\s+/).filter(Boolean).length;
    const tail = words.slice(usedCount).join(' ');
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

function formatRelativeTime(isoDate) {
  if (!isoDate) return 'recently';
  const diffMs = Date.now() - new Date(isoDate).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'just now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

function getLangMeta(name) {
  if (!name) return { code: 'CODE', color: '#9CA3AF' };
  if (LANG_META[name]) return LANG_META[name];
  const short = name.replace(/[^a-zA-Z0-9+#]/g, '').slice(0, 4).toUpperCase() || 'CODE';
  return { code: short, color: '#A78BFA' };
}

function computeCalendarMetrics(days) {
  const sorted = days.slice().sort((a, b) => a.date.localeCompare(b.date));
  let activeDays = 0;
  let peakDay = 0;
  let longestStreak = 0;
  let running = 0;

  for (const d of sorted) {
    if (d.count > 0 || d.level > 0) {
      activeDays += 1;
      running += 1;
      if (running > longestStreak) longestStreak = running;
      if (d.count > peakDay) peakDay = d.count;
    } else {
      running = 0;
    }
  }

  let currentStreak = 0;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const d = sorted[i];
    if (d.count > 0 || d.level > 0) {
      currentStreak += 1;
    } else if (i === sorted.length - 1) {
      continue;
    } else {
      break;
    }
  }

  const last7 = sorted.slice(-7);
  const thisWeek = last7.reduce((sum, d) => sum + (d.count || 0), 0);

  const weeks = [];
  for (let i = 0; i < sorted.length; i += 7) {
    weeks.push(sorted.slice(i, i + 7));
  }
  const trimmedWeeks = weeks.slice(-53);
  while (trimmedWeeks.length < 53) {
    trimmedWeeks.unshift(Array.from({ length: 7 }, () => ({ date: '', level: 0, count: 0 })));
  }

  const monthLabels = [];
  let prevMonth = -1;
  trimmedWeeks.forEach((week, idx) => {
    const firstValid = week.find((d) => d.date);
    if (!firstValid) return;
    const monthIdx = Number(firstValid.date.slice(5, 7)) - 1;
    if (monthIdx !== prevMonth && idx < 51) {
      if (!monthLabels.length || idx - monthLabels[monthLabels.length - 1].col >= 3) {
        monthLabels.push({ col: idx, label: MONTH_NAMES[monthIdx] || '' });
      }
      prevMonth = monthIdx;
    }
  });

  return {
    weeks: trimmedWeeks,
    monthLabels,
    activeDays,
    peakDay,
    currentStreak,
    longestStreak,
    thisWeek,
  };
}

function buildLanguageBreakdown(langBytesMap, fallbackStack = ['Python', 'HTML', 'JavaScript', 'TypeScript', 'C++']) {
  const entries = [...langBytesMap.entries()].filter(([, bytes]) => bytes > 0).sort((a, b) => b[1] - a[1]);
  const totalBytes = entries.reduce((sum, [, b]) => sum + b, 0);

  if (!entries.length || totalBytes === 0) {
    const defaults = fallbackStack.slice(0, 5);
    const evenPct = Math.round(100 / defaults.length);
    return defaults.map((name, idx) => ({
      name,
      pct: idx === 0 ? 100 - evenPct * (defaults.length - 1) : evenPct,
      ...getLangMeta(name),
    }));
  }

  const top = entries.slice(0, 5);
  return top.map(([name, bytes]) => ({
    name,
    pct: Math.max(1, Math.round((bytes / totalBytes) * 1000) / 10),
    ...getLangMeta(name),
  }));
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

async function fetchPublicContributions(username) {
  try {
    const res = await fetch(`https://github.com/users/${encodeURIComponent(username)}/contributions`, {
      headers: { 'User-Agent': 'bento-readme-generator' },
    });
    if (!res.ok) return null;
    const html = await res.text();

    const totalMatch = html.match(/([\d,]+)\s+contributions?\s+in\s+the\s+last\s+year/i);
    const totalContributions = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : 0;

    const countById = new Map();
    const tipRegex = /<tool-tip[^>]*for="([^"]+)"[^>]*>([^<]+)<\/tool-tip>/g;
    let tipMatch;
    while ((tipMatch = tipRegex.exec(html)) !== null) {
      const id = tipMatch[1];
      const text = tipMatch[2].trim();
      const numMatch = text.match(/^(\d+)\s+contribution/i);
      countById.set(id, numMatch ? Number(numMatch[1]) : 0);
    }

    const days = [];
    const tdRegex = /<td[^>]*>/g;
    let tdMatch;
    while ((tdMatch = tdRegex.exec(html)) !== null) {
      const tag = tdMatch[0];
      const dateM = tag.match(/data-date="(\d{4}-\d{2}-\d{2})"/);
      const levelM = tag.match(/data-level="(\d)"/);
      if (!dateM || !levelM) continue;
      const idM = tag.match(/id="([^"]+)"/);
      const level = Number(levelM[1]);
      const count = idM && countById.has(idM[1]) ? countById.get(idM[1]) : (level > 0 ? level : 0);
      days.push({ date: dateM[1], level, count });
    }

    if (!days.length) return null;
    return { totalContributions, ...computeCalendarMetrics(days) };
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
        location
        company
        createdAt
        avatarUrl(size: 460)
        followers { totalCount }
        following { totalCount }
        gists(privacy: PUBLIC) { totalCount }
        organizations(first: 5) {
          nodes { login }
        }
        repositories(
          first: 100
          ownerAffiliations: OWNER
          privacy: PUBLIC
          orderBy: { field: PUSHED_AT, direction: DESC }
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
            languages(first: 8, orderBy: { field: SIZE, direction: DESC }) {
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
              pushedAt
              primaryLanguage { name color }
            }
          }
        }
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

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'bento-readme-generator',
    },
    body: JSON.stringify({ query, variables: { login: username } }),
  });

  if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors?.length || !json.data?.user) {
    throw new Error(json.errors?.[0]?.message || 'GraphQL returned no user data');
  }

  const user = json.data.user;
  const repos = user.repositories.nodes || [];
  const totalStars = repos.reduce((sum, r) => sum + (r.stargazerCount || 0), 0);
  const totalForks = repos.reduce((sum, r) => sum + (r.forkCount || 0), 0);

  const langBytes = new Map();
  for (const repo of repos) {
    if (repo.isFork) continue;
    for (const edge of repo.languages?.edges || []) {
      const langName = edge.node?.name;
      if (!langName) continue;
      langBytes.set(langName, (langBytes.get(langName) || 0) + (edge.size || 0));
    }
  }

  const pinned = (user.pinnedItems?.nodes || []).filter((n) => n?.name);
  const nonProfileOwned = repos.filter((r) => !r.isFork && r.name.toLowerCase() !== username.toLowerCase());
  const rankedRepos = (nonProfileOwned.length ? nonProfileOwned : repos)
    .slice()
    .sort((a, b) => (b.stargazerCount - a.stargazerCount) || new Date(b.pushedAt) - new Date(a.pushedAt));

  const featuredRepos = [...pinned];
  for (const repo of rankedRepos) {
    if (featuredRepos.length >= 4) break;
    if (!featuredRepos.some((r) => r.name === repo.name)) featuredRepos.push(repo);
  }

  const levelMap = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
  const days = [];
  for (const w of user.contributionsCollection.contributionCalendar.weeks || []) {
    for (const d of w.contributionDays || []) {
      days.push({
        date: d.date,
        count: d.contributionCount || 0,
        level: levelMap[d.contributionLevel] ?? 0,
      });
    }
  }

  const calMetrics = computeCalendarMetrics(days);
  const recentRepos = repos
    .slice()
    .sort((a, b) => new Date(b.pushedAt) - new Date(a.pushedAt))
    .slice(0, 4)
    .map((r) => ({
      action: r.name.toLowerCase() === username.toLowerCase() ? 'Updated profile' : 'Pushed to',
      repo: r.name,
      at: r.pushedAt,
      color: r.primaryLanguage?.color || '#39D353',
    }));

  const avatarDataUri = await fetchAvatarDataUri(user.avatarUrl);

  return {
    source: 'github-graphql',
    username: user.login,
    name: user.name || user.login,
    bio: user.bio || '',
    location: user.location || 'India',
    joinedYear: user.createdAt ? new Date(user.createdAt).getUTCFullYear() : 2025,
    orgs: (user.organizations?.nodes || []).map((o) => o.login),
    avatarDataUri,
    stats: {
      stars: totalStars,
      forks: totalForks,
      contributions: user.contributionsCollection.contributionCalendar.totalContributions || 0,
      repos: user.repositories.totalCount || repos.length,
      followers: user.followers?.totalCount || 0,
      following: user.following?.totalCount || 0,
      gists: user.gists?.totalCount || 0,
      activeDays: calMetrics.activeDays,
      peakDay: calMetrics.peakDay,
      currentStreak: calMetrics.currentStreak,
      longestStreak: calMetrics.longestStreak,
      thisWeek: calMetrics.thisWeek,
    },
    languages: buildLanguageBreakdown(langBytes),
    featuredRepos: featuredRepos.slice(0, 4).map((r) => ({
      name: r.name,
      description: r.description || 'Built on GitHub',
      stars: r.stargazerCount || 0,
      forks: r.forkCount || 0,
      pushedAt: r.pushedAt,
      language: r.primaryLanguage?.name || 'Code',
      languageColor: r.primaryLanguage?.color || getLangMeta(r.primaryLanguage?.name).color,
    })),
    recentActivity: recentRepos,
    lastPushAt: repos[0]?.pushedAt || null,
    calendar: calMetrics,
  };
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
    `https://api.github.com/users/${encodeURIComponent(username)}/repos?per_page=100&sort=pushed`,
    { headers }
  );
  const repos = reposRes.ok ? await reposRes.json() : [];

  const totalStars = repos.reduce((sum, r) => sum + (r.stargazers_count || 0), 0);
  const totalForks = repos.reduce((sum, r) => sum + (r.forks_count || 0), 0);

  const nonForks = repos.filter((r) => !r.fork);
  const langBytes = new Map();

  await Promise.all(
    nonForks.slice(0, 8).map(async (repo) => {
      try {
        const res = await fetch(repo.languages_url, { headers });
        if (!res.ok) return;
        const map = await res.json();
        for (const [lang, bytes] of Object.entries(map)) {
          langBytes.set(lang, (langBytes.get(lang) || 0) + bytes);
        }
      } catch {
        // Ignore single repo language failure
      }
    })
  );

  if (!langBytes.size) {
    for (const r of nonForks) {
      if (r.language) langBytes.set(r.language, (langBytes.get(r.language) || 0) + 1);
    }
  }

  const nonProfile = nonForks.filter((r) => r.name.toLowerCase() !== username.toLowerCase());
  const ranked = (nonProfile.length ? nonProfile : repos)
    .slice()
    .sort((a, b) => (b.stargazers_count - a.stargazers_count) || new Date(b.pushed_at) - new Date(a.pushed_at));

  const [contrib, eventsRes, orgsRes, avatarDataUri] = await Promise.all([
    fetchPublicContributions(username),
    fetch(`https://api.github.com/users/${encodeURIComponent(username)}/events/public?per_page=10`, { headers }).catch(() => null),
    fetch(`https://api.github.com/users/${encodeURIComponent(username)}/orgs`, { headers }).catch(() => null),
    fetchAvatarDataUri(user.avatar_url),
  ]);

  const events = eventsRes && eventsRes.ok ? await eventsRes.json() : [];
  const orgs = orgsRes && orgsRes.ok ? await orgsRes.json() : [];

  const recentActivity = [];
  for (const ev of events) {
    if (recentActivity.length >= 4) break;
    const repoShort = ev.repo?.name?.split('/')[1] || ev.repo?.name || username;
    let action = 'Activity in';
    let color = '#3178C6';
    if (ev.type === 'PushEvent') {
      action = 'Pushed to';
      color = '#26A641';
    } else if (ev.type === 'CreateEvent') {
      action = 'Created';
      color = '#F28B50';
    } else if (ev.type === 'PullRequestEvent') {
      action = 'PR on';
      color = '#A78BFA';
    }
    if (!recentActivity.some((item) => item.repo === repoShort && item.action === action)) {
      recentActivity.push({ action, repo: repoShort, at: ev.created_at, color });
    }
  }

  for (const r of repos) {
    if (recentActivity.length >= 4) break;
    if (!recentActivity.some((item) => item.repo === r.name)) {
      recentActivity.push({
        action: r.name.toLowerCase() === username.toLowerCase() ? 'Updated profile' : 'Pushed to',
        repo: r.name,
        at: r.pushed_at,
        color: getLangMeta(r.language).color,
      });
    }
  }

  const calMetrics = contrib || computeCalendarMetrics([]);

  return {
    source: 'github-rest',
    username: user.login || username,
    name: user.name || username,
    bio: user.bio || '',
    location: user.location || 'India',
    joinedYear: user.created_at ? new Date(user.created_at).getUTCFullYear() : 2025,
    orgs: orgs.map((o) => o.login),
    avatarDataUri,
    stats: {
      stars: totalStars,
      forks: totalForks,
      contributions: contrib?.totalContributions ?? 0,
      repos: user.public_repos ?? repos.length,
      followers: user.followers ?? 0,
      following: user.following ?? 0,
      gists: user.public_gists ?? 0,
      activeDays: calMetrics.activeDays,
      peakDay: calMetrics.peakDay,
      currentStreak: calMetrics.currentStreak,
      longestStreak: calMetrics.longestStreak,
      thisWeek: calMetrics.thisWeek,
    },
    languages: buildLanguageBreakdown(langBytes),
    featuredRepos: ranked.slice(0, 4).map((r) => ({
      name: r.name,
      description: r.description || 'Built on GitHub',
      stars: r.stargazers_count || 0,
      forks: r.forks_count || 0,
      pushedAt: r.pushed_at,
      language: r.language || 'Code',
      languageColor: getLangMeta(r.language).color,
    })),
    recentActivity,
    lastPushAt: repos[0]?.pushed_at || null,
    calendar: calMetrics,
  };
}

function buildOfflineFallback(config) {
  const days = [];
  const start = new Date('2025-12-07T00:00:00Z');
  for (let i = 0; i < 365; i++) {
    const dt = new Date(start.getTime() + i * 86_400_000);
    const level = (i % 9 === 0 || i % 13 === 0) ? ((i % 4) + 1) : 0;
    days.push({
      date: dt.toISOString().slice(0, 10),
      level,
      count: level * 2,
    });
  }
  const cal = computeCalendarMetrics(days);

  return {
    source: 'offline-preview',
    username: config.username,
    name: config.displayName || config.username,
    bio: config.bio || '',
    location: 'India',
    joinedYear: 2025,
    orgs: ['10x'],
    avatarDataUri: null,
    stats: {
      stars: 24,
      forks: 7,
      contributions: 312,
      repos: 18,
      followers: 15,
      following: 12,
      gists: 3,
      activeDays: cal.activeDays,
      peakDay: cal.peakDay,
      currentStreak: cal.currentStreak,
      longestStreak: cal.longestStreak,
      thisWeek: cal.thisWeek,
    },
    languages: buildLanguageBreakdown(new Map([
      ['Python', 48000],
      ['HTML', 26000],
      ['JavaScript', 14000],
      ['TypeScript', 8000],
      ['C++', 4000],
    ])),
    featuredRepos: [
      {
        name: 'JavaLevelAssignmentsSem3',
        description: 'Structured Java coursework and OOP problem-solving labs.',
        stars: 5,
        forks: 2,
        pushedAt: new Date().toISOString(),
        language: 'Java',
        languageColor: '#ED8B00',
      },
      {
        name: 'FloodFlow-Prototype',
        description: 'Rapid flood prediction and monitoring prototype.',
        stars: 4,
        forks: 1,
        pushedAt: new Date().toISOString(),
        language: 'Python',
        languageColor: '#3776AB',
      },
      {
        name: 'CottonFlow-night',
        description: 'Night-shift textile workflow dashboard and telemetry.',
        stars: 3,
        forks: 1,
        pushedAt: new Date().toISOString(),
        language: 'HTML',
        languageColor: '#E34F26',
      },
      {
        name: 'cottonflowns',
        description: 'Automated monitoring tools for CottonFlow.',
        stars: 2,
        forks: 0,
        pushedAt: new Date().toISOString(),
        language: 'Python',
        languageColor: '#3776AB',
      },
    ],
    recentActivity: [
      { action: 'Updated profile', repo: config.username, at: new Date().toISOString(), color: '#26A641' },
      { action: 'Created', repo: 'JavaLevelAssignmentsSem3', at: new Date().toISOString(), color: '#F28B50' },
      { action: 'Pushed to', repo: 'FloodFlow-Prototype', at: new Date().toISOString(), color: '#3776AB' },
      { action: 'Pushed to', repo: 'CottonFlow-night', at: new Date().toISOString(), color: '#E34F26' },
    ],
    lastPushAt: new Date().toISOString(),
    calendar: cal,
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
      <circle cx="${cx}" cy="${cy}" r="17" fill="none" stroke="${strokeColor}" stroke-width="1.4" opacity="0.85"/>
      <path d="M ${cx - 4.5} ${cy + 4.5} L ${cx + 4.5} ${cy - 4.5} M ${cx - 1.5} ${cy - 4.5} L ${cx + 4.5} ${cy - 4.5} L ${cx + 4.5} ${cy + 1.5}" fill="none" stroke="${strokeColor}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
  `;
}

function renderBentoSvg(data, config) {
  const fontSans = `'Inter', 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif`;
  const fontMono = `'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;

  const displayName = config.displayName || data.name || data.username;
  const bioSource = config.bio || data.bio || 'Building cool things on GitHub.';
  const bioLines = wrapText(bioSource, 48, 4);

  const stackLangs = data.languages.slice(0, 5);
  const seenCodes = new Set(stackLangs.map((l) => l.code));
  for (const fallback of [...(config.fallbackStack || ['JS', 'PY', 'TS', 'C++', 'HTML']), 'JS', 'TS', 'PY', 'C++', 'JAVA', 'GO']) {
    if (stackLangs.length >= 5) break;
    const meta = getLangMeta(fallback);
    if (!seenCodes.has(meta.code)) {
      seenCodes.add(meta.code);
      stackLangs.push({ name: fallback, pct: 0, ...meta });
    }
  }

  let stackTilesSvg = '';
  stackLangs.forEach((lang, idx) => {
    const tileX = 721 + idx * 58;
    const tileY = 47;
    const fontSize = lang.code.length >= 4 ? 10.5 : 13;
    stackTilesSvg += `
      <g>
        <rect x="${tileX}" y="${tileY}" width="48" height="55" rx="12" fill="#141518"/>
        <circle cx="${tileX + 38}" cy="${tileY + 10}" r="3" fill="${escapeXml(lang.color)}"/>
        <text x="${tileX + 24}" y="${tileY + 29}" text-anchor="middle" font-family="${fontMono}" font-size="${fontSize}" font-weight="800" fill="#F9FAFB">${escapeXml(lang.code)}</text>
        <text x="${tileX + 24}" y="${tileY + 45}" text-anchor="middle" font-family="${fontSans}" font-size="9.5" font-weight="700" fill="#9CA3AF">${lang.pct ? `${Math.round(lang.pct)}%` : '—'}</text>
      </g>
    `;
  });

  const socials = (config.socials || []).slice(0, 5);
  let socialsSvg = '';
  socials.forEach((item, idx) => {
    const cx = 745 + idx * 58;
    const cy = 181.5;
    socialsSvg += `
      <g>
        <circle cx="${cx}" cy="${cy}" r="20" fill="#FFFFFF" fill-opacity="0.9"/>
        ${renderSocialIcon(item.icon, cx, cy)}
      </g>
    `;
  });

  const avatarContent = data.avatarDataUri
    ? `<image href="${data.avatarDataUri}" x="28" y="28" width="238" height="200" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatarClip)"/>`
    : `
      <g clip-path="url(#avatarClip)">
        <rect x="28" y="28" width="238" height="200" fill="#181A20"/>
        <text x="52" y="84" font-family="${fontMono}" font-size="15" font-weight="700" fill="#A78BFA">main()</text>
        <text x="52" y="106" font-family="${fontMono}" font-size="15" fill="#9CA3AF">{</text>
        <text x="68" y="129" font-family="${fontMono}" font-size="15" fill="#F28B50">for(;;)</text>
        <text x="68" y="152" font-family="${fontMono}" font-size="15" fill="#9CA3AF">{</text>
        <text x="84" y="175" font-family="${fontMono}" font-size="14.5" font-weight="700" fill="#6CE8B5">printf(&quot;+1&quot;);</text>
        <text x="68" y="198" font-family="${fontMono}" font-size="15" fill="#9CA3AF">}</text>
      </g>
    `;

  const ghGreens = ['#21262D', '#0E4429', '#006D32', '#26A641', '#39D353'];
  let heatmapSvg = '';
  data.calendar.weeks.forEach((week, col) => {
    for (let row = 0; row < 7; row++) {
      const day = week[row] || { level: 0 };
      const cx = 74 + col * 11.15;
      const cy = 307 + row * 12;
      heatmapSvg += `<rect x="${cx.toFixed(1)}" y="${cy}" width="8.8" height="8.8" rx="2.2" fill="${ghGreens[day.level] || ghGreens[0]}"/>`;
    }
  });

  const monthLabelsSvg = data.calendar.monthLabels
    .map(
      (m) =>
        `<text x="${(74 + m.col * 11.15).toFixed(1)}" y="297" font-family="${fontSans}" font-size="9.5" font-weight="600" fill="#8B949E">${escapeXml(m.label)}</text>`
    )
    .join('\n    ');

  let featuredGridSvg = '';
  data.featuredRepos.slice(0, 4).forEach((repo, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const mx = 44 + col * 150;
    const my = 478 + row * 91;
    featuredGridSvg += `
      <g>
        <rect x="${mx}" y="${my}" width="140" height="81" rx="14" fill="#181A20"/>
        <text x="${mx + 12}" y="${my + 24}" font-family="${fontSans}" font-size="12" font-weight="700" fill="#F9FAFB">${escapeXml(truncate(repo.name, 16))}</text>
        <text x="${mx + 12}" y="${my + 41}" font-family="${fontSans}" font-size="10" font-weight="500" fill="#9CA3AF">${escapeXml(truncate(repo.description, 20))}</text>
        <circle cx="${mx + 16}" cy="${my + 62}" r="3.8" fill="${escapeXml(repo.languageColor)}"/>
        <text x="${mx + 24}" y="${my + 65.5}" font-family="${fontSans}" font-size="10" font-weight="600" fill="#D1D5DB">${escapeXml(truncate(repo.language, 9))}</text>
        <text x="${mx + 128}" y="${my + 65.5}" text-anchor="end" font-family="${fontSans}" font-size="10" font-weight="700" fill="#FFF066">★ ${formatCompact(repo.stars)}</text>
      </g>
    `;
  });

  const spotlight = data.featuredRepos[0] || {
    name: data.username,
    description: 'Building open-source projects on GitHub.',
    stars: 0,
    forks: 0,
    pushedAt: data.lastPushAt,
    language: 'Code',
    languageColor: '#72E8F8',
  };
  const spotlightLines = wrapText(spotlight.description, 34, 2);

  let activityRowsSvg = '';
  data.recentActivity.slice(0, 4).forEach((ev, idx) => {
    const ry = 516 + idx * 36;
    activityRowsSvg += `
      <g>
        <rect x="720" y="${ry - 16}" width="282" height="28" rx="9" fill="#EBE5DA"/>
        <circle cx="734" cy="${ry - 2}" r="4" fill="${escapeXml(ev.color)}"/>
        <text x="745" y="${ry + 2}" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#1C1917">${escapeXml(truncate(`${ev.action} ${ev.repo}`, 24))}</text>
        <text x="992" y="${ry + 2}" text-anchor="end" font-family="${fontSans}" font-size="10" font-weight="600" fill="#78716C">${escapeXml(formatRelativeTime(ev.at))}</text>
      </g>
    `;
  });

  const barWidth = 282;
  let barCursor = 720;
  let langBarSegments = '';
  const totalPct = data.languages.reduce((sum, l) => sum + l.pct, 0) || 100;
  data.languages.forEach((lang, idx) => {
    const segW = idx === data.languages.length - 1
      ? Math.max(0, 720 + barWidth - barCursor)
      : Math.max(6, Math.round((lang.pct / totalPct) * barWidth));
    langBarSegments += `<rect x="${barCursor}" y="726" width="${segW}" height="12" fill="${escapeXml(lang.color)}"/>`;
    barCursor += segW;
  });

  let langLegendSvg = '';
  data.languages.slice(0, 4).forEach((lang, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const lx = 720 + col * 145;
    const ly = 762 + row * 28;
    const shortLangName = lang.name === 'Jupyter Notebook' ? 'Jupyter' : lang.name;
    langLegendSvg += `
      <g>
        <circle cx="${lx + 5}" cy="${ly - 4}" r="4.5" fill="${escapeXml(lang.color)}"/>
        <text x="${lx + 15}" y="${ly}" font-family="${fontSans}" font-size="11.5" font-weight="600" fill="#E5E7EB">${escapeXml(truncate(shortLangName, 11))}</text>
        <text x="${lx + 132}" y="${ly}" text-anchor="end" font-family="${fontMono}" font-size="11" font-weight="700" fill="#9CA3AF">${lang.pct}%</text>
      </g>
    `;
  });

  const orgText = data.orgs.length ? data.orgs.join(', ') : 'Independent';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1050" height="890" viewBox="0 0 1050 890" role="img" aria-label="${escapeXml(displayName)} GitHub Bento Profile">
  <defs>
    <clipPath id="avatarClip">
      <rect x="28" y="28" width="238" height="200" rx="24"/>
    </clipPath>
    <clipPath id="langBarClip">
      <rect x="720" y="726" width="282" height="12" rx="6"/>
    </clipPath>
    <linearGradient id="avatarScrim" x1="0" y1="0.35" x2="0" y2="1">
      <stop offset="0%" stop-color="#111216" stop-opacity="0"/>
      <stop offset="100%" stop-color="#111216" stop-opacity="0.86"/>
    </linearGradient>
    <radialGradient id="spotlightGlow" cx="0.85" cy="0.2" r="0.75">
      <stop offset="0%" stop-color="#F28B50" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#1B1D24" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <!-- Outer Dark Bento Frame -->
  <rect x="7" y="7" width="1036" height="876" rx="32" fill="#121318" stroke="#262832" stroke-width="1.5"/>

  <!-- ROW 1, COL 1: Avatar Card -->
  <g>
    <rect x="28" y="28" width="238" height="200" rx="24" fill="#1B1D24" stroke="#2A2D38" stroke-width="1"/>
    ${avatarContent}
    <rect x="28" y="28" width="238" height="200" rx="24" fill="url(#avatarScrim)"/>
    <rect x="42" y="42" width="112" height="24" rx="12" fill="#141518" fill-opacity="0.82" stroke="#FFFFFF" stroke-opacity="0.16"/>
    <circle cx="55" cy="54" r="4" fill="#39D353"/>
    <text x="64" y="58" font-family="${fontMono}" font-size="10.5" font-weight="700" fill="#F9FAFB">@${escapeXml(truncate(data.username, 12))}</text>
    <rect x="42" y="190" width="84" height="24" rx="12" fill="#141518" fill-opacity="0.82" stroke="#FFFFFF" stroke-opacity="0.16"/>
    <text x="84" y="206" text-anchor="middle" font-family="${fontSans}" font-size="10.5" font-weight="700" fill="#F9FAFB">${escapeXml(config.avatarBadge)}</text>
    <text x="252" y="206" text-anchor="end" font-family="${fontSans}" font-size="10.5" font-weight="700" fill="#D1D5DB">Since ${data.joinedYear}</text>
  </g>

  <!-- ROW 1, COL 2: Warm Orange Bio Card -->
  <g>
    <rect x="280" y="28" width="406" height="200" rx="24" fill="#F28B50"/>
    <text x="304" y="67" font-family="${fontSans}" font-size="24" font-weight="800" fill="#141518">${escapeXml(displayName)}</text>
    ${renderArrowBadge(654, 59, '#141518')}
    ${bioLines
      .map(
        (line, i) =>
          `<text x="304" y="${96 + i * 20}" font-family="${fontSans}" font-size="13.5" font-weight="500" fill="#1A1B1F">${escapeXml(line)}</text>`
      )
      .join('\n    ')}
    <rect x="304" y="182" width="136" height="28" rx="14" fill="#141518" fill-opacity="0.12"/>
    <text x="372" y="200" text-anchor="middle" font-family="${fontSans}" font-size="11" font-weight="700" fill="#141518">⚡ Hackathon Builder</text>
    <rect x="448" y="182" width="128" height="28" rx="14" fill="#141518" fill-opacity="0.12"/>
    <text x="512" y="200" text-anchor="middle" font-family="${fontSans}" font-size="11" font-weight="700" fill="#141518">📦 ${data.stats.repos} Public Repos</text>
  </g>

  <!-- ROW 1, COL 3A: Mint Green Stack & % Card -->
  <g>
    <rect x="700" y="28" width="322" height="93" rx="20" fill="#6CE8B5"/>
    ${stackTilesSvg}
  </g>

  <!-- ROW 1, COL 3B: Sky Blue Socials Card -->
  <g>
    <rect x="700" y="135" width="322" height="93" rx="20" fill="#6CB4F5"/>
    ${socialsSvg}
  </g>

  <!-- ROW 2, COL 1-8: Full 53-Week Daily Contribution Green Thingy -->
  <g>
    <rect x="28" y="242" width="658" height="206" rx="24" fill="#161B22" stroke="#2B313C" stroke-width="1"/>
    <circle cx="50" cy="266" r="4.5" fill="#39D353"/>
    <text x="62" y="270" font-family="${fontSans}" font-size="11" font-weight="800" letter-spacing="1.1" fill="#E5E7EB">DAILY CONTRIBUTION ACTIVITY</text>
    <rect x="490" y="254" width="176" height="24" rx="12" fill="#0E4429"/>
    <text x="578" y="270" text-anchor="middle" font-family="${fontSans}" font-size="11" font-weight="700" fill="#39D353">${formatCompact(data.stats.contributions)} contributions / yr</text>

    ${monthLabelsSvg}
    <text x="46" y="326" font-family="${fontSans}" font-size="9.5" font-weight="600" fill="#8B949E">Mon</text>
    <text x="46" y="350" font-family="${fontSans}" font-size="9.5" font-weight="600" fill="#8B949E">Wed</text>
    <text x="46" y="374" font-family="${fontSans}" font-size="9.5" font-weight="600" fill="#8B949E">Fri</text>
    ${heatmapSvg}

    <text x="46" y="427" font-family="${fontSans}" font-size="10.5" font-weight="600" fill="#8B949E">Active days: <tspan fill="#E5E7EB" font-weight="700">${data.stats.activeDays}</tspan>  ·  Peak day: <tspan fill="#39D353" font-weight="700">${data.stats.peakDay}</tspan>  ·  7d: <tspan fill="#E5E7EB" font-weight="700">${data.stats.thisWeek}</tspan></text>
    <text x="574" y="427" text-anchor="end" font-family="${fontSans}" font-size="10" font-weight="600" fill="#8B949E">Less</text>
    <rect x="580" y="418.5" width="8.5" height="8.5" rx="2" fill="#21262D"/>
    <rect x="591" y="418.5" width="8.5" height="8.5" rx="2" fill="#0E4429"/>
    <rect x="602" y="418.5" width="8.5" height="8.5" rx="2" fill="#006D32"/>
    <rect x="613" y="418.5" width="8.5" height="8.5" rx="2" fill="#26A641"/>
    <rect x="624" y="418.5" width="8.5" height="8.5" rx="2" fill="#39D353"/>
    <text x="664" y="427" text-anchor="end" font-family="${fontSans}" font-size="10" font-weight="600" fill="#8B949E">More</text>
  </g>

  <!-- ROW 2, COL 9-12: Yellow CTA & Streaks Card -->
  <g>
    <rect x="700" y="242" width="322" height="206" rx="24" fill="#FFF066"/>
    <text x="724" y="278" font-family="${fontSans}" font-size="16" font-weight="800" fill="#141518">${escapeXml(config.ctaHeadline)}</text>
    <text x="724" y="300" font-family="${fontSans}" font-size="15" font-weight="600" fill="#141518" opacity="0.85">${escapeXml(config.ctaSubline)}</text>

    <rect x="724" y="320" width="132" height="58" rx="14" fill="#141518" fill-opacity="0.09"/>
    <text x="736" y="339" font-family="${fontSans}" font-size="9.5" font-weight="800" letter-spacing="0.8" fill="#141518" opacity="0.72">CURRENT STREAK</text>
    <text x="736" y="365" font-family="${fontSans}" font-size="20" font-weight="800" fill="#141518">${data.stats.currentStreak} ${data.stats.currentStreak === 1 ? 'day' : 'days'}</text>

    <rect x="866" y="320" width="132" height="58" rx="14" fill="#141518" fill-opacity="0.09"/>
    <text x="878" y="339" font-family="${fontSans}" font-size="9.5" font-weight="800" letter-spacing="0.8" fill="#141518" opacity="0.72">LONGEST STREAK</text>
    <text x="878" y="365" font-family="${fontSans}" font-size="20" font-weight="800" fill="#141518">${data.stats.longestStreak} ${data.stats.longestStreak === 1 ? 'day' : 'days'}</text>

    <rect x="724" y="396" width="176" height="32" rx="16" fill="none" stroke="#141518" stroke-width="1.3" opacity="0.85"/>
    <text x="812" y="416" text-anchor="middle" font-family="${fontMono}" font-size="11" font-weight="700" fill="#141518">github.com/${escapeXml(truncate(data.username, 12))}</text>
    ${renderArrowBadge(984, 412, '#141518')}
  </g>

  <!-- ROW 3, COL 1: Lavender 2x2 Featured Repositories -->
  <g>
    <rect x="28" y="462" width="322" height="204" rx="24" fill="#D1B3F8"/>
    ${featuredGridSvg}
  </g>

  <!-- ROW 3, COL 2: Dark Spotlight Repository -->
  <g>
    <rect x="364" y="462" width="322" height="204" rx="24" fill="#1B1D24" stroke="#2A2D38" stroke-width="1"/>
    <rect x="364" y="462" width="322" height="204" rx="24" fill="url(#spotlightGlow)"/>
    <circle cx="388" cy="487" r="4.5" fill="#F28B50"/>
    <circle cx="402" cy="487" r="4.5" fill="#FFF066"/>
    <circle cx="416" cy="487" r="4.5" fill="#6CE8B5"/>
    <text x="664" y="491" text-anchor="end" font-family="${fontSans}" font-size="10.5" font-weight="800" letter-spacing="1.1" fill="#F28B50">TOP SPOTLIGHT</text>
    <rect x="384" y="506" width="282" height="140" rx="16" fill="#13151B" stroke="#272A35" stroke-width="1"/>
    <text x="402" y="536" font-family="${fontSans}" font-size="16" font-weight="800" fill="#F9FAFB">${escapeXml(truncate(spotlight.name, 24))}</text>
    ${spotlightLines
      .map(
        (line, i) =>
          `<text x="402" y="${562 + i * 19}" font-family="${fontSans}" font-size="12.5" font-weight="500" fill="#9CA3AF">${escapeXml(line)}</text>`
      )
      .join('\n    ')}
    <circle cx="407" cy="622" r="4.5" fill="${escapeXml(spotlight.languageColor)}"/>
    <text x="417" y="626" font-family="${fontSans}" font-size="11.5" font-weight="600" fill="#E5E7EB">${escapeXml(truncate(spotlight.language, 10))}</text>
    <text x="530" y="626" font-family="${fontSans}" font-size="11" font-weight="600" fill="#7C8293">· ${escapeXml(formatRelativeTime(spotlight.pushedAt))}</text>
    <text x="612" y="626" text-anchor="end" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#FFF066">★ ${formatCompact(spotlight.stars)}</text>
    <text x="650" y="626" text-anchor="end" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#9CA3AF">⑂ ${formatCompact(spotlight.forks)}</text>
  </g>

  <!-- ROW 3, COL 3: Soft Cream Recent Activity Feed -->
  <g>
    <rect x="700" y="462" width="322" height="204" rx="24" fill="#F6F2EA"/>
    <text x="722" y="490" font-family="${fontSans}" font-size="10.5" font-weight="800" letter-spacing="1.1" fill="#57534E">RECENT ACTIVITY</text>
    <rect x="918" y="474" width="84" height="22" rx="11" fill="#E7E0D4"/>
    <text x="960" y="489" text-anchor="middle" font-family="${fontSans}" font-size="10" font-weight="700" fill="#44403C">Live Feed</text>
    ${activityRowsSvg}
  </g>

  <!-- ROW 4, COL 1: Electric Cyan 3x2 GitHub Telemetry -->
  <g>
    <rect x="28" y="680" width="406" height="182" rx="24" fill="#72E8F8"/>
    ${renderArrowBadge(402, 712, '#141518')}

    <text x="56" y="718" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#141518" opacity="0.78">Total Stars</text>
    <text x="56" y="748" font-family="${fontSans}" font-size="26" font-weight="800" fill="#141518">${formatCompact(data.stats.stars)}</text>

    <text x="180" y="718" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#141518" opacity="0.78">Contributions</text>
    <text x="180" y="748" font-family="${fontSans}" font-size="26" font-weight="800" fill="#141518">${formatCompact(data.stats.contributions)}</text>

    <text x="304" y="718" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#141518" opacity="0.78">Public Repos</text>
    <text x="304" y="748" font-family="${fontSans}" font-size="26" font-weight="800" fill="#141518">${formatCompact(data.stats.repos)}</text>

    <text x="56" y="798" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#141518" opacity="0.78">Total Forks</text>
    <text x="56" y="828" font-family="${fontSans}" font-size="26" font-weight="800" fill="#141518">${formatCompact(data.stats.forks)}</text>

    <text x="180" y="798" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#141518" opacity="0.78">Active Days</text>
    <text x="180" y="828" font-family="${fontSans}" font-size="26" font-weight="800" fill="#141518">${formatCompact(data.stats.activeDays)}</text>

    <text x="304" y="798" font-family="${fontSans}" font-size="11.5" font-weight="700" fill="#141518" opacity="0.78">Followers</text>
    <text x="304" y="828" font-family="${fontSans}" font-size="26" font-weight="800" fill="#141518">${formatCompact(data.stats.followers)}</text>
  </g>

  <!-- ROW 4, COL 2: Pure White Moon Toggle & Coding Mode -->
  <g>
    <rect x="448" y="680" width="238" height="182" rx="24" fill="#FFFFFF"/>
    <rect x="511" y="726" width="112" height="54" rx="27" fill="#1C1E26"/>
    <circle cx="532" cy="744" r="1.6" fill="#9CA3AF" opacity="0.75"/>
    <circle cx="546" cy="758" r="1.2" fill="#9CA3AF" opacity="0.55"/>
    <circle cx="535" cy="765" r="1.4" fill="#9CA3AF" opacity="0.65"/>
    <circle cx="555" cy="740" r="1.3" fill="#9CA3AF" opacity="0.65"/>
    <circle cx="594" cy="753" r="19" fill="#FFFFFF"/>
    <circle cx="587" cy="750" r="15" fill="#1C1E26"/>
    <text x="567" y="810" text-anchor="middle" font-family="${fontSans}" font-size="10.5" font-weight="800" letter-spacing="1.4" fill="#374151">${escapeXml(config.statusLabel)}</text>
    <text x="567" y="832" text-anchor="middle" font-family="${fontSans}" font-size="11" font-weight="600" fill="#6B7280">Last push: ${escapeXml(formatRelativeTime(data.lastPushAt))}</text>
  </g>

  <!-- ROW 4, COL 3: Dark Language Mix & Profile Meta -->
  <g>
    <rect x="700" y="680" width="322" height="182" rx="24" fill="#1B1D24" stroke="#2A2D38" stroke-width="1"/>
    <text x="720" y="709" font-family="${fontSans}" font-size="10.5" font-weight="800" letter-spacing="1.1" fill="#9CA3AF">LANGUAGE MIX</text>
    <text x="1002" y="709" text-anchor="end" font-family="${fontSans}" font-size="10.5" font-weight="700" fill="#6CE8B5">${data.languages.length} top langs</text>
    <g clip-path="url(#langBarClip)">
      ${langBarSegments}
    </g>
    ${langLegendSvg}
    <line x1="720" y1="816" x2="1002" y2="816" stroke="#2A2D38" stroke-width="1"/>
    <text x="720" y="840" font-family="${fontSans}" font-size="11" font-weight="600" fill="#9CA3AF">Following: <tspan fill="#F9FAFB" font-weight="700">${data.stats.following}</tspan>  ·  Gists: <tspan fill="#F9FAFB" font-weight="700">${data.stats.gists}</tspan></text>
    <text x="1002" y="840" text-anchor="end" font-family="${fontSans}" font-size="11" font-weight="600" fill="#9CA3AF">Org: <tspan fill="#FFF066" font-weight="700">${escapeXml(truncate(orgText, 12))}</tspan></text>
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
