/**
 * Zoom participant-report parsing and roster matching.
 * Runs entirely in the browser: the CSV is never uploaded anywhere.
 */

export interface ZoomParticipant {
  /** Display name exactly as shown in Zoom */
  name: string;
  /** Total minutes in the meeting (summed across rejoins), if the report has a duration column */
  minutes: number | null;
}

export interface RosterStudent {
  id: string;
  fullName: string;
  indexNumber: string;
}

export type MatchMethod = 'index' | 'name';

export interface ParticipantMatch {
  participant: ZoomParticipant;
  method: MatchMethod;
}

export interface PresentRecord {
  id: string;
  student: RosterStudent;
}

export type VerificationStatus = 'confirmed' | 'short' | 'missing';

export interface VerifiedRecord {
  record: PresentRecord;
  status: VerificationStatus;
  match: ParticipantMatch | null;
}

export interface ZoomAnalysis {
  verified: VerifiedRecord[];
  inZoomNotMarked: { student: RosterStudent; match: ParticipantMatch }[];
  unmatchedParticipants: ZoomParticipant[];
  totalParticipants: number;
}

/** Minimal RFC-4180 CSV parser (handles quotes, escaped quotes, CRLF, BOM). */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/**
 * Extracts participants from a Zoom participant report. Zoom's export often has a
 * "meeting summary" block above the participant table, so we locate the header row.
 */
export function parseZoomParticipants(csvText: string): ZoomParticipant[] {
  const rows = parseCsv(csvText);

  let headerIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].map((c) => c.trim().toLowerCase());
    const hasName = cells.some((c) => c.startsWith('name'));
    const hasOther = cells.some((c) => c.includes('duration') || c.includes('join time'));
    if (hasName && hasOther) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) {
    throw new Error(
      'This does not look like a Zoom participant report. Expected columns like "Name (original name)" and "Duration (minutes)".',
    );
  }

  const header = rows[headerIdx].map((c) => c.trim().toLowerCase());
  const nameCol = header.findIndex((c) => c.startsWith('name'));
  const durationCol = header.findIndex((c) => c.includes('duration'));

  const byName = new Map<string, ZoomParticipant>();
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const rawName = (rows[i][nameCol] ?? '').trim();
    if (!rawName) continue;
    const minutesRaw = durationCol >= 0 ? Number((rows[i][durationCol] ?? '').trim()) : NaN;
    const minutes = Number.isFinite(minutesRaw) ? minutesRaw : null;

    const key = rawName.toLowerCase();
    const existing = byName.get(key);
    if (existing) {
      // Same person rejoined: add up their time
      if (minutes !== null) existing.minutes = (existing.minutes ?? 0) + minutes;
    } else {
      byName.set(key, { name: rawName, minutes });
    }
  }
  return Array.from(byName.values());
}

const normalizeWords = (value: string): string[] =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

const compact = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Finds the Zoom participant that most likely corresponds to a roster student. */
export function matchStudent(
  student: RosterStudent,
  participants: ZoomParticipant[],
): ParticipantMatch | null {
  // 1. Index number appears inside the Zoom display name (strongest signal)
  const idCompact = compact(student.indexNumber);
  if (idCompact.length >= 5) {
    const byIndex = participants.find((p) => compact(p.name).includes(idCompact));
    if (byIndex) return { participant: byIndex, method: 'index' };
  }

  // 2. Name tokens overlap (order-independent)
  const studentTokens = normalizeWords(student.fullName).filter((t) => t.length >= 2);
  if (studentTokens.length === 0) return null;
  const required = Math.min(2, studentTokens.length);

  let best: { participant: ZoomParticipant; score: number } | null = null;
  for (const p of participants) {
    const pTokens = new Set(normalizeWords(p.name));
    const score = studentTokens.filter((t) => pTokens.has(t)).length;
    if (score >= required && (!best || score > best.score)) {
      best = { participant: p, score };
    }
  }
  return best ? { participant: best.participant, method: 'name' } : null;
}

export function analyzeAttendance(
  participants: ZoomParticipant[],
  presentRecords: PresentRecord[],
  roster: RosterStudent[],
  minMinutes: number,
): ZoomAnalysis {
  const matchByStudent = new Map<string, ParticipantMatch>();
  const usedParticipants = new Set<ZoomParticipant>();
  for (const student of roster) {
    const match = matchStudent(student, participants);
    if (match) {
      matchByStudent.set(student.id, match);
      usedParticipants.add(match.participant);
    }
  }

  const meetsDuration = (m: ParticipantMatch): boolean =>
    minMinutes <= 0 || m.participant.minutes === null || m.participant.minutes >= minMinutes;

  const presentIds = new Set(presentRecords.map((r) => r.student.id));

  const verified: VerifiedRecord[] = presentRecords.map((record) => {
    const match = matchByStudent.get(record.student.id) ?? null;
    if (!match) return { record, status: 'missing', match: null };
    return { record, status: meetsDuration(match) ? 'confirmed' : 'short', match };
  });

  const inZoomNotMarked = roster
    .filter((s) => !presentIds.has(s.id) && matchByStudent.has(s.id))
    .map((student) => ({ student, match: matchByStudent.get(student.id)! }))
    .filter(({ match }) => meetsDuration(match));

  const unmatchedParticipants = participants.filter((p) => !usedParticipants.has(p));

  return {
    verified,
    inZoomNotMarked,
    unmatchedParticipants,
    totalParticipants: participants.length,
  };
}
