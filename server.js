/**
 * CRM Insight Helper — Backend API
 *
 * A lightweight Express server that:
 *  1. Receives page content from the Chrome extension
 *  2. Identifies which route/entity the page relates to
 *  3. Queries the database for relevant stats
 *  4. Returns structured JSON for the sidebar to display
 *
 * Deploy to Railway: push this folder to GitHub, connect Railway,
 * add DATABASE_URL and API_KEY as environment variables, done.
 */

require('dotenv').config();

const express = require('express');
const cors    = require('cors');
const { Pool } = require('pg');

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('railway') || process.env.DATABASE_URL?.includes('render')
    ? { rejectUnauthorized: false }
    : false
});

const API_KEY       = process.env.API_KEY;
const PORT          = parseInt(process.env.PORT || '3000', 10);
const FY_START_MONTH = parseInt(process.env.FY_START_MONTH || '4', 10);

// ── Middleware ─────────────────────────────────────────────────────────────

app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Simple API key auth — skip if no API_KEY is configured (dev mode)
app.use((req, res, next) => {
  if (req.path === '/api/health') return next(); // health check is always open
  if (!API_KEY) return next(); // no key set = open (dev mode)
  const provided = req.headers['x-api-key'];
  if (!provided || provided !== API_KEY) {
    return res.status(401).json({ error: 'Invalid or missing API key.' });
  }
  next();
});

