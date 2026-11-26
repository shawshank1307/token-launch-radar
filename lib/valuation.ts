// Empirical peer-calibrated valuation model and concrete farm-plan builder for token-radar-01.
// Derives category MCAP/TVL benchmarks exclusively from live-token peers in snapshot.json.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConfig {
  growth_weight: number;
  multichain_boost: number;
  maturity_floor: number;
  maturity_span: number;
  maturity_cap_days: number;
  unknown_age_days: number;
  min_multiple: number;
  max_multiple: number;
  prior_weight: number;
}

export const DEFAULT_CONFIG: ModelConfig = {
  growth_weight: 0.55,
  multichain_boost: 0.045,
  maturity_floor: 0.65,
  maturity_span: 0.35,
  maturity_cap_days: 1095,
  unknown_age_days: 365,
  min_multiple: 0.12,
  max_multiple: 1.85,
  prior_weight: 3,
};

export interface PeerStat {
  category: string;
  peer_count: number;
  raw_median: number;
  blended_multiple: number;
  top_peers: Array<{ slug: string; name: string; tvl_usd: number; mcap_usd: number; ratio: number }>;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  watchlist: boolean;
  age_days: number | null;
  peer_multiple: number;
  momentum_mult: number;
  maturity_mult: number;
  chain_mult: number;
  implied_value_usd: number;
  band_low_usd: number;
  band_high_usd: number;
  opportunity_score: number;
  farm_steps: string[];
}

export interface LiveBenchmark {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  mcap_tvl_ratio: number;
}

export interface RadarPayload {
  as_of: string;
  source: string;
  floor_usd: number;
  model_name: string;
  config: ModelConfig;
  global_median_multiple: number;
  watchlist_count: number;
  early_count: number;
  live_count: number;
  peers: Record<string, PeerStat>;
  rows: Array<{
    rank: number;
    slug: string;
    name: string;
    category: string;
    chains: string[];
    tvl_usd: number;
    change_7d: number | null;
    listed_at: string | null;
    age_days: number | null;
    watchlist: boolean;
    peer_multiple: number;
    momentum_mult: number;
    maturity_mult: number;
    chain_mult: number;
    implied_value_usd: number;
    band_low_usd: number;
    band_high_usd: number;
    opportunity_score: number;
    farm_steps: string[];
  }>;
  live: LiveBenchmark[];
}

const DAY_MS = 86_400_000;
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EARLY_LIMIT = 200;

export function parseSnapshot(rawText: string): Snapshot {
  const data = JSON.parse(rawText) as Record<string, unknown>;
  if (!data || typeof data !== 'object' || !Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error('Invalid snapshot.json structure');
  }
  const protocols: SnapshotProtocol[] = (data.protocols as Array<Record<string, unknown>>).map((p) => ({
    slug: String(p.slug ?? ''),
    name: String(p.name ?? ''),
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: Number(p.tvl_usd ?? 0),
    change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
    mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
  }));
  return {
    as_of: String(data.as_of ?? ''),
    source: String(data.source ?? ''),
    floor_usd: Number(data.floor_usd ?? 50_000_000),
    protocols,
    watchlist: (data.watchlist as unknown[]).map((s) => String(s)),
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0.25;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) * 0.5;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function computeAgeDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const t1 = Date.parse(`${asOf}T00:00:00Z`);
  const t2 = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
  return Math.max(0, Math.floor((t1 - t2) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isEarlyCandidate(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSION_SUFFIX.test(p.name);
}

function buildPeerStats(protocols: SnapshotProtocol[], cfg: ModelConfig): {
  globalMedian: number;
  peers: Record<string, PeerStat>;
} {
  const allRatios: number[] = [];
  const byCategory = new Map<string, Array<{ slug: string; name: string; tvl_usd: number; mcap_usd: number; ratio: number }>>();

  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0 || p.category === 'CEX') continue;
    const ratio = clamp(p.mcap_usd / p.tvl_usd, cfg.min_multiple, cfg.max_multiple * 2);
    allRatios.push(ratio);
    const cat = p.category ?? 'Uncategorized';
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat)!.push({
      slug: p.slug,
      name: p.name,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      ratio: round4(p.mcap_usd / p.tvl_usd),
    });
  }

  const globalMedian = clamp(median(allRatios), cfg.min_multiple, cfg.max_multiple);
  const peers: Record<string, PeerStat> = {};

  for (const [cat, list] of byCategory) {
    const rawMed = median(list.map((x) => x.ratio));
    const n = list.length;
    const shrunk = (n * rawMed + cfg.prior_weight * globalMedian) / (n + cfg.prior_weight);
    const blended = clamp(shrunk, cfg.min_multiple, cfg.max_multiple);
    list.sort((a, b) => b.mcap_usd - a.mcap_usd);
    peers[cat] = {
      category: cat,
      peer_count: n,
      raw_median: round4(rawMed),
      blended_multiple: round4(blended),
      top_peers: list.slice(0, 3),
    };
  }

  return { globalMedian: round4(globalMedian), peers };
}

