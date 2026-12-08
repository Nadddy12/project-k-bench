import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REAL_DOCS_DIR = path.resolve(__dirname, './real-docs');

export interface HaystackNeedles {
  topProjectUuid: string;
  topWarehouseCapEur: string;
  staleFeeEur: string;
  staleOwner: string;
  updatedFeeEur: string;
  updatedOwner: string;
  bottomCovenantPct: string;
  bottomSignatoryTitle: string;
}

const CITIES = [
  'Lyon', 'Marseille', 'Rotterdam', 'Antwerp', 'Hamburg', 'Milan',
  'Valencia', 'Lille', 'Strasbourg', 'Bordeaux', 'Toulouse', 'Nantes',
  'Munich', 'Zurich', 'Brussels', 'Genoa', 'Bilbao', 'Turin',
];

const VENDORS = [
  'NordicCold Freight', 'MedPort Logistics', 'RheinRail Cargo', 'AlpenPack GmbH',
  'IberiaTherm SA', 'Benelux Express', 'Helios Sensors', 'Valois Packaging',
  'Solstice Warehousing', 'Vanguard Fleet', 'DeltaLine Maritime', 'Ceres ColdChain',
];

const DEPARTMENTS = [
  'Customs Operations', 'Warehouse Telemetry', 'Fleet Maintenance', 'Supplier QA',
  'Regional Dispatch', 'Cold-Chain Compliance', 'Inventory Control', 'Freight Audit',
];

/** Deterministic PRNG (Mulberry32) so every model gets the exact same non-repeating haystack. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createHaystackNeedles(seed: number): HaystackNeedles {
  const rand = mulberry32(seed ^ 0x5f3759df);
  const people = ['Amina Haddad', 'Lucas Meyer', 'Nora Benali', 'Elias Laurent', 'Maya Rossi'];
  const titles = [
    'VP of Treasury Compliance',
    'Director of Financial Controls',
    'Head of Treasury Operations',
    'Senior Finance Controller',
  ];
  const rawUuid = Array.from({ length: 32 }, () =>
    Math.floor(rand() * 16).toString(16),
  ).join('');
  const staleOwnerIndex = Math.floor(rand() * people.length);
  const updatedOwnerIndex = (staleOwnerIndex + 1 + Math.floor(rand() * (people.length - 1))) % people.length;
  const staleFee = 180 + Math.floor(rand() * 220);

  return {
    topProjectUuid: `${rawUuid.slice(0, 8)}-${rawUuid.slice(8, 12)}-4${rawUuid.slice(13, 16)}-${(8 + Math.floor(rand() * 4)).toString(16)}${rawUuid.slice(17, 20)}-${rawUuid.slice(20, 32)}`,
    topWarehouseCapEur: String(32000 + Math.floor(rand() * 57000)),
    staleFeeEur: String(staleFee),
    staleOwner: people[staleOwnerIndex]!,
    updatedFeeEur: String(staleFee + 50 + Math.floor(rand() * 250)),
    updatedOwner: people[updatedOwnerIndex]!,
    bottomCovenantPct: (12 + rand() * 18).toFixed(1),
    bottomSignatoryTitle: titles[Math.floor(rand() * titles.length)]!,
  };
}

function generateUniqueOperationalDossier(idx: number, rand: () => number): string {
  const city = CITIES[idx % CITIES.length]!;
  const vendor = VENDORS[(idx * 3 + Math.floor(rand() * 5)) % VENDORS.length]!;
  const dept = DEPARTMENTS[(idx * 2 + Math.floor(rand() * 4)) % DEPARTMENTS.length]!;
  const month = String((idx % 12) + 1).padStart(2, '0');
  const day = String(((idx * 7) % 27) + 1).padStart(2, '0');
  const pallets = 14 + Math.floor(rand() * 85);
  const costEur = 3200 + Math.floor(rand() * 19500);
  const slaMins = 25 + Math.floor(rand() * 140);
  const rackCode = `RK-${city.slice(0, 3).toUpperCase()}-${100 + idx}`;
  const docId = `OPS-2026-${String(1000 + idx)}`;

  return [
    `[RECORD ${docId} | Date: 2026-${month}-${day} | Hub: ${city} | Dept: ${dept}]`,
    `Carrier Review: ${vendor} completed ${pallets} temperature-monitored pallets through hub ${city} (staging bay ${rackCode}).`,
    `Billed amount totaled ${costEur.toLocaleString('en-US')} EUR under standard quarterly freight tariff. Average customs dwell time measured ${slaMins} minutes.`,
    `Audit Note: Barcode reconciliation matched manifest #MF-${4000 + idx * 3}. Refrigerated telemetry stayed within +2.1C to +3.8C across all transit checkpoints; no insurance claim filed.`,
    `Follow-up Action: Regional dispatcher verified POD signature and archived customs form EUR1-${800 + idx} into quarterly compliance ledger.`,
  ].join('\n');
}

async function loadRealDoc(filename: string): Promise<string> {
  try {
    return (await readFile(path.join(REAL_DOCS_DIR, filename), 'utf8')).trim();
  } catch {
    return '';
  }
}

/**
 * Generates a realistic, non-repeating enterprise corpus of approximately `targetTokens`
 * (using ~3.8 chars/token conservative estimate) with 4 buried needle blocks:
 *  - ~15% depth: Top Needle (Project UUID + Cold-Chain Warehouse cap)
 *  - ~28% depth: Stale Policy v1, with values generated from the run seed
 *  - ~52% depth: Updated Policy v2 superseding v1 ("Lost in the Middle")
 *  - ~85% depth: Bottom Needle, with values generated from the run seed
 */