// ── DB schema init ─────────────────────────────────────────────────────────

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS routes (
      id        SERIAL PRIMARY KEY,
      name      TEXT NOT NULL UNIQUE,
      aliases   TEXT[],          -- alternative names to match against
      country   TEXT,
      region    TEXT,
      active    BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE IF NOT EXISTS route_stats (
      id            SERIAL PRIMARY KEY,
      route_id      INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
      fy            TEXT NOT NULL,   -- e.g. '2025-26'
      booking_count INTEGER NOT NULL DEFAULT 0,
      avg_gp_pct    NUMERIC(5,2),
      target_gp_pct NUMERIC(5,2),
      total_revenue NUMERIC(12,2),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(route_id, fy)
    );

    CREATE TABLE IF NOT EXISTS route_notes (
      id           SERIAL PRIMARY KEY,
      route_id     INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
      content      TEXT NOT NULL,
      alert_level  TEXT NOT NULL DEFAULT 'info',   -- 'info' | 'warning' | 'urgent'
      team         TEXT,                           -- null = all teams, else team name
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS team_context (
      id           SERIAL PRIMARY KEY,
      team         TEXT NOT NULL,
      route_id     INTEGER REFERENCES routes(id) ON DELETE CASCADE,
      message      TEXT NOT NULL,         -- shown in the "Your team's focus" card
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(team, route_id)
    );
  `);

  console.log('Database schema ready.');
}

// ── Route identifier ───────────────────────────────────────────────────────
// Loads all routes + aliases and finds the best match in the page text.
// Longer match = more specific = wins (so "Scotland Highlands" beats "Scotland").

let routeCache = null;
let routeCacheExpiry = 0;
const CACHE_TTL_MS = 60_000; // refresh route list every 60 seconds

async function getRoutes() {
  const now = Date.now();
  if (routeCache && now < routeCacheExpiry) return routeCache;

  const { rows } = await pool.query(
    'SELECT id, name, aliases FROM routes WHERE active = true ORDER BY length(name) DESC'
  );
  routeCache = rows;
  routeCacheExpiry = now + CACHE_TTL_MS;
  return rows;
}

async function identifyRoute(text) {
  const lower = text.toLowerCase();
  const routes = await getRoutes();

  let bestMatch = null;
  let bestScore = 0;

  for (const route of routes) {
    const candidates = [route.name, ...(route.aliases || [])];
    for (const candidate of candidates) {
      const cl = candidate.toLowerCase();
      if (lower.includes(cl)) {
        const score = candidate.length;
        if (score > bestScore) {
          bestScore = score;
          bestMatch = route;
        }
      }
    }
  }

  return bestMatch;
}

// ── FY helper ──────────────────────────────────────────────────────────────

function currentFY() {
  const now   = new Date();
  const year  = now.getFullYear();
  const month = now.getMonth() + 1; // 1-12
  if (month >= FY_START_MONTH) {
    return `${year}-${String(year + 1).slice(2)}`;
  }
  return `${year - 1}-${String(year).slice(2)}`;
}

// ── API routes ─────────────────────────────────────────────────────────────

// Health check — used by the extension's "Test Connection" button
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Main analyse endpoint
app.post('/api/analyse', async (req, res) => {
  const { pageText, pageTitle, pageUrl, team } = req.body;

  if (!pageText) {
    return res.status(400).json({ error: 'pageText is required' });
  }

  try {
    // Combine title and body for matching — the route name is often in the title
    const searchText = `${pageTitle || ''} ${pageText}`;
    const route = await identifyRoute(searchText);

    if (!route) {
      return res.json({
        matched: false,
        message: 'No route recognised on this page.'
      });
    }

    const fy = currentFY();

    // Load stats and notes in parallel
    const [statsRes, notesRes, teamCtxRes] = await Promise.all([
      pool.query(
        'SELECT * FROM route_stats WHERE route_id = $1 AND fy = $2',
        [route.id, fy]
      ),
      pool.query(
        `SELECT content, alert_level
         FROM route_notes
         WHERE route_id = $1
           AND (team IS NULL OR team = $2)
         ORDER BY
           CASE alert_level WHEN 'urgent' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
           created_at DESC
         LIMIT 6`,
        [route.id, team || '']
      ),
      team
        ? pool.query(
            'SELECT message FROM team_context WHERE team = $1 AND (route_id = $2 OR route_id IS NULL) ORDER BY route_id DESC NULLS LAST LIMIT 1',
            [team, route.id]
          )
        : Promise.resolve({ rows: [] })
    ]);

    const stat = statsRes.rows[0] || null;

    const responsePayload = {
      matched: true,
      route: {
        id:   route.id,
        name: route.name
      },
      stats: stat ? {
        fy:            stat.fy,
        bookingCount:  stat.booking_count,
        avgGpPct:      parseFloat(stat.avg_gp_pct),
        targetGpPct:   parseFloat(stat.target_gp_pct),
        gpGap:         parseFloat(stat.avg_gp_pct) - parseFloat(stat.target_gp_pct),
        totalRevenue:  stat.total_revenue ? parseFloat(stat.total_revenue) : null
      } : null,
      notes: notesRes.rows.map(n => ({
        content: n.content,
        level:   n.alert_level
      })),
      teamContext: teamCtxRes.rows[0]?.message || null
    };

    res.json(responsePayload);

  } catch (err) {
    console.error('Analyse error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── Admin endpoints (for updating data without a DB UI) ────────────────────
// These all require the API key (already handled by middleware).

// List all routes
app.get('/api/routes', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM routes ORDER BY name');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upsert route stats (call this whenever your numbers update)
app.post('/api/routes/:routeId/stats', async (req, res) => {
  const { routeId } = req.params;
  const { fy, booking_count, avg_gp_pct, target_gp_pct, total_revenue } = req.body;

  try {
    await pool.query(`
      INSERT INTO route_stats (route_id, fy, booking_count, avg_gp_pct, target_gp_pct, total_revenue, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, NOW())
      ON CONFLICT (route_id, fy) DO UPDATE SET
        booking_count  = EXCLUDED.booking_count,
        avg_gp_pct     = EXCLUDED.avg_gp_pct,
        target_gp_pct  = EXCLUDED.target_gp_pct,
        total_revenue  = EXCLUDED.total_revenue,
        updated_at     = NOW()
    `, [routeId, fy, booking_count, avg_gp_pct, target_gp_pct, total_revenue]);

    routeCache = null; // bust cache
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add a note to a route
app.post('/api/routes/:routeId/notes', async (req, res) => {
  const { routeId } = req.params;
  const { content, alert_level, team } = req.body;
  try {
    await pool.query(
      'INSERT INTO route_notes (route_id, content, alert_level, team) VALUES ($1, $2, $3, $4)',
      [routeId, content, alert_level || 'info', team || null]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Start ──────────────────────────────────────────────────────────────────

initDB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`CRM Insight Helper API running on port ${PORT}`);
      console.log(`FY starts in month ${FY_START_MONTH} — current FY: ${currentFY()}`);
      if (!API_KEY) console.warn('Warning: No API_KEY set — server is open to all requests.');
    });
  })
  .catch(err => {
    console.error('Failed to start:', err);
    process.exit(1);
  });