function buildFarmSteps(p: SnapshotProtocol, ageDays: number | null, impliedUsd: number): string[] {
  const chain = p.chains[0] ?? 'its primary network';
  const secondaryChain = p.chains[1] ?? null;
  const cat = (p.category ?? 'DeFi').toLowerCase();
  const cap = p.tvl_usd >= 1_000_000_000 ? 250 : p.tvl_usd >= 100_000_000 ? 150 : 75;
  const holdDays = ageDays !== null && ageDays < 180 ? 60 : 45;
  const gasNote = chain === 'Ethereum' ? '$8–$14 gas' : '$1–$3 gas';

  let coreAction = `Deposit $${cap} of USDC or blue-chip collateral into ${p.name}'s primary pool on ${chain} and mint a tracked receipt position.`;
  if (cat.includes('curator') || cat.includes('allocator') || cat.includes('yield')) {
    coreAction = `Deposit $${cap} of USDC into a flagship ${p.name} vault on ${chain} and hold the vault share token without unwrapping.`;
  } else if (cat.includes('dex') || cat.includes('derivative') || cat.includes('perpetual')) {
    coreAction = `Provide $${cap} to ${p.name}'s deepest liquidity pool or execute weekly volume trades on ${chain}.`;
  } else if (cat.includes('lend') || cat.includes('cdp') || cat.includes('collateral')) {
    coreAction = `Supply $${cap} of stable collateral on ${p.name} (${chain}) and maintain a low-LTV borrow or receipt balance.`;
  } else if (cat.includes('rwa')) {
    coreAction = `Mint and hold $${cap} of ${p.name}'s yield-bearing RWA instrument on ${chain} directly from an eligible self-custody wallet.`;
  }

  const cadenceAction = secondaryChain
    ? `Repeat one organic rebalance or interaction every 7 days across ${chain} and ${secondaryChain} to build multi-chain activity.`
    : `Complete one organic deposit, swap, or governance check every 7 days on ${chain} to avoid single-tx sybil filters.`;

  const tierLabel = impliedUsd >= 250_000_000 ? 'high-value Tier-1 target' : 'mid-cap radar target';

  return [
    `Isolate a dedicated self-custody wallet funded on ${chain} with $${cap + 25} so farming balances stay auditable. Cost: ${gasNote}. Time: 5 min.`,
    `${coreAction} Cost: $${cap} capital + ${gasNote}. Time: 15 min.`,
    `${cadenceAction} Cost: $1–$4 weekly gas. Time: 10 min/week.`,
    `Maintain the position continuously for ${holdDays}+ days across multiple epoch snapshots as a ${tierLabel}. Cost: $${cap} locked capital. Time: ${holdDays} days.`,
    `Track points or leaderboard accrual only on ${p.name}'s verified app domain and bookmark the claim portal before any TGE announcement. Cost: $0 fee. Time: 5 min/week.`,
    `Record wallet address, tx hashes, and entry/exit timestamps in a local log before unwinding after snapshot confirmation. Cost: $0 fee. Time: 5 min.`,
  ];
}

