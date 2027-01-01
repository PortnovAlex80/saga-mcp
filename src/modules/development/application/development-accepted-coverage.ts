import type { SqlDatabasePort } from '../../../application/ports/sql-database.js';
import { sha256Hex } from '../../../shared/canonical-json.js';
import type { DevelopmentCase } from '../domain/development-schemas.js';
import { readDevelopmentCaseSrsContent } from './development-srs-artifact-content.js';

export interface AcceptedCoverageSource {
  key: string;
  kind: 'use-case' | 'goal' | 'quality';
  artifactId: number;
  text: string;
  acceptanceCriterionIds: number[];
}
export interface AcceptedCoverage {
  solutionContract: DevelopmentCase['solutionContract'];
  sources: AcceptedCoverageSource[];
}

/** Explicit PRD success/quality sections are the source of obligations. Unknown
 * formats require Formalization review rather than fabricated goal identifiers. */
export function extractPrdObligations(markdown: string): { kind: 'goal' | 'quality'; text: string }[] {
  const lines = markdown.split(/\r?\n/);
  let active = false;
  let sectionLevel = 0;
  const result: { kind: 'goal' | 'quality'; text: string }[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    const text = paragraph.join(' ').replace(/\s+/g, ' ').trim();
    paragraph = [];
    if (!text) return;
    const kind = /^(?:[-*]\s*)?(?:\*\*)?(?:quality|\u043a\u0430\u0447\u0435\u0441\u0442\u0432\u043e)/i.test(text) ? 'quality' : 'goal';
    for (const part of text.split(/;\s+/)) if (part.trim()) result.push({ kind, text: part.trim() });
  };
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      const relevant = /success|quality|goals?|objectives?|\u0443\u0441\u043f\u0435\u0445|\u043a\u0430\u0447\u0435\u0441\u0442\u0432\u043e|\u0446\u0435\u043b[\u0438\u044c\u044e\u0439]/i.test(heading[2]!);
      if (relevant) { active = true; sectionLevel = heading[1]!.length; }
      else if (heading[1]!.length <= sectionLevel) active = false;
      continue;
    }
    if (!active) continue;
    if (!line.trim()) { flush(); continue; }
    if (/^\s*(?:[-*]|\d+[.)])\s+/.test(line)) flush();
    paragraph.push(line.trim());
  }
  flush();
  return result;
}

export function readAcceptedCoverage(db: SqlDatabasePort, c: DevelopmentCase): AcceptedCoverage {
  const match = /^formalization-solution-contract:(\d+)$/.exec(c.solutionContract.ref);
  if (!match) throw new Error('formalization-baseline: exact solution contract reference required');
  const row = db.prepare('SELECT payload,content_hash FROM factory_formalization_solution_contracts WHERE id=?')
    .get(Number(match[1])) as { payload: string; content_hash: string } | undefined;
  if (!row || row.content_hash !== c.solutionContract.hash) throw new Error('formalization-baseline: solution contract unavailable');
  const contract = JSON.parse(row.payload) as {
    bundle: { prdArtifactId: number | null; ucArtifactIds: number[] };
    artifactHashes: Record<string,string>; traceIds: number[]; traceDigest: string;
  };
  if (sha256Hex(contract) !== row.content_hash || !contract.bundle.prdArtifactId || !contract.bundle.ucArtifactIds.length)
    throw new Error('formalization-baseline: accepted PRD and use cases required');
  const ids = [contract.bundle.prdArtifactId, ...contract.bundle.ucArtifactIds];
  const traceRows = contract.traceIds.map(id => db.prepare(
    'SELECT id,source_id,target_id,target_type,link_type FROM artifact_traces WHERE id=?',
  ).get(id) as { id: number; source_id: number; target_id: number; target_type: string; link_type: string } | undefined);
  if (traceRows.some(t => !t)) throw new Error('formalization-baseline: accepted traces missing');
  const traces = traceRows.map(t => ({ id: t!.id, sourceArtifactId: t!.source_id,
    targetType: t!.target_type, targetId: t!.target_id, linkType: t!.link_type }));
  if (sha256Hex(traces) !== contract.traceDigest) throw new Error('formalization-baseline: accepted traces changed');
  const reaches = (from: number, to: number): boolean => {
    const seen = new Set<number>();
    const visit = (id: number): boolean => {
      if (id === to) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return traceRows.some(t => t?.target_type === 'artifact' && t.source_id === id && visit(t.target_id));
    };
    return visit(from);
  };
  const sources: AcceptedCoverageSource[] = [];
  for (const id of ids) {
    const hash = contract.artifactHashes[String(id)];
    if (!hash) throw new Error('formalization-baseline: missing accepted artifact hash ' + id);
    const row = db.prepare('SELECT code,status,drift_state,content_hash FROM artifacts WHERE id=?').get(id) as {
      code: string; status: string; drift_state: string; content_hash: string
    } | undefined;
    if (!row || row.status !== 'accepted' || row.drift_state !== 'clean' || row.content_hash !== hash)
      throw new Error('formalization-baseline: artifact drift ' + id);
    const content = readDevelopmentCaseSrsContent(db, { schema: 'artifact', ref: 'artifact:' + id, hash });
    if (content.status !== 'read') throw new Error('formalization-baseline: artifact unreadable ' + id);
    const linked = c.acceptanceCriteria.filter(ac => reaches(ac.artifactId, id)).map(ac => ac.artifactId);
    if (!linked.length) throw new Error('formalization-baseline: no accepted criterion linked to artifact ' + id);
    if (id === contract.bundle.prdArtifactId) {
      const obligations = extractPrdObligations(content.content);
      if (!obligations.length) throw new Error('formalization-baseline: PRD success or quality section missing');
      for (const [index, obligation] of obligations.entries()) sources.push({
        key: 'PRD-' + id + ':success-' + (index + 1), artifactId: id, ...obligation,
        acceptanceCriterionIds: linked,
      });
    } else {
      const code = row.code;
      const lines = content.content.split(/\r?\n/);
      const start = lines.findIndex(line => /^#{1,6}\s+/.test(line) && line.includes(code));
      if (start < 0) throw new Error('formalization-baseline: use case section missing ' + code);
      const level = /^#+/.exec(lines[start]!)![0].length;
      let end = start + 1;
      while (end < lines.length && !new RegExp('^#{1,' + level + '}\\s+').test(lines[end]!)) end++;
      sources.push({ key: code, kind: 'use-case', artifactId: id,
        text: lines.slice(start, end).join('\n'), acceptanceCriterionIds: linked });
    }
  }
  return { solutionContract: c.solutionContract, sources };
}
