/**
 * Seed script — populates the database with example routes and stats.
 *
 * Run once after deployment:
 *   node seed.js
 *
 * Replace these routes and numbers with your real ones.
 * After seeding, use the API endpoints or a DB GUI (like TablePlus / pgAdmin)
 * to keep the data up to date.
 */

require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('railway') || process.env.DATABASE_URL?.includes('render')
    ? { rejectUnauthorized: false }
    : false
});

// ── Edit this section with your real routes ────────────────────────────────

const CURRENT_FY = '2025-26'; // update each year
const DEFAULT_GP_TARGET = 45.0;

const routes = [
  {
    name: 'Scotland Highlands',
    aliases: ['Highland Explorer', 'Scottish Highlands', 'Scotland Highlands Tour'],
    country: 'UK', region: 'Scotland',
    stats: { booking_count: 25, avg_gp_pct: 41.8, target_gp_pct: 45.0, total_revenue: 82000 },
    notes: [
      { content: 'Caledonian Hotel Inverness: rate up 12% from June — explore alternatives now to protect margin.', level: 'warning' },
      { content: 'Glencoe & Lochaber Area Visitor Levy now applies — ensure it\'s priced in.', level: 'info' }
    ]
  },
  {
    name: 'Irish Explorer',
    aliases: ['Ireland Explorer', 'Wild Atlantic Way', 'Ireland Ring Tour'],
    country: 'Ireland', region: 'West Coast',
    stats: { booking_count: 18, avg_gp_pct: 43.1, target_gp_pct: 45.0, total_revenue: 61200 },
    notes: [
      { content: 'Slightly below target — room to improve with ferry package upgrades.', level: 'info' }
    ]
  },
  {
    name: 'Norwegian Fjords',
    aliases: ['Norway Fjords', 'Fjord Explorer', 'Norway Self Drive'],
    country: 'Norway', region: 'Western Norway',
    stats: { booking_count: 12, avg_gp_pct: 47.2, target_gp_pct: 45.0, total_revenue: 52800 },
    notes: [
      { content: 'Strong performer — above target. New Hardangerfjord accommodation option from April offers better rack rate.', level: 'info' }
    ]
  },
  {
    name: 'Iceland Ring Road',
    aliases: ['Iceland Circumnavigation', 'Ring Road Iceland', 'Iceland Explorer'],
    country: 'Iceland', region: 'Nationwide',
    stats: { booking_count: 9, avg_gp_pct: 38.5, target_gp_pct: 45.0, total_revenue: 40500 },
    notes: [
      { content: 'GP is 6.5pp below target — highest shortfall on the route portfolio.', level: 'urgent' },
      { content: 'Car hire costs have risen significantly. Consider renegotiating with Hertz Iceland or switching supplier.', level: 'warning' },
      { content: 'FY booking volume is low (9). Review pricing model before more bookings come in.', level: 'warning' }
    ]
  },
  {
    name: 'Amalfi & Campania',
    aliases: ['Amalfi Coast', 'Southern Italy', 'Campania Explorer', 'Amalfi Drive'],
    country: 'Italy', region: 'Campania',
    stats: { booking_count: 31, avg_gp_pct: 44.6, target_gp_pct: 45.0, total_revenue: 129200 },
    notes: [
      { content: 'Very close to target. Best volume route FY to date.', level: 'info' }
    ]
  },
  {
    name: 'Dolomites & Lake Garda',
    aliases: ['Italian Dolomites', 'Dolomites Tour', 'Lake Garda Explorer'],
    country: 'Italy', region: 'Northern Italy',
    stats: { booking_count: 14, avg_gp_pct: 46.1, target_gp_pct: 45.0, total_revenue: 63000 },
    notes: []
  },
  {
    name: 'Portuguese Coast',
    aliases: ['Portugal Explorer', 'Algarve & Lisbon', 'Portugal Self Drive'],
    country: 'Portugal', region: 'Nationwide',
    stats: { booking_count: 22, avg_gp_pct: 42.3, target_gp_pct: 45.0, total_revenue: 74800 },
    notes: [
      { content: 'Below target. Lisbon accommodation costs have risen — review hotel selections for Q3 departures.', level: 'warning' }
    ]
  }
];

// Team-specific context (optional)
const teamContexts = [
  { team: 'US Sales', route: 'Iceland Ring Road',    message: 'US demand for Iceland is high — prioritise fixing margin before increasing volume. Focus on premium add-ons (Northern Lights tours, Blue Lagoon) to lift GP.' },
  { team: 'US Sales', route: 'Norwegian Fjords',     message: 'Strong US interest. Above-target margin. Good to actively sell — consider upselling glacier hike packages.' },
  { team: 'UK Ops',   route: 'Scotland Highlands',   message: 'UK team focus: negotiate Inverness accommodation alternatives before June rate increase. Target 43%+ GP by Q3.' },
  { team: 'UK Ops',   route: 'Irish Explorer',       message: 'Review ferry package pricing — upgrading to premium cabin tier adds ~£120/party and roughly 1.5pp GP improvement.' }
];

// ── Seed functions ─────────────────────────────────────────────────────────

async function seed() {
  console.log('Seeding database…\n');

  for (const route of routes) {
    // Upsert route
    const { rows } = await pool.query(`
      INSERT INTO routes (name, aliases, country, region)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (name) DO UPDATE SET
        aliases = EXCLUDED.aliases,
        country = EXCLUDED.country,
        region  = EXCLUDED.region
      RETURNING id
    `, [route.name, route.aliases, route.country, route.region]);

    const routeId = rows[0].id;

    // Upsert stats
    if (route.stats) {
      await pool.query(`
        INSERT INTO route_stats (route_id, fy, booking_count, avg_gp_pct, target_gp_pct, total_revenue)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (route_id, fy) DO UPDATE SET
          booking_count  = EXCLUDED.booking_count,
          avg_gp_pct     = EXCLUDED.avg_gp_pct,
          target_gp_pct  = EXCLUDED.target_gp_pct,
          total_revenue  = EXCLUDED.total_revenue,
          updated_at     = NOW()
      `, [routeId, CURRENT_FY, route.stats.booking_count, route.stats.avg_gp_pct, route.stats.target_gp_pct, route.stats.total_revenue]);
    }

    // Delete existing notes and re-insert (so seed is idempotent)
    await pool.query('DELETE FROM route_notes WHERE route_id = $1', [routeId]);
    for (const note of (route.notes || [])) {
      await pool.query(
        'INSERT INTO route_notes (route_id, content, alert_level) VALUES ($1, $2, $3)',
        [routeId, note.content, note.level || 'info']
      );
    }

    console.log(`✓ ${route.name} (id: ${routeId})`);
  }

  // Team contexts
  console.log('\nSeeding team contexts…');
  for (const ctx of teamContexts) {
    const { rows } = await pool.query('SELECT id FROM routes WHERE name = $1', [ctx.route]);
    if (!rows.length) { console.warn(`  Route not found: ${ctx.route}`); continue; }
    const routeId = rows[0].id;
    await pool.query(`
      INSERT INTO team_context (team, route_id, message)
      VALUES ($1, $2, $3)
      ON CONFLICT (team, route_id) DO UPDATE SET message = EXCLUDED.message, updated_at = NOW()
    `, [ctx.team, routeId, ctx.message]);
    console.log(`  ✓ ${ctx.team} / ${ctx.route}`);
  }

  console.log('\nSeed complete.');
}

seed()
  .catch(err => { console.error('Seed failed:', err); process.exit(1); })
  .finally(() => pool.end());