export function buildTokenRadar(snapshot: Snapshot, cfg: ModelConfig = DEFAULT_CONFIG): {
  board: BoardRow[];
  radar: RadarPayload;
} {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlistSet = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();

  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p) chosen.set(slug, p);
  }

  const earlyList = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isEarlyCandidate(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug))
    .slice(0, EARLY_LIMIT);

  for (const p of earlyList) {
    chosen.set(p.slug, p);
  }

  const { globalMedian, peers } = buildPeerStats(snapshot.protocols, cfg);

  const scored = [...chosen.values()].map((p) => {
    const ageDays = computeAgeDays(snapshot.as_of, p.listed_at);
    const cat = p.category ?? 'Uncategorized';
    const peerStat = peers[cat];
    const peerMultiple = peerStat ? peerStat.blended_multiple : globalMedian;

    const rawGrowth = p.change_7d ?? 0;
    const boundedGrowth = clamp(rawGrowth, -45, 120);
    const momentumMult = 1 + (boundedGrowth / 100) * cfg.growth_weight;

    const effectiveAge = ageDays ?? cfg.unknown_age_days;
    const maturityMult =
      cfg.maturity_floor +
      (clamp(effectiveAge, 0, cfg.maturity_cap_days) / cfg.maturity_cap_days) * cfg.maturity_span;

    const chainMult = 1 + Math.min(Math.max(p.chains.length - 1, 0), 8) * cfg.multichain_boost;

    const implied = Math.max(
      1,
      Math.round(p.tvl_usd * peerMultiple * momentumMult * maturityMult * chainMult)
    );
    const bandLow = Math.max(1, Math.round(implied * 0.65));
    const bandHigh = Math.max(bandLow + 1, Math.round(implied * 1.45));

    const oppScore = Math.round(
      clamp(
        (Math.log10(Math.max(1_000_000, implied)) - 6) * 18 +
          clamp(rawGrowth, -20, 60) * 0.35 +
          Math.min(p.chains.length, 6) * 2.5,
        15,
        99
      )
    );

    return {
      p,
      isWatchlist: watchlistSet.has(p.slug),
      ageDays,
      peerMultiple,
      momentumMult: round4(momentumMult),
      maturityMult: round4(maturityMult),
      chainMult: round4(chainMult),
      implied,
      bandLow,
      bandHigh,
      oppScore,
    };
  });

  scored.sort((a, b) => b.implied - a.implied || a.p.slug.localeCompare(b.p.slug));

  const board: BoardRow[] = scored.map((item, idx) => ({
    rank: idx + 1,
    slug: item.p.slug,
    name: item.p.name,
    category: item.p.category,
    chains: item.p.chains,
    tvl_usd: item.p.tvl_usd,
    change_7d: item.p.change_7d,
    mcap_usd: item.p.mcap_usd,
    listed_at: item.p.listed_at,
    gecko_id: item.p.gecko_id,
    symbol: item.p.symbol,
    watchlist: item.isWatchlist,
    age_days: item.ageDays,
    peer_multiple: item.peerMultiple,
    momentum_mult: item.momentumMult,
    maturity_mult: item.maturityMult,
    chain_mult: item.chainMult,
    implied_value_usd: item.implied,
    band_low_usd: item.bandLow,
    band_high_usd: item.bandHigh,
    opportunity_score: item.oppScore,
    farm_steps: buildFarmSteps(item.p, item.ageDays, item.implied),
  }));

  const live: LiveBenchmark[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 40)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
      change_7d: p.change_7d,
      mcap_tvl_ratio: p.tvl_usd > 0 ? round4((p.mcap_usd ?? 0) / p.tvl_usd) : 0,
    }));

  const radar: RadarPayload = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_name: 'Peer-Calibrated TVL × Momentum × Maturity × Chain Breadth (v2)',
    config: cfg,
    global_median_multiple: globalMedian,
    watchlist_count: board.filter((r) => r.watchlist).length,
    early_count: board.filter((r) => !r.watchlist).length,
    live_count: live.length,
    peers,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category ?? 'Uncategorized',
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      watchlist: r.watchlist,
      peer_multiple: r.peer_multiple,
      momentum_mult: r.momentum_mult,
      maturity_mult: r.maturity_mult,
      chain_mult: r.chain_mult,
      implied_value_usd: r.implied_value_usd,
      band_low_usd: r.band_low_usd,
      band_high_usd: r.band_high_usd,
      opportunity_score: r.opportunity_score,
      farm_steps: r.farm_steps,
    })),
    live,
  };

  return { board, radar };
}

export function validateBoard(board: BoardRow[], snapshot: Snapshot): void {
  const slugs = new Set(board.map((r) => r.slug));
  for (const w of snapshot.watchlist) {
    if (!slugs.has(w)) throw new Error(`Missing watchlist protocol: ${w}`);
  }
  if (board.length < 100) throw new Error(`Board too small: ${board.length}`);
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) throw new Error(`Invalid rank at index ${i}: ${r.rank}`);
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) {
      throw new Error(`Order violation at rank ${r.rank}`);
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      throw new Error(`Invalid farm_steps length for ${r.slug}`);
    }
  }
}
