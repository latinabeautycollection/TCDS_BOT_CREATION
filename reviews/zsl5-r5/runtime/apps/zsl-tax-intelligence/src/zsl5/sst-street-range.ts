/** Address data from the server's normalized tax-address lookup. */
export interface GovernedStreetAddress {
  taxAddressId: string;
  houseNumber: number;
  street: string;
  city: string;
  zip5: string;
  zip4?: string;
  secondary?: {type: string; unit: string};
}

interface SecondaryRange {
  type: string;
  from: string;
  to: string;
  parity: 'B' | 'O' | 'E';
}

interface StreetRange {
  zip5: string;
  zip4?: string;
  street: string;
  city: string;
  from: number;
  to: number;
  parity: 'B' | 'O' | 'E' | null;
  secondary?: SecondaryRange;
}

interface RangeAssignment {
  range: unknown;
  jurisdictionCode: unknown;
}

const normalize = (part: string) => part.trim().replace(/\s+/g, ' ').toUpperCase();
const validHouseNumber = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;

const unitNumber = /^[0-9]{1,8}$/;
const unitIdentifier = /^[A-Z0-9]{1,8}$/;
const unitType = /^[A-Z]{1,4}$/;

function readSecondary(raw: unknown): SecondaryRange | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object') throw new Error('SST_STREET_RANGE_SECONDARY_INVALID');
  const {type, from, to, parity} = raw as Partial<SecondaryRange>;
  if (typeof type !== 'string' || !unitType.test(type)
      || typeof from !== 'string' || !unitIdentifier.test(from)
      || typeof to !== 'string' || !unitIdentifier.test(to)
      || (parity !== 'B' && parity !== 'E' && parity !== 'O')) {
    throw new Error('SST_STREET_RANGE_SECONDARY_INVALID');
  }
  const numeric = unitNumber.test(from) && unitNumber.test(to);
  if (numeric ? Number(from) > Number(to) : from !== to || parity !== 'B') {
    throw new Error('SST_STREET_RANGE_SECONDARY_INVALID');
  }
  return {type, from, to, parity};
}

function matchesSecondary(range: SecondaryRange, address: GovernedStreetAddress): boolean {
  const secondary = address.secondary;
  if (!secondary || typeof secondary.type !== 'string' || typeof secondary.unit !== 'string'
      || !unitType.test(normalize(secondary.type)) || !unitIdentifier.test(normalize(secondary.unit))) {
    throw new Error('SST_GOVERNED_SECONDARY_ADDRESS_REQUIRED');
  }
  const unit = normalize(secondary.unit);
  if (range.type !== normalize(secondary.type)) return false;
  if (!unitNumber.test(range.from)) return unit === range.from;
  if (!unitNumber.test(unit)) return false;
  const n = Number(unit);
  return Number(range.from) <= n && n <= Number(range.to)
    && (range.parity === 'B' || n % 2 === Number(range.parity === 'O'));
}


function readRange(raw: unknown): StreetRange {
  if (!raw || typeof raw !== 'object') throw new Error('SST_STREET_RANGE_INVALID');
  const r = raw as Partial<StreetRange>;
  if (
    typeof r.zip5 !== 'string' || !/^\d{5}$/.test(r.zip5)
    || (r.zip4 !== undefined && (typeof r.zip4 !== 'string' || !/^\d{4}$/.test(r.zip4)))
    || typeof r.street !== 'string' || !normalize(r.street)
    || typeof r.city !== 'string' || !normalize(r.city)
    || !validHouseNumber(r.from) || !validHouseNumber(r.to) || r.from > r.to
    || (r.parity !== 'B' && r.parity !== 'O' && r.parity !== 'E' && r.parity !== null)
  ) throw new Error('SST_STREET_RANGE_INVALID');
  return {zip5: r.zip5, zip4: r.zip4, street: normalize(r.street), city: normalize(r.city),
          from: r.from, to: r.to, parity: r.parity, secondary: readSecondary(r.secondary)};
}

export function selectSstStreetRange(
  assignments: RangeAssignment[], taxAddressId: string | undefined, zip5: string | undefined,
  address: GovernedStreetAddress | undefined, quoteZip9?: string,
): string | undefined {
  if (!assignments.length) return undefined;
  const applicableZip = zip5 ?? address?.zip5;
  const rules = assignments.map(a => ({...a, range: readRange(a.range)}));
  const candidates = rules.filter(({range}) => !applicableZip || range.zip5 === applicableZip);
  if (!candidates.length) return undefined;
  if (
    !address || !taxAddressId || address.taxAddressId !== taxAddressId
    || (zip5 && address.zip5 !== zip5) || !/^\d{5}$/.test(address.zip5)
    || (address.zip4 !== undefined && !/^\d{4}$/.test(address.zip4))
    || (quoteZip9 && address.zip4 && quoteZip9 !== address.zip5 + address.zip4)
    || !validHouseNumber(address.houseNumber) || typeof address.street !== 'string' || !normalize(address.street)
    || typeof address.city !== 'string' || !normalize(address.city)
  ) throw new Error('SST_GOVERNED_STREET_ADDRESS_REQUIRED');

  const street = normalize(address.street);
  const city = normalize(address.city);
  const matches = new Set<string>();
  let requiresSecondary = false;
  let matchedSecondary = false;
  for (const {range, jurisdictionCode} of candidates) {
    if (range.street !== street || range.city !== city || address.houseNumber < range.from || address.houseNumber > range.to) continue;
    if (range.zip4 && !address.zip4) throw new Error('SST_STREET_RANGE_ZIP4_REQUIRED');
    if (range.zip4 && range.zip4 !== address.zip4) continue;
    if (range.parity === null) throw new Error('SST_STREET_RANGE_PARITY_UNREVIEWED');
    if ((range.parity === 'O' && address.houseNumber % 2 === 0)
      || (range.parity === 'E' && address.houseNumber % 2 !== 0)) continue;
    if (range.secondary) {
      requiresSecondary = true;
      if (!matchesSecondary(range.secondary, address)) continue;
      matchedSecondary = true;
    }
    if (typeof jurisdictionCode !== 'string' || !jurisdictionCode.trim()) throw new Error('SST_STREET_RANGE_JURISDICTION_REQUIRED');
    matches.add(jurisdictionCode);
  }
  if (requiresSecondary && !matchedSecondary) throw new Error('SST_STREET_RANGE_SECONDARY_UNRESOLVED');
  if (matches.size > 1) throw new Error('SST_STREET_RANGE_JURISDICTION_AMBIGUOUS');
  return matches.values().next().value;
}