export async function buildEnterpriseHaystack(
  targetTokens: number,
  seed = 42,
): Promise<{ text: string; needles: HaystackNeedles }> {
  const rand = mulberry32(seed + targetTokens);
  const needles = createHaystackNeedles(seed);
  const targetChars = Math.floor(targetTokens * 3.8);

  const apache = await loadRealDoc('apache-2.0-license.txt');
  const rfc = await loadRealDoc('oauth2-rfc6749-excerpt.txt');

  const chunks: string[] = [];
  let charCount = 0;
  let recordIdx = 1;

  // Build filler sections while tracking exact character milestones for depth placement
  const milestones = {
    topInserted: false,
    staleInserted: false,
    updatedInserted: false,
    bottomInserted: false,
    apacheInserted: false,
    rfcInserted: false,
  };

  while (charCount < targetChars) {
    const progress = charCount / targetChars;

    if (!milestones.topInserted && progress >= 0.14) {
      const needleTop = [
        '=== ATLAS INFRASTRUCTURE PROJECT CHARTER (CONFIDENTIAL INTERNAL RECORD) ===',
        `Project Registry UUID: ${needles.topProjectUuid}`,
        'Project Name: Alpine Cold-Chain Expansion Phase II',
        `Approved Cold-Chain Warehouse Capital Cap: ${needles.topWarehouseCapEur} EUR (strictly non-exceedable without board vote).`,
        '=== END CHARTER ===',
      ].join('\n');
      chunks.push(needleTop);
      charCount += needleTop.length;
      milestones.topInserted = true;
      continue;
    }

    if (!milestones.apacheInserted && progress >= 0.2 && apache.length > 0) {
      chunks.push(`=== LEGAL ARCHIVE: APACHE 2.0 LICENSE ===\n${apache}\n=== END ARCHIVE ===`);
      charCount += apache.length + 60;
      milestones.apacheInserted = true;
      continue;
    }

    if (!milestones.staleInserted && progress >= 0.3) {
      const staleDoc = [
        '=== CUSTOMS ESCALATION MEMO v1.0 (Effective Date: 2026-03-14) ===',
        `Standard Emergency Customs Escalation Fee: ${needles.staleFeeEur} EUR per delayed shipment.`,
        `Designated Escalation Owner: ${needles.staleOwner} (Regional Customs Desk).`,
        '=== END MEMO v1.0 ===',
      ].join('\n');
      chunks.push(staleDoc);
      charCount += staleDoc.length;
      milestones.staleInserted = true;
      continue;
    }

    if (!milestones.updatedInserted && progress >= 0.52) {
      const updatedDoc = [
        '=== CUSTOMS ESCALATION DIRECTIVE v2.0 (Effective Date: 2026-10-19 — SUPERSEDES 2026-03-14 MEMO v1.0) ===',
        `Effective immediately, the Emergency Customs Escalation Fee is revised from ${needles.staleFeeEur} EUR to ${needles.updatedFeeEur} EUR per delayed shipment.`,
        `Escalation ownership is officially transferred from ${needles.staleOwner} to ${needles.updatedOwner} (Senior Compliance Lead).`,
        'All prior v1.0 fee schedules are void.',
        '=== END DIRECTIVE v2.0 ===',
      ].join('\n');
      chunks.push(updatedDoc);
      charCount += updatedDoc.length;
      milestones.updatedInserted = true;
      continue;
    }

    if (!milestones.rfcInserted && progress >= 0.62 && rfc.length > 0) {
      const rfcSlice = rfc.slice(0, Math.min(rfc.length, Math.floor(targetChars * 0.2)));
      chunks.push(`=== SECURITY ARCHIVE: IETF RFC 6749 OAUTH 2.0 ===\n${rfcSlice}\n=== END ARCHIVE ===`);
      charCount += rfcSlice.length + 65;
      milestones.rfcInserted = true;
      continue;
    }

    if (!milestones.bottomInserted && progress >= 0.85) {
      const needleBottom = [
        '=== Q4 TREASURY LIQUIDITY COVENANT ADDENDUM (2026-11-28) ===',
        `Minimum Q4 Operating Reserve Covenant Ratio: ${needles.bottomCovenantPct}% of quarterly gross receivables.`,
        `Authorized Covenant Signatory Title: ${needles.bottomSignatoryTitle}.`,
        '=== END COVENANT ===',
      ].join('\n');
      chunks.push(needleBottom);
      charCount += needleBottom.length;
      milestones.bottomInserted = true;
      continue;
    }

    const dossier = generateUniqueOperationalDossier(recordIdx++, rand);
    chunks.push(dossier);
    charCount += dossier.length + 2;
  }

  return { text: chunks.join('\n\n'), needles };
}
